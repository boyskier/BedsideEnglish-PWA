// Port of export/UserBackupModels.kt, plus the kotlinx.serialization codec the Kotlin side gets for
// free from @Serializable (`Json { encodeDefaults = true; ignoreUnknownKeys = true }`):
//  - decode: unknown keys ignored; missing properties take the Kotlin default; a missing property
//    without a default, a JSON null for a non-null property, or a wrong JSON type is a
//    SerializationException (strict mode: numbers must be JSON numbers, Int must be an integer in
//    Int range, strings/booleans must be JSON strings/booleans).
//  - encode: properties in declaration order, defaults included, nulls written as null, Doubles in
//    Kotlin form ("0.0", "1.0E-4"); non-finite Doubles are rejected like kotlinx does by default.
import type {
  ApiUsageEventEntity, DebriefCommitmentEntity, ErrorItemEntity, ListeningAttemptEntity, SessionEntity, SettingEntity,
} from '@/domain/db/Entities'
import { ktDouble } from '@/lib/kt'

/** Versioned, portable user state. Secrets, logs, caches, and device-only paths never enter it. */
export interface UserBackupPayload {
  formatVersion: number
  exportedAt: string
  appVersion: string
  includesLearnerAudio: boolean
  preferences: Map<string, string>
  /**
   * Original SharedPreferences value type per key: PREF_TYPE_BOOLEAN/INT/LONG/FLOAT. A key missing
   * here was — and is restored as — a String. Format-1 backups have no map.
   */
  preferenceTypes: Map<string, string>
  sessions: SessionEntity[]
  apiUsageEvents: ApiUsageEventEntity[]
  errorItems: ErrorItemEntity[]
  listeningAttempts: ListeningAttemptEntity[]
  commitments: DebriefCommitmentEntity[]
  settings: SettingEntity[]
}

/** Companion object of UserBackupPayload. */
export const UserBackupPayload = {
  CURRENT_FORMAT_VERSION: 2,
  /**
   * First format that ends the archive with UserBackupManager.TRAILER_ENTRY. Restores of this
   * version or newer require that entry, so a truncated stream is never mistaken for a backup.
   */
  TRAILER_FORMAT_VERSION: 2,
  PREF_TYPE_BOOLEAN: 'b',
  PREF_TYPE_INT: 'i',
  PREF_TYPE_LONG: 'l',
  PREF_TYPE_FLOAT: 'f',
} as const

/** Constructor with the Kotlin defaults (formatVersion, preferenceTypes). */
export function userBackupPayload(
  init: Omit<UserBackupPayload, 'formatVersion' | 'preferenceTypes'> & Partial<Pick<UserBackupPayload, 'formatVersion' | 'preferenceTypes'>>,
): UserBackupPayload {
  return {
    formatVersion: UserBackupPayload.CURRENT_FORMAT_VERSION,
    preferenceTypes: new Map(),
    ...init,
  }
}

export interface UserBackupSummary {
  sessionCount: number
  errorItemCount: number
  listeningAttemptCount: number
  commitmentCount: number
  audioFileCount: number
}

/** Coarse phase of a running backup, used only to label the progress UI. */
export const UserBackupStage = {
  PREPARING: 'PREPARING',
  WRITING_DATA: 'WRITING_DATA',
  WRITING_AUDIO: 'WRITING_AUDIO',
  READING_DATA: 'READING_DATA',
  READING_AUDIO: 'READING_AUDIO',
  APPLYING: 'APPLYING',
} as const
export type UserBackupStage = (typeof UserBackupStage)[keyof typeof UserBackupStage]

/**
 * Snapshot of a running export/restore. [fraction] is null whenever the total is not known ahead of
 * time (every restore, and the data entry of an export) — rendered as an indeterminate bar.
 */
export interface UserBackupProgress {
  readonly stage: UserBackupStage
  readonly completedFiles: number
  readonly totalFiles: number
  readonly completedBytes: number
  readonly totalBytes: number
  readonly fraction: number | null
}

