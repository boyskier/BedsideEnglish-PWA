// Port of ui/MainViewModel.kt — the shell slice (SHELL_NAVIGATION.md §6): every StateFlow the
// root router reads and the small ops it calls. The rest of the ViewModel (session lifecycle,
// analysis, SRS, backup, …) is ported per docs/ux/VM_OPERATIONS_A/B.md into this class as the
// matching screens land; until then those entry points go through `SessionRuntime`, and the
// ops that only delegate carry no `@android` marker.
import { MutableStateFlow, type StateFlow } from '@/state/flow'
import { ktIsBlank } from '@/lib/kt'
import type { Repository } from '@/data/Repository'
import { PracticeExperience } from '@/domain/ui/PracticeExperience'
import {
  MAX_SHARED_IMPORT_CHARS, activeSessionState, backupUiState, BackupOperation, normalizeVoiceBackend,
  realBackendForSavedCredentials, type ActiveSessionState, type BackupUiState, type DemoTourStatus,
  type EvaluationResult, type KmleCpxResult,
} from '@/domain/ui/MainViewModelModels'
import { ErrorDialog, type ErrorDialogContent } from '@/domain/analysis/ErrorDialog'
import { Telemetry } from '@/domain/analysis/Telemetry'
import { DemoTour } from '@/domain/analysis/DemoTour'
import {
  USAGE_ANALYTICS_SETTING_KEY,
  isUsageAnalyticsEnabled,
  setUsageAnalyticsEnabled,
} from '@/pwa/usageAnalytics'
import type { Launch as PresentationLaunch } from '@/domain/analysis/PresentationBuilder'
// ONB section imports
import { ktTrim, toDoubleOrNull, toIntOrNull } from '@/lib/kt'
import { normalizeLanguageCode } from '@/domain/ui/I18n'
import { ModelsFetcher, ProviderStatus, providerVerificationResult, type ProviderVerificationResult } from '@/domain/api/ModelsFetcher'
import { Job } from '@/domain/api/KtCoroutines'
import { IllegalArgumentException, isCancellation } from '@/domain/api/JvmExceptions'
import { clampOnboardingStep, type ProviderKeyVerifier } from '@/state/onboardingSupport'
// HOME port (docs/ux/HOME.md)
import type { ApiUsageEventEntity, DebriefCommitmentEntity, ErrorItemEntity, SessionEntity } from '@/domain/db/Entities'
import { buildDashboardAnalysis, localIsoFormat, type DashboardAnalysisState } from '@/domain/ui/DashboardAnalysis'
import { KmleCpx } from '@/domain/analysis/KmleCpx'
import { SayItProgressTracker, type SayItPhraseProgress } from '@/domain/analysis/SayItProgressTracker'
import { REVIEW_MIN_TARGETS, ReviewBuilder } from '@/domain/analysis/ReviewBuilder'
import { toAnalysisMaps } from '@/domain/analysis/SessionMapper'
import { JSONArray } from '@/lib/orgjson'
// LIVE section imports
import { LiveSessionRuntime, type LiveRepository, type LiveSessionDeps } from '@/state/live/LiveSessionRuntime'
import { SceneTransitionGate, type SceneTransitionProposal } from '@/domain/voice/SceneTransition'
import { SessionEndReason } from '@/domain/db/SessionRecovery'
import type { PostSessionMoment, RelayFactCard } from '@/domain/ui/MainViewModelModels'
// PRAC port (docs/ux/PRACTICE.md)
import type { ListeningAttemptEntity, SessionCostSample } from '@/domain/db/Entities'
import { EncounterCaseTagStore, type EncounterCaseTag, type EncounterCaseTagsByCase } from '@/domain/ui/EncounterCaseTags'
import { CUSTOM_PRACTICE_PROFILES_KEY, decodeCustomPracticeProfiles, encodeCustomPracticeProfiles, type CustomPracticeProfile } from '@/domain/ui/CustomPracticeProfile'
import { EverydayPhrasebook, type EverydayPhrase, type EverydayPhraseCategory } from '@/domain/analysis/EverydayPhrasebook'
import { equalsIgnoreCase } from '@/domain/api/KtStrings'
// FB section imports
import { FeedbackController, type ExportedCsv, type FeedbackDeps, type FeedbackRepository } from '@/state/feedback/FeedbackController'
import type { ProviderEvaluation, ProviderEvaluationInput } from '@/state/live/LiveSessionRuntime'
import type { CorrectionDecision, DeepClinicalReviewUiState, HistoryTriageState, SessionReflectionUiState, SrsCorrection } from '@/domain/ui/MainViewModelModels'
import type { HistoryCorrectionRecord } from '@/domain/ui/SessionEvaluationMapper'
import type { TranscriptPair } from '@/domain/analysis/SessionMapper'
import type { OpenBookAidsUsed } from '@/domain/analysis/OpenBookEngine'
import type { PhrasebookAidsUsed } from '@/domain/analysis/EverydayPhrasebook'
import type { SessionFeeling } from '@/domain/analysis/SessionReflection'
// HIST section imports
import { sessionEntity } from '@/domain/db/Entities'
import { AnalysisEngine } from '@/domain/analysis/AnalysisEngine'
import { AnalysisPromptBuilder } from '@/domain/analysis/AnalysisPromptBuilder'
import { CostTracker } from '@/domain/analysis/CostTracker'
import { EvalPromptBuilder } from '@/domain/analysis/EvalPromptBuilder'
import { FluencyMetrics } from '@/domain/analysis/FluencyMetrics'
import { Intelligibility } from '@/domain/analysis/Intelligibility'
import { ScoreDomains } from '@/domain/analysis/ScoreDomains'
import { ImportSpeakerOrder, TranscriptImportParser } from '@/domain/analysis/TranscriptImportParser'
import { toAnalysisMap, toPythonRoleTranscriptJson, toPythonRoleTranscriptMaps } from '@/domain/analysis/SessionMapper'
import { PhrasebookAidsUsed as HistPhrasebookAidsUsed } from '@/domain/analysis/EverydayPhrasebook'
import { UserBackupManager, type BackupDestination } from '@/domain/export/UserBackupManager'
import { pronunciationProviders } from '@/state/live/SessionAudio'
import { UserBackupException, UserBackupFailure } from '@/domain/export/UserBackupModels'
import { openBookAidsUsed } from '@/domain/analysis/OpenBookEngine'
import { ApiError } from '@/domain/api/ApiError'
import { DocxExporter } from '@/domain/export/DocxExporter'
import { importUiState, type ImportDomain, type ImportUiState, type ImportedCaseSpec } from '@/domain/ui/MainViewModelModels'
import { DOCX_MIME_TYPE, importedCaseSpec, type ExportedDocx } from '@/state/history/HistoryOps'
import { jsonObjectToMap, serializeTranscript } from '@/state/live/LiveSessionRuntime'
import { applyEvidenceConfidence, buildAnalysisRubricContext, parseEvaluationJson } from '@/state/feedback/ProviderAnalysis'
import { JSONObject as HistJSONObject } from '@/lib/orgjson'
/** A saved learner clip for one transcript turn (Android: File + duration; PWA: blob-store path). */
export interface LearnerClip { path: string; durationMs: number }
// SRS port (docs/ux/REVIEW_SAYIT.md)
import { JSONObject } from '@/lib/orgjson'
import type { GeminiService } from '@/domain/api/GeminiService'
import type { AzureSpeechService } from '@/domain/api/AzureSpeechService'
import { LearnerAudioStore, type LearnerAudioEncoder } from '@/domain/voice/LearnerAudioStore'
import { sniffAudioMimeType, wavLearnerAudioEncoder } from '@/domain/voice/WavLearnerAudio'
import { ATTEMPT_SAMPLE_RATE } from '@/domain/voice/AttemptRecorder'
import { AudioEffects } from '@/domain/voice/AudioEffects'
import { SayItTakeLog, sayItTake, type SayItTake } from '@/domain/analysis/SayItTakeLog'
import { MyPhrasebook, myPhrase, type MyPhrase } from '@/domain/analysis/MyPhrasebook'
import { PhrasebookLevel, type PhrasebookCard } from '@/domain/analysis/EverydayPhrasebook'
import { SpeakingAttemptJudge, type SpeakingJudgment } from '@/domain/analysis/SpeakingAttemptJudge'
import { SpokenReviewJudge } from '@/domain/analysis/SpokenReviewJudge'
import { ErrorIdentity } from '@/domain/db/ErrorIdentity'
import { PronunciationEvidencePolicy } from '@/domain/analysis/PronunciationEvidencePolicy'
import { PronunciationProgressTracker, type PronunciationProgressSummary } from '@/domain/analysis/PronunciationProgressTracker'
// LAB port (docs/ux/LABS_DEBRIEF.md)
import { LabController, type ChatTurn, type LabDeps, type LabRepository, type ListeningNarration } from '@/state/lab/LabController'
import { normalizeGeminiAnalysisModel } from '@/domain/api/GeminiService'
import { OpenBookMicPolicy, type OpenBookMicPolicy as MicPolicy } from '@/domain/analysis/OpenBookEngine'
// LIVEP port (docs/ux/LIVE_PANELS.md)
import { SessionAidsController } from '@/state/livepanels/SessionAidsController'
import type { ClosingLevel, OpenBookCard, OpenBookLevel } from '@/domain/analysis/OpenBookEngine'
// CPX port (docs/ux/KOREAN_CPX.md)
import {
  KmleCpxController, type CpxDeps, type CpxRepository, type KmleCaseRow, type KmleCompletionContext, type KmlePrefs,
  type PeerRecording,
} from '@/state/cpx/KmleCpxController'
import type { KmleCpxCommon, KmleCpxPresentation } from '@/domain/analysis/KmleCpx'
import type { KmleOsceSkill } from '@/domain/analysis/KmleOsce'

/** The settings surface of Repository.kt the shell slice needs (real Repository in the app). */
export type ShellSettings = Pick<Repository, 'getSetting' | 'setSetting' | 'hasSetting' | 'getGeminiApiKey' | 'getGeminiModel'
  | 'completeDemoOnboarding' | 'completeGeminiOnboarding'>

/** MainViewModel.kt:4784 (`doorNote` / `scope` are set by every CPX prepare op; Kotlin default scope = full). */
export interface KmleCpxLaunch {
  caseId: string
  title: string
  caseJson: string
  doorNote?: string
  scope?: string
}

/** MainViewModel.kt:4542 KmleMockExam (non-null = a circuit exists); built by `kmleMockExam()` in state/cpx. */
export interface KmleMockExam {
  id: string
  launches: KmleCpxLaunch[]
  /** Stations completed so far, in order (their session row ids). */
  sessionIds: number[]
  /** `sessionIds.size >= launches.size` */
  finished: boolean
}

/** MainViewModel.kt:1074 */
export interface FeedbackReadyEvent {
  sessionId: number
  caseName: string
}

/**
 * Entry points owned by the not-yet-ported session/demo/Korean-CPX parts of MainViewModel
 * (VM_OPERATIONS_A.md startSessionInternal, startDemoSession, startEverydayDemoSession,
 * overrideKmleItem). The shell calls them through the ViewModel.
 */
export interface SessionRuntime {
  startSessionInternal(mode: string, caseId: string, caseName: string, caseJson: string): void
  startDemoSession(demoCaseId: string): void
  startEverydayDemoSession(): void
  overrideKmleItem(sessionId: number, key: string, status: string): void
  /**
   * `finishSession()` for the active state `retrySessionAnalysis` just reloaded against the same
   * session id (so the analysis updates that row). Optional until the LIVE/FB ports land.
   */
  finishSession?(sessionId: number, session?: SessionEntity): void
}

export const NO_SESSION_RUNTIME: SessionRuntime = {
  startSessionInternal() { throw new Error('The live session runtime is not ported yet.') },
  startDemoSession() { throw new Error('The demo tour runtime is not ported yet.') },
  startEverydayDemoSession() { throw new Error('The everyday demo runtime is not ported yet.') },
  overrideKmleItem() { throw new Error('Korean CPX grading is not ported yet.') },
}

function asError(e: unknown): Error {
  return e instanceof Error ? e : new Error(String(e))
}

export class MainViewModel {
  // @android MainViewModel.uiLanguage
  /** Main-app UI is deliberately English-only (MainViewModel.kt:607; ODDITY SHELL-2). */
  readonly uiLanguage: StateFlow<string> = new MutableStateFlow('en').asStateFlow()

  private readonly _practiceExperience: MutableStateFlow<PracticeExperience | null>
  // @android MainViewModel.practiceExperience
  readonly practiceExperience: StateFlow<PracticeExperience | null>

  private readonly _geminiApiKey: MutableStateFlow<string>
  // @android MainViewModel.geminiApiKey
  readonly geminiApiKey: StateFlow<string>
  private readonly _openAiApiKey: MutableStateFlow<string>
  // @android MainViewModel.openAiApiKey
  readonly openAiApiKey: StateFlow<string>
  private readonly _geminiModel: MutableStateFlow<string>
  // @android MainViewModel.geminiModel
  readonly geminiModel: StateFlow<string>

  private readonly _onboardingCompleted: MutableStateFlow<boolean>
  // @android MainViewModel.onboardingCompleted
  readonly onboardingCompleted: StateFlow<boolean>
  private readonly _apiSetupInProgress: MutableStateFlow<boolean>
  // @android MainViewModel.apiSetupInProgress
  readonly apiSetupInProgress: StateFlow<boolean>
  private readonly _voiceBackend: MutableStateFlow<string>
  // @android MainViewModel.voiceBackend
  readonly voiceBackend: StateFlow<string>

  // Owned by the session / analysis / backup / Korean CPX ports; exposed writable to them.
  // @android MainViewModel.activeSession
  readonly _activeSession = new MutableStateFlow<ActiveSessionState>(activeSessionState())
  readonly activeSession: StateFlow<ActiveSessionState> = this._activeSession.asStateFlow()
  // @android MainViewModel.lastEvaluation
  readonly _lastEvaluation = new MutableStateFlow<EvaluationResult | null>(null)
  readonly lastEvaluation: StateFlow<EvaluationResult | null> = this._lastEvaluation.asStateFlow()
  // @android MainViewModel.lastCompletedPresentationLaunch
  readonly _lastCompletedPresentationLaunch = new MutableStateFlow<PresentationLaunch | null>(null)
  readonly lastCompletedPresentationLaunch: StateFlow<PresentationLaunch | null> = this._lastCompletedPresentationLaunch.asStateFlow()
  // @android MainViewModel.lastCompletedExamManeuvers
  readonly _lastCompletedExamManeuvers = new MutableStateFlow<string[]>([])
  readonly lastCompletedExamManeuvers = this._lastCompletedExamManeuvers.asStateFlow()
  // @android MainViewModel.lastKmleResult
  readonly _lastKmleResult = new MutableStateFlow<KmleCpxResult | null>(null)
  readonly lastKmleResult: StateFlow<KmleCpxResult | null> = this._lastKmleResult.asStateFlow()
  // @android MainViewModel.kmleMock
  readonly _kmleMock = new MutableStateFlow<KmleMockExam | null>(null)
  readonly kmleMock: StateFlow<KmleMockExam | null> = this._kmleMock.asStateFlow()
  // @android MainViewModel.kmlePeerLaunch
  readonly _kmlePeerLaunch = new MutableStateFlow<KmleCpxLaunch | null>(null)
  readonly kmlePeerLaunch: StateFlow<KmleCpxLaunch | null> = this._kmlePeerLaunch.asStateFlow()
  /** "transcribing" / "grading" while a peer recording is processed (MainViewModel.kt:4608). */
  readonly _kmlePeerStage = new MutableStateFlow<string | null>(null)
  readonly _kmlePeerError = new MutableStateFlow<string | null>(null)
  // @android MainViewModel.backupState
  readonly _backupState = new MutableStateFlow<BackupUiState>(backupUiState())
  readonly backupState: StateFlow<BackupUiState> = this._backupState.asStateFlow()
  /** Browser download is offered from the export result, avoiding a delayed synthetic click on iOS. */
  backupArchive: { bytes: Uint8Array; fileName: string } | null = null
  // @android MainViewModel.demoTourStatus
  readonly _demoTourStatus = new MutableStateFlow<DemoTourStatus | null>(null)
  readonly demoTourStatus: StateFlow<DemoTourStatus | null> = this._demoTourStatus.asStateFlow()

