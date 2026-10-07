// Top-level (non-class) declarations of ui/MainViewModel.kt (lines 1-239 and 7188-end).
// The MainViewModel class itself is not ported here.
//
// Kotlin data-class derived getters (`BackupUiState.blocksAppInteraction`,
// `ChecklistItem.isMet`, `HistoryTriageState.pendingCount`, ...) are standalone functions taking
// the record, so an object-spread `copy` can never carry a stale derived value.
import { ErrorIdentity } from '@/domain/db/ErrorIdentity'
import { JSONArray } from '@/lib/orgjson'
import { coerceIn, ktLines, ktTrim, ktIsBlank } from '@/lib/kt'
import { CoverageSource, coverageEvidence, type CoverageEvidence } from '@/domain/analysis/CoverageSignals'
import type { FluencyMetricsResult } from '@/domain/analysis/FluencyMetrics'
import { VoiceConnectionState, MicrophoneState } from '@/domain/voice/VoiceClient'
import type { TranscriptPair } from '@/domain/analysis/SessionMapper'
import type { UserBackupFailure, UserBackupProgress, UserBackupSummary } from '@/domain/export/UserBackupModels'
import { L1Stats, type CategoryProfile } from '@/domain/analysis/L1Stats'
import { GuidedPath } from '@/domain/analysis/GuidedPath'
import { Diagnostic } from '@/domain/analysis/Diagnostic'
import { ErrorTrackerStats } from '@/domain/analysis/ErrorTrackerStats'
import { ProgressReportEngine } from '@/domain/analysis/ProgressReport'
import { DailyMissionEngine } from '@/domain/analysis/DailyMissionEngine'
import { LearningRoadmap } from '@/domain/analysis/LearningRoadmap'
import { toAnalysisMaps } from '@/domain/analysis/SessionMapper'
import { ktStartsWithIgnoreCase } from '@/domain/analysis/KtStringCompat'
import type { DebriefCommitmentEntity, ErrorItemEntity, SessionEntity } from '@/domain/db/Entities'
import type { GuidedPathResult } from '@/domain/analysis/GuidedPath'
import type { ErrorTrackerStatsValue } from '@/domain/analysis/ErrorTrackerStats'
import type { ProgressReport } from '@/domain/analysis/ProgressReport'
import type { DailyMission } from '@/domain/analysis/DailyMissionEngine'
import type { RoadmapCard } from '@/domain/analysis/LearningRoadmap'
import type { RescueHint } from '@/domain/analysis/PhaseTracker'
import type { ClinicalResult, InvestigationEvent } from '@/domain/analysis/InvestigationResults'
import type { KmleCpxScorecardScorecard } from '@/domain/analysis/KmleCpxScorecard'
import type { KmleCpxExamReviewRow } from '@/domain/analysis/KmleCpx'
import type { TourRecapStats } from '@/domain/analysis/DemoTour'
import type { ReflectionPromptReason, SessionFeeling } from '@/domain/analysis/SessionReflection'
import type { Milestone } from '@/domain/analysis/Milestones'
import type { LifetimeStats } from '@/domain/analysis/LifetimeStats'
import type { ToastContent } from '@/domain/analysis/TomorrowToast'

/** Kotlin IllegalArgumentException (thrown by `require`). */
export class IllegalArgumentException extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'IllegalArgumentException'
  }
}

function require(condition: boolean, message: () => string): void {
  if (!condition) throw new IllegalArgumentException(message())
}

/** MainViewModel.kt:55 — upper bound for a pasted/shared conversation import. */
export const MAX_SHARED_IMPORT_CHARS = 100_000

/** MainViewModel.kt:62 — wall-clock ceiling for the supplementary audio pronunciation pass. */
export const PRONUNCIATION_ANALYSIS_BUDGET_MS = 45_000