export function userBackupProgress(
  stage: UserBackupStage,
  init: { completedFiles?: number; totalFiles?: number; completedBytes?: number; totalBytes?: number } = {},
): UserBackupProgress {
  const completedFiles = init.completedFiles ?? 0
  const totalFiles = init.totalFiles ?? 0
  const completedBytes = init.completedBytes ?? 0
  const totalBytes = init.totalBytes ?? 0
  // (completedBytes.toFloat() / totalBytes).coerceIn(0f, 1f): Float arithmetic.
  let fraction: number | null = null
  if (totalBytes > 0) {
    const f = Math.fround(Math.fround(completedBytes) / totalBytes)
    fraction = f < 0 ? 0 : f > 1 ? 1 : f
  }
  return { stage, completedFiles, totalFiles, completedBytes, totalBytes, fraction }
}

export interface UserBackupFailureEntry {
  readonly name: string
  readonly ordinal: number
  readonly messageKey: string
}

function failure(name: string, ordinal: number, messageKey: string): UserBackupFailureEntry {
  return Object.freeze({ name, ordinal, messageKey })
}

/** Why a backup failed, in the learner's terms; each constant carries its i18n message key. */
export const UserBackupFailure = {
  WRONG_PASSWORD: failure('WRONG_PASSWORD', 0, 'prefs.backup_error_password'),
  NOT_A_BACKUP: failure('NOT_A_BACKUP', 1, 'prefs.backup_error_not_backup'),
  NEWER_VERSION: failure('NEWER_VERSION', 2, 'prefs.backup_error_newer_version'),
  DAMAGED: failure('DAMAGED', 3, 'prefs.backup_error_damaged'),
  TOO_MUCH_AUDIO: failure('TOO_MUCH_AUDIO', 4, 'prefs.backup_error_too_much_audio'),
  TOO_LARGE: failure('TOO_LARGE', 5, 'prefs.backup_error_too_large'),
  NOT_ENOUGH_SPACE: failure('NOT_ENOUGH_SPACE', 6, 'prefs.backup_error_no_space'),
  WEAK_PASSWORD: failure('WEAK_PASSWORD', 7, 'prefs.backup_error_weak_password'),
  SESSION_ACTIVE: failure('SESSION_ACTIVE', 8, 'prefs.backup_error_session_active'),
  UNKNOWN: failure('UNKNOWN', 9, 'prefs.backup_error_generic'),
  get entries(): UserBackupFailureEntry[] {
    return [
      this.WRONG_PASSWORD, this.NOT_A_BACKUP, this.NEWER_VERSION, this.DAMAGED, this.TOO_MUCH_AUDIO,
      this.TOO_LARGE, this.NOT_ENOUGH_SPACE, this.WEAK_PASSWORD, this.SESSION_ACTIVE, this.UNKNOWN,
    ]
  },
}
export type UserBackupFailure = UserBackupFailureEntry

// --- JVM exception analogs used by UserBackupException.failureOf -----------------------------------

/** java.util.zip.ZipException */
export class ZipException extends Error {
  constructor(message: string, options?: { cause?: unknown }) { super(message, options); this.name = 'ZipException' }
}

/** java.io.EOFException */
export class EOFException extends Error {
  constructor(message = 'Unexpected end of stream', options?: { cause?: unknown }) { super(message, options); this.name = 'EOFException' }
}

/** kotlinx.serialization.SerializationException */
export class SerializationException extends Error {
  constructor(message: string) { super(message); this.name = 'SerializationException' }
}

/** A backup failure that already knows which message the learner should see. */
export class UserBackupException extends Error {
  constructor(readonly failure: UserBackupFailure, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'UserBackupException'
  }