  /**
   * Post-session state `dismissFeedback` clears; typed loosely until the Feedback port owns
   * them (FEEDBACK.md / VM_OPERATIONS_A.md).
   */
  readonly _postSessionState = {
    correctionDecisions: new MutableStateFlow<ReadonlyMap<string, unknown>>(new Map()),
    correctionPredictions: new MutableStateFlow<ReadonlyMap<string, unknown>>(new Map()),
    lastCompletedTranscript: new MutableStateFlow<readonly unknown[]>([]),
    lastCompletedAudioClips: new MutableStateFlow<ReadonlyMap<number, unknown>>(new Map()),
    deepClinicalReview: new MutableStateFlow<unknown>(null),
    sessionReflection: new MutableStateFlow<unknown>(null),
    postSessionMoment: new MutableStateFlow<unknown>(null),
  }

  private readonly _pendingImportText = new MutableStateFlow<string | null>(null)
  // @android MainViewModel.pendingImportText
  readonly pendingImportText: StateFlow<string | null> = this._pendingImportText.asStateFlow()
  readonly _feedbackReadyEvent = new MutableStateFlow<FeedbackReadyEvent | null>(null)
  // @android MainViewModel.feedbackReadyEvent
  readonly feedbackReadyEvent: StateFlow<FeedbackReadyEvent | null> = this._feedbackReadyEvent.asStateFlow()
  private readonly _historyNavigationRequests = new MutableStateFlow(0)
  // @android MainViewModel.historyNavigationRequests
  readonly historyNavigationRequests: StateFlow<number> = this._historyNavigationRequests.asStateFlow()
  private readonly _uiError = new MutableStateFlow<ErrorDialogContent | null>(null)
  // @android MainViewModel.uiError
  readonly uiError: StateFlow<ErrorDialogContent | null> = this._uiError.asStateFlow()

  /**
   * `injectedRuntime` is the test seam for the session entry points. Omitted, the ViewModel's own
   * live session runtime (LiveSessionRuntime, the ported MainViewModel session lifecycle) serves them.
   */
  constructor(private readonly repository: ShellSettings, private readonly injectedRuntime: SessionRuntime | null = null) {
    this._practiceExperience = new MutableStateFlow(PracticeExperience.fromStorage(repository.getSetting(PracticeExperience.SETTING_KEY, '')))
    this.practiceExperience = this._practiceExperience.asStateFlow()
    this._geminiApiKey = new MutableStateFlow(repository.getGeminiApiKey())
    this.geminiApiKey = this._geminiApiKey.asStateFlow()
    this._openAiApiKey = new MutableStateFlow(repository.getSetting('openai_api_key', ''))
    this.openAiApiKey = this._openAiApiKey.asStateFlow()
    this._geminiModel = new MutableStateFlow(repository.getGeminiModel())
    this.geminiModel = this._geminiModel.asStateFlow()
    this._onboardingCompleted = new MutableStateFlow(this.loadInitialOnboardingCompleted())
    this.onboardingCompleted = this._onboardingCompleted.asStateFlow()
    this._apiSetupInProgress = new MutableStateFlow(repository.getSetting('api_setup_in_progress', 'false') === 'true')
    this.apiSetupInProgress = this._apiSetupInProgress.asStateFlow()

    const stored = normalizeVoiceBackend(repository.getSetting('voice_backend', 'gemini'))
    const initialVoiceBackend = realBackendForSavedCredentials(
      repository.getSetting('voice_backend', 'gemini'), repository.getGeminiApiKey(), repository.getSetting('openai_api_key', ''))
    if (initialVoiceBackend !== stored) repository.setSetting('voice_backend', initialVoiceBackend)
    this._voiceBackend = new MutableStateFlow(initialVoiceBackend)
    this.voiceBackend = this._voiceBackend.asStateFlow()

    // MainViewModel init: the error dialog redacts the credentials configured on this install.
    ErrorDialog.installSecretProvider(() => [
      this._geminiApiKey.value, this._openAiApiKey.value, repository.getSetting('claude_api_key', ''),
      repository.getSetting('azure_speech_key', ''),
    ])
    this._nativeExplanationsEnabled = new MutableStateFlow(repository.getSetting('native_explanations_enabled', 'false') === 'true')
    this.nativeExplanationsEnabled = this._nativeExplanationsEnabled.asStateFlow()
    this._guidedModeEnabled = new MutableStateFlow(repository.getSetting('guided_mode_enabled', 'true') === 'true')
    this.guidedModeEnabled = this._guidedModeEnabled.asStateFlow()
    this._openBookEnabled = new MutableStateFlow(repository.getSetting('open_book_enabled', 'true') === 'true')
    this.openBookEnabled = this._openBookEnabled.asStateFlow()
    this._openBookMicPolicy = new MutableStateFlow<MicPolicy>(OpenBookMicPolicy.of(
      repository.getSetting('open_book_mic_policy', '') ||
      (repository.getSetting('open_book_auto_mute', 'true') === 'false' ? 'never' : 'reading')))
    this.openBookMicPolicy = this._openBookMicPolicy.asStateFlow()
    const savedUsageAnalytics = repository.getSetting(USAGE_ANALYTICS_SETTING_KEY, '').trim()
    if (savedUsageAnalytics) {
      setUsageAnalyticsEnabled(!['false', '0', 'denied', 'off'].includes(savedUsageAnalytics.toLowerCase()))
    }
  }

  /**
   * MainViewModel.kt:616 — older installs predate `onboarding_completed`; a configured key or an
   * intentional demo/mock backend counts as onboarded, and the inference is persisted once.
   */
  private loadInitialOnboardingCompleted(): boolean {
    const repo = this.repository
    if (repo.hasSetting('onboarding_completed')) return repo.getSetting('onboarding_completed', 'false') === 'true'
    const inferred = !ktIsBlank(repo.getGeminiApiKey()) ||
      !ktIsBlank(repo.getSetting('openai_api_key', '')) ||
      ['demo', 'mock'].includes(normalizeVoiceBackend(repo.getSetting('voice_backend', 'gemini')))
    repo.setSetting('onboarding_completed', String(inferred))
    return inferred
  }

  // @android MainViewModel.updatePracticeExperience
  updatePracticeExperience(experience: PracticeExperience): void {
    this.repository.setSetting(PracticeExperience.SETTING_KEY, PracticeExperience.storageValue(experience))
    this._practiceExperience.value = experience
  }

  // @android MainViewModel.updateVoiceBackend
  updateVoiceBackend(backend: string): void {
    const normalized = normalizeVoiceBackend(backend)
    this.repository.setSetting('voice_backend', normalized)
    this._voiceBackend.value = normalized
  }

  /** Called by the onboarding/Preferences key ports after they persist a key. */
  reflectApiKeys(): void {
    this._geminiApiKey.value = this.repository.getGeminiApiKey()
    this._openAiApiKey.value = this.repository.getSetting('openai_api_key', '')
    this._geminiModel.value = this.repository.getGeminiModel()
  }

  /** MainViewModel.kt:1470 reflectOnboardingCompleted — called by the onboarding port. */
  reflectOnboardingCompleted(): void {
    this._onboardingCompleted.value = true
    this._apiSetupInProgress.value = false
  }

  // @android MainViewModel.openApiSetup
  openApiSetup(): void {
    this.repository.setSetting('api_setup_in_progress', 'true')
    this._apiSetupInProgress.value = true
  }

  // @android MainViewModel.closeApiSetup
  closeApiSetup(): void {
    this.repository.setSetting('api_setup_in_progress', 'false')
    this._apiSetupInProgress.value = false
  }

  // @android MainViewModel.isCoachPrimerSeen
  isCoachPrimerSeen(key: string): boolean {
    return this.repository.getSetting(key, 'false') === 'true'
  }

  // @android MainViewModel.markCoachPrimerSeen
  markCoachPrimerSeen(key: string): void {
    this.repository.setSetting(key, 'true')
  }

  // @android MainViewModel.setPracticeReminderEnabled
  setPracticeReminderEnabled(enabled: boolean): void {
    this.repository.setSetting('practice_reminder_enabled', enabled ? 'true' : 'false')
  }

  // @android MainViewModel.dismissUiError
  dismissUiError(): void {
    this._uiError.value = null
  }

  // @android MainViewModel.handleUiException
  /** Log + telemetry-count + (once per unique error) surface the friendly recoverable dialog. */
  handleUiException(source: string, throwable: unknown): void {
    const error = asError(throwable)
    console.error(`UI error while ${source}`, error)
    try { Telemetry.trackError(`ui:${source}`, error) } catch { /* telemetry must never affect the app */ }
    const content = ErrorDialog.handle(source, error)
    if (content) this._uiError.value = content
  }

  // @android MainViewModel.startSession
  /**
   * MainViewModel.kt:2205 — the single session-start entry point, wrapped so a setup failure
   * shows the recoverable dialog instead of silently doing nothing.
   */
  startSession(mode: string, caseId: string, caseName: string, caseJson: string): void {
    try {
      this.runtime.startSessionInternal(mode, caseId, caseName, caseJson)
    } catch (e) {
      this.handleUiException('starting the session', e)
    }
  }

  startDemoSession(demoCaseId: string): void {
    this.runtime.startDemoSession(demoCaseId)
  }

  startEverydayDemoSession(): void {
    try {
      this.runtime.startEverydayDemoSession()
    } catch (e) {
      this.handleUiException('preparing the everyday English demo', e)
    }
  }

  /** Korean CPX verdict override: the CPX port's implementation, or the injected test runtime. */
  overrideKmleItem(sessionId: number, key: string, status: string): void {
    if (this.injectedRuntime != null && !(this.injectedRuntime instanceof LiveSessionRuntime)) {
      this.injectedRuntime.overrideKmleItem(sessionId, key, status)
      return
    }
    void this.cpx.overrideKmleItem(sessionId, key, status)
  }

  // @android MainViewModel.dismissDemoTourStatus
  dismissDemoTourStatus(): void {
    this._demoTourStatus.value = null
  }

  // @android MainViewModel.recordDemoDecision
  recordDemoDecision(choice: string): void {
    DemoTour.markDecisionShown(choice, (key, value) => this.repository.setSetting(key, value))
  }

  // @android MainViewModel.getCompletedDemoCaseIds
  getCompletedDemoCaseIds(): string[] {
    return DemoTour.getCompletedDemoCases(() => this.repository.getSetting('demo_cases_completed', ''))
  }

  // @android MainViewModel.dismissFeedback
  /** Leave the post-session flow without treating an already-finished session as active. */
  dismissFeedback(): void {
    const s = this._postSessionState
    this._lastEvaluation.value = null
    s.correctionDecisions.value = new Map()
    s.correctionPredictions.value = new Map()
    s.lastCompletedTranscript.value = []
    s.lastCompletedAudioClips.value = new Map()
    this._lastCompletedPresentationLaunch.value = null
    this._lastCompletedExamManeuvers.value = []
    s.deepClinicalReview.value = null
    s.sessionReflection.value = null
    s.postSessionMoment.value = null
    this._demoTourStatus.value = null
  }

  // @android MainViewModel.dismissKmleResult
  dismissKmleResult(): void {
    this._lastKmleResult.value = null
  }

  // @android MainViewModel.closeKmlePeer
  /** Refused while a recording is being transcribed/graded. */
  closeKmlePeer(): void {
    if (this._kmlePeerStage.value != null) return
    this._kmlePeerLaunch.value = null
    this._kmlePeerError.value = null
  }

  // @android MainViewModel.consumeFeedbackReadyEvent
  consumeFeedbackReadyEvent(): void {
    this._feedbackReadyEvent.value = null
  }

  // @android MainViewModel.requestHistoryNavigation
  requestHistoryNavigation(): void {
    this._historyNavigationRequests.value = this._historyNavigationRequests.value + 1
  }

  // @android MainViewModel.receiveSharedText
  /** Share-target hand-off: blank ignored; capped at 100,000 characters. */
  receiveSharedText(text: string): void {
    if (ktIsBlank(text)) return
    // Kotlin `take(n)` counts UTF-16 code units, like String.slice.
    this._pendingImportText.value = text.slice(0, MAX_SHARED_IMPORT_CHARS)
  }

  // @android MainViewModel.consumePendingImportText
  consumePendingImportText(): void {
    this._pendingImportText.value = null
  }

  // ==== ONB onboarding — owned by docs/ux/ONB port; add members only inside this section ====
  // MainViewModel.kt L534-L609 (provider verification, nativeLanguage), L639-L642 (onboardingStep),
  // L894-L903 (englishFirstIntroSeen), L1471-L1523 (onboarding completion), L5690-L5719 (demo
  // tour status after a demo session). ONBOARDING.md §3.2 / §6.

  /**
   * `ModelsFetcher.verifyAndFetchModels` seam. The PWA has no provider gateway yet: the default
   * goes through the installed HttpTransport (NO_NETWORK_TRANSPORT until one is installed, which
   * reports ERROR — never a fake VERIFIED). Tests replace it with a fake.
   */
  providerKeyVerifier: ProviderKeyVerifier = {
    verifyAndFetchModels: (provider, key, job) => ModelsFetcher.shared.withJob(job).verifyAndFetchModels(provider, key),
  }

  readonly _providerStatusMap = new MutableStateFlow<ReadonlyMap<string, ProviderVerificationResult>>(new Map())
  // @android MainViewModel.providerStatusMap
  readonly providerStatusMap: StateFlow<ReadonlyMap<string, ProviderVerificationResult>> = this._providerStatusMap.asStateFlow()
  // Only the newest verification attempt for a provider may update the UI: a late success for an
  // old key must never unlock the new one.
  private readonly providerVerificationJobs = new Map<string, Job>()
  private readonly verifiedProviderKeys = new Map<string, string>()

