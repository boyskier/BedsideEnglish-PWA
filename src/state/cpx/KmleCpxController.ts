// The Korean CPX track of ui/MainViewModel.kt (L4525-L5171 at fbb2da4e; docs/ux/KOREAN_CPX.md §6,
// VM_OPERATIONS_B.md): station/case preparation with patient rotation, practice prefs, the mock-exam
// circuit, peer role-play grading, stored-card reopen / override / delete, and the Korean completion
// branch of finishSession (`completeKmleCpxSession`).
//
// State the shell router reads (`lastKmleResult`, `kmleMock`, `kmlePeerLaunch`, peer stage/error)
// lives on MainViewModel; this class owns the rest and is reached through the ViewModel's CPX
// section. Provider calls, the clock and randomness are injected (AGENTS.md "Fidelity").
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { ktIsBlank, ktTrim, toDoubleOrNull } from '@/lib/kt'
import { MutableStateFlow } from '@/state/flow'
import { localIsoFormat } from '@/data/Repository'
import type { Repository } from '@/data/Repository'
import { sessionEntity, type SessionEntity } from '@/domain/db/Entities'
import { SessionEndReason } from '@/domain/db/SessionRecovery'
import { AnalysisEngine } from '@/domain/analysis/AnalysisEngine'
import { CostTracker } from '@/domain/analysis/CostTracker'
import {
  KmleCpx, type KmleCpxCommon, type KmleCpxIndexEntry, type KmleCpxPresentation, type KmleCpxSituationCard,
} from '@/domain/analysis/KmleCpx'
import { KmleCpxScorecard, type KmleCpxScorecardScorecard } from '@/domain/analysis/KmleCpxScorecard'
import { KmleOsce, type KmleOsceSkill } from '@/domain/analysis/KmleOsce'
import { KmlePeer } from '@/domain/analysis/KmlePeer'
import { SpScript } from '@/domain/analysis/SpScript'
import { Telemetry } from '@/domain/analysis/Telemetry'
import { GeminiService, inlineAudioPart } from '@/domain/api/GeminiService'
import { IllegalStateException, JvmException, isCancellation } from '@/domain/api/JvmExceptions'
import type { LlmUsage } from '@/domain/api/LlmUsage'
import { activeSessionState, type ActiveSessionState, type KmleCpxResult } from '@/domain/ui/MainViewModelModels'
import type { TranscriptPair } from '@/domain/analysis/SessionMapper'
import type { VoiceApiUsage } from '@/domain/voice/VoiceApiUsage'
import type { KmleCpxLaunch, KmleMockExam, MainViewModel } from '@/state/MainViewModel'

/** MainViewModel.KmlePrefs (MainViewModel.kt:4802). */
export interface KmlePrefs {
  scope: string
  showComplaint: boolean
  strictTimer: boolean
  showFindings: boolean
  /** Beginner aid: the station's checklist, with model lines, in the in-station sheet. */
  showChecklistHint: boolean
}

/** `KmlePrefs()` with the Kotlin defaults. */
export function kmlePrefs(init: Partial<KmlePrefs> = {}): KmlePrefs {
  return { scope: KmleCpx.SCOPE_FULL, showComplaint: false, strictTimer: false, showFindings: true, showChecklistHint: false, ...init }
}

/** MainViewModel.KmleCaseRow (MainViewModel.kt:4853). Deliberately carries no diagnosis. */
export interface KmleCaseRow {
  caseId: string
  system: string
  age: number | null
  gender: string
  difficulty: string
  doorComplaint: string
  presentationId: string
  presentationTitle: string
}

/** `KmleMockExam(id, launches, sessionIds)` with its derived `finished`. */
export function kmleMockExam(id: string, launches: KmleCpxLaunch[], sessionIds: number[] = []): KmleMockExam {
  return { id, launches, sessionIds, finished: sessionIds.length >= launches.length }
}

/** `KmleMockExam.index`: stations completed so far. */
export function mockIndex(mock: KmleMockExam): number {
  return mock.sessionIds.length
}

/** `KmleMockExam.current`: the next station, or null once the circuit is finished. */
export function mockCurrent(mock: KmleMockExam): KmleCpxLaunch | null {
  return mock.launches[mock.sessionIds.length] ?? null
}

/** `KmleCpxLaunch.scope` (Kotlin default SCOPE_FULL). */
export function launchScope(launch: KmleCpxLaunch): string {
  return launch.scope ?? KmleCpx.SCOPE_FULL
}

/** `KmleCpxLaunch.situationCard`: the problem sheet for this launch, as the session will store it. */
export function launchSituationCard(launch: KmleCpxLaunch): KmleCpxSituationCard | null {
  return KmleCpx.sessionCase(launch.caseJson)?.situationCard ?? null
}

/**
 * A finished peer recording (Android: the cache `File`; PWA: the MediaRecorder blob kept in memory
 * until the session row exists, KOREAN_CPX.md §8). `mimeType` is the recorder's real type.
 */