  /**
   * Best-effort classification for throwables that did not come from our own checks. JVM → web
   * analogs: AEADBadTagException/BadPaddingException/IllegalBlockSizeException = Web Crypto
   * `OperationError`; OutOfMemoryError = RangeError from a failed ArrayBuffer/array allocation;
   * "ENOSPC"/"No space left" = also DOMException `QuotaExceededError`.
   */
  static failureOf(error: unknown): UserBackupFailure {
    let current: unknown = error
    const seen = new Set<unknown>()
    while (current != null && !seen.has(current)) {
      seen.add(current)
      if (current instanceof UserBackupException) return current.failure
      const name = (current as { name?: unknown }).name
      const message = (current as { message?: unknown }).message
      if (name === 'OperationError' || name === 'AEADBadTagException' || name === 'BadPaddingException' || name === 'IllegalBlockSizeException') {
        return UserBackupFailure.WRONG_PASSWORD
      }
      if (current instanceof ZipException || current instanceof EOFException) return UserBackupFailure.DAMAGED
      if (current instanceof RangeError && typeof message === 'string' && /allocation|Invalid (typed )?array length|out of memory/i.test(message)) {
        return UserBackupFailure.TOO_LARGE
      }
      if (name === 'QuotaExceededError') return UserBackupFailure.NOT_ENOUGH_SPACE
      if (typeof message === 'string' && (message.includes('ENOSPC') || message.includes('No space left'))) {
        return UserBackupFailure.NOT_ENOUGH_SPACE
      }
      current = (current as { cause?: unknown }).cause
    }
    return UserBackupFailure.UNKNOWN
  }
}

// --- kotlinx.serialization codec ------------------------------------------------------------------

type FieldType = 'Int' | 'Long' | 'Double' | 'Boolean' | 'String'
interface FieldSpec { name: string; type: FieldType; nullable: boolean; default?: unknown }

const f = (name: string, type: FieldType, def?: unknown, nullable = false): FieldSpec =>
  (def === undefined ? { name, type, nullable } : { name, type, nullable, default: def })
const n = (name: string, type: FieldType): FieldSpec => ({ name, type, nullable: true, default: null })