  private readonly _analysisModelsMap = new MutableStateFlow<ReadonlyMap<string, readonly string[]>>(new Map([
    ['gemini', ['gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-3.1-pro-preview', 'gemini-2.5-pro', 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-2.5-flash-lite']],
    ['openai', ['gpt-5.1', 'gpt-5.6-sol', 'gpt-5.6-luna']],
    ['claude', ['claude-sonnet-5', 'claude-opus-4-8', 'claude-haiku-4-5']],
  ]))
  // @android MainViewModel.analysisModelsMap
  readonly analysisModelsMap: StateFlow<ReadonlyMap<string, readonly string[]>> = this._analysisModelsMap.asStateFlow()
  private readonly _voiceModelsMap = new MutableStateFlow<ReadonlyMap<string, readonly string[]>>(new Map([
    ['gemini', ['gemini-3.8-live', 'gemini-3.8-live-extended-thinking', 'gemini-3.1-flash-live-preview']],
    ['openai', ['gpt-realtime-2.1', 'gpt-4o-realtime-preview']],
  ]))
  // @android MainViewModel.voiceModelsMap
  readonly voiceModelsMap: StateFlow<ReadonlyMap<string, readonly string[]>> = this._voiceModelsMap.asStateFlow()

  private setProviderStatus(provider: string, result: ProviderVerificationResult): void {
    this._providerStatusMap.value = new Map([...this._providerStatusMap.value, [provider, result]])
  }

  // @android MainViewModel.verifyProviderKey
  /** MainViewModel.kt:563 — cancel the older job, VERIFYING, then only the newest result lands. */
  verifyProviderKey(provider: string, draftKey: string | null = null): void {
    const cleanProvider = ktTrim(provider).toLowerCase()
    const key = draftKey != null ? ktTrim(draftKey) : this.onboardingApiKeyForBackend(cleanProvider)
    this.providerVerificationJobs.get(cleanProvider)?.cancel()
    this.providerVerificationJobs.delete(cleanProvider)
    this.verifiedProviderKeys.delete(cleanProvider)

    if (ktIsBlank(key)) {
      this.setProviderStatus(cleanProvider, providerVerificationResult(ProviderStatus.NOT_SET))
      return
    }

    const job = new Job()
    this.providerVerificationJobs.set(cleanProvider, job)
    this.setProviderStatus(cleanProvider, providerVerificationResult(ProviderStatus.VERIFYING))
    void (async () => {
      let result: ProviderVerificationResult
      try {
        result = await this.providerKeyVerifier.verifyAndFetchModels(cleanProvider, key, job)
      } catch (e) {
        if (isCancellation(e)) return
        throw e
      }
      // viewModelScope.launch: a cancelled job never reaches the state updates below.
      if (!job.isActive) return
      if (result.status === ProviderStatus.VERIFIED) this.verifiedProviderKeys.set(cleanProvider, key)
      else this.verifiedProviderKeys.delete(cleanProvider)
      this.setProviderStatus(cleanProvider, result)
      if (result.status === ProviderStatus.VERIFIED && result.availableModels.length > 0) {
        const analysisFiltered = ModelsFetcher.filterAnalysisModels(cleanProvider, result.availableModels)
        const voiceFiltered = ModelsFetcher.filterLiveVoiceModels(cleanProvider, result.availableModels)
        if (analysisFiltered.length > 0) this._analysisModelsMap.value = new Map([...this._analysisModelsMap.value, [cleanProvider, analysisFiltered]])
        if (voiceFiltered.length > 0) this._voiceModelsMap.value = new Map([...this._voiceModelsMap.value, [cleanProvider, voiceFiltered]])
      }
    })().catch((e: unknown) => this.handleUiException('verifying the API key', e))
  }

  // @android MainViewModel.clearProviderVerification
  clearProviderVerification(provider: string): void {
    const cleanProvider = ktTrim(provider).toLowerCase()
    this.providerVerificationJobs.get(cleanProvider)?.cancel()
    this.providerVerificationJobs.delete(cleanProvider)
    this.verifiedProviderKeys.delete(cleanProvider)
    const next = new Map(this._providerStatusMap.value)
    next.delete(cleanProvider)
    this._providerStatusMap.value = next
  }

  /** MainViewModel.kt:1523 getApiKeyForBackend (the saved key a draft-less verification checks). */
  private onboardingApiKeyForBackend(backend: string): string {
    switch (backend) {
      case 'claude': return ktTrim(this.repository.getSetting('claude_api_key', ''))
      case 'openai': return ktTrim(this.repository.getSetting('openai_api_key', ''))
      case 'gemini': return this.repository.getGeminiApiKey()
      default: return ''
    }
  }

  /** `normalizeLanguageCode(Locale.getDefault().language)` — the browser language here. */
  private readonly defaultDeviceLanguage = normalizeLanguageCode(globalThis.navigator?.language ?? 'en')

  /**
   * The Kotlin initializers read these settings at construction. A class-field initializer here
   * runs before the `repository` parameter property is assigned, so the section creates them on
   * first access instead (nothing writes these keys between construction and first read).
   */
  private onbFlows: {
    nativeLanguage: MutableStateFlow<string>; nativeLanguageView: StateFlow<string>
    onboardingStep: MutableStateFlow<number>; onboardingStepView: StateFlow<number>
    englishFirstIntroSeen: MutableStateFlow<boolean>; englishFirstIntroSeenView: StateFlow<boolean>
  } | null = null

  private get onb() {
    if (this.onbFlows == null) {
      const repo = this.repository
      const nativeLanguage = new MutableStateFlow(repo.getSetting('native_language', this.defaultDeviceLanguage))
      // Non-sensitive checkpoint only. API-key drafts are deliberately never persisted here.
      const onboardingStep = new MutableStateFlow(clampOnboardingStep(toIntOrNull(repo.getSetting('onboarding_step', '0')) ?? 0))
      const englishFirstIntroSeen = new MutableStateFlow(repo.getSetting('english_first_intro_seen', 'false') === 'true')
      this.onbFlows = {
        nativeLanguage, nativeLanguageView: nativeLanguage.asStateFlow(),
        onboardingStep, onboardingStepView: onboardingStep.asStateFlow(),
        englishFirstIntroSeen, englishFirstIntroSeenView: englishFirstIntroSeen.asStateFlow(),
      }
    }
    return this.onbFlows
  }

  // @android MainViewModel.nativeLanguage
  get nativeLanguage(): StateFlow<string> { return this.onb.nativeLanguageView }

  // @android MainViewModel.onboardingStep
  get onboardingStep(): StateFlow<number> { return this.onb.onboardingStepView }

  // @android MainViewModel.updateOnboardingStep
  updateOnboardingStep(step: number): void {
    const safeStep = clampOnboardingStep(step)
    this.repository.setSetting('onboarding_step', String(safeStep))
    this.onb.onboardingStep.value = safeStep
  }

  /** MainViewModel.kt:1471 reflectOnboardingCompleted (the step reset is the part the shell slice lacks). */
  private reflectOnboardingDone(): void {
    this.onb.onboardingStep.value = 0
    this.reflectOnboardingCompleted()
  }

  // @android MainViewModel.completeOnboardingWithDemo
  /** Finish first run without credentials while preserving the fully local scripted tour. */
  completeOnboardingWithDemo(nativeLanguage: string): void {
    this.clearProviderVerification('gemini')
    this.repository.completeDemoOnboarding(nativeLanguage)
    this.onb.nativeLanguage.value = nativeLanguage
    this._voiceBackend.value = 'demo'
    this.reflectOnboardingDone()
  }

  // @android MainViewModel.completeOnboardingWithGeminiKey
  /**
   * Persist a key only after the onboarding UI has verified that exact draft. Throws
   * IllegalArgumentException (Kotlin `require`) for a blank or unverified key.
   */
  completeOnboardingWithGeminiKey(key: string, nativeLanguage: string): void {
    const cleanKey = ktTrim(key)
    if (ktIsBlank(cleanKey)) throw new IllegalArgumentException('A Gemini API key is required')
    if (this.verifiedProviderKeys.get('gemini') !== cleanKey) throw new IllegalArgumentException('The current Gemini API key has not been verified')
    this.repository.completeGeminiOnboarding(cleanKey, nativeLanguage)
    this._geminiApiKey.value = cleanKey
    this.onb.nativeLanguage.value = nativeLanguage
    this._voiceBackend.value = 'gemini'
    this.reflectOnboardingDone()
  }

  // Shown once, on the learner's first Patient Encounter (reframes it as English speaking practice).
  // @android MainViewModel.englishFirstIntroSeen
  get englishFirstIntroSeen(): StateFlow<boolean> { return this.onb.englishFirstIntroSeenView }

  // @android MainViewModel.markEnglishFirstIntroSeen
  markEnglishFirstIntroSeen(): void {
    if (this.onb.englishFirstIntroSeen.value) return
    this.repository.setSetting('english_first_intro_seen', 'true')
    this.onb.englishFirstIntroSeen.value = true
  }

  /**
   * MainViewModel.kt:5690-5719, the keyless-demo slice of `finishSession` (the LIVE port calls
   * this once a `voice_backend == "demo"` session is saved): mark the scripted patient played and
   * publish the DemoNextDialog status unless a same-day "decide later" (C) suppresses it
   * (ODDITY ONB-7). `sessions` = `repository.getAllSessionsList()`.
   */
  recordDemoSessionFinished(realCaseId: string, analysisDomain: string, mayPresentFeedback: boolean, sessions: readonly SessionEntity[], today?: string): void {
    const demoCaseId = DemoTour.demoCaseIdForRealCaseId(realCaseId)
    if (demoCaseId != null) {
      DemoTour.markDemoCaseCompleted(
        demoCaseId,
        () => this.repository.getSetting('demo_cases_completed', ''),
        (v) => this.repository.setSetting('demo_cases_completed', v),
      )
    }
    const completed = DemoTour.getCompletedDemoCases(() => this.repository.getSetting('demo_cases_completed', ''))
    const [done, total] = DemoTour.tourProgress(completed)
    const tourComplete = DemoTour.isTourComplete(completed)
    const recap = DemoTour.tourRecapStats(sessions)
    const showDecision = DemoTour.shouldAutoShowDecision((key, def) => this.repository.getSetting(key, def), today)
    if (mayPresentFeedback && showDecision) {
      this._demoTourStatus.value = { doneCount: done, totalCount: total, tourComplete, recap, everyday: analysisDomain === 'everyday' }
    }
  }
  // ==== end ONB ====

  // ==== HOME dashboard — owned by docs/ux/HOME port; add members only inside this section ====
  //
  // The Room-backed StateFlows Home reads (MainViewModel.kt:457-492) plus the Home settings state
  // and ops. Built lazily on first read so the constructor (and the shell's settings-only test
  // doubles) stay unchanged; with a settings-only repository the lists stay empty.

  /** Wall clock for the dashboard analysis (`Date()` / `LocalDate.now()`); injectable for tests. */
  homeClock: () => Date = () => new Date()

  private _homeFlows: {
    sessions: MutableStateFlow<SessionEntity[]>
    apiUsageEvents: MutableStateFlow<ApiUsageEventEntity[]>
    errorItems: MutableStateFlow<ErrorItemEntity[]>
    commitments: MutableStateFlow<DebriefCommitmentEntity[]>
    dashboardAnalysis: MutableStateFlow<DashboardAnalysisState>
  } | null = null

  /** The Room DAO surface Home needs; absent on the shell's settings-only doubles. */
  private get homeRepository(): Partial<Pick<Repository,
    'sessions' | 'apiUsageEvents' | 'errorItems' | 'commitments' | 'loadAssetFile' | 'getDueErrorItems' |
    'getAllActiveErrorItems' | 'getAllSessionsList'>> {
    return this.repository as ShellSettings & Partial<Repository>
  }

  private homeFlows() {
    if (this._homeFlows) return this._homeFlows
    const repo = this.homeRepository
    const collect = <T>(flow: { subscribe(c: (v: T) => void, onError?: (e: unknown) => void): unknown } | undefined, into: MutableStateFlow<T>) => {
      flow?.subscribe((v) => { into.value = v }, (e) => console.error('Home flow failed', e))
    }
    const flows = {
      sessions: new MutableStateFlow<SessionEntity[]>([]),
      apiUsageEvents: new MutableStateFlow<ApiUsageEventEntity[]>([]),
      errorItems: new MutableStateFlow<ErrorItemEntity[]>([]),
      commitments: new MutableStateFlow<DebriefCommitmentEntity[]>([]),
      // stateIn(..., initialValue = buildDashboardAnalysis(emptyList(), emptyList(), emptyList()))
      dashboardAnalysis: new MutableStateFlow<DashboardAnalysisState>(buildDashboardAnalysis([], [], [], this.homeClock())),
    }
    this._homeFlows = flows
    // Korean CPX rows are graded on another scale; every English surface reads `sessions` without them.
    const allSessions = new MutableStateFlow<SessionEntity[]>([])
    allSessions.subscribe((rows) => {
      flows.sessions.value = rows.filter((it) => !KmleCpx.isKmleSession(it.mode, it.analysisDomain))
    })
    collect(repo.sessions, allSessions)
    collect(repo.apiUsageEvents, flows.apiUsageEvents)
    collect(repo.errorItems, flows.errorItems)
    collect(repo.commitments, flows.commitments)
    // combine(englishSessionRows, errorItems, commitments).mapLatest { withContext(Default) { build… } }:
    // recomputed off the emitting call stack, and a newer snapshot supersedes a pending one.
    let generation = 0
    const recompute = () => {
      const mine = ++generation
      void Promise.resolve().then(() => {
        if (mine !== generation) return
        flows.dashboardAnalysis.value = buildDashboardAnalysis(
          flows.sessions.value, flows.errorItems.value, flows.commitments.value, this.homeClock())
      })
    }
    flows.sessions.subscribe(recompute)
    flows.errorItems.subscribe(recompute)
    flows.commitments.subscribe(recompute)
    return flows
  }

  // @android MainViewModel.sessions
  /** English session rows, newest first (Korean CPX rows excluded; MainViewModel.kt:457-460). */
  get sessions(): StateFlow<SessionEntity[]> { return this.homeFlows().sessions }

  // @android MainViewModel.apiUsageEvents
  get apiUsageEvents(): StateFlow<ApiUsageEventEntity[]> { return this.homeFlows().apiUsageEvents }

  // @android MainViewModel.errorItems
  get errorItems(): StateFlow<ErrorItemEntity[]> { return this.homeFlows().errorItems }

  // @android MainViewModel.commitments
  get commitments(): StateFlow<DebriefCommitmentEntity[]> { return this.homeFlows().commitments }

  // @android MainViewModel.dashboardAnalysis
  get dashboardAnalysis(): StateFlow<DashboardAnalysisState> { return this.homeFlows().dashboardAnalysis }
  /** Writable handle for tests of the "analysis not yet recomputed" window (UX-HOME-077). */
  get _dashboardAnalysis(): MutableStateFlow<DashboardAnalysisState> { return this.homeFlows().dashboardAnalysis }

  private _importCardDismissedFlow: MutableStateFlow<boolean> | null = null
  private get _importCardDismissed(): MutableStateFlow<boolean> {
    return this._importCardDismissedFlow ??= new MutableStateFlow(this.repository.getSetting('import_card_dismissed', 'false') === 'true')
  }
  // @android MainViewModel.importCardDismissed
  get importCardDismissed(): StateFlow<boolean> { return this._importCardDismissed }

  // @android MainViewModel.setImportCardDismissed
  setImportCardDismissed(dismissed: boolean): void {
    this.repository.setSetting('import_card_dismissed', dismissed ? 'true' : 'false')
    this._importCardDismissed.value = dismissed
  }

  private _dismissedRecoveryFlow: MutableStateFlow<ReadonlySet<number>> | null = null
  private get _dismissedRecoverySessionIds(): MutableStateFlow<ReadonlySet<number>> {
    if (this._dismissedRecoveryFlow) return this._dismissedRecoveryFlow
    // split(',').mapNotNull { it.toIntOrNull() }.toSet()
    const ids = this.repository.getSetting('dismissed_recovery_session_ids', '').split(',')
      .filter((it) => /^[+-]?\d+$/.test(it)).map((it) => Number(it))
      .filter((n) => Number.isSafeInteger(n) && n >= -2147483648 && n <= 2147483647)
    return this._dismissedRecoveryFlow = new MutableStateFlow<ReadonlySet<number>>(new Set(ids))
  }
  // @android MainViewModel.dismissedRecoverySessionIds
  get dismissedRecoverySessionIds(): StateFlow<ReadonlySet<number>> { return this._dismissedRecoverySessionIds }

  // @android MainViewModel.dismissRecoverySessionCard
  /** Hides one unfinished-session recovery prompt without deleting its saved session. */
  dismissRecoverySessionCard(sessionId: number): void {
    const dismissed = new Set(this._dismissedRecoverySessionIds.value)
    dismissed.add(sessionId)
    this.repository.setSetting('dismissed_recovery_session_ids', [...dismissed].sort((a, b) => a - b).join(','))
    this._dismissedRecoverySessionIds.value = dismissed
  }

  private _openedInsightGroupsFlow: MutableStateFlow<ReadonlySet<string>> | null = null
  private get _openedInsightGroups(): MutableStateFlow<ReadonlySet<string>> {
    return this._openedInsightGroupsFlow ??= new MutableStateFlow<ReadonlySet<string>>(new Set(
      this.repository.getSetting('opened_insight_groups', '').split(',').map((it) => it.trim()).filter((it) => it.length > 0)))
  }
  // @android MainViewModel.openedInsightGroups
  /** Home insight groups the learner has expanded at least once (retires each group's hint line). */
  get openedInsightGroups(): StateFlow<ReadonlySet<string>> { return this._openedInsightGroups }

  // @android MainViewModel.markInsightGroupOpened
  markInsightGroupOpened(groupKey: string): void {
    if (this._openedInsightGroups.value.has(groupKey)) return
    const opened = new Set(this._openedInsightGroups.value)
    opened.add(groupKey)
    // Kotlin `sorted()` on strings: UTF-16 code-unit order, like the default JS sort.
    this.repository.setSetting('opened_insight_groups', [...opened].sort().join(','))
    this._openedInsightGroups.value = opened
  }

  private _sayItProgressFlow: MutableStateFlow<ReadonlyMap<string, SayItPhraseProgress>> | null = null
  /** Writable for the Say It port (REVIEW_SAYIT.md), which records judgments into it. */
  get _sayItProgress(): MutableStateFlow<ReadonlyMap<string, SayItPhraseProgress>> {
    return this._sayItProgressFlow ??= new MutableStateFlow<ReadonlyMap<string, SayItPhraseProgress>>(
      SayItProgressTracker.read(this.repository.getSetting(SayItProgressTracker.SETTING_KEY, '{}')))
  }
  // @android MainViewModel.sayItProgress
  get sayItProgress(): StateFlow<ReadonlyMap<string, SayItPhraseProgress>> { return this._sayItProgress }

  // @android MainViewModel.loadAsset
  /** Repository.loadAssetFile: the asset text, or "" when it cannot be read (never throws). */
  loadAsset(path: string): Promise<string> {
    const load = this.homeRepository.loadAssetFile
    return load ? load.call(this.repository, path) : Promise.resolve('')
  }

  // @android MainViewModel.buildReviewSessionCase
  /**
   * A personalized spoken review from the learner's own SRS history (ReviewBuilder): due items,
   * then any active item, then recent session corrections. null below REVIEW_MIN_TARGETS.
   */
  async buildReviewSessionCase(): Promise<[id: string, name: string, json: string] | null> {
    const repo = this.homeRepository
    const nowIso = localIsoFormat(this.homeClock())
    let dueItems: ErrorItemEntity[] = []
    try { dueItems = repo.getDueErrorItems ? await repo.getDueErrorItems.call(this.repository, nowIso) : [] } catch { dueItems = [] }
    let activeItems: ErrorItemEntity[] = []
    try { activeItems = repo.getAllActiveErrorItems ? await repo.getAllActiveErrorItems.call(this.repository) : [] } catch { activeItems = [] }
    const recentSessions = toAnalysisMaps(repo.getAllSessionsList ? await repo.getAllSessionsList.call(this.repository) : [])
    const targets = ReviewBuilder.prepareTargets(dueItems, activeItems, recentSessions)
    if (targets.length < REVIEW_MIN_TARGETS) return null
    const reviewCase = ReviewBuilder.buildReviewCase(targets)
    const id = reviewCase.optString('id', 'review_corrections')
    const title = reviewCase.optString('patient_name', 'My Mistakes Review')
    return [id, title, reviewCase.toString()]
  }

  // @android MainViewModel.retrySessionAnalysis
  /**
   * Home recovery "Analyze" (and History retry): reload the saved transcript into an active state
   * for the *same* session id and re-run finishSession(), so the analysis updates that row.
   */
  retrySessionAnalysis(session: SessionEntity): void {
    if (this._activeSession.value.isActive) return
    const transcript: [string, string][] = []
    try {
      const turns = new JSONArray(session.rawTranscript)
      for (let i = 0; i < turns.length(); i++) {
        const turn = turns.getJSONObject(i)
        transcript.push([turn.getString('role'), turn.getString('text')])
      }
    } catch (e) {
      this.handleUiException("reloading this session's transcript", e)
      return
    }
    // Nothing the learner said means nothing to score.
    if (!transcript.some(([role, text]) => role === 'doctor' && !ktIsBlank(text))) return
    const finish = this.runtime.finishSession
    if (!finish) {
      this.handleUiException('analyzing the recovered session', new Error('The analysis runtime is not ported yet.'))
      return
    }
    this._lastEvaluation.value = null
    this._activeSession.value = activeSessionState({
      isActive: true,
      mode: session.mode,
      caseId: session.caseId ?? '',
      caseName: session.caseName,
      caseJson: session.rawCaseJson,
      createdAt: session.createdAt,
      preservedDurationSeconds: session.durationSeconds,
      transcript,
    })
    finish.call(this.runtime, session.id, session)
  }
  // ==== end HOME ====

  // ==== PRAC practice — owned by docs/ux/PRAC port; add members only inside this section ====
  //
  // The ViewModel state and ops PracticeScreen.kt reads (PRACTICE.md §6): Room-backed cost samples
  // and listening attempts, the analysis backend, the mock flag, the phrasebook preview, encounter
  // case tags, saved custom scenarios, and the backend/model/key getters. Created lazily on first
  // read, like the HOME section, so the constructor and the settings-only shell doubles stay as-is.

  private _pracFlows: {
    recentSessionCostSamples: MutableStateFlow<SessionCostSample[]>
    listeningAttempts: MutableStateFlow<ListeningAttemptEntity[]>
    analysisBackend: MutableStateFlow<string>
    isVoiceModeMock: MutableStateFlow<boolean>
    phrasebookEnabled: MutableStateFlow<boolean>
    encounterCaseTags: MutableStateFlow<EncounterCaseTagsByCase>
  } | null = null

  private get pracRepository(): Partial<Pick<Repository, 'recentSessionCostSamples' | 'listeningAttempts' | 'listAssetFiles'>> {
    return this.repository as ShellSettings & Partial<Repository>
  }

  private pracFlows() {
    if (this._pracFlows) return this._pracFlows
    const repo = this.pracRepository
    const flows = {
      recentSessionCostSamples: new MutableStateFlow<SessionCostSample[]>([]),
      listeningAttempts: new MutableStateFlow<ListeningAttemptEntity[]>([]),
      analysisBackend: new MutableStateFlow(this.repository.getSetting('analysis_backend', 'gemini')),
      // MainViewModel.kt:664 `_voiceBackend.value == "mock"`, kept in step by updateVoiceBackend.
      isVoiceModeMock: new MutableStateFlow(this.voiceBackend.value === 'mock'),
      phrasebookEnabled: new MutableStateFlow(this.repository.getSetting('everyday_phrasebook_enabled', 'true') === 'true'),
      encounterCaseTags: new MutableStateFlow<EncounterCaseTagsByCase>(
        EncounterCaseTagStore.decode(this.repository.getSetting(EncounterCaseTagStore.SETTING_KEY, '{}'))),
    }
    this._pracFlows = flows
    repo.recentSessionCostSamples?.subscribe((v) => { flows.recentSessionCostSamples.value = v }, (e) => console.error('Practice flow failed', e))
    repo.listeningAttempts?.subscribe((v) => { flows.listeningAttempts.value = v }, (e) => console.error('Practice flow failed', e))
    this.voiceBackend.subscribe((backend) => { flows.isVoiceModeMock.value = backend === 'mock' })
    return flows
  }

  // @android MainViewModel.recentSessionCostSamples
  /** Up to 50 newest non-deleted session rows of any kind (AppDao.kt:27-32); unlocks Exam/Custom. */
  get recentSessionCostSamples(): StateFlow<SessionCostSample[]> { return this.pracFlows().recentSessionCostSamples }

  // @android MainViewModel.listeningAttempts
  get listeningAttempts(): StateFlow<ListeningAttemptEntity[]> { return this.pracFlows().listeningAttempts }

  // @android MainViewModel.isVoiceModeMock
  get isVoiceModeMock(): StateFlow<boolean> { return this.pracFlows().isVoiceModeMock }

  // @android MainViewModel.phrasebookEnabled
  get phrasebookEnabled(): StateFlow<boolean> { return this.pracFlows().phrasebookEnabled }

  // @android MainViewModel.encounterCaseTags
  get encounterCaseTags(): StateFlow<EncounterCaseTagsByCase> { return this.pracFlows().encounterCaseTags }

  // @android MainViewModel.toggleEncounterCaseTag
  /** Toggle one of the three fixed case labels and persist it (`encounter_case_tags`). */
  toggleEncounterCaseTag(caseId: string, tag: EncounterCaseTag): void {
    const flows = this.pracFlows()
    const updated = EncounterCaseTagStore.toggle(flows.encounterCaseTags.value, caseId, tag)
    flows.encounterCaseTags.value = updated
    this.repository.setSetting(EncounterCaseTagStore.SETTING_KEY, EncounterCaseTagStore.encode(updated))
  }

  // @android MainViewModel.getSavedCustomProfiles
  /** `custom_practice_profiles`, stored order; any decode failure → empty (MainViewModel.kt:2046). */
  getSavedCustomProfiles(): CustomPracticeProfile[] {
    return decodeCustomPracticeProfiles(this.repository.getSetting(CUSTOM_PRACTICE_PROFILES_KEY, '[]'))
  }

  // @android MainViewModel.saveCustomProfile
  /** Same name (ignoring case) is replaced; the new profile goes last; the newest 30 are kept. */
  saveCustomProfile(profile: CustomPracticeProfile): void {
    const existing = this.getSavedCustomProfiles().filter((it) => !equalsIgnoreCase(it.name, profile.name))
    const all = [...existing, profile]
    this.repository.setSetting(CUSTOM_PRACTICE_PROFILES_KEY, encodeCustomPracticeProfiles(all.slice(Math.max(0, all.length - 30))))
  }

  // @android MainViewModel.listAssets
  /** Repository.listAssetFiles: the direct children of a bundled asset folder ([] when unreadable). */
  listAssets(path: string): Promise<string[]> {
    const list = this.pracRepository.listAssetFiles
    return list ? list.call(this.repository, path) : Promise.resolve([])
  }

  // @android MainViewModel.getApiKeyForBackend
  /** Trimmed on read; demo/mock (and anything unknown) stay keyless (MainViewModel.kt:1523). */
  getApiKeyForBackend(backend: string): string {
    switch (ktTrim(backend).toLowerCase()) {
      case 'claude': return ktTrim(this.repository.getSetting('claude_api_key', ''))
      case 'openai': return ktTrim(this.repository.getSetting('openai_api_key', ''))
      case 'gemini': return this.repository.getGeminiApiKey()
      default: return ''
    }
  }

  // @android MainViewModel.getModelForBackend
  /** The analysis model for a backend (MainViewModel.kt:1562). */
  getModelForBackend(backend: string): string {
    switch (ktTrim(backend).toLowerCase()) {
      case 'claude': return this.repository.getSetting('claude_model', 'claude-sonnet-5')
      case 'openai': return this.repository.getSetting('openai_model', 'gpt-5.1')
      default: return this.repository.getGeminiModel()
    }
  }

  // @android MainViewModel.getVoiceModelForBackend
  /** Live voice models are not interchangeable with analysis models (MainViewModel.kt:2063). */
  getVoiceModelForBackend(backend: string): string {
    switch (ktTrim(backend).toLowerCase()) {
      case 'openai': return this.repository.getSetting('openai_voice_model', 'gpt-realtime-2.1')
      case 'gemini': return this.repository.getSetting('gemini_voice_model', 'gemini-3.1-flash-live-preview')
      default: return 'offline-demo'
    }
  }

  private phrasebookBankCache: { language: string; bank: Promise<EverydayPhraseCategory[]> } | null = null

  // @android MainViewModel.everydayPhraseBank
  /** The shared everyday function bank, parsed once per native language (asset read is async here). */
  everydayPhraseBank(): Promise<EverydayPhraseCategory[]> {
    const language = this.nativeLanguage.value
    if (this.phrasebookBankCache?.language === language) return this.phrasebookBankCache.bank
    const bank = this.loadAsset(EverydayPhrasebook.ASSET)
      .catch(() => '')
      .then((json) => EverydayPhrasebook.parseBank(json, normalizeLanguageCode(language)))
    this.phrasebookBankCache = { language, bank }
    return bank
  }

  // @android MainViewModel.everydayPhrasePreview
  /** The expressions offered before a scene starts; empty when the phrasebook is switched off. */
  async everydayPhrasePreview(caseJson = ''): Promise<EverydayPhrase[]> {
    if (!this.phrasebookEnabled.value) return []
    const bank = await this.everydayPhraseBank()
    return EverydayPhrasebook.preview(bank, caseJson, normalizeLanguageCode(this.nativeLanguage.value))
  }
  // ==== end PRAC ====

  // ==== LIVE live session — owned by docs/ux/LIVE port; add members only inside this section ====
  // MainViewModel.kt L300-L470 (playback speed, mute, pause, manual turn, micLevel), L1016-L1100
  // (postSessionMoment, background analysis), L2063, L2144-L3480 (session start, voice callbacks,
  // scene transitions, persistence, cancel), L3604, L3983, L5174-L5918 (finish / moments). The ops
  // themselves are ported in src/state/live/LiveSessionRuntime.ts (markers there); these members
  // are the StateFlows the live screens collect plus the ViewModel entry points they call.

  private liveRuntime: LiveSessionRuntime | null = null
  private liveDeps: Partial<LiveSessionDeps> = {}

  /** The session entry points: the injected test runtime, else the live session runtime. */
  private get runtime(): SessionRuntime {
    return this.injectedRuntime ?? this.live
  }

  /** Browser/test capabilities for the live runtime (audio, provider transports, clock, evaluator). */
  configureLiveSession(deps: Partial<LiveSessionDeps>): void {
    if (this.liveRuntime != null) throw new Error('configureLiveSession must run before the first live session')
    this.liveDeps = { ...this.liveDeps, ...deps }
  }

  /** The live-session lifecycle owner (MainViewModel's voiceManager + generation bookkeeping). */
  get live(): LiveSessionRuntime {
    if (this.injectedRuntime instanceof LiveSessionRuntime) return this.injectedRuntime
    if (this.liveRuntime == null) {
      this.liveRuntime = new LiveSessionRuntime(this, {
        ...this.liveDeps,
        repository: this.liveDeps.repository ?? (this.repository as unknown as LiveRepository),
        // Learner-turn clips share the Say It clip store; the pronunciation pass shares the judges' services.
        audio: this.liveDeps.audio ?? {
          learnerAudioStore: () => this.sayItAudioStore,
          pronunciationProviders: () => pronunciationProviders(this.speakingJudgeServices.gemini, this.speakingJudgeServices.azure),
        },
      })
    }
    return this.liveRuntime
  }

  // @android MainViewModel.micMuted
  readonly _micMuted = new MutableStateFlow(false)
  readonly micMuted: StateFlow<boolean> = this._micMuted.asStateFlow()
  // @android MainViewModel.micLevel
  readonly _micLevel = new MutableStateFlow(0)
  readonly micLevel: StateFlow<number> = this._micLevel.asStateFlow()
  // @android MainViewModel.playbackSpeed
  readonly _playbackSpeed = new MutableStateFlow(1.0)
  readonly playbackSpeed: StateFlow<number> = this._playbackSpeed.asStateFlow()
  // @android MainViewModel.playbackSpeedExperimental
  readonly _playbackSpeedExperimental = new MutableStateFlow(false)
  readonly playbackSpeedExperimental: StateFlow<boolean> = this._playbackSpeedExperimental.asStateFlow()
  // @android MainViewModel.backgroundAnalysisSessionIds
  readonly _backgroundAnalysisSessionIds = new MutableStateFlow<ReadonlySet<number>>(new Set())
  readonly backgroundAnalysisSessionIds: StateFlow<ReadonlySet<number>> = this._backgroundAnalysisSessionIds.asStateFlow()
  // @android MainViewModel.sceneTransition
  readonly _sceneTransition = new MutableStateFlow<SceneTransitionProposal | null>(null)
  readonly sceneTransition: StateFlow<SceneTransitionProposal | null> = this._sceneTransition.asStateFlow()
  // @android MainViewModel.sceneTransitionTimeoutMillis
  readonly _sceneTransitionTimeoutMillis = new MutableStateFlow(SceneTransitionGate.PROPOSAL_TIMEOUT_MILLIS)
  readonly sceneTransitionTimeoutMillis: StateFlow<number> = this._sceneTransitionTimeoutMillis.asStateFlow()
  // @android MainViewModel.relayFactCard
  readonly _relayFactCard = new MutableStateFlow<RelayFactCard | null>(null)
  readonly relayFactCard: StateFlow<RelayFactCard | null> = this._relayFactCard.asStateFlow()
  // @android MainViewModel.sceneCharacter
  readonly _sceneCharacter = new MutableStateFlow<string | null>(null)
  readonly sceneCharacter: StateFlow<string | null> = this._sceneCharacter.asStateFlow()

  // @android MainViewModel.postSessionMoment
  get postSessionMoment(): StateFlow<PostSessionMoment | null> {
    return this._postSessionState.postSessionMoment as unknown as StateFlow<PostSessionMoment | null>
  }

  private defaultPlaybackSpeedFlow: MutableStateFlow<number> | null = null
  // @android MainViewModel.defaultPlaybackSpeed
  /** `default_playback_speed` (`toFloatOrNull() ?: 1.0f`); the next session starts at it. */
  get defaultPlaybackSpeed(): StateFlow<number> {
    if (this.defaultPlaybackSpeedFlow == null) {
      const raw = this.repository.getSetting('default_playback_speed', '1.0')
      this.defaultPlaybackSpeedFlow = new MutableStateFlow(toDoubleOrNull(raw) ?? 1.0)
    }
    return this.defaultPlaybackSpeedFlow
  }

  // @android MainViewModel.updateDefaultPlaybackSpeed
  updateDefaultPlaybackSpeed(speed: number): void {
    this.repository.setSetting('default_playback_speed', Number.isInteger(speed) ? speed.toFixed(1) : String(speed))
    this.defaultPlaybackSpeed
    this.defaultPlaybackSpeedFlow!.value = speed
  }

  setPlaybackSpeed(speed: number): void { this.live.setPlaybackSpeed(speed) }
  toggleMicMuted(): void { this.live.toggleMicMuted() }
  setMicMuted(muted: boolean): void { this.live.setMicMuted(muted) }
  toggleSessionPaused(): void { this.live.toggleSessionPaused() }
  finishCurrentLearnerTurn(): void { this.live.finishCurrentLearnerTurn() }
  addLearnerTurn(text: string): boolean { return this.live.addLearnerTurn(text) }
  recordLearningEvent(eventType: string, details: Record<string, unknown> = {}): void { this.live.recordLearningEvent(eventType, details) }
  cancelSession(endReason: string = SessionEndReason.DISCARDED): void { this.live.cancelSession(endReason) }
  finishSession(): void { this.live.finishSession() }
  continueAnalysisInBackground(): void { this.live.continueAnalysisInBackground() }
  cycleChecklistOverride(objective: string): void { this.live.cycleChecklistOverride(objective) }
  orderInvestigation(eventId: string): void { this.live.orderInvestigation(eventId) }
  revealInvestigationResult(eventId: string): void { this.live.revealInvestigationResult(eventId) }
  dismissPostSessionMoment(): void { this.live.dismissPostSessionMoment() }
  acceptSceneTransition(): void { this.live.acceptSceneTransition() }
  dismissSceneTransition(): void { this.live.dismissSceneTransition() }
  startRelayReport(): void { this.live.startRelayReport() }
  dismissRelayFactCard(): void { this.live.dismissRelayFactCard() }
  returnToPreviousCharacter(): void { this.live.returnToPreviousCharacter() }
  // ==== end LIVE ====

  // ==== LIVEP live panels — owned by docs/ux/LIVEP port; add members only inside this section ====
  // LIVE_PANELS.md §6 / VM_OPERATIONS_A.md: MainViewModel.kt L751-L788 (Open Book state), L1719-L1801
  // (revealOpenBook / revealOpenBookClosing / applyOpenBookBriefing), L1959-L1965
  // (resolveOpenBookBriefing), L2231-L2327 + L2401-L2416 (per-session answer sheets and the
  // pre-visit gate), L3428-L3436 (reset). Ported in src/state/livepanels/SessionAidsController.ts
  // (markers there); these are the StateFlows the live panels collect, the ops they call, and the
  // lifecycle hooks LiveSessionRuntime calls where the Kotlin session lifecycle does.

  private sessionAidsController: SessionAidsController | null = null

  /** Open Book + in-session phrasebook state for the running session. */
  get sessionAids(): SessionAidsController {
    return this.sessionAidsController ??= new SessionAidsController(this, {
      getSetting: (key, defaultValue) => this.repository.getSetting(key, defaultValue),
      setSetting: (key, value) => this.repository.setSetting(key, value),
      writePracticeAids: (mutate) => this.writePracticeAids(mutate),
      persistCaseSnapshot: (caseJson) => {
        const id = this.injectedRuntime instanceof LiveSessionRuntime || this.injectedRuntime == null ? this.live.draftSessionId : null
        const update = this.srsRepository.updateSessionCaseSnapshot
        if (id != null && update) void update.call(this.repository, id, caseJson).catch(() => {})
      },
    })
  }

  get openBookCard(): StateFlow<OpenBookCard | null> { return this.sessionAids._openBookCard }
  get openBookLevel(): StateFlow<OpenBookLevel> { return this.sessionAids._openBookLevel }
  get openBookClosingLevel(): StateFlow<ClosingLevel> { return this.sessionAids._openBookClosingLevel }
  get openBookBriefed(): StateFlow<boolean> { return this.sessionAids._openBookBriefed }
  get openBookBriefingPending(): StateFlow<boolean> { return this.sessionAids._openBookBriefingPending }
  get openBookPreviousLevel(): StateFlow<number | null> { return this.sessionAids._openBookPreviousLevel }

  revealOpenBook(level: OpenBookLevel): void { this.sessionAids.revealOpenBook(level) }
  revealOpenBookClosing(level: ClosingLevel): void { this.sessionAids.revealOpenBookClosing(level) }
  applyOpenBookBriefing(): void { this.sessionAids.applyOpenBookBriefing() }
  resolveOpenBookBriefing(briefed: boolean): void { this.sessionAids.resolveOpenBookBriefing(briefed) }
  // ==== end LIVEP ====

  // ==== FB feedback — owned by docs/ux/FB port; add members only inside this section ====
  // FEEDBACK.md §6 / VM_OPERATIONS_A.md (requestDeepClinicalReview, addToMyPhrasebook, state) /
  // VM_OPERATIONS_B.md L3851-end (triage, reflection, self-assessment, SOAP, CSV, judges, redo,
  // provider analysis). The ops are ported in src/state/feedback/FeedbackController.ts and
  // ProviderAnalysis.ts (markers there); these are the ViewModel entry points screens call.

  private fbController: FeedbackController | null = null
  private fbDeps: FeedbackDeps = {}

  /** Test seams for the feedback ops (clock, AnalysisEngine over a fake transport, judges). */
  configureFeedback(deps: FeedbackDeps): void {
    if (this.fbController != null) throw new Error('configureFeedback must run before the first feedback op')
    this.fbDeps = { ...this.fbDeps, ...deps }
  }

  get fb(): FeedbackController {
    return this.fbController ??= new FeedbackController(this, this.repository as unknown as FeedbackRepository, this.fbDeps)
  }

  /** LIVE finishSession's default provider step (AnalysisEngine + parseEvaluationJson + evidence confidence). */
  evaluateSessionWithProvider(input: ProviderEvaluationInput): Promise<ProviderEvaluation> { return this.fb.evaluateWithProvider(input) }
  /** LIVE finishSession's publish step once the row is saved. */
  publishSessionFeedback(args: Parameters<FeedbackController['publishSessionFeedback']>[0]): Promise<void> { return this.fb.publishSessionFeedback(args) }

  // @android MainViewModel.correctionDecisions
  get correctionDecisions(): StateFlow<ReadonlyMap<string, CorrectionDecision>> { return this.fb.correctionDecisions }
  // @android MainViewModel.correctionPredictions
  get correctionPredictions(): StateFlow<ReadonlyMap<string, string>> { return this.fb.correctionPredictions }
  // @android MainViewModel.lastCompletedTranscript
  get lastCompletedTranscript(): StateFlow<readonly TranscriptPair[]> { return this._postSessionState.lastCompletedTranscript as unknown as StateFlow<readonly TranscriptPair[]> }
  // @android MainViewModel.lastCompletedAudioClips
  /** Learner clip per transcript turn index (the LIVE port saves no clips yet, so this stays empty). */
  get lastCompletedAudioClips(): StateFlow<ReadonlyMap<number, LearnerClip>> { return this._postSessionState.lastCompletedAudioClips as unknown as StateFlow<ReadonlyMap<number, LearnerClip>> }
  // @android MainViewModel.lastCompletedOpenBookAids
  get lastCompletedOpenBookAids(): StateFlow<OpenBookAidsUsed | null> { return this.fb._lastCompletedOpenBookAids }
  // @android MainViewModel.lastCompletedPhrasebookAids
  get lastCompletedPhrasebookAids(): StateFlow<PhrasebookAidsUsed | null> { return this.fb._lastCompletedPhrasebookAids }
  // @android MainViewModel.sessionReflection
  get sessionReflection(): StateFlow<SessionReflectionUiState> { return this.fb.sessionReflectionFlow }
  // @android MainViewModel.deepClinicalReviewState
  get deepClinicalReviewState(): StateFlow<DeepClinicalReviewUiState> { return this.fb.deepReviewFlow }
  // @android MainViewModel.analysisBackend
  get analysisBackend(): StateFlow<string> { return this.fb._analysisBackend }
  // @android MainViewModel.pronunciationAnalysisEnabled
  get pronunciationAnalysisEnabled(): StateFlow<boolean> { return this.fb._pronunciationAnalysisEnabled }
  // @android MainViewModel.correctionAutoSaveEnabled
  get correctionAutoSaveEnabled(): StateFlow<boolean> { return this.fb._correctionAutoSaveEnabled }
  get historyTriage(): StateFlow<HistoryTriageState | null> { return this.fb.historyTriage }

  /** The settings store the reminder opt-in persists its due time into (PracticeReminder). */
  feedbackSettings(): { getSetting(k: string, d: string): string; setSetting(k: string, v: string): void } {
    return { getSetting: (k, d) => this.repository.getSetting(k, d), setSetting: (k, v) => this.repository.setSetting(k, v) }
  }
  decideCorrection(c: SrsCorrection, d: CorrectionDecision): void { this.fb.decideCorrection(c, d) }
  predictCorrection(c: SrsCorrection, predictsError: boolean): void { this.fb.predictCorrection(c, predictsError) }
  resetCorrectionDecision(c: SrsCorrection): void { this.fb.resetCorrectionDecision(c) }
  acceptAllHighConfidenceCorrections(): void { this.fb.acceptAllHighConfidenceCorrections() }
  beginHistoryTriage(sessionId: number, evaluation: EvaluationResult, records: readonly HistoryCorrectionRecord[]): void { this.fb.beginHistoryTriage(sessionId, evaluation, records) }
  endHistoryTriage(): void { this.fb.endHistoryTriage() }
  decideHistoryCorrection(c: SrsCorrection, d: CorrectionDecision): void { this.fb.decideHistoryCorrection(c, d) }
  resetHistoryCorrectionDecision(c: SrsCorrection): void { this.fb.resetHistoryCorrectionDecision(c) }
  acceptAllHistoryHighConfidenceCorrections(): void { this.fb.acceptAllHistoryHighConfidenceCorrections() }
  saveSelfAssessment(scores: ReadonlyMap<string, number>, everyday: boolean): void { this.fb.saveSelfAssessment(scores, everyday) }
  saveStudentSoapNote(text: string): void { this.fb.saveStudentSoapNote(text) }
  prepareSessionReflection(): void { this.fb.prepareSessionReflection() }
  submitSessionFeeling(feeling: SessionFeeling): void { this.fb.submitSessionFeeling(feeling) }
  exportLastSessionCsv(): Promise<ExportedCsv | null> { return this.fb.exportLastSessionCsv() }
  requestDeepClinicalReview(findingJson: string): void { this.fb.requestDeepClinicalReview(findingJson) }
  clearDeepClinicalReviewError(): void { this.fb.clearDeepClinicalReviewError() }
  isSpeakingJudgeAvailable(): boolean { return this.fb.isSpeakingJudgeAvailable() }
  isTransferJudgeAvailable(): boolean { return this.fb.isTransferJudgeAvailable() }
  judgeSpeakingAttempt(targetText: string, audioPcm: Uint8Array, sampleRate = 16_000, focusHint = '') { return this.fb.judgeSpeakingAttempt(targetText, audioPcm, sampleRate, focusHint) }
  judgeRedoAttempt(targetText: string, originalText: string, audioPcm: Uint8Array, sampleRate = 16_000, focusHint = '') { return this.fb.judgeRedoAttempt(targetText, originalText, audioPcm, sampleRate, focusHint) }
  judgeTransferAttempt(scenario: string, targetText: string, originalText: string, audioPcm: Uint8Array, sampleRate = 16_000) { return this.fb.judgeTransferAttempt(scenario, targetText, originalText, audioPcm, sampleRate) }
  applySpokenRedoResult(original: string, corrected: string, category: string, pass: boolean): void { this.fb.applySpokenRedoResult(original, corrected, category, pass) }
  // ==== end FB ====

  // ==== SRS review / say it — owned by docs/ux/SRS port; add members only inside this section ====
  // MainViewModel.kt L245-L261 (sayItTakes), L674-L692 (azure credentials, voice saving, strict
  // listener), L798-L817 (phrasebookCard / phrasebookLevel / myPhrasebook), L1696, L1912-L1948
  // (revealPhrasebook, addToMyPhrasebook), L1974 (writePracticeAids), L6738-L6927 (speaking /
  // transfer / redo judges, Say It verdicts and takes), L6983-L7091 (applySpokenRedoResult,
  // submitSrsAnswer, pronunciationWeeklyProgress). REVIEW_SAYIT.md §6. Created lazily on first
  // read, like the HOME/PRAC sections, so the constructor and the settings-only doubles stay as-is.
  // Settings-owned flows (voice saving, strict listener, Azure credentials) are read-only here; the
  // SET port's update ops must write these same flows.

  /** Provider seams for the judges (tests inject fakes; the app uses the shared HTTP services). */
  speakingJudgeServices: { gemini?: GeminiService; azure?: AzureSpeechService } = {}

  /**
   * PCM16 → stored clip encoder for Say It takes. Android writes AAC/M4A with MediaCodec; the PWA
   * stores a WAV container under the same `learner_audio/…/take_<ms>.m4a` path (docs/DRIFT_LOG.md
   * SRS-PORT). Replaceable before the first take is saved.
   */
  learnerAudioEncoder: LearnerAudioEncoder = wavLearnerAudioEncoder

  private _srsFlows: {
    sayItTakes: MutableStateFlow<ReadonlyMap<string, readonly SayItTake[]>>
    myPhrasebook: MutableStateFlow<readonly MyPhrase[]>
    phrasebookCard: MutableStateFlow<PhrasebookCard | null>
    phrasebookLevel: MutableStateFlow<PhrasebookLevel>
    learnerAudioSavingEnabled: MutableStateFlow<boolean>
    strictListenerEnabled: MutableStateFlow<boolean>
    azureSpeechKey: MutableStateFlow<string>
    azureSpeechRegion: MutableStateFlow<string>
  } | null = null

  private srsFlows() {
    if (this._srsFlows) return this._srsFlows
    const repo = this.repository
    this._srsFlows = {
      sayItTakes: new MutableStateFlow<ReadonlyMap<string, readonly SayItTake[]>>(SayItTakeLog.read(repo.getSetting(SayItTakeLog.SETTING_KEY, '{}'))),
      myPhrasebook: new MutableStateFlow<readonly MyPhrase[]>(MyPhrasebook.read(repo.getSetting(MyPhrasebook.SETTING_KEY, '[]'))),
      phrasebookCard: new MutableStateFlow<PhrasebookCard | null>(null),
      phrasebookLevel: new MutableStateFlow<PhrasebookLevel>(PhrasebookLevel.HIDDEN),
      learnerAudioSavingEnabled: new MutableStateFlow(repo.getSetting('learner_audio_saving_enabled', 'true') === 'true'),
      strictListenerEnabled: new MutableStateFlow(repo.getSetting('strict_listener_enabled', 'false') === 'true'),
      azureSpeechKey: new MutableStateFlow(repo.getSetting('azure_speech_key', '')),
      azureSpeechRegion: new MutableStateFlow(repo.getSetting('azure_speech_region', '')),
    }
    return this._srsFlows
  }

  /** The Room DAO / blob-store surface the SRS ops need; absent on the shell's settings-only doubles. */
  private get srsRepository(): Partial<Pick<Repository, 'updateErrorItem' | 'getAllErrorItemsList' | 'learnerAudioFiles' | 'updateSessionCaseSnapshot'>> {
    return this.repository as ShellSettings & Partial<Repository>
  }

  private _sayItAudioStore: LearnerAudioStore | null = null
  /** MainViewModel.kt:263 `LearnerAudioStore(application)` over the IndexedDB blob store. */
  private get sayItAudioStore(): LearnerAudioStore | null {
    const files = this.srsRepository.learnerAudioFiles
    if (files == null) return null
    return this._sayItAudioStore ??= new LearnerAudioStore(files, this.learnerAudioEncoder, () => this.homeClock().getTime())
  }

  /** Serializes the read-modify-persist of the take index (Kotlin `sayItTakeMutex`). */
  private sayItTakeQueue: Promise<void> = Promise.resolve()
  private withSayItTakeLock(block: () => Promise<void> | void): Promise<void> {
    const next = this.sayItTakeQueue.then(block, block)
    this.sayItTakeQueue = next.catch(() => {})
    return next
  }

  // @android MainViewModel.sayItTakes
  get sayItTakes(): StateFlow<ReadonlyMap<string, readonly SayItTake[]>> { return this.srsFlows().sayItTakes }

  // @android MainViewModel.myPhrasebook
  get myPhrasebook(): StateFlow<readonly MyPhrase[]> { return this.srsFlows().myPhrasebook }

  // @android MainViewModel.phrasebookCard
  /** The card for the running everyday session (set by the session start, cleared at its end). */
  get phrasebookCard(): StateFlow<PhrasebookCard | null> { return this.srsFlows().phrasebookCard }
  /** Writable for the session lifecycle (MainViewModel.kt:2316 / :3435). */
  get _phrasebookCard(): MutableStateFlow<PhrasebookCard | null> { return this.srsFlows().phrasebookCard }

  // @android MainViewModel.phrasebookLevel
  get phrasebookLevel(): StateFlow<PhrasebookLevel> { return this.srsFlows().phrasebookLevel }
  get _phrasebookLevel(): MutableStateFlow<PhrasebookLevel> { return this.srsFlows().phrasebookLevel }

  // @android MainViewModel.learnerAudioSavingEnabled
  get learnerAudioSavingEnabled(): StateFlow<boolean> { return this.srsFlows().learnerAudioSavingEnabled }

  // @android MainViewModel.strictListenerEnabled
  get strictListenerEnabled(): StateFlow<boolean> { return this.srsFlows().strictListenerEnabled }

  // @android MainViewModel.azureSpeechKey
  get azureSpeechKey(): StateFlow<string> { return this.srsFlows().azureSpeechKey }

  // @android MainViewModel.azureSpeechRegion
  get azureSpeechRegion(): StateFlow<string> { return this.srsFlows().azureSpeechRegion }

  /** MainViewModel.kt:1696 */
  private hasAzureSpeechCredentials(): boolean {
    const f = this.srsFlows()
    return !ktIsBlank(f.azureSpeechKey.value) && !ktIsBlank(f.azureSpeechRegion.value)
  }

  // @android MainViewModel.revealPhrasebook
  /**
   * Open one more step of the phrasebook. Levels only go up; ignored without an active session or
   * a card. Recorded as a learning event and in the case snapshot's `practice_aids`.
   */
  revealPhrasebook(level: PhrasebookLevel): void {
    const f = this.srsFlows()
    if (!this._activeSession.value.isActive) return
    if (f.phrasebookCard.value == null) return
    if (PhrasebookLevel.step(level) <= PhrasebookLevel.step(f.phrasebookLevel.value)) return
    f.phrasebookLevel.value = level
    this.recordLearningEvent('phrasebook_reveal', { level: PhrasebookLevel.step(level), name: level })
    this.writePracticeAids((aids) => { aids.put('phrasebook_revealed', PhrasebookLevel.step(level)) })
  }

  /** MainViewModel.kt:1974 — record an aid in the active case snapshot (never throws). */
  private writePracticeAids(mutate: (aids: JSONObject) => void): void {
    const current = this._activeSession.value
    try {
      const root = new JSONObject(ktIsBlank(current.caseJson) ? '{}' : current.caseJson)
      const aids = root.optJSONObject('practice_aids') ?? new JSONObject()
      mutate(aids)
      root.put('practice_aids', aids)
      const updatedJson = root.toString()
      this._activeSession.value = { ...current, caseJson: updatedJson }
      const id = this.injectedRuntime instanceof LiveSessionRuntime || this.injectedRuntime == null ? this.live.draftSessionId : null
      const update = this.srsRepository.updateSessionCaseSnapshot
      if (id != null && update) void update.call(this.repository, id, updatedJson).catch(() => {})
    } catch {
      // The scaffold must never take the encounter down with it.
    }
  }

  // @android MainViewModel.addToMyPhrasebook
  /** Keep one expression (deduplicated by normalized text); drilled in Say It "My expressions". */
  addToMyPhrasebook(english: string, original = '', note = '', source = ''): void {
    const f = this.srsFlows()
    const en = ktTrim(english)
    // Kotlin `if (updated === _myPhrasebook.value) return`: MyPhrasebook.add returns the same list
    // instance only for a blank expression (the TS port returns a copy, so test the input here).
    if (ktIsBlank(en)) return
    const updated = MyPhrasebook.add(f.myPhrasebook.value, myPhrase({
      en,
      original: ktTrim(original),
      note: ktTrim(note),
      source: ktTrim(source),
      addedAt: this.homeClock().getTime(),
    }))
    f.myPhrasebook.value = updated
    this.repository.setSetting(MyPhrasebook.SETTING_KEY, MyPhrasebook.write(updated))
    this.recordLearningEvent('phrasebook_kept', { source })
  }






  // @android MainViewModel.recordSayItVerdict
  /** Tag the latest kept take with the outcome; update phrase progress unless unassessable. */
  recordSayItVerdict(category: string, phrase: string, judgment: SpeakingJudgment): Promise<void> {
    const id = SayItProgressTracker.phraseId(category, phrase)
    const tagged = this.tagLatestSayItTake(id, judgment.outcome)
    const updated = SayItProgressTracker.record(this._sayItProgress.value.get(id) ?? null, judgment, localIsoFormat(this.homeClock()).slice(0, 10))
    if (updated == null) return tagged
    const next = new Map(this._sayItProgress.value)
    next.set(id, updated)
    this._sayItProgress.value = next
    this.repository.setSetting(SayItProgressTracker.SETTING_KEY, SayItProgressTracker.write(next))
    return tagged
  }

  // @android MainViewModel.saveSayItTake
  /**
   * Keep one Say It recording (normalized; dropped when it holds no speech). No-op while voice
   * saving is off. Newest first, 3 per phrase / 120 total; evicted audio is deleted.
   */
  saveSayItTake(category: string, phrase: string, audioPcm: Uint8Array): Promise<void> {
    if (!this.srsFlows().learnerAudioSavingEnabled.value) return Promise.resolve()
    const store = this.sayItAudioStore
    if (store == null) return Promise.resolve()
    const id = SayItProgressTracker.phraseId(category, phrase)
    const recordedAt = this.homeClock().getTime()
    return (async () => {
      const normalized = AudioEffects.normalizeForSpeech(audioPcm, ATTEMPT_SAMPLE_RATE)
      const clip = await store.saveDrillTake(id, normalized, recordedAt)
      if (clip == null) return
      await this.withSayItTakeLock(async () => {
        const update = SayItTakeLog.add(this.srsFlows().sayItTakes.value, id, sayItTake({ path: clip.relativePath, durationMs: clip.durationMs, recordedAt }))
        for (const it of update.evicted) await store.deleteClip(it.path)
        this.publishSayItTakes(update.log)
      })
    })().catch((e: unknown) => { console.error('Saving a Say It take failed', e) })
  }

  // @android MainViewModel.deleteSayItTake
  /** Forget one kept recording, index entry and audio together. */
  deleteSayItTake(category: string, phrase: string, path: string): Promise<void> {
    const id = SayItProgressTracker.phraseId(category, phrase)
    return (async () => {
      await this.withSayItTakeLock(() => { this.publishSayItTakes(SayItTakeLog.remove(this.srsFlows().sayItTakes.value, id, path)) })
      await this.sayItAudioStore?.deleteClip(path)
    })().catch((e: unknown) => { console.error('Deleting a Say It take failed', e) })
  }

  // @android MainViewModel.resolveLearnerAudio
  /** The stored clip's canonical path for playback; null once its audio is gone. */
  async resolveLearnerAudio(relativePath: string): Promise<string | null> {
    const store = this.sayItAudioStore
    return store == null ? null : store.resolve(relativePath)
  }

  /** PWA: the stored bytes of a resolved clip (Android plays the File directly). */
  async loadLearnerAudio(relativePath: string): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
    const files = this.srsRepository.learnerAudioFiles
    const record = files ? await files.read(relativePath) : null
    if (record == null) return null
    const bytes = new Uint8Array(record.bytes)
    return { bytes, mimeType: sniffAudioMimeType(bytes, record.mimeType) }
  }

  private tagLatestSayItTake(phraseId: string, outcome: string): Promise<void> {
    return this.withSayItTakeLock(() => {
      const current = this.srsFlows().sayItTakes.value
      const tagged = SayItTakeLog.tagLatest(current, phraseId, outcome)
      if (SayItTakeLog.write(tagged) !== SayItTakeLog.write(current)) this.publishSayItTakes(tagged)
    }).catch(() => {})
  }

  private publishSayItTakes(next: ReadonlyMap<string, readonly SayItTake[]>): void {
    this.srsFlows().sayItTakes.value = next
    this.repository.setSetting(SayItTakeLog.SETTING_KEY, SayItTakeLog.write(next))
  }


  // @android MainViewModel.submitSrsAnswer
  /**
   * One review: intervals [1,3,7,14,30] days, mastery at streak 3; a miss resets the streak, adds
   * a lapse and is due tomorrow. Pronunciation reviews are appended to
   * `pronunciation_practice_history`.
   */
  async submitSrsAnswer(item: ErrorItemEntity, wasCorrect: boolean, countsTowardMastery = true): Promise<void> {
    const now = this.homeClock()
    const nowIso = localIsoFormat(now)
    const dueIn = (days: number) => {
      const d = new Date(now.getTime())
      d.setDate(d.getDate() + days)
      return localIsoFormat(d)
    }
    const srsIntervals = [1, 3, 7, 14, 30]
    const masteryStreak = 3
    let updated: ErrorItemEntity
    if (item.state === PronunciationEvidencePolicy.OBSERVED_STATE && wasCorrect) {
      updated = { ...item, correctStreak: 1, intervalDays: 7, dueAt: dueIn(7), lastSeen: nowIso, seenCount: item.seenCount + 1, state: PronunciationEvidencePolicy.OBSERVED_STATE }
    } else if (wasCorrect && !countsTowardMastery) {
      updated = { ...item, dueAt: dueIn(1), lastSeen: nowIso, seenCount: item.seenCount + 1, absentStreak: 0, state: 'learning' }
    } else if (wasCorrect) {
      const newStreak = item.correctStreak + 1
      const newInterval = srsIntervals[Math.min(newStreak, srsIntervals.length - 1)]
      updated = {
        ...item, correctStreak: newStreak, intervalDays: newInterval, dueAt: dueIn(newInterval), lastSeen: nowIso,
        seenCount: item.seenCount + 1, absentStreak: 0, state: newStreak >= masteryStreak ? 'mastered' : 'learning',
      }
    } else {
      updated = {
        ...item, correctStreak: 0, intervalDays: 1, dueAt: dueIn(1), lastSeen: nowIso, seenCount: item.seenCount + 1,
        absentStreak: 0, lapses: item.lapses + 1, state: 'learning',
      }
    }
    const update = this.srsRepository.updateErrorItem
    if (update) await update.call(this.repository, updated)
    if (PronunciationEvidencePolicy.isPronunciation(item.category)) {
      const settingKey = 'pronunciation_practice_history'
      this.repository.setSetting(settingKey, PronunciationProgressTracker.append(
        this.repository.getSetting(settingKey, '[]'), nowIso, item.category, item.corrected, wasCorrect))
    }
  }

  // @android MainViewModel.pronunciationWeeklyProgress
  /** The last 7 days of `pronunciation_practice_history`. */
  pronunciationWeeklyProgress(): PronunciationProgressSummary {
    const weekAgo = this.homeClock()
    weekAgo.setDate(weekAgo.getDate() - 7)
    return PronunciationProgressTracker.summarize(this.repository.getSetting('pronunciation_practice_history', '[]'), localIsoFormat(weekAgo))
  }
  // ==== end SRS ====

  // ==== LAB labs / debrief — owned by docs/ux/LAB port; add members only inside this section ====
  // LABS_DEBRIEF.md §6.2 / VM_OPERATIONS_B.md: finalizeDebrief, finalizeStandaloneCoach (L6355-L6450),
  // synthesizeListeningNarration (L6948), saveListeningAttempt / logListeningAssistance /
  // saveListeningRatings (L7098-L7153). The ops are ported in src/state/lab/LabController.ts
  // (markers there); these are the ViewModel entry points the LAB screens call. The Pronunciation
  // Lab reuses SRS's submitSrsAnswer and FB's isSpeakingJudgeAvailable / judgeSpeakingAttempt.

  private labController: LabController | null = null
  private labDeps: LabDeps = {}

  /** Test seams for the LAB ops (clock, provider services over a fake transport, analysis engine). */
  configureLab(deps: LabDeps): void {
    if (this.labController != null) throw new Error('configureLab must run before the first LAB op')
    this.labDeps = { ...this.labDeps, ...deps }
  }

  get lab(): LabController {
    return this.labController ??= new LabController({
      getApiKeyForBackend: (b) => this.getApiKeyForBackend(b),
      getModelForBackend: (b) => this.getModelForBackend(b),
      analysisBackend: this.analysisBackend,
      lastSessionId: () => this.fb.lastSessionId,
    }, this.repository as unknown as LabRepository, this.labDeps)
  }

  finalizeDebrief(chatHistory: readonly ChatTurn[], kickoffMessage: string): Promise<void> { return this.lab.finalizeDebrief(chatHistory, kickoffMessage) }
  finalizeStandaloneCoach(chatHistory: readonly ChatTurn[]): Promise<void> { return this.lab.finalizeStandaloneCoach(chatHistory) }
  synthesizeListeningNarration(drillId: string, text: string, accent: string, genderPreference: string): Promise<ListeningNarration | null> {
    return this.lab.synthesizeListeningNarration(drillId, text, accent, genderPreference)
  }
  saveListeningAttempt(args: Parameters<LabController['saveListeningAttempt']>[0]): Promise<void> { return this.lab.saveListeningAttempt(args) }
  logListeningAssistance(attemptId: number, replayCount: number, cleanReplayCount: number, revealCount: number, repairStrategies: readonly string[]): Promise<void> {
    return this.lab.logListeningAssistance(attemptId, replayCount, cleanReplayCount, revealCount, repairStrategies)
  }
  saveListeningRatings(attemptId: number, authenticity: number | null, accentMatch: number | null, naturalness: number | null): Promise<void> {
    return this.lab.saveListeningRatings(attemptId, authenticity, accentMatch, naturalness)
  }
  // ==== end LAB ====

  // ==== HIST history / import / cost — owned by docs/ux/HIST port; add members only inside this section ====
  // MainViewModel.kt L1109-L1418 (importUiState, clearImportError, importTranscript) and L3477-L3530
  // (trashSessions, loadTrash, trashSession, restoreSession, purgeOldTrash, exportSessionDocx).
  // HISTORY_IMPORT_COST.md §6. Each op is a viewModelScope.launch here: tracked so tests (and the
  // screens) can await `histIdle()`.

  private readonly histPending = new Set<Promise<unknown>>()

  private histLaunch(work: () => Promise<unknown>): Promise<void> {
    const p = work().then(() => undefined, (e: unknown) => { console.error('History operation failed', e) })
    this.histPending.add(p)
    void p.finally(() => this.histPending.delete(p))
    return p
  }

  /** Resolves once every launched History/Import op (and those it launched) has settled. */
  async histIdle(): Promise<void> {
    while (this.histPending.size > 0) await Promise.allSettled([...this.histPending])
    await this.fb.idle()
  }

  /** The Room DAO surface the History/Import ops need; absent on the shell's settings-only doubles. */
  private get histRepository(): Partial<Pick<Repository, 'listTrashSessions' | 'softDeleteSession' | 'restoreSession'
    | 'purgeOldTrash' | 'saveDocxPath' | 'insertSession' | 'loadAssetFile'>> {
    return this.repository as ShellSettings & Partial<Repository>
  }

  private _trashSessionsFlow: MutableStateFlow<SessionEntity[]> | null = null
  private get _trashSessions(): MutableStateFlow<SessionEntity[]> {
    return this._trashSessionsFlow ??= new MutableStateFlow<SessionEntity[]>([])
  }
  // @android MainViewModel.trashSessions
  /** Soft-deleted rows, deletedAt DESC, max 200 (Repository.listTrashSessions). */
  get trashSessions(): StateFlow<SessionEntity[]> { return this._trashSessions }

  private async refreshTrash(): Promise<void> {
    const list = this.histRepository.listTrashSessions
    this._trashSessions.value = list ? await list.call(this.repository) : []
  }

  // @android MainViewModel.loadTrash
  /** Load soft-deleted sessions into trashSessions (history_tab.py's Trash view). */
  loadTrash(): Promise<void> {
    return this.histLaunch(() => this.refreshTrash())
  }

  // @android MainViewModel.trashSession
  /** Move a session to trash (soft delete, deletedAt = now), then refresh the trash list. */
  trashSession(id: number): Promise<void> {
    return this.histLaunch(async () => {
      await this.histRepository.softDeleteSession?.call(this.repository, id)
      await this.refreshTrash()
    })
  }

  // @android MainViewModel.restoreSession
  /** Restore a soft-deleted session (deletedAt = NULL), then refresh the trash list. */
  restoreSession(id: number): Promise<void> {
    return this.histLaunch(async () => {
      await this.histRepository.restoreSession?.call(this.repository, id)
      await this.refreshTrash()
    })
  }

  // @android MainViewModel.purgeOldTrash
  /** Permanently purge trash older than `days` days (and the learner audio those rows reference). */
  purgeOldTrash(days = 7): Promise<void> {
    return this.histLaunch(async () => {
      await this.histRepository.purgeOldTrash?.call(this.repository, days)
      await this.refreshTrash()
    })
  }

  // @android MainViewModel.exportSessionDocx
  /**
   * Render the session scorecard to a .docx (DocxExporter), record its path on the row
   * (saveDocxPath) and hand it back for sharing; null (after the error dialog) on failure.
   * Android writes `cacheDir/shared_cards/…`; the PWA keeps the bytes in memory for the share sheet
   * and records the same relative path.
   */
  async exportSessionDocx(session: SessionEntity): Promise<ExportedDocx | null> {
    try {
      // Java regex classes match whole code points, hence the `u` flag.
      const replaced = session.caseName.replace(/[^A-Za-z0-9._-]/gu, '_')
      const safeName = ktIsBlank(replaced) ? 'session' : replaced
      const name = `BedsideEnglish_${safeName}_${session.id}.docx`
      const path = `shared_cards/${name}`
      let bytes: Uint8Array | null = null
      DocxExporter.generateReport(toAnalysisMap(session), path, { writeFile: (_p, b) => { bytes = b } })
      if (bytes == null) throw new Error('The DOCX report was not written.')
      await this.histRepository.saveDocxPath?.call(this.repository, session.id, path)
      return { name, path, mimeType: DOCX_MIME_TYPE, bytes }
    } catch (e) {
      this.handleUiException('exporting the DOCX report', e)
      return null
    }
  }

  private _importUiStateFlow: MutableStateFlow<ImportUiState> | null = null
  private get _importUiState(): MutableStateFlow<ImportUiState> {
    return this._importUiStateFlow ??= new MutableStateFlow<ImportUiState>(importUiState())
  }
  // @android MainViewModel.importUiState
  get importUiState(): StateFlow<ImportUiState> { return this._importUiState }

  // @android MainViewModel.clearImportError
  clearImportError(): void {
    this._importUiState.value = { ...this._importUiState.value, error: null }
  }

  /** Test seam: wall clock for the imported row's createdAt (`Date()`). */
  importClock: () => Date = () => new Date()

  // @android MainViewModel.importTranscript
  /**
   * Run a pasted transcript through the same analysis pipeline as a live session (rubric context →
   * AnalysisEngine → parseEvaluationJson → applyEvidenceConfidence), save it as an ordinary row of
   * the domain's mode with voiceBackend "imported", then publish lastEvaluation so the shell shows
   * Feedback. Independent of the active live session. Ignored while an import is analyzing (VMA-9).
   */
  importTranscript(domain: ImportDomain, rawPastedText: string, speakerOrder: ImportSpeakerOrder = ImportSpeakerOrder.LEARNER_FIRST): Promise<void> {
    if (this._importUiState.value.isAnalyzing) return Promise.resolve()
    const parsedTranscript: [string, string][] = TranscriptImportParser.parse(rawPastedText, speakerOrder).map(([r, t]) => [r, t])
    if (!TranscriptImportParser.hasLearnerTurn(parsedTranscript)) {
      this._importUiState.value = importUiState({
        error: "Couldn't find a two-way conversation in that text. Paste at least a couple " +
          'of alternating messages — speaker labels like "You:" / "AI:" are optional.',
      })
      return Promise.resolve()
    }
    const spec = importedCaseSpec(domain)
    this._importUiState.value = importUiState({ isAnalyzing: true })
    return this.histLaunch(async () => {
      try {
        await this.runImport(spec, parsedTranscript)
      } catch (e) {
        this._importUiState.value = importUiState({
          error: `Couldn't analyze this conversation: ${ApiError.userMessage(e)}`,
        })
      }
    })
  }

  private async runImport(spec: ImportedCaseSpec, parsedTranscript: [string, string][]): Promise<void> {
    const createdAtIso = localIsoFormat(this.importClock())
    // A synthetic stand-in for the live ActiveSessionState: the evaluators only read its transcript,
    // case JSON and case name, so the real active session is never touched.
    const syntheticState = activeSessionState({
      isActive: true, mode: spec.mode, caseId: spec.caseId, caseName: spec.caseName, caseJson: spec.caseJson,
      createdAt: createdAtIso, transcript: parsedTranscript,
    })
    const transcriptJson = serializeTranscript(parsedTranscript)
    const pythonRoleTranscriptJson = toPythonRoleTranscriptJson(parsedTranscript)
    // No real speech timing exists for a paste, so WPM stays unset (no addWpm with a duration).
    const fluencyMetrics = FluencyMetrics.computeFluencyMetrics(pythonRoleTranscriptJson)

    let analysisBackendVal = this.fb._analysisBackend.value
    let analysisApiKey = this.getApiKeyForBackend(analysisBackendVal)
    if (ktIsBlank(analysisApiKey) && analysisBackendVal !== 'gemini') {
      const geminiFallbackKey = this.getApiKeyForBackend('gemini')
      if (!ktIsBlank(geminiFallbackKey)) {
        analysisBackendVal = 'gemini'
        analysisApiKey = geminiFallbackKey
      }
    }
    const analysisModel = this.getModelForBackend(analysisBackendVal)

    const caseDataMap = jsonObjectToMap(spec.caseJson)
    const analysisDomain = ScoreDomains.inferAnalysisDomain(caseDataMap, null, spec.mode, null)
    const evalTemplateName = AnalysisPromptBuilder.resolveEvalTemplateName(caseDataMap, analysisDomain === 'everyday')
    const intelligibilityMetrics = Intelligibility.computeIntelligibilityMetrics(toPythonRoleTranscriptMaps(parsedTranscript),
      analysisDomain === 'everyday' ? 'everyday' : 'clinical')

    let analysisUsage: { inputTokens: number; outputTokens: number; cachedTokens: number; modelUsed: string } | null = null
    let rawEvalJsonForStorage: string | null
    let evalResult: EvaluationResult
    if (ktIsBlank(analysisApiKey)) {
      const unavailable = this.live.generateUnavailableEvaluation(syntheticState, analysisDomain, false)
      rawEvalJsonForStorage = new HistJSONObject().put('_demo', false).put('_locked', true)
        .put('summary_feedback', unavailable.summaryFeedback).put('corrections', new JSONArray())
        .put('anki_cards', new JSONArray()).put('shadowing_items', new JSONArray()).toString()
      evalResult = unavailable
    } else {
      // The same rubric block finishSession sends, with no commitments (MainViewModel.kt:1260).
      const repo = this.histRepository
      const { rubricContext } = await buildAnalysisRubricContext({
        getSetting: (k, d) => this.repository.getSetting(k, d),
        loadAssetFile: (p) => (repo.loadAssetFile ? repo.loadAssetFile.call(this.repository, p) : Promise.resolve('')),
        openCommitments: async () => [],
        nativeExplanationNote: () => this.fb.nativeExplanationNote(),
      }, syntheticState, analysisDomain)
      const engine = this.fbDeps.engine?.() ?? AnalysisEngine.shared
      const [rawEval, usage] = await engine.evaluateSessionWithUsage(
        analysisBackendVal, analysisApiKey, analysisModel, transcriptJson, spec.caseJson,
        this.nativeLanguage.value, analysisDomain, rubricContext,
      )
      analysisUsage = { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cachedTokens: usage.cachedTokens, modelUsed: usage.modelUsed }
      rawEvalJsonForStorage = rawEval
      evalResult = parseEvaluationJson(rawEval, syntheticState, analysisDomain)
    }

    const calibratedEval = applyEvidenceConfidence(evalResult, toPythonRoleTranscriptMaps(parsedTranscript), caseDataMap)
    const claudeCost = analysisUsage != null
      ? CostTracker.computeAnalysisCost(analysisBackendVal, analysisUsage.inputTokens, analysisUsage.outputTokens,
        analysisUsage.cachedTokens, analysisUsage.modelUsed || analysisModel)
      : 0.0

    let rawClaudeResponseJson: string | null
    try {
      const root = !ktIsBlank(rawEvalJsonForStorage)
        ? new HistJSONObject(rawEvalJsonForStorage.replaceAll('```json', '').replaceAll('```', '').trim())
        : new HistJSONObject()
      if (fluencyMetrics != null) {
        const fm = new HistJSONObject()
        fm.put('user_word_count', fluencyMetrics.userWordCount)
        fm.put('user_turn_count', fluencyMetrics.userTurnCount)
        if (fluencyMetrics.wordsPerMinute != null) fm.put('wpm', fluencyMetrics.wordsPerMinute)
        fm.put('filler_rate', fluencyMetrics.fillerRate)
        fm.put('talk_time_ratio', fluencyMetrics.talkTimeRatio)
        if (fluencyMetrics.avgResponseGapSeconds != null) fm.put('avg_response_gap_seconds', fluencyMetrics.avgResponseGapSeconds)
        fm.put('very_short_turn_count', fluencyMetrics.veryShortTurnCount)
        fm.put('confidence_band', fluencyMetrics.confidenceBand)
        root.put('fluency_metrics', fm)
      }
      if (intelligibilityMetrics.size > 0) root.put('intelligibility', new HistJSONObject(intelligibilityMetrics))
      root.put('_analysis_prompt_version', EvalPromptBuilder.PROMPT_VERSION)
      root.put('_analysis_model_used', analysisUsage?.modelUsed ?? analysisModel)
      if (calibratedEval.reliabilityBadge != null) root.put('score_reliability', new HistJSONObject(calibratedEval.reliabilityBadge))
      root.put('imported', true)
      rawClaudeResponseJson = root.toString()
    } catch {
      rawClaudeResponseJson = rawEvalJsonForStorage
    }

    const insert = this.histRepository.insertSession
    if (!insert) throw new Error('Session storage is unavailable.')
    const insertedId = await insert.call(this.repository, sessionEntity({
      createdAt: createdAtIso,
      mode: spec.mode,
      analysisDomain,
      caseName: spec.caseName,
      caseId: spec.caseId,
      evalTemplate: evalTemplateName,
      voiceBackend: 'imported',
      voiceModel: null,
      analysisModel: analysisUsage?.modelUsed ?? analysisModel,
      rawCaseJson: spec.caseJson,
      rawTranscript: transcriptJson,
      learnerTurnCount: parsedTranscript.filter(([role, text]) => role === 'doctor' && !ktIsBlank(text)).length,
      durationSeconds: 0,
      rawClaudeResponse: rawClaudeResponseJson,
      rawEvalJson: rawEvalJsonForStorage,
      grammarScore: calibratedEval.grammarScore,
      medicalAccuracyScore: calibratedEval.medicalAccuracy,
      clinicalReasoningScore: calibratedEval.clinicalReasoning,
      professionalismScore: calibratedEval.professionalism,
      fluencyScore: calibratedEval.fluencyScore,
      summaryFeedback: calibratedEval.summaryFeedback,
      studentSoapNote: '',
      soapNote: calibratedEval.soapNote,
      checklistResults: calibratedEval.checklistResultsJson,
      historyCompleteness: calibratedEval.historyCompleteness,
      iceElicited: calibratedEval.iceElicited ? 1 : 0,
      empathyMarkersFound: calibratedEval.empathyMarkersJson,
      referenceSoap: calibratedEval.referenceSoap,
      corrections: calibratedEval.rawCorrectionsJson,
      ankiCards: calibratedEval.ankiCardsJson,
      userWordCount: fluencyMetrics?.userWordCount ?? calibratedEval.wordCount,
      wordsPerMinute: fluencyMetrics?.wordsPerMinute ?? 0.0,
      fillerRate: fluencyMetrics?.fillerRate ?? 0.0,
      talkTimeRatio: fluencyMetrics?.talkTimeRatio ?? 0.0,
      claudeInputTokens: analysisUsage?.inputTokens ?? 0,
      claudeOutputTokens: analysisUsage?.outputTokens ?? 0,
      claudeCachedTokens: analysisUsage?.cachedTokens ?? 0,
      claudeCostUsd: claudeCost,
      totalCostUsd: claudeCost,
      costEstimated: false,
      // Inserted already analyzed; never a live conversation, so never the "still running" default.
      endReason: SessionEndReason.COMPLETED,
    }))
    this.fb.lastSessionId = insertedId

    const published = calibratedEval.copy({
      fluencyMetrics,
      intelligibility: calibratedEval.intelligibility ?? (intelligibilityMetrics.size > 0 ? intelligibilityMetrics : null),
    })
    this._lastEvaluation.value = published
    this.fb.initializeCorrectionDecisions(published, insertedId)
    this._postSessionState.lastCompletedTranscript.value = parsedTranscript
    this.fb._lastCompletedOpenBookAids.value = openBookAidsUsed()
    this.fb._lastCompletedPhrasebookAids.value = new HistPhrasebookAidsUsed()
    this._postSessionState.lastCompletedAudioClips.value = new Map()
    this._lastCompletedExamManeuvers.value = []
    this._importUiState.value = importUiState()

    if (!calibratedEval.evaluationLocked) {
      // Best-effort retention moments: never block the import result from showing.
      try { await this.live.evaluatePostSessionMoments() } catch { /* supplementary */ }
    }
  }
  // ==== end HIST ====

  // ==== SET settings / guide / reports — owned by docs/ux/SET port; add members only inside this section ====
  /** Wall clock for the backup's exportedAt stamp and its dated file name. */
  backupClock: () => Date = () => new Date()
  /** StatFs analog for the restore free-space check; replaceable in tests. */
  backupStorageEstimate: () => Promise<{ quota?: number; usage?: number }> =
    async () => (typeof navigator !== 'undefined' ? await navigator.storage?.estimate?.() : undefined) ?? {}

  private backupManager(): UserBackupManager {
    const repo = this.repository as Repository
    if (typeof repo.createUserBackupPayload !== 'function' || !repo.learnerAudioFiles) {
      throw new Error('Backup storage is unavailable')
    }
    return new UserBackupManager(repo, repo.learnerAudioFiles, {
      appVersion: '0.1.0-pwa',
      clock: this.backupClock,
      storageEstimate: this.backupStorageEstimate,
    })
  }

  /** "bedside-english-<local date>.bsebackup" — the name offered to the save picker. */
  userBackupFileName(): string {
    const d = this.backupClock()
    const pad = (n: number) => String(n).padStart(2, '0')
    return `bedside-english-${String(d.getFullYear()).padStart(4, '0')}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.${UserBackupManager.FILE_EXTENSION}`
  }

  // @android MainViewModel.startUserBackupExport
  /** Export into the location the learner picked (Android: SAF Uri; web: a save-picker handle). */
  startUserBackupExport(destination: BackupDestination, password: string, includeAudio: boolean): Promise<void> {
    return this.startBackupOperation(BackupOperation.EXPORT, () =>
      this.backupManager().exportTo(destination, password, includeAudio, (progress) => {
        this._backupState.value = { ...this._backupState.value, progress }
      }))
  }

  // @android MainViewModel.startUserBackupExportToDownloads
  startUserBackupExportToDownloads(password: string, includeAudio: boolean): Promise<void> {
    return this.startBackupOperation(BackupOperation.EXPORT, async () => {
      const result = await this.backupManager().exportToBytes(password, includeAudio, (progress) => {
        this._backupState.value = { ...this._backupState.value, progress }
      })
      this.backupArchive = { bytes: result.bytes, fileName: result.fileName }
      return result.summary
    })
  }

  // @android MainViewModel.startUserBackupRestore
  startUserBackupRestore(file: Blob | Uint8Array, password: string): Promise<void> {
    return this.startBackupOperation(BackupOperation.RESTORE, () =>
      this.backupManager().restoreFrom(file, password, (progress) => {
        this._backupState.value = { ...this._backupState.value, progress }
      }))
  }

  // @android MainViewModel.clearBackupResult
  clearBackupResult(): void {
    if (this._backupState.value.running) return
    this._backupState.value = backupUiState()
    this.backupArchive = null
  }

  // @android MainViewModel.startBackupOperation
  private async startBackupOperation(operation: typeof BackupOperation.EXPORT | typeof BackupOperation.RESTORE,
    block: () => Promise<NonNullable<BackupUiState['summary']>>): Promise<void> {
    if (this._backupState.value.running) return
    this.backupArchive = null
    this._backupState.value = backupUiState({ running: true, operation })
    try {
      if (this._activeSession.value.isActive) {
        throw new UserBackupException(UserBackupFailure.SESSION_ACTIVE, 'End the current practice session first')
      }
      const summary = await block()
      this._backupState.value = backupUiState({ operation, summary })
    } catch (error) {
      this._backupState.value = backupUiState({ operation, failure: UserBackupException.failureOf(error) })
    }
  }

  // Provider settings Preferences reads as StateFlows (MainViewModel.kt:512-532). Created on first
  // use so they pick up whatever the repository holds when Preferences first asks.
  private setFlowsCache: {
    claudeApiKey: MutableStateFlow<string>; openAiModel: MutableStateFlow<string>; claudeModel: MutableStateFlow<string>
    geminiVoiceModel: MutableStateFlow<string>; openAiVoiceModel: MutableStateFlow<string>
  } | null = null
  private setFlows() {
    return this.setFlowsCache ??= {
      claudeApiKey: new MutableStateFlow(this.repository.getSetting('claude_api_key', '')),
      openAiModel: new MutableStateFlow(this.repository.getSetting('openai_model', 'gpt-5.1')),
      claudeModel: new MutableStateFlow(this.repository.getSetting('claude_model', 'claude-sonnet-5')),
      geminiVoiceModel: new MutableStateFlow(this.repository.getSetting('gemini_voice_model', 'gemini-3.1-flash-live-preview')),
      openAiVoiceModel: new MutableStateFlow(this.repository.getSetting('openai_voice_model', 'gpt-realtime-2.1')),
    }
  }
  // @android MainViewModel.claudeApiKey
  get claudeApiKey(): StateFlow<string> { return this.setFlows().claudeApiKey }
  // @android MainViewModel.openAiModel
  get openAiModel(): StateFlow<string> { return this.setFlows().openAiModel }
  // @android MainViewModel.claudeModel
  get claudeModel(): StateFlow<string> { return this.setFlows().claudeModel }
  // @android MainViewModel.geminiVoiceModel
  get geminiVoiceModel(): StateFlow<string> { return this.setFlows().geminiVoiceModel }
  // @android MainViewModel.openAiVoiceModel
  get openAiVoiceModel(): StateFlow<string> { return this.setFlows().openAiVoiceModel }

  // @android MainViewModel.nativeExplanationsEnabled
  private readonly _nativeExplanationsEnabled: MutableStateFlow<boolean>
  readonly nativeExplanationsEnabled: StateFlow<boolean>
  // @android MainViewModel.guidedModeEnabled
  private readonly _guidedModeEnabled: MutableStateFlow<boolean>
  readonly guidedModeEnabled: StateFlow<boolean>
  // @android MainViewModel.openBookEnabled
  private readonly _openBookEnabled: MutableStateFlow<boolean>
  readonly openBookEnabled: StateFlow<boolean>
  // @android MainViewModel.openBookMicPolicy
  private readonly _openBookMicPolicy: MutableStateFlow<MicPolicy>
  readonly openBookMicPolicy: StateFlow<MicPolicy>

  // @android MainViewModel.updateGeminiApiKey
  updateGeminiApiKey(key: string): void {
    const clean = ktTrim(key)
    const repo = this.repository as ShellSettings & Partial<Pick<Repository, 'saveGeminiApiKey'>>
    if (repo.saveGeminiApiKey) repo.saveGeminiApiKey(clean)
    else repo.setSetting('gemini_api_key', clean)
    this._geminiApiKey.value = clean
    if (clean) {
      if (['demo', 'mock'].includes(this.voiceBackend.value)) this.updateVoiceBackend('gemini')
      this.verifyProviderKey('gemini')
    } else this.verifyProviderKey('gemini', '')
  }
  // @android MainViewModel.setApiKeyForBackend
  setApiKeyForBackend(backend: string, key: string): void {
    const cleanBackend = ktTrim(backend).toLowerCase()
    const clean = ktTrim(key)
    if (cleanBackend === 'gemini') { this.updateGeminiApiKey(clean); return }
    if (cleanBackend !== 'openai' && cleanBackend !== 'claude') return
    this.repository.setSetting(`${cleanBackend}_api_key`, clean)
    if (cleanBackend === 'openai') {
      this._openAiApiKey.value = clean
      if (clean && ['demo', 'mock'].includes(this.voiceBackend.value)) this.updateVoiceBackend('openai')
    } else this.setFlows().claudeApiKey.value = clean
    if (clean) this.verifyProviderKey(cleanBackend)
    else this.verifyProviderKey(cleanBackend, '')
  }
  // @android MainViewModel.updateGeminiModel
  updateGeminiModel(model: string): void {
    const clean = normalizeGeminiAnalysisModel(model)
    const repo = this.repository as ShellSettings & Partial<Pick<Repository, 'saveGeminiModel'>>
    if (repo.saveGeminiModel) repo.saveGeminiModel(clean)
    else repo.setSetting('gemini_model', clean)
    this._geminiModel.value = clean
  }
  // @android MainViewModel.setModelForBackend
  setModelForBackend(backend: string, model: string): void {
    const cleanBackend = ktTrim(backend).toLowerCase()
    if (cleanBackend === 'gemini') { this.updateGeminiModel(model); return }
    if (cleanBackend !== 'openai' && cleanBackend !== 'claude') return
    const clean = ktTrim(model)
    this.repository.setSetting(`${cleanBackend}_model`, clean)
    this.setFlows()[cleanBackend === 'openai' ? 'openAiModel' : 'claudeModel'].value = clean
  }
  // @android MainViewModel.updateOpenAiModel
  updateOpenAiModel(model: string): void { this.setModelForBackend('openai', model) }
  // @android MainViewModel.updateClaudeModel
  updateClaudeModel(model: string): void { this.setModelForBackend('claude', model) }
  // @android MainViewModel.updateVoiceModel
  updateVoiceModel(backend: string, model: string): void {
    const cleanBackend = ktTrim(backend).toLowerCase()
    const clean = ktTrim(model)
    if (!clean || (cleanBackend !== 'gemini' && cleanBackend !== 'openai')) return
    this.repository.setSetting(`${cleanBackend}_voice_model`, clean)
    this.setFlows()[cleanBackend === 'gemini' ? 'geminiVoiceModel' : 'openAiVoiceModel'].value = clean
  }
  // @android MainViewModel.updateAnalysisBackend
  updateAnalysisBackend(backend: string): void {
    this.repository.setSetting('analysis_backend', backend)
    this.fb._analysisBackend.value = backend
  }
  // @android MainViewModel.updateNativeLanguage
  updateNativeLanguage(lang: string): void { this.repository.setSetting('native_language', lang); this.onb.nativeLanguage.value = lang }
  // @android MainViewModel.updateUiLanguage
  updateUiLanguage(_lang: string): void { this.repository.setSetting('ui_language', 'en') }
  // @android MainViewModel.updatePronunciationAnalysisEnabled
  updatePronunciationAnalysisEnabled(enabled: boolean): void { this.repository.setSetting('pronunciation_analysis_enabled', String(enabled)); this.fb._pronunciationAnalysisEnabled.value = enabled }
  // @android MainViewModel.updateStrictListenerEnabled
  updateStrictListenerEnabled(enabled: boolean): void { this.repository.setSetting('strict_listener_enabled', String(enabled)); this.srsFlows().strictListenerEnabled.value = enabled }
  // @android MainViewModel.updateCorrectionAutoSaveEnabled
  updateCorrectionAutoSaveEnabled(enabled: boolean): void { this.repository.setSetting('correction_auto_save_enabled', String(enabled)); this.fb._correctionAutoSaveEnabled.value = enabled }
  // @android MainViewModel.updateNativeExplanationsEnabled
  updateNativeExplanationsEnabled(enabled: boolean): void { this.repository.setSetting('native_explanations_enabled', String(enabled)); this._nativeExplanationsEnabled.value = enabled }
  // @android MainViewModel.nativeExplanationLang
  nativeExplanationLang(): string {
    if (!this._nativeExplanationsEnabled.value) return ''
    const lang = ktTrim(this.nativeLanguage.value)
    return !lang || ['en', 'english'].includes(lang.toLowerCase()) ? '' : lang
  }
  // @android MainViewModel.updateAzureSpeechCredentials
  updateAzureSpeechCredentials(key: string, region: string): void {
    const cleanKey = ktTrim(key), cleanRegion = ktTrim(region).toLowerCase()
    this.repository.setSetting('azure_speech_key', cleanKey)
    this.repository.setSetting('azure_speech_region', cleanRegion)
    this.srsFlows().azureSpeechKey.value = cleanKey
    this.srsFlows().azureSpeechRegion.value = cleanRegion
  }
  // @android MainViewModel.updateLearnerAudioSavingEnabled
  updateLearnerAudioSavingEnabled(enabled: boolean): void { this.repository.setSetting('learner_audio_saving_enabled', String(enabled)); this.srsFlows().learnerAudioSavingEnabled.value = enabled }
  // @android MainViewModel.updateGuidedModeEnabled
  updateGuidedModeEnabled(enabled: boolean): void { this.repository.setSetting('guided_mode_enabled', String(enabled)); this._guidedModeEnabled.value = enabled }
  // @android MainViewModel.updateOpenBookEnabled
  updateOpenBookEnabled(enabled: boolean): void { this.repository.setSetting('open_book_enabled', String(enabled)); this._openBookEnabled.value = enabled }
  // @android MainViewModel.updateOpenBookMicPolicy
  updateOpenBookMicPolicy(policy: MicPolicy): void { this.repository.setSetting('open_book_mic_policy', policy.key); this._openBookMicPolicy.value = policy }
  // @android MainViewModel.updatePhrasebookEnabled
  updatePhrasebookEnabled(enabled: boolean): void {
    this.repository.setSetting('everyday_phrasebook_enabled', String(enabled))
    this.pracFlows().phrasebookEnabled.value = enabled
    if (!enabled) this.srsFlows().phrasebookCard.value = null
  }
  // @android MainViewModel.isPracticeReminderEnabled
  isPracticeReminderEnabled(): boolean { return this.repository.getSetting('practice_reminder_enabled', 'false') === 'true' }
  // @android MainViewModel.isUsageAnalyticsEnabled
  isUsageAnalyticsEnabled(): boolean {
    const raw = this.repository.getSetting(USAGE_ANALYTICS_SETTING_KEY, '').trim().toLowerCase()
    if (raw === 'false' || raw === '0' || raw === 'denied' || raw === 'off') return false
    if (raw === 'true' || raw === '1' || raw === 'granted' || raw === 'on') return true
    return isUsageAnalyticsEnabled()
  }
  // @android MainViewModel.setUsageAnalyticsEnabled
  setUsageAnalyticsEnabled(enabled: boolean): void {
    this.repository.setSetting(USAGE_ANALYTICS_SETTING_KEY, enabled ? 'true' : 'false')
    setUsageAnalyticsEnabled(enabled)
  }
  // ==== end SET ====

  // ==== CPX Korean CPX — owned by docs/ux/CPX port; add members only inside this section ====
  // MainViewModel.kt L452-L462 (kmleSessions) and L4525-L5171 (mock exam, peer mode, content
  // loaders, practice prefs, prepare ops, stored cards, completeKmleCpxSession). KOREAN_CPX.md §6.
  // The ops are ported in src/state/cpx/KmleCpxController.ts (markers there); these members are the
  // StateFlows the CPX screens collect plus the ViewModel entry points they call.

  private cpxController: KmleCpxController | null = null
  private cpxDeps: Partial<CpxDeps> = {}

  /** Test/browser seams of the CPX ops (clock, randomness, grader and transcription calls). */
  configureCpx(deps: Partial<CpxDeps>): void {
    if (this.cpxController != null) throw new Error('configureCpx must run before the first CPX operation')
    this.cpxDeps = { ...this.cpxDeps, ...deps }
  }

  /** The Korean CPX controller (created on first use, like the other sections' lazy state). */
  get cpx(): KmleCpxController {
    if (this.cpxController == null) {
      this.cpxController = new KmleCpxController(this, {
        ...this.cpxDeps,
        repository: this.cpxDeps.repository ?? (this.repository as unknown as CpxRepository),
      })
    }
    return this.cpxController
  }

  private kmleSessionsFlow: MutableStateFlow<SessionEntity[]> | null = null
  // @android MainViewModel.kmleSessions
  /** Rows with mode `kmle_cpx` or analysisDomain `kmle`, newest first; every English surface reads `sessions` without them. */
  get kmleSessions(): StateFlow<SessionEntity[]> {
    if (this.kmleSessionsFlow == null) {
      const flow = new MutableStateFlow<SessionEntity[]>([])
      this.kmleSessionsFlow = flow
      const rows = (this.repository as ShellSettings & Partial<Pick<Repository, 'sessions'>>).sessions
      rows?.subscribe(
        (all) => { flow.value = all.filter((it) => KmleCpx.isKmleSession(it.mode, it.analysisDomain)) },
        (e) => console.error('CPX sessions flow failed', e),
      )
    }
    return this.kmleSessionsFlow
  }

  // @android MainViewModel.kmleMockPreparing
  get kmleMockPreparing(): StateFlow<boolean> { return this.cpx._kmleMockPreparing }
  // @android MainViewModel.kmlePeerStage
  /** "transcribing" / "grading" while a recording is being processed, null otherwise. */
  get kmlePeerStage(): StateFlow<string | null> { return this._kmlePeerStage }
  // @android MainViewModel.kmlePeerError
  get kmlePeerError(): StateFlow<string | null> { return this._kmlePeerError }
  // @android MainViewModel.kmlePrefs
  /** Defaults until the first `loadKmlePresentations` / prepare reads the stored `kmle_cpx_*` keys. */
  get kmlePrefs(): StateFlow<KmlePrefs> { return this.cpx._kmlePrefs }

  startKmleMockExam(stationCount: number, onNothingPrepared: () => void = () => {}): Promise<void> { return this.cpx.startKmleMockExam(stationCount, onNothingPrepared) }
  abandonKmleMockExam(): void { this.cpx.abandonKmleMockExam() }
  openKmlePeer(launch: KmleCpxLaunch): void { this.cpx.openKmlePeer(launch) }
  gradeKmlePeerRecording(audio: PeerRecording, durationSeconds: number): Promise<void> { return this.cpx.gradeKmlePeerRecording(audio, durationSeconds) }
  loadKmlePresentations(): Promise<KmleCpxPresentation[]> { return this.cpx.loadKmlePresentations() }
  loadKmleCommon(): Promise<KmleCpxCommon> { return this.cpx.loadKmleCommon() }
  loadKmleOsceSkills(): Promise<KmleOsceSkill[]> { return this.cpx.loadKmleOsceSkills() }
  updateKmlePrefs(prefs: KmlePrefs): void { this.cpx.updateKmlePrefs(prefs) }
  rescopeKmleLaunch(launch: KmleCpxLaunch, scope: string): KmleCpxLaunch { return this.cpx.rescopeKmleLaunch(launch, scope) }
  kmlePoolSizes(): Promise<Map<string, number>> { return this.cpx.kmlePoolSizes() }
  prepareKmleCpxSession(presentationId: string): Promise<KmleCpxLaunch | null> { return this.cpx.prepareKmleCpxSession(presentationId) }
  prepareKmleCpxCase(caseId: string): Promise<KmleCpxLaunch | null> { return this.cpx.prepareKmleCpxCase(caseId) }
  loadKmleCaseRows(): Promise<KmleCaseRow[]> { return this.cpx.loadKmleCaseRows() }
  openKmleResult(session: SessionEntity): void { this.cpx.openKmleResult(session) }
  deleteKmleSession(sessionId: number): Promise<void> { return this.cpx.deleteKmleSession(sessionId) }
  /** finishSession's Korean branch (called by the live runtime for `mode == "kmle_cpx"`). */
  completeKmleCpxSession(ctx: KmleCompletionContext): Promise<void> { return this.cpx.completeKmleCpxSession(ctx) }
  // ==== end CPX ====
}