export interface PeerRecording {
  readonly mimeType: string
  readBytes(): Promise<Uint8Array>
  /** `audio.delete()` — called only after the session row was inserted. */
  delete(): void
}

export interface PeerTranscriptionRequest {
  apiKey: string
  model: string
  bytes: Uint8Array
  mimeType: string
  prompt: string
  responseSchema: JSONObject
}

export type CpxRepository = Pick<Repository,
  | 'getSetting' | 'setSetting' | 'getGeminiApiKey' | 'listAssetFiles' | 'loadAssetFile' | 'getSessionById'
  | 'updateSession' | 'insertSession' | 'softDeleteSession'>

export interface CpxDeps {
  repository: CpxRepository
  /** `System.currentTimeMillis()` (mock exam id). */
  now?: () => number
  /** `Date()` (peer session createdAt). */
  clock?: () => Date
  /** Math.random for the case draw and the mock-exam shuffle. */
  random?: () => number
  /** AnalysisEngine.evaluatePromptsWithUsage (the Korean grader call). */
  evaluatePrompts?: (backend: string, apiKey: string, model: string, systemPrompt: string, userPrompt: string) => Promise<[string, LlmUsage]>
  /** GeminiService.generateContentWithAudioParts(…, longForm = true) for a peer recording. */
  transcribePeerAudio?: (request: PeerTranscriptionRequest) => Promise<string>
}

/** What `finishSession` hands to the Korean completion branch (MainViewModel.kt:5042-5054). */
export interface KmleCompletionContext {
  state: ActiveSessionState
  transcriptJson: string
  durationSeconds: number
  analysisBackend: string
  analysisApiKey: string
  analysisModel: string
  voiceUsage: VoiceApiUsage | null
  finishingVoiceBackend: string
  finishingDraftId: number | null
  /** `sessionVoiceCost(voiceUsage, state, durationSeconds, finishingVoiceBackend)`. */
  voiceCost: number
  /** `voiceUsage?.model ?: getVoiceModelForBackend(finishingVoiceBackend)`. */
  voiceModel: string
  /** Throws when the finish was cancelled (a skip must win over the `completed` write). */
  ensureActive(): void
  /** `SessionCompletionOwnership.stillOwnsUi(finishingGeneration, voiceSessionGeneration.get())`. */
  stillOwnsUi(): boolean
  /** `detachedAnalysisGenerations.contains(finishingGeneration)`. */
  isDetachedAnalysis(): boolean
  /** `if (stillOwnsUi && activeSessionId == finishingDraftId) activeSessionId = null`. */
  releaseDraft(): void
  /** `detachedAnalysisGenerations.remove(...)` + drop the row from `backgroundAnalysisSessionIds`. */
  finishDetached(): void
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** Kotlin `ifBlank`. */
const ifBlank = (s: string, f: () => string): string => (ktIsBlank(s) ? f() : s)

function parseTranscriptTurns(rawTranscript: string): TranscriptPair[] {
  try {
    const turns = new JSONArray(rawTranscript)
    const out: TranscriptPair[] = []
    for (let i = 0; i < turns.length(); i++) {
      const turn = turns.optJSONObject(i)
      if (turn == null) continue
      out.push([turn.optString('role'), turn.optString('text')])
    }
    return out
  } catch {
    return []
  }
}

export class KmleCpxController {
  private readonly repo: CpxRepository
  private readonly now: () => number
  private readonly clock: () => Date
  private readonly random: () => number

  private presentationCache: KmleCpxPresentation[] | null = null
  private caseAssetPathCache: Map<string, string> | null = null
  private commonCache: KmleCpxCommon | null = null
  private caseIndexCache: Map<string, KmleCpxIndexEntry> | null = null
  private prefsLoaded = false

  readonly _kmlePrefs = new MutableStateFlow<KmlePrefs>(kmlePrefs())
  readonly _kmleMockPreparing = new MutableStateFlow(false)

  /** Every `viewModelScope.launch` of this section, so tests and screens can await quiescence. */
  private readonly pending = new Set<Promise<unknown>>()

  constructor(private readonly vm: MainViewModel, private readonly deps: CpxDeps) {
    this.repo = deps.repository
    this.now = deps.now ?? (() => Date.now())
    this.clock = deps.clock ?? (() => new Date())
    this.random = deps.random ?? Math.random
  }

  private launch(work: () => Promise<void>): Promise<void> {
    const p = work()
    this.pending.add(p)
    void p.finally(() => this.pending.delete(p)).catch(() => {})
    return p
  }