/** Entities.kt declaration order, types and defaults (checked against golden/android-room-schema.json). */
export const ENTITY_SPECS: Readonly<Record<string, readonly FieldSpec[]>> = {
  SessionEntity: [
    f('id', 'Int', 0), f('createdAt', 'String'), f('mode', 'String'), f('analysisDomain', 'String', 'clinical'),
    f('caseName', 'String'), n('caseId', 'String'), n('evalTemplate', 'String'), f('voiceBackend', 'String', 'gemini'),
    n('voiceModel', 'String'), n('analysisModel', 'String'), f('durationSeconds', 'Int', 0), f('rawTranscript', 'String'),
    f('learnerTurnCount', 'Int', 0), n('rawClaudeResponse', 'String'), f('rawCaseJson', 'String', '{}'), n('rawEvalJson', 'String'),
    f('grammarScore', 'Double', 0), f('medicalAccuracyScore', 'Double', 0), f('clinicalReasoningScore', 'Double', 0),
    f('professionalismScore', 'Double', 0), f('fluencyScore', 'Double', 0), f('selfGrammar', 'Double', 0),
    f('selfMedicalAccuracy', 'Double', 0), f('selfClinicalReasoning', 'Double', 0), f('selfProfessionalism', 'Double', 0),
    f('selfFluency', 'Double', 0), n('selfScoresJson', 'String'), n('checklistResults', 'String'),
    f('historyCompleteness', 'Double', 0), f('iceElicited', 'Int', 0), n('empathyMarkersFound', 'String'),
    n('studentSoapNote', 'String'), n('soapNote', 'String'), n('referenceSoap', 'String'), n('corrections', 'String'),
    n('ankiCards', 'String'), n('summaryFeedback', 'String'), f('endReason', 'String', 'in_progress'), n('debriefChat', 'String'),
    n('debriefInsights', 'String'), n('docxPath', 'String'), f('claudeInputTokens', 'Int', 0), f('claudeOutputTokens', 'Int', 0),
    f('claudeCachedTokens', 'Int', 0), f('claudeCostUsd', 'Double', 0), f('voiceCostUsd', 'Double', 0), f('totalCostUsd', 'Double', 0),
    f('voiceInputTextTokens', 'Int', 0), f('voiceInputAudioTokens', 'Int', 0), f('voiceOutputTextTokens', 'Int', 0),
    f('voiceOutputAudioTokens', 'Int', 0), f('voiceCachedInputTextTokens', 'Int', 0), f('voiceCachedInputAudioTokens', 'Int', 0),
    f('voiceThinkingTokens', 'Int', 0), f('voiceUsageExact', 'Boolean', false), f('costEstimated', 'Boolean', true),
    n('costReportPath', 'String'), n('deletedAt', 'String'), f('userWordCount', 'Int', 0), f('wordsPerMinute', 'Double', 0),
    f('fillerRate', 'Double', 0), f('talkTimeRatio', 'Double', 0),
  ],
  ApiUsageEventEntity: [
    f('id', 'Long', 0), f('createdAt', 'String'), f('provider', 'String'), f('model', 'String'), f('operation', 'String'),
    f('inputTokens', 'Int', 0), f('outputTokens', 'Int', 0), f('costUsd', 'Double'), f('estimated', 'Boolean'),
  ],
  AppLogEntity: [
    f('id', 'Int', 0), f('timestamp', 'String'), f('level', 'String'), n('sessionId', 'Int'), f('message', 'String'), n('traceback', 'String'),
  ],
  SettingEntity: [f('key', 'String'), f('value', 'String'), f('updatedAt', 'String')],
  ErrorItemEntity: [
    f('key', 'String'), f('category', 'String'), f('original', 'String'), f('corrected', 'String'), f('explanation', 'String', ''),
    f('state', 'String', 'new'), f('seenCount', 'Int', 0), f('correctStreak', 'Int', 0), f('intervalDays', 'Int', 1),
    f('dueAt', 'String'), f('firstSeen', 'String'), f('lastSeen', 'String'), n('lastSessionId', 'Int'), f('absentStreak', 'Int', 0),
    f('lapses', 'Int', 0), f('domain', 'String', 'clinical'), f('patternId', 'String', ''),
  ],
  DebriefCommitmentEntity: [
    f('id', 'Int', 0), f('sessionId', 'Int', 0), f('createdAt', 'String'), f('text', 'String'), f('focusArea', 'String', ''),
    f('status', 'String', 'open'), f('keptCount', 'Int', 0), f('checkedCount', 'Int', 0), n('lastResult', 'String'),
    n('lastCheckedAt', 'String'), n('lastCheckedSessionId', 'Int'),
  ],
  ListeningAttemptEntity: [
    f('id', 'Int', 0), f('createdAt', 'String'), f('drillId', 'String'), n('category', 'String'), f('difficulty', 'Int'),
    f('skillTags', 'String', ''), n('accent', 'String'), n('pace', 'String'), n('noiseProfile', 'String'), n('voiceName', 'String'),
    n('provider', 'String'), n('audioSource', 'String'), n('audioMetadataJson', 'String'), n('answerText', 'String'),
    n('answerDetailsJson', 'String'), f('answerPhase', 'String', 'legacy'), f('assistanceBeforeCommit', 'Int', 0),
    f('detailsCorrect', 'Int'), f('detailsTotal', 'Int'), f('detailResultsJson', 'String', ''), n('unaidedDetailsCorrect', 'Int'),
    n('unaidedDetailsTotal', 'Int'), n('unaidedAccuracy', 'Double'), n('assistedDetailsCorrect', 'Int'),
    n('assistedDetailsTotal', 'Int'), n('assistedAccuracy', 'Double'), f('firstPassCorrect', 'Int', 0), f('replayCount', 'Int', 0),
    f('cleanReplayCount', 'Int', 0), f('revealCount', 'Int', 0), f('repairCount', 'Int', 0), f('repairStrategies', 'String', ''),
    n('responseLatencySeconds', 'Double'), f('intervalDays', 'Int', 1), f('nextDueAt', 'String', ''),
    n('authenticityRating', 'Int'), n('accentMatchRating', 'Int'), n('naturalnessRating', 'Int'),
  ],
}