/** MainViewModel.kt:64 DashboardAnalysisState. */
export interface DashboardAnalysisState {
  sessionMaps: Map<string, unknown>[]
  errorProfiles: Map<string, CategoryProfile>
  guidedPath: GuidedPathResult
  diagnosticProfile: Map<string, unknown>
  errorStats: ErrorTrackerStatsValue
  progressReport: ProgressReport
  mission: DailyMission
  roadmapCards: RoadmapCard[]
}

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US).format(date) in the device's local zone. */
function localIsoSeconds(d: Date): string {
  return `${String(d.getFullYear()).padStart(4, '0')}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

/**
 * MainViewModel.kt:75 buildDashboardAnalysis (private top-level helper). The Kotlin reads the wall
 * clock (`Date()` for the SRS due cut-off, `LocalDate.now()` inside generateMission); here the
 * instant is injected as [now] and the mission day is that instant's local date.
 */
export function buildDashboardAnalysis(
  sessions: readonly SessionEntity[],
  errorItems: readonly ErrorItemEntity[],
  commitments: readonly DebriefCommitmentEntity[],
  now: Date = new Date(),
): DashboardAnalysisState {
  const sessionMaps = toAnalysisMaps(sessions)
  const errorStats = ErrorTrackerStats.stats(errorItems)
  const nowIso = localIsoSeconds(now)
  const dueCount = errorItems.filter((it) =>
    (it.domain === 'clinical' || it.domain === 'everyday' || ktStartsWithIgnoreCase(it.category, 'pronunciation')) &&
    it.state !== 'mastered' && it.state !== 'observed' && it.dueAt <= nowIso,
  ).length
  const openCommitments = commitments.filter((it) => it.status === 'open')
    .sort((a, b) => (b.createdAt < a.createdAt ? -1 : b.createdAt > a.createdAt ? 1 : 0))
  return {
    sessionMaps,
    errorProfiles: L1Stats.aggregateProfiles(sessionMaps),
    guidedPath: GuidedPath.buildGuidedPath(sessionMaps),
    diagnosticProfile: Diagnostic.buildDiagnosticProfile(sessionMaps),
    errorStats,
    progressReport: ProgressReportEngine.buildProgressReport(
      sessionMaps,
      new Map<string, unknown>([['mastered', errorStats.mastered], ['active', errorStats.active]]),
    ),
    mission: DailyMissionEngine.generateMission(sessionMaps, dueCount, openCommitments, nowIso.slice(0, 10)),
    roadmapCards: LearningRoadmap.buildUsClinicalEnglishRoadmap(sessionMaps, dueCount),
  }
}

/** MainViewModel.kt:107 normalizeVoiceBackend. */
export function normalizeVoiceBackend(backend: string): string {
  switch (ktTrim(backend).toLowerCase()) {
    case 'mock': return 'mock'
    case 'demo': return 'demo'
    case 'openai': return 'openai'
    default: return 'gemini'
  }
}

/** MainViewModel.kt:116 enum class CorrectionDecision (declaration order == ordinal). */
export const CorrectionDecision = {
  PENDING: 'PENDING',
  ACCEPTED: 'ACCEPTED',
  NOT_ERROR: 'NOT_ERROR',
  STT_ERROR: 'STT_ERROR',
  STYLE_ONLY: 'STYLE_ONLY',
} as const
export type CorrectionDecision = (typeof CorrectionDecision)[keyof typeof CorrectionDecision]
export const CORRECTION_DECISION_ENTRIES: readonly CorrectionDecision[] = [
  CorrectionDecision.PENDING, CorrectionDecision.ACCEPTED, CorrectionDecision.NOT_ERROR,
  CorrectionDecision.STT_ERROR, CorrectionDecision.STYLE_ONLY,
]

/** MainViewModel.kt:121 — parses the decision string persisted onto `SessionEntity.corrections`. */
export function correctionDecisionOf(persisted: string | null | undefined): CorrectionDecision {
  switch (persisted == null ? null : ktTrim(persisted).toLowerCase()) {
    case 'accepted': return CorrectionDecision.ACCEPTED
    case 'not_error': return CorrectionDecision.NOT_ERROR
    case 'stt_error': return CorrectionDecision.STT_ERROR
    case 'style_only': return CorrectionDecision.STYLE_ONLY
    default: return CorrectionDecision.PENDING
  }
}

/** MainViewModel.kt:139 HistoryTriageState — correction triage bound to an explicit session id. */
export interface HistoryTriageState {
  sessionId: number
  evaluation: EvaluationResult
  decisions: ReadonlyMap<string, CorrectionDecision>
  predictions: ReadonlyMap<string, string>
}

/** HistoryTriageState.pendingCount (MainViewModel.kt:145). */
export function historyTriagePendingCount(state: HistoryTriageState): number {
  return state.evaluation.corrections.filter(
    (it) => (state.decisions.get(it.decisionKey()) ?? CorrectionDecision.PENDING) === CorrectionDecision.PENDING,
  ).length
}

/**
 * MainViewModel.kt:151. Model confidence is not a calibrated probability: a grounded model
 * finding remains a candidate until the learner classifies it.
 */
export function automaticCorrectionDecision(_correction: SrsCorrection): CorrectionDecision {
  return CorrectionDecision.PENDING
}

/** MainViewModel.kt:158 — confidence bar for automatic SRS saving. */
export const HIGH_CONFIDENCE_CORRECTION = 0.85

/** MainViewModel.kt:165 — a high-confidence error automatic saving may accept without a tap. */
export function isBulkAcceptableCorrection(correction: SrsCorrection): boolean {
  return correction.feedbackType === 'error' && correction.confidence >= HIGH_CONFIDENCE_CORRECTION
}

/** MainViewModel.kt:173 — decision pre-filled when automatic saving is enabled. */
export function autoSaveCorrectionDecision(correction: SrsCorrection, autoSaveEnabled: boolean): CorrectionDecision {
  return autoSaveEnabled && isBulkAcceptableCorrection(correction) ? CorrectionDecision.ACCEPTED : CorrectionDecision.PENDING
}

/** MainViewModel.kt:183 */
export function hasVoiceBackendAccess(backend: string, geminiApiKey: string, openAiApiKey: string): boolean {
  switch (normalizeVoiceBackend(backend)) {
    case 'mock':
    case 'demo':
      return true
    case 'openai':
      return !ktIsBlank(openAiApiKey)
    default:
      return !ktIsBlank(geminiApiKey)
  }
}

/**
 * MainViewModel.kt:198 — a saved credential always takes precedence over the internal keyless
 * preview backend; demo/mock are never sticky once a real provider is available.
 */
export function realBackendForSavedCredentials(currentBackend: string, geminiApiKey: string, openAiApiKey: string): string {
  const normalized = normalizeVoiceBackend(currentBackend)
  if (!(normalized === 'demo' || normalized === 'mock')) return normalized
  if (!ktIsBlank(geminiApiKey)) return 'gemini'
  if (!ktIsBlank(openAiApiKey)) return 'openai'
  return normalized
}

/** MainViewModel.kt:212 */
export function canAcceptTypedTurn(connectionState: VoiceConnectionState, supportsPreReadyQueue: boolean): boolean {
  return connectionState === VoiceConnectionState.READY ||
    (connectionState === VoiceConnectionState.CONNECTING && supportsPreReadyQueue)
}

/** MainViewModel.kt:218 enum class BackupOperation. */
export const BackupOperation = { EXPORT: 'EXPORT', RESTORE: 'RESTORE' } as const
export type BackupOperation = (typeof BackupOperation)[keyof typeof BackupOperation]

/** MainViewModel.kt:224 BackupUiState — an encrypted backup run held across navigation. */
export interface BackupUiState {
  running: boolean
  operation: BackupOperation | null
  progress: UserBackupProgress | null
  summary: UserBackupSummary | null
  failure: UserBackupFailure | null
}

export function backupUiState(init: Partial<BackupUiState> = {}): BackupUiState {
  return { running: false, operation: null, progress: null, summary: null, failure: null, ...init }
}

/** BackupUiState.blocksAppInteraction — a running restore keeps the app behind its modal until restart. */
export function backupBlocksAppInteraction(s: BackupUiState): boolean {
  return s.operation === BackupOperation.RESTORE && (s.running || s.summary != null)
}

/** BackupUiState.requiresPreferencesSurface — keep backup progress/results reachable. */
export function backupRequiresPreferencesSurface(s: BackupUiState): boolean {
  return s.running || s.summary != null || s.failure != null
}

// --- Supporting State Classes (MainViewModel.kt:7188-) ---

/** MainViewModel.kt:7190 CustomPracticeProfile (@Serializable: property names are the wire keys). */
export interface CustomPracticeProfile {
  name: string
  persona: string
  evalTemplate: string
  analysisDomain: string
  customCriteria: string
}

export function customPracticeProfile(init: Pick<CustomPracticeProfile, 'name' | 'persona'> & Partial<CustomPracticeProfile>): CustomPracticeProfile {
  return {
    evalTemplate: 'diagnostic_clinical_english',
    analysisDomain: 'clinical',
    customCriteria: '',
    ...init,
  }
}

/** MainViewModel.kt:7319 FeedbackAnalysisStage. */
export const FeedbackAnalysisStage = { PREPARING: 'PREPARING', SCORING: 'SCORING', BUILDING_CARDS: 'BUILDING_CARDS' } as const
export type FeedbackAnalysisStage = (typeof FeedbackAnalysisStage)[keyof typeof FeedbackAnalysisStage]

/**
 * MainViewModel.kt:7290 ChecklistItem — one live checklist row: the objective, what the rules found,
 * and the learner's own verdict (which always wins).
 */
export interface ChecklistItem {
  objective: string
  evidence: CoverageEvidence
  /** `true` ticked by hand, `false` cleared by hand, `null` following the rules. */
  manualOverride: boolean | null
}

export function checklistItem(init: Pick<ChecklistItem, 'objective'> & Partial<ChecklistItem>): ChecklistItem {
  return { evidence: coverageEvidence(), manualOverride: null, ...init }
}

/** ChecklistItem.source */
export function checklistItemSource(item: ChecklistItem): CoverageSource {
  switch (item.manualOverride) {
    case true: return CoverageSource.MANUAL
    case false: return CoverageSource.NONE
    default: return item.evidence.source
  }
}

/** ChecklistItem.isMet */
export function checklistItemIsMet(item: ChecklistItem): boolean {
  return checklistItemSource(item) !== CoverageSource.NONE
}

/** ChecklistItem.isConfident — solid enough to present as a plain "you did this". */
export function checklistItemIsConfident(item: ChecklistItem): boolean {
  const source = checklistItemSource(item)
  return source === CoverageSource.LEARNER_STRONG || source === CoverageSource.MANUAL
}

/** ChecklistItem.quote — the transcript line behind the tick, if it came from speech. */
export function checklistItemQuote(item: ChecklistItem): string {
  return item.manualOverride == null ? item.evidence.quote : ''
}

/** ChecklistItem.quoteTurnIndex */
export function checklistItemQuoteTurnIndex(item: ChecklistItem): number {
  return item.manualOverride == null ? item.evidence.turnIndex : -1
}

/** MainViewModel.kt:7198 ActiveSessionState. See the Kotlin for per-field rationale. */
export interface ActiveSessionState {
  isActive: boolean
  mode: string
  caseId: string
  caseName: string
  caseJson: string
  createdAt: string
  /** Set only by retrySessionAnalysis (the duration captured when the session was cancelled). */
  preservedDurationSeconds: number | null
  /** Pairs of (role, text). */
  transcript: TranscriptPair[]
  isAILoading: boolean
  checklist: ChecklistItem[]
  openBookChecklist: ChecklistItem[]
  phrasebookUsage: ChecklistItem[]
  error: string | null
  status: string
  voiceConnectionState: VoiceConnectionState
  microphoneState: MicrophoneState
  isSessionControlBusy: boolean
  isManualTurnSending: boolean
  /** Wall-clock pause accounting so duration and the visible timer exclude manual pauses. */
  pausedAtMillis: number | null
  totalPausedMillis: number
  phaseHint: string
  phaseHintCategory: string
  phaseHintOptions: RescueHint[]
  wrapUpSuggested: boolean
  availableResults: ClinicalResult[]
  pendingInvestigationEvents: InvestigationEvent[]
  revealedInvestigationEvents: InvestigationEvent[]
  revealedExamManeuvers: string[]
  isFinishing: boolean
  analysisStage: FeedbackAnalysisStage
}

export function activeSessionState(init: Partial<ActiveSessionState> = {}): ActiveSessionState {
  return {
    isActive: false,
    mode: '',
    caseId: '',
    caseName: '',
    caseJson: '',
    createdAt: '',
    preservedDurationSeconds: null,
    transcript: [],
    isAILoading: false,
    checklist: [],
    openBookChecklist: [],
    phrasebookUsage: [],
    error: null,
    status: '',
    voiceConnectionState: VoiceConnectionState.CONNECTING,
    microphoneState: MicrophoneState.STARTING,
    isSessionControlBusy: false,
    isManualTurnSending: false,
    pausedAtMillis: null,
    totalPausedMillis: 0,
    phaseHint: '',
    phaseHintCategory: '',
    phaseHintOptions: [],
    wrapUpSuggested: false,
    availableResults: [],
    pendingInvestigationEvents: [],
    revealedInvestigationEvents: [],
    revealedExamManeuvers: [],
    isFinishing: false,
    analysisStage: FeedbackAnalysisStage.PREPARING,
    ...init,
  }
}

/** ActiveSessionState.checklistCoverage — `checklist.associate { it.objective to it.isMet }`. */
export function activeSessionChecklistCoverage(s: ActiveSessionState): Map<string, boolean> {
  const m = new Map<string, boolean>()
  for (const it of s.checklist) m.set(it.objective, checklistItemIsMet(it))
  return m
}

/** MainViewModel.kt:7327 RelayFactCard — Survival "Advanced Beta" errand facts to relay back. */
export interface RelayFactCard {
  place: string
  facts: string[]
  awaitingReturn: boolean
}

export function relayFactCard(init: Pick<RelayFactCard, 'place' | 'facts'> & Partial<RelayFactCard>): RelayFactCard {
  return { awaitingReturn: false, ...init }
}

/** MainViewModel.kt:7342 ImportDomain — which rubric a pasted conversation import is scored against. */
export const ImportDomain = { CLINICAL: 'CLINICAL', SURVIVAL: 'SURVIVAL', INTERVIEW: 'INTERVIEW' } as const
export type ImportDomain = (typeof ImportDomain)[keyof typeof ImportDomain]

/** MainViewModel.kt:7348 */
export interface ImportedCaseSpec {
  mode: string
  caseId: string
  caseName: string
  caseJson: string
}

/** MainViewModel.kt:7355 */
export interface ImportUiState {
  isAnalyzing: boolean
  error: string | null
}

export function importUiState(init: Partial<ImportUiState> = {}): ImportUiState {
  return { isAnalyzing: false, error: null, ...init }
}

const HTML_TAG_RE = /<[^>]*>/g

/** Optional constructor parameters of [SrsCorrection] (Kotlin named arguments + defaults). */
export interface SrsCorrectionOptions {
  category?: string
  turnIndex?: number | null
  confidence?: number
  feedbackType?: string
  l1Hypothesis?: string
  evidenceSource?: string
  patternId?: string
  audioStartMs?: number | null
  audioEndMs?: number | null
}

/**
 * MainViewModel.kt:7360 SrsCorrection. The constructor normalizes (trim, tag-strip, clamp) and
 * throws [IllegalArgumentException] for blank or case-insensitively identical text, exactly like
 * the Kotlin `init { require(...) }`. equals/hashCode use original/corrected/explanation/category only.
 */
export class SrsCorrection {
  readonly original: string
  readonly corrected: string
  readonly explanation: string
  readonly category: string
  /** Transcript index of the spoken turn (pronunciation items); excluded from equality. */
  readonly turnIndex: number | null
  readonly confidence: number
  readonly feedbackType: string
  readonly l1Hypothesis: string
  readonly evidenceSource: string
  readonly patternId: string
  readonly audioStartMs: number | null
  readonly audioEndMs: number | null

  constructor(original: string, corrected: string, explanation: string, opts: SrsCorrectionOptions = {}) {
    this.category = opts.category ?? 'other'
    this.turnIndex = opts.turnIndex ?? null
    this.feedbackType = opts.feedbackType ?? 'error'
    this.evidenceSource = opts.evidenceSource ?? 'transcript'
    this.patternId = opts.patternId ?? ''
    this.audioStartMs = opts.audioStartMs ?? null
    this.audioEndMs = opts.audioEndMs ?? null
    this.original = ktTrim(original)
    this.corrected = ktTrim(corrected)
    this.explanation = explanation.replace(HTML_TAG_RE, '').slice(0, 500)
    const confidence = opts.confidence ?? 1.0
    this.confidence = Number.isFinite(confidence) ? coerceIn(confidence, 0.0, 1.0) : 0.0
    this.l1Hypothesis = ktTrim((opts.l1Hypothesis ?? '').replace(HTML_TAG_RE, '')).slice(0, 240)

    require(!ktIsBlank(this.original) && !ktIsBlank(this.corrected), () => 'Original and target text cannot be empty')
    require(this.original.toLowerCase() !== this.corrected.toLowerCase(), () => 'Original and target text must not be identical')
  }

  copy(o: Partial<{ original: string; corrected: string; explanation: string } & SrsCorrectionOptions> = {}): SrsCorrection {
    const pick = <K extends keyof SrsCorrectionOptions>(k: K): SrsCorrectionOptions[K] => (k in o ? o[k] : this[k])
    return new SrsCorrection(
      'original' in o ? o.original! : this.original,
      'corrected' in o ? o.corrected! : this.corrected,
      'explanation' in o ? o.explanation! : this.explanation,
      {
        category: pick('category'),
        turnIndex: pick('turnIndex'),
        confidence: pick('confidence'),
        feedbackType: pick('feedbackType'),
        l1Hypothesis: pick('l1Hypothesis'),
        evidenceSource: pick('evidenceSource'),
        patternId: pick('patternId'),
        audioStartMs: pick('audioStartMs'),
        audioEndMs: pick('audioEndMs'),
      },
    )
  }

  // @android MainViewModel.decisionKey
  /** MainViewModel.kt:7415 — stable triage key. */
  decisionKey(): string {
    return [
      this.turnIndex?.toString() ?? '-1',
      ktTrim(this.category).toLowerCase(),
      ktTrim(this.patternId).toLowerCase(),
      ErrorIdentity.normalize(this.original),
      ErrorIdentity.normalize(this.corrected),
    ].join('|')
  }

  equals(other: unknown): boolean {
    if (this === other) return true
    if (!(other instanceof SrsCorrection)) return false
    return this.original === other.original && this.corrected === other.corrected &&
      this.explanation === other.explanation && this.category === other.category
  }

  toString(): string {
    return `SrsCorrection(original=${this.original}, corrected=${this.corrected}, explanation=${this.explanation}, category=${this.category})`
  }
}

/** MainViewModel.kt:7446 KmleCpxResult — a Korean CPX card, just graded or reopened from history. */
export interface KmleCpxResult {
  sessionId: number
  caseName: string
  createdAt: string
  scorecard: KmleCpxScorecardScorecard
  transcript: TranscriptPair[]
  /** False when saved without grading (no analysis key); it can be graded later. */
  analyzed: boolean
  examReview: KmleCpxExamReviewRow[]
}

/** Constructor parameters of [EvaluationResult] (Kotlin named arguments; optional ones have defaults). */
export interface EvaluationResultInit {
  grammarScore: number
  medicalAccuracy: number
  clinicalReasoning: number
  professionalism: number
  fluencyScore: number
  summaryFeedback: string
  soapNote: string
  corrections: readonly SrsCorrection[]
  rawCorrectionsJson: string
  wordCount: number
  wpm: number
  fillerRate: number
  checklistChecked: readonly (readonly [string, boolean])[]
  reliability?: string
  analysisDomain?: string
  caseName?: string
  evaluationLocked?: boolean
  checklistResultsJson?: string
  historyCompleteness?: number
  iceElicited?: boolean
  empathyMarkersJson?: string
  ankiCardsJson?: string
  shadowingItemsJson?: string
  commitmentResultsJson?: string
  referenceSoap?: string
  fluencyMetrics?: FluencyMetricsResult | null
  intelligibility?: Map<string, unknown> | null
  reliabilityBadge?: Map<string, unknown> | null
  followUpFeedbackJson?: string
  isTypedDemo?: boolean
  misconceptionReviewJson?: string
  nursingScorecardJson?: string
}

/** `try { JSONArray(raw); raw } catch { "[]" }` */
function validJsonArrayOrEmpty(raw: string): string {
  try {
    new JSONArray(raw)
    return raw
  } catch {
    return '[]'
  }
}

/** Kotlin structural `==` over the value shapes EvaluationResult holds. */
function ktEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a === 'number' && typeof b === 'number') return a === b
  if (a == null || b == null) return false
  if (typeof a === 'object' && typeof (a as { equals?: unknown }).equals === 'function') {
    return (a as { equals(o: unknown): boolean }).equals(b)
  }
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => ktEquals(x, b[i]))
  if (a instanceof Map && b instanceof Map) {
    if (a.size !== b.size) return false
    for (const [k, v] of a) if (!b.has(k) || !ktEquals(v, b.get(k))) return false
    return true
  }
  if (typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a as object)
    const kb = Object.keys(b as object)
    return ka.length === kb.length && ka.every((k) => ktEquals((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  }
  return false
}

/**
 * MainViewModel.kt:7458 EvaluationResult. Constructor-time normalization mirrors the Kotlin
 * property initializers, in the same order (so the same `require` fires first).
 */
export class EvaluationResult {
  readonly corrections: readonly SrsCorrection[]
  readonly analysisDomain: string
  readonly evaluationLocked: boolean
  readonly checklistResultsJson: string
  readonly iceElicited: boolean
  readonly empathyMarkersJson: string
  readonly ankiCardsJson: string
  readonly shadowingItemsJson: string
  readonly commitmentResultsJson: string
  readonly referenceSoap: string
  readonly fluencyMetrics: FluencyMetricsResult | null
  readonly intelligibility: Map<string, unknown> | null
  readonly reliabilityBadge: Map<string, unknown> | null
  readonly followUpFeedbackJson: string
  readonly isTypedDemo: boolean
  readonly nursingScorecardJson: string

  readonly wordCount: number
  readonly fillerRate: number
  readonly grammarScore: number
  readonly medicalAccuracy: number
  readonly clinicalReasoning: number
  readonly professionalism: number
  readonly fluencyScore: number
  readonly summaryFeedback: string
  readonly soapNote: string
  readonly rawCorrectionsJson: string
  readonly misconceptionReviewJson: string
  readonly wpm: number
  readonly checklistChecked: readonly (readonly [string, boolean])[]
  readonly reliability: string
  readonly caseName: string
  readonly historyCompleteness: number

  constructor(init: EvaluationResultInit) {
    // Constructor `val` parameters.
    this.corrections = init.corrections
    this.analysisDomain = init.analysisDomain ?? 'clinical'
    this.evaluationLocked = init.evaluationLocked ?? false
    this.checklistResultsJson = init.checklistResultsJson ?? '[]'
    this.iceElicited = init.iceElicited ?? false
    this.empathyMarkersJson = init.empathyMarkersJson ?? '[]'
    this.ankiCardsJson = init.ankiCardsJson ?? '[]'
    this.shadowingItemsJson = init.shadowingItemsJson ?? '[]'
    this.commitmentResultsJson = init.commitmentResultsJson ?? '[]'
    this.referenceSoap = init.referenceSoap ?? ''
    this.fluencyMetrics = init.fluencyMetrics ?? null
    this.intelligibility = init.intelligibility ?? null
    this.reliabilityBadge = init.reliabilityBadge ?? null
    this.followUpFeedbackJson = init.followUpFeedbackJson ?? '{}'
    this.isTypedDemo = init.isTypedDemo ?? false
    this.nursingScorecardJson = init.nursingScorecardJson ?? '{}'

    // Body property initializers, declaration order.
    require(init.wordCount >= 0, () => 'wordCount must not be negative')
    this.wordCount = init.wordCount
    require(init.fillerRate >= 0.0, () => 'fillerRate must not be negative')
    this.fillerRate = coerceIn(init.fillerRate, 0.0, 1.0)
    this.grammarScore = coerceIn(init.grammarScore, 0.0, 100.0)
    this.medicalAccuracy = coerceIn(init.medicalAccuracy, 0.0, 100.0)
    this.clinicalReasoning = coerceIn(init.clinicalReasoning, 0.0, 100.0)
    this.professionalism = coerceIn(init.professionalism, 0.0, 100.0)
    this.fluencyScore = coerceIn(init.fluencyScore, 0.0, 100.0)
    this.summaryFeedback = ktLines(init.summaryFeedback)
      .filter((it) => !(ktTrim(it).startsWith('|') && it.indexOf('|', 1) !== -1))
      .join('\n')
    // Keep the model response intact; presentation recognizes both S/O/A/P and full labels.
    this.soapNote = ktTrim(init.soapNote)
    this.rawCorrectionsJson = validJsonArrayOrEmpty(init.rawCorrectionsJson)
    this.misconceptionReviewJson = validJsonArrayOrEmpty(init.misconceptionReviewJson ?? '[]')
    const wpm = init.wpm
    this.wpm = !Number.isFinite(wpm) ? 0.0 : Math.max(wpm, 0.0)
    // groupBy { first } -> map { key to any { second } } -> take(100)
    const grouped = new Map<string, boolean>()
    for (const [key, passed] of init.checklistChecked) grouped.set(key, (grouped.get(key) ?? false) || passed)
    this.checklistChecked = [...grouped.entries()].slice(0, 100).map(([k, v]) => [k, v] as const)
    const reliability = init.reliability ?? 'HIGH'
    this.reliability = !['HIGH', 'MEDIUM', 'LOW'].includes(reliability)
      ? 'MEDIUM'
      : this.wordCount === 50 && reliability === 'LOW' ? 'MEDIUM' : reliability
    this.caseName = (init.caseName ?? '').replaceAll('..', '').replaceAll('/', '').replaceAll('\\', '')
    this.historyCompleteness = coerceIn(init.historyCompleteness ?? 0.0, 0.0, 1.0)
  }

  /** The constructor arguments that reproduce this instance (Kotlin `copy()` defaults). */
  toInit(): EvaluationResultInit {
    return {
      grammarScore: this.grammarScore,
      medicalAccuracy: this.medicalAccuracy,
      clinicalReasoning: this.clinicalReasoning,
      professionalism: this.professionalism,
      fluencyScore: this.fluencyScore,
      summaryFeedback: this.summaryFeedback,
      soapNote: this.soapNote,
      corrections: this.corrections,
      rawCorrectionsJson: this.rawCorrectionsJson,
      wordCount: this.wordCount,
      wpm: this.wpm,
      fillerRate: this.fillerRate,
      checklistChecked: this.checklistChecked,
      reliability: this.reliability,
      analysisDomain: this.analysisDomain,
      caseName: this.caseName,
      evaluationLocked: this.evaluationLocked,
      checklistResultsJson: this.checklistResultsJson,
      historyCompleteness: this.historyCompleteness,
      iceElicited: this.iceElicited,
      empathyMarkersJson: this.empathyMarkersJson,
      ankiCardsJson: this.ankiCardsJson,
      shadowingItemsJson: this.shadowingItemsJson,
      commitmentResultsJson: this.commitmentResultsJson,
      referenceSoap: this.referenceSoap,
      fluencyMetrics: this.fluencyMetrics,
      intelligibility: this.intelligibility,
      reliabilityBadge: this.reliabilityBadge,
      followUpFeedbackJson: this.followUpFeedbackJson,
      isTypedDemo: this.isTypedDemo,
      misconceptionReviewJson: this.misconceptionReviewJson,
      nursingScorecardJson: this.nursingScorecardJson,
    }
  }

  /** Kotlin `copy(...)`: re-runs the constructor, so normalization applies to the new values too. */
  copy(overrides: Partial<EvaluationResultInit> = {}): EvaluationResult {
    return new EvaluationResult({ ...this.toInit(), ...overrides })
  }

  equals(other: unknown): boolean {
    if (this === other) return true
    if (!(other instanceof EvaluationResult)) return false
    const a = this.toInit() as unknown as Record<string, unknown>
    const b = other.toInit() as unknown as Record<string, unknown>
    return Object.keys(a).every((k) => ktEquals(a[k], b[k]))
  }
}

/** MainViewModel.kt:7713 DemoTourStatus — show_demo_next_dialog inputs. */
export interface DemoTourStatus {
  doneCount: number
  totalCount: number
  tourComplete: boolean
  recap: TourRecapStats
  everyday: boolean
}

/** MainViewModel.kt:7721 */
export interface SessionReflectionUiState {
  sessionId: number | null
  autoPromptReason: ReflectionPromptReason | null
  selectedFeeling: SessionFeeling | null
}

export function sessionReflectionUiState(init: Partial<SessionReflectionUiState> = {}): SessionReflectionUiState {
  return { sessionId: null, autoPromptReason: null, selectedFeeling: null, ...init }
}

/** MainViewModel.kt:7727 */
export interface DeepClinicalReviewUiState {
  loadingKey: string | null
  errorKey: string | null
  errorMessage: string | null
}

export function deepClinicalReviewUiState(init: Partial<DeepClinicalReviewUiState> = {}): DeepClinicalReviewUiState {
  return { loadingKey: null, errorKey: null, errorMessage: null, ...init }
}

/** MainViewModel.kt:7733 sealed class PostSessionMoment — one retention moment after a session. */
export type PostSessionMoment =
  | { kind: 'MilestoneMoment'; milestones: Milestone[]; stats: LifetimeStats }
  | { kind: 'Toast'; content: ToastContent }