  /** Resolves once every launched CPX op (and those it launched) has settled. */
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending])
  }

  /** Kotlin `Collection.random()`. */
  private pick<T>(items: readonly T[]): T {
    return items[Math.min(items.length - 1, Math.floor(this.random() * items.length))]
  }

  /** Kotlin `Iterable.shuffled()` (java.util.Collections.shuffle). */
  private shuffled<T>(items: readonly T[]): T[] {
    const out = [...items]
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.min(i, Math.floor(this.random() * (i + 1)))
      const t = out[i]
      out[i] = out[j]
      out[j] = t
    }
    return out
  }

  // ── Practice prefs (MainViewModel.kt:4802-4850) ────────────────────────────────────────────

  private readKmlePrefs(): KmlePrefs {
    const prefs = kmlePrefs({
      scope: KmleCpx.normalizeScope(this.repo.getSetting('kmle_cpx_scope', KmleCpx.SCOPE_FULL)),
      showComplaint: this.repo.getSetting('kmle_cpx_show_complaint', 'false') === 'true',
      strictTimer: this.repo.getSetting('kmle_cpx_strict_timer', 'false') === 'true',
      showFindings: this.repo.getSetting('kmle_cpx_show_findings', 'true') === 'true',
      showChecklistHint: this.repo.getSetting('kmle_cpx_show_hint', 'false') === 'true',
    })
    this._kmlePrefs.value = prefs
    this.prefsLoaded = true
    return prefs
  }

  private currentKmlePrefs(): KmlePrefs {
    return this.prefsLoaded ? this._kmlePrefs.value : this.readKmlePrefs()
  }

  // @android MainViewModel.updateKmlePrefs
  /** StateFlow first, then all five `kmle_cpx_*` keys (written together on every change). */
  updateKmlePrefs(prefs: KmlePrefs): void {
    this._kmlePrefs.value = { ...prefs, scope: KmleCpx.normalizeScope(prefs.scope) }
    this.prefsLoaded = true
    this.repo.setSetting('kmle_cpx_scope', this._kmlePrefs.value.scope)
    this.repo.setSetting('kmle_cpx_show_complaint', String(prefs.showComplaint))
    this.repo.setSetting('kmle_cpx_strict_timer', String(prefs.strictTimer))
    this.repo.setSetting('kmle_cpx_show_findings', String(prefs.showFindings))
    this.repo.setSetting('kmle_cpx_show_hint', String(prefs.showChecklistHint))
  }

  // @android MainViewModel.rescopeKmleLaunch
  /** The same launch with another practice scope (and that scope remembered for next time). */
  rescopeKmleLaunch(launch: KmleCpxLaunch, scope: string): KmleCpxLaunch {
    this.updateKmlePrefs({ ...this._kmlePrefs.value, scope })
    return { ...launch, caseJson: KmleCpx.withScope(launch.caseJson, scope), scope: KmleCpx.normalizeScope(scope) }
  }

  // ── Content loaders (MainViewModel.kt:4733-4782) ───────────────────────────────────────────

  // @android MainViewModel.loadKmlePresentations
  /** Every CPX presentation shipped in `kmle_cpx/presentations/`, by category then title. */
  async loadKmlePresentations(): Promise<KmleCpxPresentation[]> {
    if (!this.prefsLoaded) this.readKmlePrefs()
    if (this.presentationCache != null) return this.presentationCache
    const names = (await this.repo.listAssetFiles(KmleCpx.PRESENTATION_DIR)).filter((it) => it.endsWith('.json'))
    const texts = await Promise.all(names.map((name) => this.repo.loadAssetFile(`${KmleCpx.PRESENTATION_DIR}/${name}`)))
    const loaded = texts.map((text) => KmleCpx.parsePresentation(text)).filter((it): it is KmleCpxPresentation => it != null)
    loaded.sort((a, b) => compare(a.category, b.category) || compare(a.title, b.title))
    this.presentationCache = loaded
    return loaded
  }

  // @android MainViewModel.loadKmleCommon
  /** The shared rubric (`kmle_cpx/common.json`), for the study sheets. */
  async loadKmleCommon(): Promise<KmleCpxCommon> {
    if (this.commonCache == null) this.commonCache = KmleCpx.parseCommon(await this.repo.loadAssetFile(KmleCpx.COMMON_ASSET))
    return this.commonCache
  }

  // @android MainViewModel.loadKmleOsceSkills
  /** The nine 기본진료술기 checklists (`kmle_cpx/osce/`), by group then title. */
  async loadKmleOsceSkills(): Promise<KmleOsceSkill[]> {
    const names = (await this.repo.listAssetFiles(KmleOsce.DIR)).filter((it) => it.endsWith('.json'))
    const texts = await Promise.all(names.map((name) => this.repo.loadAssetFile(`${KmleOsce.DIR}/${name}`)))
    const skills = texts.map((text) => KmleOsce.parse(text)).filter((it): it is KmleOsceSkill => it != null)
    return skills.sort((a, b) => compare(a.group, b.group) || compare(a.title, b.title))
  }

  /** Case id → bundled asset path, from the build-generated catalog. */
  private async caseAssetPaths(): Promise<Map<string, string>> {
    if (this.caseAssetPathCache != null) return this.caseAssetPathCache
    const map = new Map<string, string>()
    try {
      const array = new JSONArray(await this.repo.loadAssetFile('case_catalog.json'))
      for (let i = 0; i < array.length(); i++) {
        const row = array.optJSONObject(i)
        if (row == null) continue
        const id = row.optString('id')
        const path = row.optString('asset_path')
        if (!ktIsBlank(id) && !ktIsBlank(path)) map.set(id, path)
      }
    } catch {
      map.clear()
    }
    this.caseAssetPathCache = map
    return map
  }

  private async kmleCaseIndex(): Promise<Map<string, KmleCpxIndexEntry>> {
    if (this.caseIndexCache == null) {
      this.caseIndexCache = KmleCpx.parseCaseIndex(await this.repo.loadAssetFile(KmleCpx.CASE_INDEX_ASSET))
    }
    return this.caseIndexCache
  }

  // @android MainViewModel.kmlePoolSizes
  /** Every case a presentation can play: the ones its file lists plus every case the index files under it. */
  async kmlePoolSizes(): Promise<Map<string, number>> {
    const index = await this.kmleCaseIndex()
    const paths = await this.caseAssetPaths()
    const out = new Map<string, number>()
    for (const p of await this.loadKmlePresentations()) {
      out.set(p.id, KmleCpx.casePool(p, index).filter((it) => paths.has(it)).length)
    }
    return out
  }

  // ── Station / case preparation (MainViewModel.kt:4884-4975) ────────────────────────────────

  // @android MainViewModel.prepareKmleCpxSession
  /**
   * Pick a case for `presentationId` and compose its Korean CPX session case. Cases the learner has
   * not met yet for this presentation come first; when all were played the set resets to the new
   * pick. The played set is written at prepare time (ODDITY CPX-7). Null when the presentation or
   * all its cases are missing.
   */
  async prepareKmleCpxSession(presentationId: string): Promise<KmleCpxLaunch | null> {
    const presentationText = await this.repo.loadAssetFile(`${KmleCpx.PRESENTATION_DIR}/${presentationId}.json`)
    const presentation = KmleCpx.parsePresentation(presentationText)
    if (presentation == null) return null
    const index = await this.kmleCaseIndex()
    const paths = await this.caseAssetPaths()
    const candidates = KmleCpx.casePool(presentation, index).filter((it) => paths.has(it))
    if (candidates.length === 0) return null
    const playedKey = `kmle_cpx_played_${presentationId}`
    const played = new Set(this.repo.getSetting(playedKey, '').split(',').filter((it) => !ktIsBlank(it)))
    const fresh = candidates.filter((it) => !played.has(it))
    const caseId = this.pick(fresh.length === 0 ? candidates : fresh)
    const nextPlayed = fresh.length === 0 ? new Set([caseId]) : new Set([...played, caseId])
    this.repo.setSetting(playedKey, [...nextPlayed].join(','))
    // A case a station lists itself may be filed elsewhere in the index (its lead complaint fits
    // another station better); its index door line then describes that other complaint.
    const indexed = index.get(caseId)
    const entry = indexed != null && indexed.presentationId === presentation.id ? indexed : null
    return this.composeKmleLaunch(presentationText, presentation, caseId, entry?.doorComplaint ?? '', entry?.speaker ?? '')
  }

  // @android MainViewModel.prepareKmleCpxCase
  /** Compose a CPX session for one specific case, at the station the case index files it under. */
  async prepareKmleCpxCase(caseId: string): Promise<KmleCpxLaunch | null> {
    const entry = (await this.kmleCaseIndex()).get(caseId)
    const presentationId = entry?.presentationId ?? KmleCpx.GENERAL_PRESENTATION
    const presentationText = await this.repo.loadAssetFile(`${KmleCpx.PRESENTATION_DIR}/${presentationId}.json`)
    const presentation = KmleCpx.parsePresentation(presentationText)
    if (presentation == null) return null
    return this.composeKmleLaunch(presentationText, presentation, caseId, entry?.doorComplaint ?? '', entry?.speaker ?? '')
  }

  private async composeKmleLaunch(
    presentationText: string, presentation: KmleCpxPresentation, caseId: string, doorComplaint: string, speaker: string,
  ): Promise<KmleCpxLaunch | null> {
    const path = (await this.caseAssetPaths()).get(caseId)
    if (path == null) return null
    const base = await this.repo.loadAssetFile(path)
    if (ktIsBlank(base)) return null
    let caseObj: JSONObject
    try {
      caseObj = new JSONObject(base)
    } catch {
      return null
    }
    const age = KmleCpx.ageOf(caseObj)
    const gender = KmleCpx.genderOf(caseObj)
    const scope = this.currentKmlePrefs().scope
    return {
      caseId,
      title: KmleCpx.sessionTitle(presentation, age, gender, doorComplaint),
      caseJson: KmleCpx.composeCaseJson(
        base, presentationText, await this.repo.loadAssetFile(KmleCpx.COMMON_ASSET), doorComplaint, speaker,
        scope, null, await this.repo.loadAssetFile(SpScript.MANEUVER_ASSET),
      ),
      doorNote: KmleCpx.doorNote(presentation, age, gender, doorComplaint, KmleCpx.isChild(age) || speaker === KmleCpx.SPEAKER_GUARDIAN),
      scope,
    }
  }

  // @android MainViewModel.loadKmleCaseRows
  /**
   * Every case in the CPX index, for the "all cases" browser, in body-system then id order. Age,
   * sex and difficulty come from the build-generated catalog, so no case file is opened.
   */
  async loadKmleCaseRows(): Promise<KmleCaseRow[]> {
    const titles = new Map((await this.loadKmlePresentations()).map((it) => [it.id, it.title]))
    const catalog = new Map<string, JSONObject>()
    try {
      const array = new JSONArray(await this.repo.loadAssetFile('case_catalog.json'))
      for (let i = 0; i < array.length(); i++) {
        const row = array.optJSONObject(i)
        // associateBy: a later row with the same id replaces the earlier one.
        if (row != null) catalog.set(row.optString('id'), row)
      }
    } catch {
      catalog.clear()
    }
    const rows: KmleCaseRow[] = []
    for (const entry of (await this.kmleCaseIndex()).values()) {
      const row = catalog.get(entry.caseId)
      if (row == null) continue
      const age = toDoubleOrNull(ktTrim(row.optString('age')))
      const gender = ktTrim(row.optString('gender')).toLowerCase()
      rows.push({
        caseId: entry.caseId,
        system: row.optString('group'),
        age: age == null ? null : Math.trunc(age),
        gender: gender.startsWith('f') ? 'female' : gender.startsWith('m') ? 'male' : '',
        difficulty: row.optString('difficulty').toLowerCase(),
        doorComplaint: entry.doorComplaint,
        presentationId: entry.presentationId,
        presentationTitle: titles.get(entry.presentationId) ?? '기타 증상',
      })
    }
    return rows.sort((a, b) => compare(a.system, b.system) || compare(a.caseId, b.caseId))
  }

  // ── Mock exam (MainViewModel.kt:4535-4599) ─────────────────────────────────────────────────

  // @android MainViewModel.startKmleMockExam
  /**
   * A circuit of stations from different official presentations, each full scope and tagged with
   * the exam id. Single-flight; when nothing could be prepared `kmleMock` stays null and
   * `onNothingPrepared` runs (ODDITY CPX-3).
   */
  startKmleMockExam(stationCount: number, onNothingPrepared: () => void = () => {}): Promise<void> {
    if (this._kmleMockPreparing.value) return Promise.resolve()
    this._kmleMockPreparing.value = true
    return this.launch(async () => {
      try {
        const examId = 'mock_' + this.now()
        const byItem = new Map<string, KmleCpxPresentation[]>()
        for (const p of await this.loadKmlePresentations()) {
          if (ktIsBlank(p.kmleItem)) continue
          const group = byItem.get(p.kmleItem)
          if (group) group.push(p)
          else byItem.set(p.kmleItem, [p])
        }
        const launches: KmleCpxLaunch[] = []
        for (const item of this.shuffled([...byItem.keys()])) {
          if (launches.length >= stationCount) break
          const station = this.pick(byItem.get(item)!)
          const launch = await this.prepareKmleCpxSession(station.id)
          if (launch == null) continue
          const scoped = KmleCpx.withScope(launch.caseJson, KmleCpx.SCOPE_FULL)
          launches.push({
            ...launch,
            caseJson: KmleCpx.withMockExam(scoped, examId, launches.length),
            title: `모의고사 ${launches.length + 1}번 · ${launch.title}`,
            scope: KmleCpx.SCOPE_FULL,
          })
        }
        this.vm._kmleMock.value = launches.length === 0 ? null : kmleMockExam(examId, launches)
        if (launches.length === 0) onNothingPrepared()
      } finally {
        this._kmleMockPreparing.value = false
      }
    })
  }

  // @android MainViewModel.abandonKmleMockExam
  abandonKmleMockExam(): void {
    this.vm._kmleMock.value = null
  }

  /** Called when a mock-exam station's session is stored; true if it belonged to the running circuit. */
  private recordKmleMockStation(caseJson: string, sessionId: number): boolean {
    const mock = this.vm._kmleMock.value
    if (mock == null) return false
    if (mock.finished || KmleCpx.mockExamId(caseJson) !== mock.id) return false
    this.vm._kmleMock.value = kmleMockExam(mock.id, mock.launches, [...mock.sessionIds, sessionId])
    return true
  }

  // ── Peer mode (MainViewModel.kt:4601-4731) ─────────────────────────────────────────────────

  // @android MainViewModel.openKmlePeer
  openKmlePeer(launch: KmleCpxLaunch): void {
    this.vm._kmlePeerError.value = null
    this.vm._kmlePeerLaunch.value = { ...launch, caseJson: KmlePeer.markPeer(launch.caseJson), title: `[친구와] ${launch.title}` }
  }

  // @android MainViewModel.gradeKmlePeerRecording
  /**
   * Transcribe a recorded role-play with speaker labels (Gemini, audio in), then grade it with the
   * station's normal checklist grader and store it like any CPX session. The recording is deleted
   * only after the session row exists, so a failure can be retried from the same recording.
   */
  gradeKmlePeerRecording(audio: PeerRecording, durationSeconds: number): Promise<void> {
    const vm = this.vm
    const launch = vm._kmlePeerLaunch.value
    if (launch == null) return Promise.resolve()
    if (vm._kmlePeerStage.value != null) return Promise.resolve()
    // Set before the first suspension so a second request in the same tick is refused.
    vm._kmlePeerError.value = null
    vm._kmlePeerStage.value = 'transcribing'
    return this.launch(async () => {
      try {
        const session = KmleCpx.sessionCase(launch.caseJson)
        if (session == null) throw new IllegalStateException('이 스테이션의 채점표를 읽지 못했어요. 스테이션을 다시 골라 주세요.')
        const geminiKey = this.repo.getGeminiApiKey()
        if (ktIsBlank(geminiKey)) {
          throw new IllegalStateException('녹음을 받아 적으려면 Gemini API 키가 필요해요. 설정에서 무료 Gemini 키를 넣어 주세요.')
        }
        const bytes = await audio.readBytes()
        const transcribe = this.deps.transcribePeerAudio ?? ((r: PeerTranscriptionRequest) =>
          GeminiService.shared.generateContentWithAudioParts(r.apiKey, r.model, [inlineAudioPart(r.bytes, r.mimeType)], r.prompt, r.responseSchema, null, true))
        const rawTranscript = await transcribe({
          apiKey: geminiKey, model: vm.getModelForBackend('gemini'), bytes,
          // KOREAN_CPX.md §8: the recorder's real container type, not the Android `audio/aac` constant.
          mimeType: ifBlank(audio.mimeType, () => KmlePeer.AUDIO_MIME),
          prompt: KmlePeer.transcriptionPrompt(session), responseSchema: KmlePeer.transcriptionSchema(),
        })
        const turns = KmlePeer.parseTranscript(rawTranscript)
        if (!turns.some(([role]) => role === 'doctor')) {
          throw new IllegalStateException('녹음에서 학생의사의 말을 찾지 못했어요. 휴대폰을 두 사람 사이에 두고 다시 녹음해 주세요.')
        }

        vm._kmlePeerStage.value = 'grading'
        let backend = vm.analysisBackend.value
        let key = vm.getApiKeyForBackend(backend)
        if (ktIsBlank(key)) {
          backend = 'gemini'
          key = geminiKey
        }
        const model = vm.getModelForBackend(backend)
        const [system, user] = KmleCpx.buildGradingPrompts(session, turns)
        const [rawEval, usage] = await this.evaluatePrompts(backend, key, model, system, user)
        const root = KmleCpxScorecard.parseModelJson(rawEval)
        if (root == null) throw new IllegalStateException('채점 결과를 읽지 못했어요. 다시 채점해 주세요.')
        const card = KmleCpxScorecard.build(session, root)
        const modelUsed = ifBlank(usage.modelUsed, () => model)
        const analysisCost = CostTracker.computeAnalysisCost(backend, usage.inputTokens, usage.outputTokens, usage.cachedTokens, modelUsed)
        const transcriptArray = new JSONArray()
        for (const [role, text] of turns) transcriptArray.put(new JSONObject().put('role', role).put('text', text))
        const createdAt = localIsoFormat(this.clock())
        const entity = sessionEntity({
          createdAt,
          mode: KmleCpx.SESSION_MODE,
          analysisDomain: KmleCpx.ANALYSIS_DOMAIN,
          caseName: launch.title,
          caseId: launch.caseId,
          evalTemplate: KmleCpx.SESSION_MODE,
          voiceBackend: 'peer',
          voiceModel: null,
          analysisModel: modelUsed,
          rawCaseJson: launch.caseJson,
          rawTranscript: transcriptArray.toString(),
          learnerTurnCount: turns.filter(([role]) => role === 'doctor').length,
          durationSeconds,
          rawEvalJson: root.toString(),
          summaryFeedback: ifBlank(card.summary, () => (card.overall != null ? `CPX ${card.overall}점` : '채점됨')),
          claudeInputTokens: usage.inputTokens,
          claudeOutputTokens: usage.outputTokens,
          claudeCachedTokens: usage.cachedTokens,
          claudeCostUsd: analysisCost,
          totalCostUsd: analysisCost,
          costEstimated: false,
          endReason: SessionEndReason.COMPLETED,
        })
        const id = await this.repo.insertSession(entity)
        audio.delete()
        vm._kmlePeerLaunch.value = null
        vm._lastKmleResult.value = {
          sessionId: id, caseName: launch.title, createdAt, scorecard: card, transcript: turns, analyzed: true,
          examReview: KmleCpx.examReview(session, turns),
        }
        Telemetry.track('kmle_cpx_peer_completed', { presentation: session.presentation.id, turns: turns.length })
      } catch (e) {
        if (isCancellation(e)) throw e
        const message = e instanceof Error && e.message !== '' ? e.message : null
        vm._kmlePeerError.value = message ?? '채점하지 못했어요. 다시 시도해 주세요.'
      } finally {
        vm._kmlePeerStage.value = null
      }
    })
  }

  private evaluatePrompts(backend: string, apiKey: string, model: string, system: string, user: string): Promise<[string, LlmUsage]> {
    const evaluate = this.deps.evaluatePrompts ?? ((b, k, m, s, u) => AnalysisEngine.evaluatePromptsWithUsage(b, k, m, s, u))
    return evaluate(backend, apiKey, model, system, user)
  }

  // ── Stored cards (MainViewModel.kt:4977-5033) ──────────────────────────────────────────────

  // @android MainViewModel.openKmleResult
  /** Re-open a stored CPX session's card; the scorecard is rebuilt from the stored case and reply. */
  openKmleResult(session: SessionEntity): void {
    const card = KmleCpxScorecard.build(session.rawCaseJson, session.rawEvalJson)
    if (card == null) return
    const turns = parseTranscriptTurns(session.rawTranscript)
    const sessionCase = KmleCpx.sessionCase(session.rawCaseJson)
    this.vm._lastKmleResult.value = {
      sessionId: session.id,
      caseName: session.caseName,
      createdAt: session.createdAt,
      scorecard: card,
      transcript: turns,
      analyzed: !card.locked,
      examReview: sessionCase != null ? KmleCpx.examReview(sessionCase, turns) : [],
    }
  }

  // @android MainViewModel.overrideKmleItem
  /**
   * The learner disputes one checklist verdict. The correction is stored beside the grader's reply
   * and the card is rebuilt, so every score, here and in History, reflects it. A storage failure
   * shows the recoverable dialog and leaves the row and the on-screen card unchanged (ODDITY VMB-6).
   */
  overrideKmleItem(sessionId: number, key: string, status: string): Promise<void> {
    return this.launch(async () => {
      try {
        const session = await this.repo.getSessionById(sessionId)
        if (session == null) return
        let graderOnly: string | null = null
        if (session.rawEvalJson != null) {
          const parsed = KmleCpxScorecard.parseModelJson(session.rawEvalJson)
          if (parsed != null) {
            parsed.remove(KmleCpxScorecard.OVERRIDES_KEY)
            graderOnly = parsed.toString()
          }
        }
        const graderCard = KmleCpxScorecard.build(session.rawCaseJson, graderOnly)
        const graderStatus = graderCard?.sections.flatMap((it) => it.items).find((it) => it.key === key)?.status ?? null
        const updated = KmleCpxScorecard.withOverride(session.rawEvalJson, key, status, graderStatus)
        if (updated == null) return
        const card = KmleCpxScorecard.build(session.rawCaseJson, updated)
        await this.repo.updateSession({ ...session, rawEvalJson: updated })
        const current = this.vm._lastKmleResult.value
        if (current?.sessionId === sessionId && card != null) this.vm._lastKmleResult.value = { ...current, scorecard: card }
      } catch (e) {
        if (isCancellation(e)) throw e
        this.vm.handleUiException('saving your checklist correction', e)
      }
    })
  }

  // @android MainViewModel.deleteKmleSession
  /** Soft delete (trash); also closes the result card when it shows this row. */
  deleteKmleSession(sessionId: number): Promise<void> {
    return this.launch(async () => {
      await this.repo.softDeleteSession(sessionId)
      if (this.vm._lastKmleResult.value?.sessionId === sessionId) this.vm._lastKmleResult.value = null
    })
  }

  // ── Completion (MainViewModel.kt:5035-5171) ────────────────────────────────────────────────

  /**
   * Korean CPX completion: grade the transcript against the checklist embedded in the session's
   * case snapshot, store it, and show the Korean card. Everything English-specific in finishSession
   * (rubric context, pronunciation, fluency, corrections, SRS, commitments, milestones) is skipped.
   * Throws on a failed or unreadable grading call so the caller marks the row ANALYSIS_FAILED and it
   * can be re-graded from CPX history — except inside the running mock circuit, where the station is
   * stored with the locked placeholder and the circuit moves on.
   */
  async completeKmleCpxSession(ctx: KmleCompletionContext): Promise<void> {
    const { state, analysisApiKey, analysisBackend, analysisModel, voiceUsage, finishingVoiceBackend, finishingDraftId } = ctx
    const session = KmleCpx.sessionCase(state.caseJson)
    if (session == null) {
      throw new IllegalStateException('This CPX session is missing its checklist. Start the station again from the CPX screen.')
    }

    let analysisUsage: LlmUsage | null = null
    const mockId = KmleCpx.mockExamId(state.caseJson)
    const inMockCircuit = mockId.length !== 0 && mockId === this.vm._kmleMock.value?.id
    let rawEval: string
    let scorecard: KmleCpxScorecardScorecard
    if (ktIsBlank(analysisApiKey)) {
      rawEval = KmleCpxScorecard.lockedPlaceholder()
      scorecard = KmleCpxScorecard.build(session, null)
    } else {
      try {
        const [system, user] = KmleCpx.buildGradingPrompts(session, state.transcript)
        const [raw, usage] = await this.evaluatePrompts(analysisBackend, analysisApiKey, analysisModel, system, user)
        analysisUsage = usage
        const root = KmleCpxScorecard.parseModelJson(raw)
        if (root == null) {
          throw new JvmException("The grader's reply could not be read. Your transcript is saved; retry grading from the CPX history.")
        }
        rawEval = root.toString()
        scorecard = KmleCpxScorecard.build(session, root)
      } catch (e) {
        if (isCancellation(e)) throw e
        if (!inMockCircuit) throw e
        rawEval = KmleCpxScorecard.lockedPlaceholder()
        scorecard = KmleCpxScorecard.build(session, null)
      }
    }

    const analysisCost = analysisUsage != null
      ? CostTracker.computeAnalysisCost(
        analysisBackend, analysisUsage.inputTokens, analysisUsage.outputTokens, analysisUsage.cachedTokens,
        ifBlank(analysisUsage.modelUsed, () => analysisModel))
      : 0.0
    const voiceCost = ctx.voiceCost
    const completed = sessionEntity({
      id: finishingDraftId ?? 0,
      createdAt: state.createdAt,
      mode: KmleCpx.SESSION_MODE,
      analysisDomain: KmleCpx.ANALYSIS_DOMAIN,
      caseName: state.caseName,
      caseId: state.caseId,
      evalTemplate: KmleCpx.SESSION_MODE,
      voiceBackend: finishingVoiceBackend,
      voiceModel: ctx.voiceModel,
      analysisModel: analysisUsage?.modelUsed ?? analysisModel,
      rawCaseJson: ifBlank(state.caseJson, () => '{}'),
      rawTranscript: ctx.transcriptJson,
      learnerTurnCount: state.transcript.filter(([role, text]) => role === 'doctor' && !ktIsBlank(text)).length,
      durationSeconds: ctx.durationSeconds,
      rawEvalJson: rawEval,
      // FeedbackCompletionWorker treats a blank summary as "still analysing", so never store one.
      summaryFeedback: ifBlank(scorecard.summary, () =>
        (scorecard.overall != null ? `CPX ${scorecard.overall}점` : '채점되지 않음 (분석용 API 키 필요)')),
      claudeInputTokens: analysisUsage?.inputTokens ?? 0,
      claudeOutputTokens: analysisUsage?.outputTokens ?? 0,
      claudeCachedTokens: analysisUsage?.cachedTokens ?? 0,
      claudeCostUsd: analysisCost,
      voiceCostUsd: voiceCost,
      totalCostUsd: analysisCost + voiceCost,
      voiceInputTextTokens: voiceUsage?.inputTextTokens ?? 0,
      voiceInputAudioTokens: voiceUsage?.inputAudioTokens ?? 0,
      voiceOutputTextTokens: voiceUsage?.outputTextTokens ?? 0,
      voiceOutputAudioTokens: voiceUsage?.outputAudioTokens ?? 0,
      voiceCachedInputTextTokens: voiceUsage?.cachedInputTextTokens ?? 0,
      voiceCachedInputAudioTokens: voiceUsage?.cachedInputAudioTokens ?? 0,
      voiceThinkingTokens: voiceUsage?.thinkingTokens ?? 0,
      voiceUsageExact: voiceUsage != null,
      costEstimated: voiceUsage == null && (finishingVoiceBackend === 'gemini' || finishingVoiceBackend === 'openai'),
      endReason: SessionEndReason.COMPLETED,
    })
    ctx.ensureActive()
    let completedSessionId: number
    if (finishingDraftId != null) {
      await this.repo.updateSession(completed)
      completedSessionId = finishingDraftId
    } else {
      completedSessionId = await this.repo.insertSession(completed)
    }

    const stillOwnsUi = ctx.stillOwnsUi()
    const isDetachedAnalysis = ctx.isDetachedAnalysis()
    ctx.releaseDraft()
    // A mock-exam station moves on to the next room; its card waits for the circuit summary.
    const mockStation = this.recordKmleMockStation(state.caseJson, completedSessionId)
    if (stillOwnsUi && !isDetachedAnalysis && mockStation) {
      this.vm._activeSession.value = activeSessionState()
    } else if (stillOwnsUi && !isDetachedAnalysis) {
      const result: KmleCpxResult = {
        sessionId: completedSessionId,
        caseName: state.caseName,
        createdAt: state.createdAt,
        scorecard,
        transcript: state.transcript,
        analyzed: !ktIsBlank(analysisApiKey),
        examReview: KmleCpx.examReview(session, state.transcript),
      }
      this.vm._lastKmleResult.value = result
      this.vm._activeSession.value = activeSessionState()
    }
    if (isDetachedAnalysis) {
      ctx.finishDetached()
      this.vm._feedbackReadyEvent.value = { sessionId: completedSessionId, caseName: state.caseName }
    }
    Telemetry.track('kmle_cpx_completed', { presentation: session.presentation.id, graded: !ktIsBlank(analysisApiKey) })
  }
}