const INT_MIN = -2147483648
const INT_MAX = 2147483647

function describe(v: unknown): string {
  return v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v
}

function decodePrimitive(owner: string, spec: FieldSpec, v: unknown): unknown {
  const where = `${owner}.${spec.name}`
  if (v === null) {
    if (spec.nullable) return null
    throw new SerializationException(`Unexpected JSON token: null for non-nullable property '${where}'`)
  }
  switch (spec.type) {
    case 'String':
      if (typeof v !== 'string') throw new SerializationException(`Expected a string for '${where}', found ${describe(v)}`)
      return v
    case 'Boolean':
      if (typeof v !== 'boolean') throw new SerializationException(`Expected a boolean for '${where}', found ${describe(v)}`)
      return v
    case 'Double':
      if (typeof v !== 'number') throw new SerializationException(`Expected a number for '${where}', found ${describe(v)}`)
      return v
    case 'Int':
      if (typeof v !== 'number' || !Number.isInteger(v) || v < INT_MIN || v > INT_MAX) {
        throw new SerializationException(`Expected an Int for '${where}', found ${JSON.stringify(v) ?? describe(v)}`)
      }
      return v
    case 'Long':
      if (typeof v !== 'number' || !Number.isInteger(v)) {
        throw new SerializationException(`Expected a Long for '${where}', found ${JSON.stringify(v) ?? describe(v)}`)
      }
      return v
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

export function decodeEntity<T>(entity: string, raw: unknown): T {
  const specs = ENTITY_SPECS[entity]
  if (!isPlainObject(raw)) throw new SerializationException(`Expected a JSON object for ${entity}, found ${describe(raw)}`)
  const out: Record<string, unknown> = {}
  for (const spec of specs) {
    if (Object.prototype.hasOwnProperty.call(raw, spec.name)) {
      out[spec.name] = decodePrimitive(entity, spec, raw[spec.name])
    } else if ('default' in spec) {
      out[spec.name] = spec.default
    } else {
      throw new SerializationException(`Field '${spec.name}' is required for type with serial name '${entity}', but it was missing`)
    }
  }
  return out as T
}

function decodeList<T>(entity: string, raw: unknown, owner: string): T[] {
  if (!Array.isArray(raw)) throw new SerializationException(`Expected a JSON array for '${owner}', found ${describe(raw)}`)
  return raw.map((r) => decodeEntity<T>(entity, r))
}

function decodeStringMap(raw: unknown, owner: string): Map<string, string> {
  if (!isPlainObject(raw)) throw new SerializationException(`Expected a JSON object for '${owner}', found ${describe(raw)}`)
  const out = new Map<string, string>()
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== 'string') throw new SerializationException(`Expected a string for '${owner}.${k}', found ${describe(v)}`)
    out.set(k, v)
  }
  return out
}

