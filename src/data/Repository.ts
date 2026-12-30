// Port of db/Repository.kt over IndexedDB (AppDao.ts) + Preferences.ts + LearnerAudioBlobStore.ts.
//
// Differences forced by the platform (see docs/legacy/port-notes/J-data.md):
//  - `suspend fun` -> async; the synchronous settings API (getSetting/hasSetting/setSetting and the
//    onboarding/Gemini helpers) stays synchronous over the in-memory Preferences cache, exactly like
//    SharedPreferences; `flushSettings()` awaits persistence.
//  - `Flow<List<T>>` properties -> `Flow<T>` (AppDao.ts): `subscribe(collector)` re-queries after
//    every committed write to the table; `first()` is a one-shot read. `stateIn()` below adapts one
//    to the StateFlow of src/state/flow.ts.
//  - Keystore-encrypted prefs -> API keys and other credential-named settings are kept in page
//    memory only (docs/API_SECURITY.md §1); `isSecureStorageAvailable` therefore stays true
//    (nothing secret is ever written to plaintext storage) and `secretsPersist` is false.
//  - `Date()`/`Calendar.getInstance()`/`LocalDate.now()` read the injected clock in the device's
//    local time zone, formatted like SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US).
//  - assets are read through an injected AssetSource (async).
import { AppDao, type Flow } from './AppDao'
import { InvalidationTracker, ROOM_TABLES, Tables, WebStores, openAppDatabase, type OpenOptions } from './db'
import { SecretVault } from './SecretVault'
import { Preferences, type PrefValue } from './Preferences'
import { LearnerAudioBlobStore, type LearnerAudioRecord } from './LearnerAudioBlobStore'
import type { AssetSource } from './AssetSource'
import {
  debriefCommitmentEntity, listeningAttemptEntity,
  type ApiUsageEventEntity, type DebriefCommitmentEntity, type ErrorItemEntity, type ListeningAttemptEntity,
  type SessionCostSample, type SessionEntity,
} from '@/domain/db/Entities'
import { ErrorIdentity } from '@/domain/db/ErrorIdentity'
import { ListeningQueries } from '@/domain/analysis/ListeningQueries'
import { DEFAULT_GEMINI_ANALYSIS_MODEL, normalizeGeminiAnalysisModel } from '@/domain/api/GeminiService'
import { LearnerAudioStore, type LearnerAudioEncoder } from '@/domain/voice/LearnerAudioStore'
import { UserBackupPayload } from '@/domain/export/UserBackupModels'
import { JSONArray, JSONObject } from '@/lib/orgjson'

/** A value held by an org.json JSONObject (String, Number, Boolean, JSONObject, JSONArray, JSONObject.NULL). */
type JsonValue = unknown
import { ktFloat, ktIsBlank, ktIsNotBlank, ktTrim, parseLocalDate, toDoubleOrNull, toIntOrNull } from '@/lib/kt'
import { MutableStateFlow, type StateFlow } from '@/state/flow'

/** Token counts of voice/VoiceApiUsage.kt that finalizeVoiceOnlySession reads. */
export interface VoiceUsageCounts {
  inputTextTokens: number
  inputAudioTokens: number
  outputTextTokens: number
  outputAudioTokens: number
  cachedInputTextTokens: number
  cachedInputAudioTokens: number
  thinkingTokens: number
}