/** `json.decodeFromString<UserBackupPayload>(text)` */
export function decodeUserBackupPayload(text: string): UserBackupPayload {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (e) {
    throw new SerializationException(`Malformed JSON: ${e instanceof Error ? e.message : String(e)}`)
  }
  if (!isPlainObject(raw)) throw new SerializationException(`Expected a JSON object for UserBackupPayload, found ${describe(raw)}`)
  const obj: Record<string, unknown> = raw
  const has = (k: string) => Object.prototype.hasOwnProperty.call(obj, k)
  const req = (k: string) => {
    if (!has(k)) throw new SerializationException(`Field '${k}' is required for type with serial name 'UserBackupPayload', but it was missing`)
    return obj[k]
  }
  const prim = (spec: FieldSpec) => decodePrimitive('UserBackupPayload', spec, has(spec.name) ? obj[spec.name] : spec.default)
  return {
    formatVersion: prim(f('formatVersion', 'Int', UserBackupPayload.CURRENT_FORMAT_VERSION)) as number,
    exportedAt: decodePrimitive('UserBackupPayload', f('exportedAt', 'String'), req('exportedAt')) as string,
    appVersion: decodePrimitive('UserBackupPayload', f('appVersion', 'String'), req('appVersion')) as string,
    includesLearnerAudio: decodePrimitive('UserBackupPayload', f('includesLearnerAudio', 'Boolean'), req('includesLearnerAudio')) as boolean,
    preferences: decodeStringMap(req('preferences'), 'preferences'),
    preferenceTypes: has('preferenceTypes') ? decodeStringMap(obj.preferenceTypes, 'preferenceTypes') : new Map(),
    sessions: decodeList<SessionEntity>('SessionEntity', req('sessions'), 'sessions'),
    apiUsageEvents: decodeList<ApiUsageEventEntity>('ApiUsageEventEntity', req('apiUsageEvents'), 'apiUsageEvents'),
    errorItems: decodeList<ErrorItemEntity>('ErrorItemEntity', req('errorItems'), 'errorItems'),
    listeningAttempts: decodeList<ListeningAttemptEntity>('ListeningAttemptEntity', req('listeningAttempts'), 'listeningAttempts'),
    commitments: decodeList<DebriefCommitmentEntity>('DebriefCommitmentEntity', req('commitments'), 'commitments'),
    settings: decodeList<SettingEntity>('SettingEntity', req('settings'), 'settings'),
  }
}

function encodePrimitive(owner: string, spec: FieldSpec, v: unknown): string {
  if (v === null || v === undefined) {
    if (spec.nullable) return 'null'
    throw new SerializationException(`Null value for non-nullable property '${owner}.${spec.name}'`)
  }
  switch (spec.type) {
    case 'String': return JSON.stringify(String(v))
    case 'Boolean': return v ? 'true' : 'false'
    case 'Int':
    case 'Long': return String(Math.trunc(v as number))
    case 'Double': {
      const d = v as number
      if (!Number.isFinite(d)) {
        throw new SerializationException(`Unexpected special floating-point value ${d} for '${owner}.${spec.name}'. By default, non-finite floating point values are prohibited because they do not conform JSON specification.`)
      }
      return ktDouble(d)
    }
  }
}

export function encodeEntity(entity: string, value: object): string {
  const specs = ENTITY_SPECS[entity]
  const rec = value as Record<string, unknown>
  return '{' + specs.map((s) => JSON.stringify(s.name) + ':' + encodePrimitive(entity, s, rec[s.name])).join(',') + '}'
}

function encodeStringMap(m: ReadonlyMap<string, string>): string {
  return '{' + [...m.entries()].map(([k, v]) => JSON.stringify(k) + ':' + JSON.stringify(v)).join(',') + '}'
}

/** `json.encodeToString(payload)` with encodeDefaults = true. */
export function encodeUserBackupPayload(p: UserBackupPayload): string {
  const list = (entity: string, xs: readonly object[]) => '[' + xs.map((x) => encodeEntity(entity, x)).join(',') + ']'
  return '{' +
    '"formatVersion":' + String(p.formatVersion) +
    ',"exportedAt":' + JSON.stringify(p.exportedAt) +
    ',"appVersion":' + JSON.stringify(p.appVersion) +
    ',"includesLearnerAudio":' + (p.includesLearnerAudio ? 'true' : 'false') +
    ',"preferences":' + encodeStringMap(p.preferences) +
    ',"preferenceTypes":' + encodeStringMap(p.preferenceTypes) +
    ',"sessions":' + list('SessionEntity', p.sessions) +
    ',"apiUsageEvents":' + list('ApiUsageEventEntity', p.apiUsageEvents) +
    ',"errorItems":' + list('ErrorItemEntity', p.errorItems) +
    ',"listeningAttempts":' + list('ListeningAttemptEntity', p.listeningAttempts) +
    ',"commitments":' + list('DebriefCommitmentEntity', p.commitments) +
    ',"settings":' + list('SettingEntity', p.settings) +
    '}'
}