export interface RepositoryOptions {
  /** Wall clock (Kotlin `Date()`), read in the device's local time zone. */
  clock?: () => Date
  /** Bundled content (Android assets). */
  assets?: AssetSource
  /** The voice port's LearnerAudioStore over this repository's blob store (for trash purges). */
  learnerAudioStore?: LearnerAudioStore
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0')

/** SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US).format(date) in the local time zone. */
export function localIsoFormat(date: Date): string {
  const y = date.getFullYear()
  const yoe = y <= 0 ? 1 - y : y
  return `${pad(yoe, 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** Calendar.add(Calendar.DAY_OF_YEAR, days) on a local-time calendar. */
function addDays(date: Date, days: number): Date {
  const d = new Date(date.getTime())
  d.setDate(d.getDate() + days)
  return d
}

/** Kotlin String.toBooleanStrictOrNull(). */
function toBooleanStrictOrNull(s: string): boolean | null {
  return s === 'true' ? true : s === 'false' ? false : null
}

/** Kotlin String.toLongOrNull() with full 64-bit range (bigint). */
function toLongOrNullBig(s: string): bigint | null {
  if (!/^[+-]?\d+$/.test(s)) return null
  const v = BigInt(s)
  return v >= -(1n << 63n) && v < (1n << 63n) ? v : null
}

/** Kotlin String.toFloatOrNull(): Double-grammar parse rounded to float32. */
function toFloatOrNull(s: string): number | null {
  const d = toDoubleOrNull(s)
  return d == null ? null : Math.fround(d)
}

const SECRET_MARKERS = [
  'api_key', 'apikey', 'speech_key', 'access_token', 'refresh_token',
  'password', 'passwd', 'credential', 'client_secret', 'private_key',
]
const DEVICE_LOCAL_KEYS = new Set(['api_setup_in_progress', 'telemetry_anon_id'])

/** Repository.isPortableSettingKey (Repository.kt:578). */
export function isPortableSettingKey(key: string): boolean {
  const normalized = ktTrim(key).toLowerCase()
  if (normalized.length === 0) return false
  return !SECRET_MARKERS.some((m) => normalized.includes(m)) && !DEVICE_LOCAL_KEYS.has(normalized)
}

/** PWA-only: the credential half of isPortableSettingKey — such keys are kept in memory only. */
export function isSecretSettingKey(key: string): boolean {
  const normalized = ktTrim(key).toLowerCase()
  return SECRET_MARKERS.some((m) => normalized.includes(m))
}

const unavailableEncoder: LearnerAudioEncoder = {
  encodeAacM4a: () => Promise.reject(new Error('No learner audio encoder configured')),
}

/** Kotlin `flow.stateIn(scope, SharingStarted.Eagerly, initial)`: a StateFlow fed by [flow]. */
export function stateIn<T>(flow: Flow<T>, initial: T, onError?: (e: unknown) => void): StateFlow<T> & { close(): void } {
  const state = new MutableStateFlow<T>(initial)
  const off = flow.subscribe((v) => { state.value = v }, onError)
  return {
    get value() { return state.value },
    subscribe: (l) => state.subscribe(l),
    close: off,
  }
}

export class Repository {
  /**
   * True when settings are kept where the platform promises confidentiality. The PWA never writes
   * credential settings to storage at all (memory only), so this is always true here.
   */
  readonly isSecureStorageAvailable: boolean = true
  /** PWA-only: credential settings do not survive a reload (docs/API_SECURITY.md). */
  readonly secretsPersist: boolean = false

  private readonly clock: () => Date
  private readonly learnerAudioStore: LearnerAudioStore
  private readonly assets: AssetSource | null

  // --- Database Flows ---
  readonly sessions: Flow<SessionEntity[]>
  readonly recentSessionCostSamples: Flow<SessionCostSample[]>
  readonly errorItems: Flow<ErrorItemEntity[]>
  readonly listeningAttempts: Flow<ListeningAttemptEntity[]>
  readonly commitments: Flow<DebriefCommitmentEntity[]>
  readonly apiUsageEvents: Flow<ApiUsageEventEntity[]>

  constructor(
    readonly database: IDBDatabase,
    readonly appDao: AppDao,
    private readonly prefs: Preferences,
    readonly learnerAudioFiles: LearnerAudioBlobStore,
    options: RepositoryOptions = {},
  ) {
    this.clock = options.clock ?? (() => new Date())
    this.assets = options.assets ?? null
    this.learnerAudioStore = options.learnerAudioStore ?? new LearnerAudioStore(learnerAudioFiles, unavailableEncoder)
    this.sessions = appDao.getAllSessions()
    this.recentSessionCostSamples = appDao.getRecentSessionCostSamples()
    this.errorItems = appDao.getAllErrorItems()
    this.listeningAttempts = appDao.getAllListeningAttempts()
    this.commitments = appDao.getAllCommitments()
    this.apiUsageEvents = appDao.getApiUsageEvents()
  }

  /** Open the app database and build a Repository over it (AppDatabase.getDatabase + openPrefs). */
  static async open(options: RepositoryOptions & { db?: IDBDatabase; open?: OpenOptions } = {}): Promise<Repository> {
    const db = options.db ?? await openAppDatabase(options.open)
    const dao = new AppDao(db, new InvalidationTracker())
    const prefs = await Preferences.open(db, isSecretSettingKey, await SecretVault.open(db))
    return new Repository(db, dao, prefs, new LearnerAudioBlobStore(db), options)
  }

  static readonly isPortableSettingKey = isPortableSettingKey

  // --- Sessions / error items (thin DAO delegation) ---
  getSessionById(id: number) { return this.appDao.getSessionById(id) }
  getAllSessionsList() { return this.appDao.getAllSessionsList() }
  insertSession(session: SessionEntity) { return this.appDao.insertSession(session) }
  updateSession(session: SessionEntity) { return this.appDao.updateSession(session) }
  updateSessionTranscript(id: number, transcriptJson: string, learnerTurnCount: number) {
    return this.appDao.updateSessionTranscript(id, transcriptJson, learnerTurnCount)
  }
  deleteSessionById(id: number) { return this.appDao.hardDeleteSessionById(id) }
  saveDebriefChat(id: number, chatJson: string) { return this.appDao.saveDebriefChat(id, chatJson) }
  saveDebriefInsights(id: number, insightsJson: string) { return this.appDao.saveDebriefInsights(id, insightsJson) }
  updateSessionCorrections(id: number, correctionsJson: string) { return this.appDao.updateSessionCorrections(id, correctionsJson) }

  getDueErrorItems(nowTime: string, maxItems = 6) { return this.appDao.getDueErrorItems(nowTime, maxItems) }
  getAllActiveErrorItems(maxItems = 6) { return this.appDao.getAllActiveErrorItems(maxItems) }
  getAllErrorItemsList() { return this.appDao.getAllErrorItemsList() }
  getErrorItemByKey(key: string) { return this.appDao.getErrorItemByKey(key) }
  insertErrorItem(errorItem: ErrorItemEntity) { return this.appDao.insertErrorItem(errorItem) }
  updateErrorItem(errorItem: ErrorItemEntity) { return this.appDao.updateErrorItem(errorItem) }
  deleteErrorItemByKey(key: string) { return this.appDao.deleteErrorItemByKey(key) }

  /**
   * PWA addition over updateSessionTranscript (docs/DATA_DESIGN.md §3.2): write one final turn at
   * its transcript index — the turn identity Android uses for clips (MainViewModel
   * serializeTranscript) — and recount learner turns the way persistTranscriptSnapshot does
   * (`role == "doctor" && text.isNotBlank()`), in one transaction. Writing the same turn again is
   * a no-op, so replayed/stale final callbacks are idempotent. Index == size appends; a gap throws.
   * Returns false when the session row does not exist.
   */
  async upsertFinalTurn(sessionId: number, turnIndex: number, turn: { role: string; text: string; learnerAudioPath?: string; learnerAudioDurationMs?: number }): Promise<boolean> {
    return this.appDao.withTransaction(async (dao) => {
      const session = await dao.getSessionById(sessionId)
      if (session == null) return false
      let turns: JSONArray
      try {
        turns = new JSONArray(ktIsBlank(session.rawTranscript) ? '[]' : session.rawTranscript)
      } catch {
        turns = new JSONArray()
      }
      if (turnIndex < 0 || turnIndex > turns.length()) {
        throw new RangeError(`turn ${turnIndex} would leave a gap in a ${turns.length()}-turn transcript`)
      }
      const obj = new JSONObject().put('role', turn.role).put('text', turn.text)
      if (turn.learnerAudioPath != null) {
        obj.put('learner_audio_path', turn.learnerAudioPath)
        obj.put('learner_audio_duration_ms', turn.learnerAudioDurationMs ?? 0)
      }
      turns.put(turnIndex, obj)
      let learnerTurns = 0
      for (let i = 0; i < turns.length(); i++) {
        const t = turns.optJSONObject(i)
        if (t != null && t.optString('role') === 'doctor' && ktIsNotBlank(t.optString('text'))) learnerTurns++
      }
      const json = turns.toString()
      if (json !== session.rawTranscript || learnerTurns !== session.learnerTurnCount) {
        await dao.updateSessionTranscript(sessionId, json, learnerTurns)
      }
      return true
    }, [Tables.SESSIONS])
  }

  /**
   * Mirrors listening_queries.py's record_listening_attempt(): assistance detection, the
   * unaided/assisted split and the next interval, then persist (Repository.kt:141).
   */
  async recordListeningAttempt(args: {
    drillId: string
    detailsCorrect: number
    detailsTotal: number
    category?: string | null
    difficulty?: number
    skillTags?: string[]
    replayCount?: number
    cleanReplayCount?: number
    revealCount?: number
    repairStrategies?: string[]
    firstPassCorrectClaim?: boolean
    accent?: string | null
    voiceName?: string | null
    provider?: string | null
    audioSource?: string | null
  }): Promise<number> {
    const skillTags = args.skillTags ?? []
    const replayCount = args.replayCount ?? 0
    const cleanReplayCount = args.cleanReplayCount ?? 0
    const revealCount = args.revealCount ?? 0
    const repairStrategies = args.repairStrategies ?? []
    const previousInterval = await this.appDao.getLastUnaidedIntervalDays(args.drillId)
    const computed = ListeningQueries.computeAttempt({
      detailsCorrect: args.detailsCorrect,
      detailsTotal: args.detailsTotal,
      replayCount,
      cleanReplayCount,
      revealCount,
      repairCount: repairStrategies.length,
      firstPassCorrectClaim: args.firstPassCorrectClaim ?? true,
      previousIntervalDays: previousInterval,
    })
    const now = this.clock()
    const nextDue = addDays(now, computed.intervalDays)
    const entity = listeningAttemptEntity({
      createdAt: localIsoFormat(now),
      drillId: args.drillId,
      category: args.category ?? null,
      difficulty: args.difficulty ?? 1,
      skillTags: new JSONArray(skillTags).toString(),
      accent: args.accent ?? null,
      voiceName: args.voiceName ?? null,
      provider: args.provider ?? null,
      audioSource: args.audioSource ?? null,
      detailsCorrect: computed.detailsCorrect,
      detailsTotal: computed.detailsTotal,
      answerPhase: computed.answerPhase,
      assistanceBeforeCommit: computed.assistance ? 1 : 0,
      unaidedDetailsCorrect: computed.unaidedCorrect,
      unaidedDetailsTotal: computed.unaidedTotal,
      unaidedAccuracy: computed.unaidedAccuracy,
      assistedDetailsCorrect: computed.assistedCorrect,
      assistedDetailsTotal: computed.assistedTotal,
      assistedAccuracy: computed.assistedAccuracy,
      firstPassCorrect: computed.firstPass ? 1 : 0,
      replayCount,
      cleanReplayCount,
      revealCount,
      repairCount: repairStrategies.length,
      repairStrategies: new JSONArray(repairStrategies).toString(),
      intervalDays: computed.intervalDays,
      nextDueAt: localIsoFormat(nextDue),
    })
    return this.appDao.insertListeningAttempt(entity)
  }

  /** Mirrors listening_queries.py's update_listening_assistance() (Repository.kt:207). */
  async updateListeningAssistance(attemptId: number, replayCount: number, cleanReplayCount: number, revealCount: number, repairStrategies: string[]): Promise<void> {
    const previousRaw = await this.appDao.getRepairStrategies(attemptId)
    let previous: string[]
    try {
      if (ktIsBlank(previousRaw)) previous = []
      else {
        const arr = new JSONArray(previousRaw as string)
        previous = []
        for (let i = 0; i < arr.length(); i++) previous.push(arr.getString(i))
      }
    } catch {
      previous = []
    }
    const merged = [...new Set([...previous, ...repairStrategies].filter((s) => ktIsNotBlank(s)))]
    await this.appDao.applyListeningAssistanceUpdate(
      attemptId,
      Math.max(0, replayCount),
      Math.max(0, cleanReplayCount),
      Math.max(0, revealCount),
      merged.length,
      new JSONArray(merged).toString(),
    )
  }

  /** Mirrors listening_queries.py's update_listening_ratings(): ratings clamped to 1..5. */
  async updateListeningRatings(attemptId: number, authenticity: number | null, accentMatch: number | null, naturalness: number | null): Promise<void> {
    const clamp = (v: number | null) => (v == null ? null : Math.min(5, Math.max(1, v)))
    await this.appDao.updateListeningRatings(attemptId, clamp(authenticity), clamp(accentMatch), clamp(naturalness))
  }

  getListeningValidationSummary() { return this.appDao.getListeningValidationSummary() }

  insertCommitment(commitment: DebriefCommitmentEntity) { return this.appDao.insertCommitment(commitment) }
  updateCommitmentStatus(id: number, status: string) { return this.appDao.updateCommitmentStatus(id, status) }

  // --- Session listing / lifecycle (queries.py parity) ---
  listSessionsByMode(mode: string, limit = 200) { return this.appDao.listSessionsByMode(mode, limit) }
  listClinicalSessions(limit = 200) { return this.appDao.listClinicalSessions(limit) }
  listTrashSessions(limit = 200) { return this.appDao.listTrashSessions(limit) }
  restoreSession(id: number) { return this.appDao.restoreSession(id) }

  /** Soft-delete (move to trash) — sets deletedAt to now (queries.py soft_delete_session). */
  async softDeleteSession(id: number): Promise<void> {
    await this.appDao.softDeleteSession(id, localIsoFormat(this.clock()))
  }
  getAllTranscripts() { return this.appDao.getAllTranscripts() }
  getAllClinicalTranscripts() { return this.appDao.getAllClinicalTranscripts() }
  getSessionsForCase(caseId: string) { return this.appDao.getSessionsForCase(caseId) }
  finalizeEmptySession(id: number, durationSeconds: number) { return this.appDao.finalizeEmptySession(id, durationSeconds) }

  finalizeVoiceOnlySession(
    id: number,
    durationSeconds: number,
    voiceModel: string | null,
    voiceCostUsd: number,
    usage: VoiceUsageCounts | null,
    estimated: boolean,
    endReason: string,
  ): Promise<void> {
    return this.appDao.finalizeVoiceOnlySession(
      id,
      durationSeconds,
      voiceModel,
      voiceCostUsd,
      usage?.inputTextTokens ?? 0,
      usage?.inputAudioTokens ?? 0,
      usage?.outputTextTokens ?? 0,
      usage?.outputAudioTokens ?? 0,
      usage?.cachedInputTextTokens ?? 0,
      usage?.cachedInputAudioTokens ?? 0,
      usage?.thinkingTokens ?? 0,
      usage != null,
      estimated,
      endReason,
    )
  }
  updateSessionEndReason(id: number, endReason: string) { return this.appDao.updateSessionEndReason(id, endReason) }
  updateSessionCaseSnapshot(id: number, caseJson: string) { return this.appDao.updateSessionCaseSnapshot(id, caseJson) }
  updateSessionRawEvaluation(id: number, rawEvalJson: string) { return this.appDao.updateSessionRawEvaluation(id, rawEvalJson) }
  saveDocxPath(id: number, path: string) { return this.appDao.saveDocxPath(id, path) }
  saveStudentSoap(id: number, soapText: string) { return this.appDao.saveStudentSoap(id, soapText) }

  /** Repository.kt:293 — everyday sessions map naturalness/fluency; clinical ones the five domains. */
  async saveSelfScores(id: number, selfScores: ReadonlyMap<string, unknown>, everyday: boolean): Promise<void> {
    const pick = (...keys: string[]): number => {
      for (const k of keys) {
        const v = selfScores.get(k)
        if (typeof v === 'number') return v
      }
      return 0.0
    }
    const selfScoresObj = new JSONObject(new Map(selfScores))
    await this.appDao.saveSelfScores(
      id,
      everyday ? pick('naturalness', 'grammar') : pick('grammar'),
      everyday ? 0.0 : pick('medical_accuracy'),
      everyday ? 0.0 : pick('clinical_reasoning'),
      everyday ? 0.0 : pick('professionalism'),
      everyday ? pick('fluency', 'communication_fluency') : pick('communication_fluency', 'fluency'),
      selfScoresObj.toString(),
    )
  }

  /** Mirrors queries.py's list_survival_practice_cases(): parsed case snapshots only. */
  async listSurvivalPracticeCases(limit = 5000): Promise<Map<string, JsonValue>[]> {
    const out: Map<string, JsonValue>[] = []
    for (const raw of await this.appDao.listSurvivalPracticeCaseJson(limit)) {
      try {
        out.push(this.jsonObjectToMap(new JSONObject(raw)))
      } catch {
        // mapNotNull: unreadable snapshots are skipped
      }
    }
    return out
  }

  /** Mirrors queries.py's purge_old_trash(): permanently deletes trash older than [days] days. */
  async purgeOldTrash(days = 7): Promise<number> {
    const cutoff = localIsoFormat(addDays(this.clock(), -days))
    const rowsToPurge = (await this.appDao.listTrashSessions(100_000)).filter((it) =>
      !ktIsBlank(it.deletedAt) && (it.deletedAt as string) < cutoff)
    const purged = await this.appDao.purgeOldTrash(cutoff)
    for (const it of rowsToPurge) await this.learnerAudioStore.deleteAudioReferencedBy(it.rawTranscript)
    return purged
  }

  // Mirrors queries.py's get_due_count()/get_due_count_by().
  getDueCount(): Promise<number> { return this.appDao.getDueCountBy(this.nowIso()) }
  getDueCountBy(deadlineIso: string): Promise<number> { return this.appDao.getDueCountBy(deadlineIso) }

  getTotalSessionsAnalyzed(): Promise<number> { return this.appDao.getTotalSessionsAnalyzed() }

  getWeeklyCost(): Promise<number> {
    return this.appDao.getWeeklyCost(localIsoFormat(addDays(this.clock(), -7)))
  }

  getSessionCost(id: number): Promise<number | null> { return this.appDao.getSessionCost(id) }

  /** Whole local calendar days since the last analyzed session, or null for a brand-new user. */
  async getDaysSinceLastSession(): Promise<number | null> {
    const lastCreatedAt = await this.appDao.getLastAnalyzedSessionCreatedAt()
    if (lastCreatedAt == null) return null
    const lastDate = parseLocalDate(lastCreatedAt.slice(0, 10))
    if (lastDate == null) return null
    const now = this.clock()
    const today = Math.round(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000)
    return Math.max(0, today - lastDate)
  }

  async getMasteredThisWeek(days = 7): Promise<number> {
    return this.appDao.getMasteredSince(localIsoFormat(addDays(this.clock(), -days)))
  }

  /** The two comparison windows of queries.py's get_confidence_trend(): [thisWeek, priorWeek]. */
  async getConfidenceTrendWindows(days = 7): Promise<[SessionEntity[], SessionEntity[]]> {
    const nowIso = localIsoFormat(this.clock())
    const weekAgoIso = localIsoFormat(addDays(this.clock(), -days))
    const priorAgoIso = localIsoFormat(addDays(this.clock(), -days * 2))
    const thisWeek = await this.appDao.getSessionsInWindowWithWordCount(weekAgoIso, nowIso)
    const priorWeek = await this.appDao.getSessionsInWindowWithWordCount(priorAgoIso, weekAgoIso)
    return [thisWeek, priorWeek]
  }

  getSurvivalRawResponses(limit = 200) { return this.appDao.getSurvivalRawResponses(limit) }

  // --- Debrief commitments ---
  private readonly commitmentKeptToGraduate = 2
  private readonly commitmentMaxOpen = 10

  getOpenCommitments(limit = 3) { return this.appDao.getOpenCommitments(limit) }

  async getCommitmentStats(): Promise<Map<string, number>> {
    const stats = new Map<string, number>([['open', 0], ['kept', 0], ['dropped', 0]])
    for (const it of await this.appDao.getCommitmentStatusCounts()) stats.set(it.status, it.cnt)
    return stats
  }

  /**
   * Mirrors queries.py's add_debrief_commitment(): fuzzy-deduplicated against open commitments (a
   * restated one refreshes its timestamp), and the open set is capped by dropping the oldest.
   */
  async addDebriefCommitment(sessionId: number | null, text: string, focusArea = ''): Promise<number | null> {
    const trimmed = ktTrim(text)
    if (trimmed.length === 0) return null
    const now = this.nowIso()
    const openRows = await this.appDao.getAllOpenCommitments()
    for (const row of openRows) {
      if (ErrorIdentity.similarity(trimmed, row.text) >= ErrorIdentity.MATCH_THRESHOLD) {
        await this.appDao.updateCommitment({ ...row, createdAt: now, sessionId: sessionId ?? row.sessionId })
        return row.id
      }
    }
    const newId = await this.appDao.insertCommitment(debriefCommitmentEntity({
      sessionId: sessionId ?? 0,
      createdAt: now,
      text: trimmed,
      focusArea: ktTrim(focusArea),
      status: 'open',
    }))
    const overflow = openRows.length + 1 - this.commitmentMaxOpen
    if (overflow > 0) await this.appDao.dropOldestOpenCommitments(overflow)
    return newId
  }

  /**
   * Mirrors queries.py's record_commitment_check(): kept twice graduates the habit, a miss resets
   * the streak, not_applicable only counts the check.
   */
  async recordCommitmentCheck(commitmentId: number, result: string, sessionId: number | null = null): Promise<void> {
    const normalized = ktTrim(result).toLowerCase()
    if (!['kept', 'missed', 'not_applicable'].includes(normalized)) return
    const row = await this.appDao.getCommitmentById(commitmentId)
    if (row == null) return
    if (row.status !== 'open') return
    let keptCount = row.keptCount
    if (normalized === 'kept') keptCount += 1
    else if (normalized === 'missed') keptCount = 0
    const status = keptCount >= this.commitmentKeptToGraduate ? 'kept' : 'open'
    await this.appDao.updateCommitment({
      ...row,
      keptCount,
      checkedCount: row.checkedCount + 1,
      status,
      lastResult: normalized,
      lastCheckedAt: this.nowIso(),
      lastCheckedSessionId: sessionId,
    })
  }

  private nowIso(): string { return localIsoFormat(this.clock()) }

  private jsonObjectToMap(obj: JSONObject): Map<string, JsonValue> {
    const map = new Map<string, JsonValue>()
    for (const key of obj.keys()) map.set(key, obj.opt(key))
    return map
  }

  // --- Settings / SharedPreferences ---
  getSetting(key: string, defaultValue: string): string {
    return this.prefs.getString(key, defaultValue) ?? defaultValue
  }

  hasSetting(key: string): boolean { return this.prefs.contains(key) }

  setSetting(key: string, value: string): void {
    this.prefs.edit().putString(key, value).apply()
  }

  /** Resolves when every settings write issued so far is persisted (SharedPreferences has no such call). */
  flushSettings(): Promise<void> { return this.prefs.flush() }

  /** Change notifications for settings (OnSharedPreferenceChangeListener). */
  onSettingChanged(listener: (key: string | null) => void): () => void { return this.prefs.addListener(listener) }

  // --- PWA-ONLY origin move (src/pwa/originMove, DRIFT_LOG 2026-12-05) ---

  /** Credential settings (API keys) currently held. Only the origin-move handoff reads these. */
  secretSettingsForOriginMove(): [string, string][] {
    const out: [string, string][] = []
    for (const [key, value] of this.prefs.getAll()) {
      if (isSecretSettingKey(key) && value.type === 'string' && ktTrim(value.value).length > 0) out.push([key, value.value])
    }
    return out
  }

  /** Store credential settings handed over by the old origin (vault-encrypted like any key write). */
  async importSecretSettingsFromOriginMove(entries: readonly (readonly [string, string])[]): Promise<void> {
    const editor = this.prefs.edit()
    for (const [key, value] of entries) if (isSecretSettingKey(key)) editor.putString(key, value)
    editor.apply()
    await this.prefs.flush()
  }

  /** Saved sessions on this origin, so a move never silently replaces existing history. */
  async savedSessionCountForOriginMove(): Promise<number> {
    return this.appDao.withTransaction(async (dao) => (await dao.getAllSessionsForBackup()).length, ROOM_TABLES, 'readonly')
  }

  /**
   * Snapshot every portable piece of learner state. The name-based secret filter runs here and on
   * restore so a future credential cannot silently enter a backup.
   */
  async createUserBackupPayload(exportedAt: string, appVersion: string, includesLearnerAudio: boolean): Promise<UserBackupPayload> {
    const portablePreferenceEntries: [string, string, string | null][] = []
    for (const [key, value] of this.prefs.getAll()) {
      if (!isPortableSettingKey(key)) continue
      portablePreferenceEntries.push([key, ...Repository.typedPreference(value)])
    }
    const portablePreferences = new Map(portablePreferenceEntries.map(([k, v]) => [k, v] as [string, string]))
    const portablePreferenceTypes = new Map(portablePreferenceEntries
      .filter(([, , t]) => t != null)
      .map(([k, , t]) => [k, t as string] as [string, string]))
    return this.appDao.withTransaction(async (dao) => {
      const portableSettings = (await dao.getAllSettingsForBackup()).filter((it) => isPortableSettingKey(it.key))
      return {
        formatVersion: UserBackupPayload.CURRENT_FORMAT_VERSION,
        exportedAt,
        appVersion,
        includesLearnerAudio,
        preferences: portablePreferences,
        preferenceTypes: portablePreferenceTypes,
        sessions: (await dao.getAllSessionsForBackup()).map((it) => ({ ...it, docxPath: null, costReportPath: null })),
        apiUsageEvents: await dao.getApiUsageEventsForBackup(),
        errorItems: await dao.getAllErrorItemsList(),
        listeningAttempts: await dao.getAllListeningAttemptsForBackup(),
        commitments: await dao.getAllCommitmentsForBackup(),
        settings: portableSettings,
      }
    }, ROOM_TABLES, 'readonly')
  }

  /** SharedPreferences value -> (text, PREF_TYPE_* or null for String). */
  private static typedPreference(v: PrefValue): [string, string | null] {
    switch (v.type) {
      case 'string': return [v.value, null]
      case 'boolean': return [String(v.value), UserBackupPayload.PREF_TYPE_BOOLEAN]
      case 'int': return [String(v.value), UserBackupPayload.PREF_TYPE_INT]
      case 'long': return [v.value.toString(), UserBackupPayload.PREF_TYPE_LONG]
      case 'float': return [ktFloat(v.value), UserBackupPayload.PREF_TYPE_FLOAT]
    }
  }

  /** Replace portable user state while deliberately preserving every credential on this device. */
  restoreUserBackupPayload(payload: UserBackupPayload): Promise<void> {
    return this.restoreUserBackupPayloadInternal(payload, null)
  }

  /**
   * UserBackupManager.replaceAudioAndData + restoreUserBackupPayload in one IndexedDB transaction:
   * the learner_audio store is replaced by [audio] (empty when the backup has none, exactly like
   * the fresh `learner_audio` directory Android leaves) together with the tables, so a failure
   * leaves the previous audio and history in place.
   */
  restoreUserBackupPayloadReplacingAudio(payload: UserBackupPayload, audio: readonly { path: string; bytes: Uint8Array }[]): Promise<void> {
    return this.restoreUserBackupPayloadInternal(payload, audio.map((a) => LearnerAudioBlobStore.record(a.path, a.bytes)))
  }

  private async restoreUserBackupPayloadInternal(payload: UserBackupPayload, audio: readonly LearnerAudioRecord[] | null): Promise<void> {
    if (!(payload.formatVersion >= 1 && payload.formatVersion <= UserBackupPayload.CURRENT_FORMAT_VERSION)) {
      const e = new Error(`Unsupported backup format ${payload.formatVersion}`)
      e.name = 'IllegalArgumentException'
      throw e
    }
    const safePreferences = [...payload.preferences.entries()].filter(([k]) => isPortableSettingKey(k))
    const safeSettings = payload.settings.filter((it) => isPortableSettingKey(it.key))
    const stores = audio == null ? ROOM_TABLES : [...ROOM_TABLES, WebStores.LEARNER_AUDIO]
    await this.appDao.withTransaction(async (dao) => {
      await dao.deleteAllApiUsageEvents()
      await dao.deleteAllListeningAttempts()
      await dao.deleteAllCommitments()
      await dao.deleteAllErrorItems()
      await dao.deleteAllSettings()
      await dao.deleteAllSessions()

      if (payload.sessions.length > 0) await dao.insertSessions(payload.sessions)
      if (payload.apiUsageEvents.length > 0) await dao.insertApiUsageEvents(payload.apiUsageEvents)
      if (payload.errorItems.length > 0) await dao.insertErrorItems(payload.errorItems)
      if (payload.listeningAttempts.length > 0) await dao.insertListeningAttempts(payload.listeningAttempts)
      if (payload.commitments.length > 0) await dao.insertCommitments(payload.commitments)
      if (safeSettings.length > 0) await dao.insertSettings(safeSettings)
      if (audio != null) LearnerAudioBlobStore.replaceAllIn(dao.transaction!, audio)
    }, stores)

    const editor = this.prefs.edit()
    for (const key of this.prefs.getAll().keys()) if (isPortableSettingKey(key)) editor.remove(key)
    for (const [key, value] of safePreferences) {
      // A format-1 backup has no type map, so everything stays a String; anything that fails to
      // parse also falls back to String rather than aborting the restore.
      let parsed = false
      switch (payload.preferenceTypes.get(key)) {
        case UserBackupPayload.PREF_TYPE_BOOLEAN: {
          const b = toBooleanStrictOrNull(value)
          if (b != null) { editor.putBoolean(key, b); parsed = true }
          break
        }
        case UserBackupPayload.PREF_TYPE_INT: {
          const i = toIntOrNull(value)
          if (i != null) { editor.putInt(key, i); parsed = true }
          break
        }
        case UserBackupPayload.PREF_TYPE_LONG: {
          const l = toLongOrNullBig(value)
          if (l != null) { editor.putLong(key, l); parsed = true }
          break
        }
        case UserBackupPayload.PREF_TYPE_FLOAT: {
          const fl = toFloatOrNull(value)
          if (fl != null) { editor.putFloat(key, fl); parsed = true }
          break
        }
        default:
          break
      }
      if (!parsed) editor.putString(key, value)
    }
    // A half-finished onboarding/API setup flow is a device-local transient, never restored.
    editor.putString('api_setup_in_progress', 'false')
    // The tables are already committed; a preference write failure must not undo them.
    try {
      await editor.commit()
    } catch (e) {
      console.error(e)
    }
  }

  // API keys are pasted by hand and routinely carry trailing whitespace; normalize on read and write.
  getGeminiApiKey(): string {
    return ktTrim(this.prefs.getString('gemini_api_key', '') ?? '')
  }

  saveGeminiApiKey(key: string): void {
    this.prefs.edit().putString('gemini_api_key', ktTrim(key)).apply()
  }

  /** Persist the first-run transition as one preference transaction. */
  completeDemoOnboarding(nativeLanguage: string): void {
    this.prefs.edit()
      .putString('native_language', nativeLanguage)
      .putString('voice_backend', 'demo')
      .putString('onboarding_step', '0')
      .putString('onboarding_completed', 'true')
      .putString('api_setup_in_progress', 'false')
      .apply()
  }

  /** Persist the verified credential and both pipelines atomically for first-run activation. */
  completeGeminiOnboarding(apiKey: string, nativeLanguage: string): void {
    this.prefs.edit()
      .putString('gemini_api_key', ktTrim(apiKey))
      .putString('native_language', nativeLanguage)
      .putString('analysis_backend', 'gemini')
      .putString('voice_backend', 'gemini')
      .putString('onboarding_step', '0')
      .putString('onboarding_completed', 'true')
      .putString('api_setup_in_progress', 'false')
      .apply()
  }

  getGeminiModel(): string {
    const saved = this.prefs.getString('gemini_model', DEFAULT_GEMINI_ANALYSIS_MODEL) ?? ''
    const normalized = normalizeGeminiAnalysisModel(saved)
    if (normalized !== saved) {
      // Repair installs that persisted the retired 2.5 model before the default changed.
      this.prefs.edit().putString('gemini_model', normalized).apply()
    }
    return normalized
  }

  saveGeminiModel(model: string): void {
    this.prefs.edit().putString('gemini_model', normalizeGeminiAnalysisModel(model)).apply()
  }

  // --- Asset Helpers ---
  async listAssetFiles(path: string): Promise<string[]> {
    try {
      return this.assets ? await this.assets.list(path) : []
    } catch {
      return []
    }
  }

  /** Reads a bundled asset in one shot as UTF-8 (a BOM is kept, like decodeToString()). */
  async loadAssetFile(path: string): Promise<string> {
    try {
      if (!this.assets) return ''
      return new TextDecoder('utf-8', { ignoreBOM: true }).decode(await this.assets.load(path))
    } catch {
      return ''
    }
  }
}
