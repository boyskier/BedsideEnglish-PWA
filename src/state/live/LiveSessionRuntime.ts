import { PeAtlas } from '@/domain/analysis/PeAtlas'
// The live-session lifecycle of ui/MainViewModel.kt, ported for LIVE_SESSION.md and the matching
// VM_OPERATIONS_A/B rows: session start (draft row before transport, generation ownership of every
// voice callback), typed turns, mute / pause / manual end-of-turn, transcript persistence,
// cancel/discard/keep, finish → analysis (stages, ownership, detached background completion),
// post-session moments and the Survival "Advanced Beta" scene-transition ops.
//
// State lives on MainViewModel (its StateFlows); this class is the MainViewModel's default
// `SessionRuntime` and the owner of the voice manager. Browser-only concerns (audio devices, wake
// lock, notifications, provider sockets) come in through [LivePlatform]; the offline Mock/demo
// backend needs none of them (UX-PLAT-020).
import { JSONArray, JSONObject, isJsonNull } from '@/lib/orgjson'
import { ktIsBlank, ktTrim } from '@/lib/kt'
import { localIsoFormat } from '@/data/Repository'
import type { Repository } from '@/data/Repository'
import { Job, REAL_SCHEDULER, delay as ktDelay, type Scheduler } from '@/domain/api/KtCoroutines'
import { CancellationException, IllegalStateException, isCancellation } from '@/domain/api/JvmExceptions'
import { ApiError } from '@/domain/api/ApiError'
import { sessionEntity, type SessionEntity } from '@/domain/db/Entities'
import { SessionEndReason } from '@/domain/db/SessionRecovery'
import { AnalysisPromptBuilder } from '@/domain/analysis/AnalysisPromptBuilder'
import { CostTracker, voiceTurn } from '@/domain/analysis/CostTracker'
import { CoverageEngine, propagatesManualTick, type ObjectiveRule } from '@/domain/analysis/CoverageEngine'
import { coverageEvidence } from '@/domain/analysis/CoverageSignals'
import { DailyMissionEngine } from '@/domain/analysis/DailyMissionEngine'
import { DemoTour } from '@/domain/analysis/DemoTour'
import { EvalPromptBuilder } from '@/domain/analysis/EvalPromptBuilder'
import { FeedbackEngine } from '@/domain/analysis/FeedbackEngine'
import { FluencyMetrics, type FluencyMetricsResult } from '@/domain/analysis/FluencyMetrics'
import { FollowUpFlow } from '@/domain/analysis/FollowUpFlow'
import { FreeTalk } from '@/domain/analysis/FreeTalk'
import { GuidedCueEngine } from '@/domain/analysis/GuidedCueEngine'
import { Intelligibility } from '@/domain/analysis/Intelligibility'
import { InvestigationResults, type InvestigationEvent } from '@/domain/analysis/InvestigationResults'
import { KmleCpx } from '@/domain/analysis/KmleCpx'
import { KmleCpxScorecard } from '@/domain/analysis/KmleCpxScorecard'
import { LifetimeStatsEngine } from '@/domain/analysis/LifetimeStats'
import { Milestones } from '@/domain/analysis/Milestones'
import { InterviewPhaseTracker } from '@/domain/analysis/PhaseTracker'
import { PresentationBuilder } from '@/domain/analysis/PresentationBuilder'
import { PromptBuilder } from '@/domain/analysis/PromptBuilder'
import { SafetyDisclaimerFilter } from '@/domain/analysis/SafetyDisclaimerFilter'
import { SceneTransitionCatalog, type Catalog as SceneCatalog } from '@/domain/analysis/SceneTransitionCatalog'
import { ScoreDomains } from '@/domain/analysis/ScoreDomains'
import { SpScript } from '@/domain/analysis/SpScript'
import { SurvivalComposer } from '@/domain/analysis/SurvivalComposer'
import { TomorrowToast } from '@/domain/analysis/TomorrowToast'
import { trackUsageEvent } from '@/pwa/usageAnalytics'
import { sessionStartFailureParams } from '@/pwa/sessionStartFailure'
import { WrapUpDetector } from '@/domain/analysis/WrapUpDetector'
import { toAnalysisMaps, toPythonRoleTranscriptJson, toPythonRoleTranscriptMaps, type TranscriptPair } from '@/domain/analysis/SessionMapper'
import { localDateToday } from '@/domain/analysis/SayItProgressTracker'
import { flattenSoapNote } from '@/domain/ui/SoapNoteFormatter'
import { SessionCompletionOwnership } from '@/domain/ui/SessionCompletionOwnership'
import { PracticeExperience } from '@/domain/ui/PracticeExperience'
import {
  EvaluationResult, FeedbackAnalysisStage, activeSessionChecklistCoverage, activeSessionState, backupBlocksAppInteraction,
  canAcceptTypedTurn, checklistItem, checklistItemIsMet, checklistItemSource, normalizeVoiceBackend,
  relayFactCard as makeRelayFactCard, type ActiveSessionState, type ChecklistItem, type PostSessionMoment,
} from '@/domain/ui/MainViewModelModels'
import { MockVoiceClient, realDelay, type DelayFn } from '@/domain/voice/MockVoiceClient'
import { SILENT_AUDIO_IO, type AudioIO } from '@/domain/voice/AudioIO'
import { SceneTransitionGate, SceneTransitionOutcome, SceneTransitionProtocol, SceneTransitionType, sceneTransitionProposal, supportsSceneTransitions, type SceneTransitionProposal } from '@/domain/voice/SceneTransition'
import { VoiceApiUsages, type VoiceApiUsage } from '@/domain/voice/VoiceApiUsage'
import { MicrophoneState, VoiceConnectionState, type VoiceClient } from '@/domain/voice/VoiceClient'
import { VoiceManager } from '@/domain/voice/VoiceManager'
import type { MainViewModel, SessionRuntime } from '@/state/MainViewModel'
import { PronunciationAudioStore } from '@/domain/voice/PronunciationAudioStore'
import { pronunciationAudioSource, type PronunciationAnalysisResult } from '@/domain/analysis/PronunciationEngine'
import {
  MemorySpoolFiles, SessionAudioCapture, mergePronunciationAnalysis, parseLearnerAudioClips, pronunciationProviders,
  runPronunciationAnalysis, serializeTranscript, withAudioQualityNote, type LiveAudioDeps,
} from './SessionAudio'

/** The Repository surface the live session needs (the real IndexedDB Repository in the app). */
export type LiveRepository = Pick<Repository,
  | 'getSetting' | 'setSetting' | 'getGeminiApiKey' | 'getGeminiModel' | 'insertSession' | 'updateSession'
  | 'getSessionById' | 'getAllSessionsList' | 'updateSessionTranscript' | 'updateSessionEndReason'
  | 'updateSessionCaseSnapshot' | 'finalizeEmptySession' | 'finalizeVoiceOnlySession' | 'getAllErrorItemsList'
  | 'listClinicalSessions' | 'getDueCountBy' | 'getOpenCommitments' | 'loadAssetFile'>

/** Browser/device capabilities of a live session (all optional: the offline mock needs none). */
export interface LivePlatform {
  /** Microphone capture + patient playback (VoiceManager's AudioIO). */
  audioIO?(): AudioIO
  /** The live provider transport for a keyed backend ("gemini" / "openai"). */
  createProviderClient?(provider: string, apiKey: string, mode: string): VoiceClient
  /** VoiceSessionService start/stop → screen wake lock (UX-PLAT-005). */
  holdWakeLock?(hold: boolean): void
  /** FeedbackCompletionWorker.enqueue → a Web Notification / in-app banner when feedback is ready. */
  enqueueFeedbackCompletion?(sessionId: number, caseName: string): void
}

/** What a keyed (provider) evaluation returns: the parsed result plus what is persisted. */
export interface ProviderEvaluation {
  evaluation: EvaluationResult
  rawEvalJson: string
  usage: { inputTokens: number; outputTokens: number; cachedTokens: number; modelUsed: string } | null
  /** Ids of the open debrief commitments sent in the rubric context (FB publish step checks only these). */
  rubricCommitmentIds?: number[]
}

export interface ProviderEvaluationInput {
  backend: string
  apiKey: string
  model: string
  transcriptJson: string
  state: ActiveSessionState
  analysisDomain: string
  nativeLanguage: string
}

export interface LiveSessionDeps {
  repository: LiveRepository
  platform?: LivePlatform
  /** Wall clock in epoch millis. */
  now?: () => number
  scheduler?: Scheduler
  /** MockVoiceClient `delay` (tests pass an instant one). */
  mockDelay?: DelayFn
  /** Math.random for the doorknob roll / voice pick. */
  random?: () => number
  /**
   * The provider-backed scoring step of finishSession (AnalysisEngine.evaluateSessionWithUsage +
   * parseEvaluationJson + applyEvidenceConfidence). Omitted, the ViewModel's FB port serves it
   * (src/state/feedback/ProviderAnalysis.ts over the installed HttpTransport); tests inject fakes.
   */
  evaluateWithProvider?(input: ProviderEvaluationInput): Promise<ProviderEvaluation>
  finalTranscriptDrainMillis?: number
  /** Learner-turn clips and the pronunciation pass (omitted: turns are not captured). */
  audio?: LiveAudioDeps
}

/** Draft / queue bookkeeping of persistTranscriptSnapshot. */
interface TranscriptPersistRequest { sessionId: number; transcript: TranscriptPair[]; learnerTurns: number; capture: SessionAudioCapture | null }

const FALLBACK_OBJECTIVES = ['Establish rapport and elicit CC', 'Screen for red flags', 'Address ICE (Ideas, Concerns, Expectations)']
const INTERVIEW_KICKOFF = '(The candidate has just entered the room and sat down. Greet them briefly and ask your opening question.)'

function asError(e: unknown): Error {
  return e instanceof Error ? e : new Error(String(e))
}

/** SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US).parse → epoch millis (local time), or null. */
export function parseLocalIso(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(value)
  if (!m) return null
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime()
}

/** Recursive JSONObject → Map (MainViewModel.jsonObjectToMap). */
export function jsonObjectToMap(json: string): Map<string, unknown> {
  try {
    const walk = (v: unknown): unknown => {
      if (v instanceof JSONObject) { const out = new Map<string, unknown>(); for (const k of v.keys()) out.set(k, walk(v.get(k))); return out }
      if (v instanceof JSONArray) { const out: unknown[] = []; for (let i = 0; i < v.length(); i++) out.push(walk(v.get(i))); return out }
      return isJsonNull(v) ? null : v
    }
    return walk(new JSONObject(ktIsBlank(json) ? '{}' : json)) as Map<string, unknown>
  } catch {
    return new Map()
  }
}

/** MainViewModel.guidedFadeKey */
function guidedFadeKey(objective: string): string {
  return 'guided_fade::' + GuidedCueEngine.skillKeyFor(objective)
}

function learnerTurnCount(transcript: readonly TranscriptPair[]): number {
  return transcript.filter(([role, text]) => role === 'doctor' && !ktIsBlank(text)).length
}

export { serializeTranscript } from './SessionAudio'

export class LiveSessionRuntime implements SessionRuntime {
  private readonly repo: LiveRepository
  private readonly platform: LivePlatform
  private readonly now: () => number
  private readonly scheduler: Scheduler
  private readonly mockDelay: DelayFn
  private readonly random: () => number

  /** voiceSessionGeneration */
  private generation = 0
  private voiceManager: VoiceManager | null = null
  private activeSessionId: number | null = null
  private activeSupportsPreReadyTextQueue = false
  private finishingJob: Job | null = null
  private readonly detachedAnalysisGenerations = new Set<number>()
  private activeVoiceUsageGeneration = -1
  private activeVoiceUsage: VoiceApiUsage | null = null
  private readonly pendingTranscriptPersists = new Map<number, TranscriptPersistRequest>()
  private transcriptPersistRunning: Promise<void> | null = null
  private checklistRules: ObjectiveRule[] = []
  private readonly checklistManualOverrides = new Map<string, boolean>()
  private interviewPhaseTracker: InterviewPhaseTracker | null = null
  private wrapUpDetector: WrapUpDetector | null = null
  private sessionStartMillis = 0
  private doctorTurnCount = 0
  private turnsSinceNewCoverage = 0
  private historyDomainsText: string | null = null
  private sceneCatalog: SceneCatalog | null = null
  private sceneTransitionsNonBlocking = true
  private sceneTransitionTimeoutJob: Job | null = null
  private relayReleaseJob: Job | null = null
  private pendingRelayErrand: SceneTransitionProposal | null = null
  /** activeSessionAudioCapture: learner clips / pronunciation spool of the session that owns the generation. */
  private activeSessionAudioCapture: SessionAudioCapture | null = null
  private readonly pronunciationSpool = new MemorySpoolFiles()
  private readonly pronunciationAudioStore = new PronunciationAudioStore(this.pronunciationSpool)
  /** Every async step the runtime starts, so tests (and pagehide) can await quiescence. */
  private readonly inFlight = new Set<Promise<unknown>>()

  constructor(private readonly vm: MainViewModel, private readonly deps: LiveSessionDeps) {
    this.repo = deps.repository
    this.platform = deps.platform ?? {}
    this.now = deps.now ?? (() => Date.now())
    this.scheduler = deps.scheduler ?? REAL_SCHEDULER
    this.mockDelay = deps.mockDelay ?? realDelay
    this.random = deps.random ?? Math.random
  }

  private track<T>(p: Promise<T>): Promise<T> {
    this.inFlight.add(p)
    void p.finally(() => this.inFlight.delete(p)).catch(() => {})
    return p
  }

  /** Resolve once every async step started so far (and those they start) has settled. */
  async idle(): Promise<void> {
    for (let i = 0; i < 50 && this.inFlight.size > 0; i++) {
      await Promise.allSettled([...this.inFlight])
    }
  }

  private get active(): ActiveSessionState { return this.vm._activeSession.value }
  private update(fn: (s: ActiveSessionState) => ActiveSessionState): void { this.vm._activeSession.update(fn) }

  /** Preload the history-domain bank the encounter phase tracker reads synchronously. */
  async preloadAssets(): Promise<void> {
    if (this.historyDomainsText != null) return
    try { this.historyDomainsText = await this.repo.loadAssetFile('history_domains.json') } catch { /* tracker stays off */ }
  }

  // ── settings-backed reads (MainViewModel.getApiKeyForBackend / getModelForBackend) ─────────────

  // @android MainViewModel.getApiKeyForBackend
  /** Trimmed on read; demo/mock stay offline even when a paid key exists. */
  getApiKeyForBackend(backend: string): string {
    switch (ktTrim(backend).toLowerCase()) {
      case 'claude': return ktTrim(this.repo.getSetting('claude_api_key', ''))
      case 'openai': return ktTrim(this.repo.getSetting('openai_api_key', ''))
      case 'gemini': return this.repo.getGeminiApiKey()
      default: return ''
    }
  }

  // @android MainViewModel.getModelForBackend
  getModelForBackend(backend: string): string {
    switch (ktTrim(backend).toLowerCase()) {
      case 'claude': return this.repo.getSetting('claude_model', 'claude-sonnet-5')
      case 'openai': return this.repo.getSetting('openai_model', 'gpt-5.1')
      default: return this.repo.getGeminiModel()
    }
  }

  // @android MainViewModel.getVoiceModelForBackend
  /** Live voice models are not interchangeable with post-session text-analysis models. */
  getVoiceModelForBackend(backend: string): string {
    switch (ktTrim(backend).toLowerCase()) {
      case 'openai': return this.repo.getSetting('openai_voice_model', 'gpt-realtime-2.1')
      case 'gemini': return this.repo.getSetting('gemini_voice_model', 'gemini-3.1-flash-live-preview')
      default: return 'offline-demo'
    }
  }

  /** `guided_mode_enabled` (Preferences) — read by the live cue card. */
  guidedModeEnabled(): boolean { return this.repo.getSetting('guided_mode_enabled', 'true') === 'true' }

  // @android MainViewModel.guidedSuccessCount
  guidedSuccessCount(objective: string): number {
    const n = Number.parseInt(this.repo.getSetting(guidedFadeKey(objective), '0'), 10)
    return Number.isFinite(n) ? n : 0
  }

  /** MainViewModel.KmlePrefs as stored (the CPX port owns editing them). */
  storedKmlePrefs(): { strictTimer: boolean; showFindings: boolean; showComplaint: boolean; showChecklistHint: boolean } {
    return {
      showComplaint: this.repo.getSetting('kmle_cpx_show_complaint', 'false') === 'true',
      strictTimer: this.repo.getSetting('kmle_cpx_strict_timer', 'false') === 'true',
      showFindings: this.repo.getSetting('kmle_cpx_show_findings', 'true') === 'true',
      showChecklistHint: this.repo.getSetting('kmle_cpx_show_hint', 'false') === 'true',
    }
  }

  // ── playback speed / mute / pause / manual turn ───────────────────────────────────────────────

  // @android MainViewModel.setPlaybackSpeed
  setPlaybackSpeed(speed: number): void {
    const plan = this.voiceManager?.planSpeed(speed)
    this.vm._playbackSpeed.value = plan?.requested ?? speed
    this.vm._playbackSpeedExperimental.value = plan?.experimental ?? (speed > 1.5)
    this.voiceManager?.setSpeed(speed)
  }

  // @android MainViewModel.toggleMicMuted
  toggleMicMuted(): void {
    const next = !this.vm._micMuted.value
    this.voiceManager?.setMuted(next)
    this.vm._micMuted.value = next
  }

  // @android MainViewModel.setMicMuted
  setMicMuted(muted: boolean): void {
    if (this.vm._micMuted.value === muted) return
    this.voiceManager?.setMuted(muted)
    this.vm._micMuted.value = muted
  }

  // @android MainViewModel.toggleSessionPaused
  /** Toggle the cost-saving live-session pause without ending or analyzing the session. */
  toggleSessionPaused(): void {
    const manager = this.voiceManager
    if (manager == null) return
    const snapshot = this.active
    if (!snapshot.isActive || snapshot.isSessionControlBusy) return
    const resume = snapshot.voiceConnectionState === VoiceConnectionState.USER_PAUSED
    const generation = this.generation
    this.update((c) => !c.isActive ? c : {
      ...c, isSessionControlBusy: true, error: null,
      status: resume ? 'Resuming voice session...' : 'Pausing voice session...',
    })
    void this.track((async () => {
      const changed = resume ? await manager.resume() : await manager.pause()
      if (this.generation !== generation || this.voiceManager !== manager) return
      if (changed) {
        if (resume && manager.usesLiveMicrophone) this.platform.holdWakeLock?.(true)
        else if (!resume) this.platform.holdWakeLock?.(false)
      } else {
        this.update((c) => ({ ...c, isSessionControlBusy: false, error: `Could not ${resume ? 'resume' : 'pause'} this voice session.` }))
      }
    })())
  }

  // @android MainViewModel.finishCurrentLearnerTurn
  /** Force the provider to close the current microphone turn and answer immediately. */
  finishCurrentLearnerTurn(): void {
    const manager = this.voiceManager
    if (manager == null) return
    const snapshot = this.active
    if (!snapshot.isActive || snapshot.voiceConnectionState !== VoiceConnectionState.READY || snapshot.isManualTurnSending) return
    const generation = this.generation
    this.update((c) => ({ ...c, isManualTurnSending: true, error: null }))
    void this.track((async () => {
      let sent = false
      try { sent = await manager.finishUserTurn() } catch { sent = false }
      if (this.generation !== generation || this.voiceManager !== manager) return
      this.update((c) => ({
        ...c,
        isManualTurnSending: false,
        status: sent ? 'Turn sent; waiting for the response' : c.status,
        error: sent ? null : 'The voice turn could not be sent. Try speaking again.',
      }))
    })())
  }

  // ── session start ────────────────────────────────────────────────────────────────────────────

  // @android MainViewModel.startDemoSession
  /**
   * Resolve a scripted demo case id to its real case JSON and start an ordinary encounter. PWA:
   * the asset read is asynchronous, so the session starts once the case file has loaded.
   */
  startDemoSession(demoCaseId: string): void {
    const entry = DemoTour.DEMO_CASE_PATIENT_FILE.get(demoCaseId)
    if (entry == null) return
    const [system, realCaseId] = entry
    void this.track((async () => {
      let jsonStr = '{}'
      try { jsonStr = await this.repo.loadAssetFile(`cases/${system}/${realCaseId}.json`) } catch { jsonStr = '{}' }
      let title: string
      try {
        const json = new JSONObject(jsonStr)
        title = `${json.optString('patient_name', realCaseId)} - ${json.optString('chief_complaint', 'Encounter')}`
      } catch { title = realCaseId }
      this.vm.startSession('encounter', realCaseId, title, jsonStr)
    })())
  }

  // @android MainViewModel.startEverydayDemoSession
  /**
   * A composed Survival scenario stamped "Advanced Beta" (scene transitions) through the offline
   * demo backend. PWA: survival banks are asset files, loaded before composing.
   */
  startEverydayDemoSession(): void {
    void this.track((async () => {
      let jsonStr: string
      try {
        const assets = await this.loadSurvivalAssets()
        jsonStr = SurvivalComposer.generateRandomScenario(assets, new Set(['Hospital Hallway']), { nextDouble: this.random, choice: (items) => items[Math.floor(this.random() * items.length)] })
      } catch (e) {
        this.vm.handleUiException('preparing the everyday English demo', e)
        return
      }
      let json: JSONObject
      try { json = new JSONObject(jsonStr) } catch { json = new JSONObject() }
      if (json.optString('scenario_type') !== 'rapid_fire') {
        json.put('advanced_beta', true)
        const catalog = await this.loadSceneCatalog()
        json.put('scene_transition_menu', catalog.promptBlockFor(json.optString('category')))
      }
      const caseId = ktIsBlank(json.optString('id', 'survival_demo')) ? 'survival_demo' : json.optString('id', 'survival_demo')
      const title = ktIsBlank(json.optString('title', 'Everyday English demo')) ? 'Everyday English demo' : json.optString('title', 'Everyday English demo')
      this.vm.startSession('survival', caseId, title, json.toString())
    })())
  }

  private survivalAssetText = new Map<string, string>()

  private async loadSurvivalAssets(): Promise<{ open(filename: string): string }> {
    const names = ['survival_situations.json', 'survival_personas.json', 'survival_roles.json', 'survival_twists.json',
      'survival_user_states.json', 'survival_interaction_goals.json']
    for (const n of names) {
      if (this.survivalAssetText.has(n)) continue
      try { this.survivalAssetText.set(n, await this.repo.loadAssetFile(n)) } catch { /* absent bank → composer fallback */ }
    }
    return {
      open: (filename: string) => {
        const text = this.survivalAssetText.get(filename)
        if (text == null) throw new Error(`asset not found: ${filename}`)
        return text
      },
    }
  }

  private async loadSceneCatalog(): Promise<SceneCatalog> {
    if (this.sceneCatalog == null) this.sceneCatalog = await SceneTransitionCatalog.load((name) => this.repo.loadAssetFile(name))
    return this.sceneCatalog
  }

  // @android MainViewModel.startSessionInternal
  startSessionInternal(mode: string, caseId: string, caseName: string, initialCaseJson: string): void {
    if (backupBlocksAppInteraction(this.vm._backupState.value)) {
      throw new IllegalStateException('Wait for the backup restore to finish and restart the app')
    }
    const nowMs = this.now()
    const currentISO = localIsoFormat(new Date(nowMs))
    let caseJson = initialCaseJson

    // Learning objectives → deterministic checklist rules, once per session.
    const objectives: string[] = []
    try {
      const json = new JSONObject(caseJson)
      if (json.has('learning_objectives')) {
        const array = json.getJSONArray('learning_objectives')
        for (let i = 0; i < array.length(); i++) objectives.push(array.getString(i))
      }
    } catch {
      objectives.push(...FALLBACK_OBJECTIVES)
    }
    this.checklistRules = CoverageEngine.rulesFor(caseJson, objectives)
    this.checklistManualOverrides.clear()
    // LIVEP: this session's answer sheets (Open Book card / levels, everyday phrasebook).
    this.vm.sessionAids.beginSession(mode, caseName, caseJson)

    const kickoffText =mode === 'interview' ? INTERVIEW_KICKOFF : (() => {
      try { return new JSONObject(caseJson).optString('kickoff_text', '') } catch { return '' }
    })()

    this.interviewPhaseTracker = mode === 'encounter' && this.historyDomainsText != null ? (() => {
      try {
        const json = new JSONObject(caseJson)
        const domainsText = this.historyDomainsText!
        return InterviewPhaseTracker.fromAsset(() => domainsText, new Map([['chief_complaint', json.optString('chief_complaint', '')]]))
      } catch { return null }
    })() : null
    this.wrapUpDetector = mode === 'encounter' ? new WrapUpDetector() : null
    this.sessionStartMillis = nowMs
    this.doctorTurnCount = 0
    this.turnsSinceNewCoverage = 0

    // From here on the new session owns every voice callback.
    const sessionGeneration = ++this.generation
    this.activeVoiceUsageGeneration = sessionGeneration
    this.activeVoiceUsage = null
    const voiceBackendVal = this.vm.voiceBackend.value
    const voiceApiKey = this.getApiKeyForBackend(voiceBackendVal)
    const voiceModelId = this.getVoiceModelForBackend(voiceBackendVal)
    const isVoiceModeMock = voiceBackendVal === 'mock'
    // MainViewModel.kt:2393 — sampled once per session.
    const saveLearnerClipsForSession = this.deps.audio != null && this.vm.learnerAudioSavingEnabled.value
    const analyzePronunciationForSession = this.deps.audio != null && this.vm.pronunciationAnalysisEnabled.value
    this.activeSupportsPreReadyTextQueue = normalizeVoiceBackend(voiceBackendVal) === 'gemini' && !ktIsBlank(voiceApiKey) && !isVoiceModeMock
    // LIVEP: the pre-visit Open Book dialog is part of session setup (never for demo/mock).
    const briefingDecision = this.vm.sessionAids.gateBriefing(normalizeVoiceBackend(voiceBackendVal))

    const advancedBetaSession = mode === 'survival' && (() => { try { return new JSONObject(caseJson).optBoolean('advanced_beta', false) } catch { return false } })()
    const sceneTransitionsSupported = supportsSceneTransitions(voiceBackendVal, isVoiceModeMock, voiceApiKey)
    if (advancedBetaSession && !sceneTransitionsSupported) {
      try { const j = new JSONObject(caseJson); j.remove('scene_transition_menu'); caseJson = j.toString() } catch { /* keep */ }
    }
    const sceneTransitionsActive = advancedBetaSession && sceneTransitionsSupported
    if (sceneTransitionsActive) void this.track(this.loadSceneCatalog().catch(() => null))

    const openingHint = this.interviewPhaseTracker?.getRescueHintParts() ?? null
    const initialChecklist = this.evaluateChecklist([])
    const initialFollowUpFlow = mode === 'follow_up'
      ? FollowUpFlow.derive(caseJson, new Map(initialChecklist.map((it) => [it.objective, checklistItemSource(it)])), 0)
      : null
    this.vm._activeSession.value = activeSessionState({
      isActive: true,
      mode, caseId, caseName, caseJson,
      createdAt: currentISO,
      transcript: [],
      checklist: initialChecklist,
      phaseHint: initialFollowUpFlow?.primary?.question ?? openingHint?.question ?? '',
      phaseHintCategory: initialFollowUpFlow?.primary?.category ?? openingHint?.category ?? '',
      phaseHintOptions: [...(initialFollowUpFlow?.options ?? this.interviewPhaseTracker?.getRescueHintOptions() ?? [])],
      wrapUpSuggested: initialFollowUpFlow?.wrapUpSuggested === true,
      availableResults: InvestigationResults.parseAvailableResults(caseJson),
    })
    this.vm._micLevel.value = 0
    this.vm._lastEvaluation.value = null
    this.vm._postSessionState.correctionDecisions.value = new Map()
    this.vm._postSessionState.correctionPredictions.value = new Map()
    this.vm._postSessionState.lastCompletedTranscript.value = []
    this.vm._postSessionState.lastCompletedAudioClips.value = new Map()
    this.vm._lastCompletedPresentationLaunch.value = null
    this.vm._lastCompletedExamManeuvers.value = []
    this.vm._micMuted.value = false
    const casePace = (() => { try { return new JSONObject(ktIsBlank(caseJson) ? '{}' : caseJson).optDouble('playback_speed', Number.NaN) } catch { return Number.NaN } })()
    const startPlaybackSpeed = Number.isNaN(casePace) ? this.vm.defaultPlaybackSpeed.value : casePace
    this.vm._playbackSpeed.value = startPlaybackSpeed
    this.vm._playbackSpeedExperimental.value = startPlaybackSpeed > 1.5

    this.voiceManager?.stop()
    // A previous draft still open in memory was abandoned, not interrupted.
    const staleId = this.activeSessionId
    if (staleId != null) {
      void this.track((async () => {
        await this.repo.finalizeEmptySession(staleId, 0)
        await this.repo.updateSessionEndReason(staleId, SessionEndReason.DISCARDED)
      })().catch(() => {}))
    }
    this.activeSessionId = null

    const doorknobActive = (() => {
      let obj: JSONObject | null = null
      try { obj = new JSONObject(caseJson) } catch { obj = null }
      const text = ktTrim(obj?.optString('doorknob_disclosure', '') ?? '')
      if (mode !== 'encounter' || ktIsBlank(text)) return false
      return this.random() < (obj?.optDouble('doorknob_probability', 0.7) ?? 0.7)
    })()
    const systemPrompt = PromptBuilder.buildSystemPrompt(mode, caseJson, doorknobActive)
    this.clearSceneTransitionState()

    const sessionPhaseTracker = this.interviewPhaseTracker
    const own = () => this.generation === sessionGeneration
    const manager: VoiceManager = new VoiceManager({
      apiKey: voiceApiKey,
      isMock: isVoiceModeMock,
      modelId: voiceModelId,
      systemPrompt,
      provider: voiceBackendVal,
      mode, caseId, caseJson, kickoffText,
      captureLearnerTurns: saveLearnerClipsForSession || analyzePronunciationForSession,
      sceneTransitionsEnabled: sceneTransitionsActive,
      brevityGuard: FreeTalk.brevityGuardFor(jsonObjectToMap(caseJson)),
      audioIO: this.platform.audioIO?.() ?? SILENT_AUDIO_IO,
      scheduler: this.scheduler,
      elapsedRealtimeMillis: this.now,
      finalTranscriptDrainMillis: this.deps.finalTranscriptDrainMillis,
      createClient: (usesLiveMicrophone) => {
        if (!usesLiveMicrophone) return new MockVoiceClient(mode, caseId, caseJson, this.mockDelay)
        const factory = this.platform.createProviderClient
        if (factory == null) throw new Error(`The ${voiceBackendVal} live voice transport is not available in this build.`)
        return factory(voiceBackendVal, voiceApiKey, mode)
      },
      callbacks: {
        onTranscript: (role, text, isFinal, learnerPcm) => {
          // Only final, non-blank turns of the owning session belong in the durable transcript.
          if (!isFinal || ktIsBlank(text) || !own()) return
          const mappedRole = role === 'user' || role === 'doctor' ? 'doctor' : role === 'model' || role === 'patient' ? 'patient' : role
          const normalizedText = mappedRole === 'patient' ? ktTrim(SafetyDisclaimerFilter.strip(text)) : ktTrim(text)
          if (ktIsBlank(normalizedText)) return
          let toPersist: TranscriptPair[] | null = null
          this.update((state) => {
            if (!own() || !state.isActive) return state
            const last = state.transcript[state.transcript.length - 1]
            if (last != null && last[0] === mappedRole && ktTrim(last[1]) === normalizedText) return state
            const next: TranscriptPair[] = [...state.transcript, [mappedRole, normalizedText]]
            toPersist = next
            return { ...state, transcript: next }
          })
          const newTranscript = toPersist as TranscriptPair[] | null
          if (newTranscript == null) return
          const index = newTranscript.length - 1
          if (mappedRole === 'doctor') {
            const newDomains = sessionPhaseTracker?.updateFromTurn(normalizedText, index) ?? new Set<string>()
            this.maybeSignalWrapUp(sessionPhaseTracker, newDomains, sessionGeneration)
          } else if (mappedRole === 'patient') {
            sessionPhaseTracker?.updateFromPatientTurn(normalizedText, index)
          }
          this.refreshPhaseHints(sessionGeneration)
          this.persistTranscriptSnapshot(newTranscript, sessionGeneration)
          if (mappedRole === 'doctor' && learnerPcm != null && learnerPcm.length > 0) {
            this.scheduleLearnerAudioCapture(sessionGeneration, index, newTranscript, learnerPcm)
          }
          this.updateChecklistCoverage(sessionGeneration)
          if (mappedRole === 'doctor') {
            this.detectInvestigationOrders(normalizedText, sessionGeneration)
            this.detectExamManeuvers(normalizedText, sessionGeneration)
          }
        },
        onStatus: (status) => {
          if (!own()) return
          const reportedError = /^error:/i.test(status) ? status.replace(/^Error: /, '') : null
          this.update((c) => !own() || !c.isActive ? c : {
            ...c, status, error: reportedError ?? c.error, isAILoading: reportedError != null ? false : c.isAILoading,
          })
        },
        onConnectionState: (connectionState) => {
          if (!own()) return
          this.update((c) => {
            if (!own() || !c.isActive) return c
            const t = this.now()
            const enteringPause = connectionState === VoiceConnectionState.USER_PAUSED && c.voiceConnectionState !== VoiceConnectionState.USER_PAUSED
            const leavingPause = c.voiceConnectionState === VoiceConnectionState.USER_PAUSED && connectionState !== VoiceConnectionState.USER_PAUSED
            const pausedAt = enteringPause ? t : leavingPause ? null : c.pausedAtMillis
            const pausedTotal = leavingPause && c.pausedAtMillis != null ? c.totalPausedMillis + Math.max(0, t - c.pausedAtMillis) : c.totalPausedMillis
            const stopsAudio = connectionState === VoiceConnectionState.USER_PAUSED || connectionState === VoiceConnectionState.RECONNECTING ||
              connectionState === VoiceConnectionState.FAILED || connectionState === VoiceConnectionState.CLOSED
            return {
              ...c,
              voiceConnectionState: connectionState,
              pausedAtMillis: pausedAt,
              totalPausedMillis: pausedTotal,
              isSessionControlBusy: connectionState === VoiceConnectionState.CONNECTING && c.isSessionControlBusy,
              error: connectionState === VoiceConnectionState.READY ? null : c.error,
              isAILoading: stopsAudio ? false : c.isAILoading,
            }
          })
        },
        onMicrophoneState: (microphoneState) => {
          if (!own()) return
          this.update((c) => !own() || !c.isActive ? c : { ...c, microphoneState })
        },
        onMicLevel: (level) => { if (own()) this.vm._micLevel.value = level },
        onAiTurnStarted: () => {
          if (!own()) return
          this.update((c) => !own() || !c.isActive ? c : { ...c, isAILoading: true })
        },
        onTurnComplete: () => {
          if (!own()) return
          this.update((c) => !own() || !c.isActive ? c : { ...c, isAILoading: false })
        },
        onUsage: (usage) => {
          if (!own() || this.activeVoiceUsageGeneration !== sessionGeneration) return
          this.activeVoiceUsage = this.activeVoiceUsage != null ? VoiceApiUsages.plus(this.activeVoiceUsage, usage) : usage
        },
        onSceneTransitionProposed: (proposal) => { if (own()) this.showSceneTransition(proposal, sessionGeneration) },
        onSceneTransitionRejected: (proposal, outcome) => { if (own()) this.recordSceneTransitionOutcome(proposal, outcome) },
        onSceneTransitionMode: (nonBlocking) => this.setSceneTransitionsNonBlocking(nonBlocking),
        onSceneCharacterChanged: (role) => { if (own()) this.vm._sceneCharacter.value = role },
      },
    })
    this.voiceManager = manager

    void this.track((async () => {
      try {
        const caseData = jsonObjectToMap(caseJson)
        const domain = ScoreDomains.inferAnalysisDomain(caseData, null, mode, null)
        const evalTemplate = AnalysisPromptBuilder.resolveEvalTemplateName(caseData, domain === 'everyday')
        const draftId = await this.repo.insertSession(sessionEntity({
          createdAt: currentISO, mode, analysisDomain: domain, caseName, caseId, evalTemplate,
          voiceBackend: voiceBackendVal, voiceModel: voiceModelId,
          analysisModel: this.getModelForBackend(this.repo.getSetting('analysis_backend', 'gemini')),
          rawTranscript: serializeTranscript([]), rawCaseJson: caseJson,
          // A row still reading in_progress is the only evidence a crash left behind.
          endReason: SessionEndReason.IN_PROGRESS,
        }))
        if (!own() || this.voiceManager !== manager) {
          await this.repo.finalizeEmptySession(draftId, 0)
          await this.repo.updateSessionEndReason(draftId, SessionEndReason.DISCARDED)
          manager.stop()
          return
        }
        this.activeSessionId = draftId
        this.activeSessionAudioCapture = new SessionAudioCapture(sessionGeneration, draftId, this.active.transcript,
          saveLearnerClipsForSession, analyzePronunciationForSession)
        // A fast typed turn may have arrived while the draft row was being inserted.
        this.persistTranscriptSnapshot(this.active.transcript, sessionGeneration)
        // LIVEP: an aid recorded while the draft row was being inserted must reach the row too.
        if (this.active.isActive && this.active.caseJson !== caseJson) await this.repo.updateSessionCaseSnapshot(draftId, this.active.caseJson)
        // LIVEP: do not connect or open the microphone until the learner has answered the
        // pre-visit card (MainViewModel.kt:2787-2796).
        const startBriefed = briefingDecision != null && (await briefingDecision.promise) === true
        if (!own() || this.voiceManager !== manager) {
          manager.stop()
          return
        }
        if (startBriefed) this.vm.sessionAids.applyOpenBookBriefing()
        this.vm.sessionAids.settleBriefing(briefingDecision)
        await manager.start()
        if (!own() || this.voiceManager !== manager) {
          manager.stop()
          return
        }
        trackUsageEvent('session_started', {
          mode: mode.slice(0, 32),
          analysis_domain: domain.slice(0, 32),
          voice_backend: voiceBackendVal.slice(0, 24),
        })
        if (manager.usesLiveMicrophone) this.platform.holdWakeLock?.(true)
        if (startPlaybackSpeed !== 1.0) manager.setSpeed(startPlaybackSpeed)
      } catch (e) {
        this.vm.sessionAids.settleBriefing(briefingDecision)
        if (this.generation === sessionGeneration) {
          // PWA-ONLY (DRIFT_LOG 2026-11-14): enum reason only, never the error text.
          trackUsageEvent('session_start_failed', {
            mode: mode.slice(0, 32),
            voice_backend: voiceBackendVal.slice(0, 24),
            ...sessionStartFailureParams(e),
          })
          this.generation = sessionGeneration + 1
          this.activeSupportsPreReadyTextQueue = false
          manager.stop()
          if (this.voiceManager === manager) this.voiceManager = null
          this.platform.holdWakeLock?.(false)
          this.update((c) => ({
            ...c,
            status: 'Connection failed',
            error: `Could not start this session: ${ApiError.userMessage(e)}`,
            voiceConnectionState: VoiceConnectionState.FAILED,
          }))
          this.vm.handleUiException('starting the voice session', e)
        }
      }
    })())
  }

  overrideKmleItem(): void {
    throw new Error('Korean CPX grading is not ported yet.')
  }

  // ── coverage / hints / investigations ────────────────────────────────────────────────────────

  private evaluateChecklist(transcript: readonly TranscriptPair[]): ChecklistItem[] {
    const rules = this.checklistRules
    if (rules.length === 0) return []
    const evidence = CoverageEngine.evaluate(rules, this.interviewPhaseTracker?.coverage ?? null, transcript)
    return rules.map((rule) => checklistItem({
      objective: rule.objective,
      evidence: evidence.get(rule.objective) ?? coverageEvidence(),
      manualOverride: this.checklistManualOverrides.get(rule.objective) ?? null,
    }))
  }

  private updateChecklistCoverage(sessionGeneration: number = this.generation): void {
    if (this.checklistRules.length === 0 && !this.vm.sessionAids.hasRules()) return
    const pre = this.active
    if (this.generation !== sessionGeneration || !pre.isActive) return
    const updated = this.evaluateChecklist(pre.transcript)
    // LIVEP: Open Book "must ask" rows and phrasebook usage tick off the same transcript.
    const aids = this.vm.sessionAids.evaluate(pre.transcript, this.interviewPhaseTracker?.coverage ?? null, pre.caseJson)
    // MainViewModel.kt:3830 — only a guided coaching_mode session fades its cues.
    if (this.guidedModeEnabled() && GuidedCueEngine.isCoachingCase(pre.caseJson)) {
      const wasMet = new Map(pre.checklist.map((it) => [it.objective, checklistItemIsMet(it)]))
      for (const item of updated) {
        if (checklistItemIsMet(item) && wasMet.get(item.objective) !== true) {
          this.repo.setSetting(guidedFadeKey(item.objective), String(Math.min(this.guidedSuccessCount(item.objective) + 1, 99)))
        }
      }
    }
    const followUpFlow = pre.mode === 'follow_up'
      ? FollowUpFlow.derive(pre.caseJson, new Map(updated.map((it) => [it.objective, checklistItemSource(it)])), learnerTurnCount(pre.transcript))
      : null
    this.update((s) => this.generation !== sessionGeneration || !s.isActive ? s : {
      ...s,
      checklist: updated,
      openBookChecklist: aids.openBookChecklist,
      phrasebookUsage: aids.phrasebookUsage,
      caseJson: aids.caseJson,
      phaseHint: followUpFlow?.primary?.question ?? s.phaseHint,
      phaseHintCategory: followUpFlow?.primary?.category ?? s.phaseHintCategory,
      phaseHintOptions: followUpFlow != null ? [...followUpFlow.options] : s.phaseHintOptions,
      wrapUpSuggested: followUpFlow?.wrapUpSuggested ?? s.wrapUpSuggested,
    })
    if (aids.caseJson !== pre.caseJson) {
      const id = this.activeSessionId
      if (id != null) void this.track(this.repo.updateSessionCaseSnapshot(id, aids.caseJson).catch(() => {}))
    }
  }

  /** Push the tracker's current suggestions into session state (single hint + picker options). */
  private refreshPhaseHints(sessionGeneration: number): void {
    const current = this.active
    const followUpFlow = current.mode === 'follow_up'
      ? FollowUpFlow.derive(current.caseJson, new Map(current.checklist.map((it) => [it.objective, checklistItemSource(it)])), learnerTurnCount(current.transcript))
      : null
    const tracker = this.interviewPhaseTracker
    if (tracker == null && followUpFlow == null) return
    const hint = followUpFlow?.primary ?? tracker?.getRescueHintParts() ?? null
    const options = [...(followUpFlow?.options ?? tracker?.getRescueHintOptions() ?? [])]
    this.update((s) => this.generation !== sessionGeneration || !s.isActive ? s : {
      ...s,
      phaseHint: hint?.question ?? s.phaseHint,
      phaseHintCategory: hint?.category ?? s.phaseHintCategory,
      phaseHintOptions: options,
    })
  }

  /** Soft closure nudge (encounter only): raised once, never ends the session. */
  private maybeSignalWrapUp(tracker: InterviewPhaseTracker | null, newDomains: ReadonlySet<string>, sessionGeneration: number): void {
    const detector = this.wrapUpDetector
    if (detector == null || tracker == null || detector.hasFired) return
    this.doctorTurnCount += 1
    this.turnsSinceNewCoverage = newDomains.size > 0 ? 0 : this.turnsSinceNewCoverage + 1
    let phasesComplete = 0
    for (let p = 0; p <= 4; p++) if (tracker.phaseProgress(p).complete) phasesComplete++
    const fired = detector.observe({
      doctorTurns: this.doctorTurnCount,
      elapsedSeconds: Math.floor((this.now() - this.sessionStartMillis) / 1000),
      phasesComplete,
      phasesTotal: 5,
      turnsSinceNewCoverage: this.turnsSinceNewCoverage,
    })
    if (fired) this.update((c) => this.generation !== sessionGeneration ? c : { ...c, wrapUpSuggested: true })
  }

  // @android MainViewModel.cycleChecklistOverride
  /** One checklist row through the learner's own verdict: rules → flipped → cleared → rules. */
  cycleChecklistOverride(objective: string): void {
    const current = this.active.checklist.find((it) => it.objective === objective)
    if (current == null) return
    const next = current.manualOverride == null ? !checklistItemIsMet({ ...current, manualOverride: null })
      : current.manualOverride === true ? false : null
    if (next == null) this.checklistManualOverrides.delete(objective)
    else this.checklistManualOverrides.set(objective, next)
    const rule = this.checklistRules.find((it) => it.objective === objective)
    if (rule != null && propagatesManualTick(rule)) this.interviewPhaseTracker?.coverage.setManualOverride(rule.domains[0], next)
    this.update((s) => !s.isActive ? s : {
      ...s, checklist: s.checklist.map((it) => it.objective === objective ? { ...it, manualOverride: next } : it),
    })
    this.refreshPhaseHints(this.generation)
    this.recordLearningEvent('checklist_override', { state: String(next) })
  }

  private detectInvestigationOrders(learnerTurn: string, sessionGeneration: number): void {
    const current = this.active
    if (!current.isActive || this.generation !== sessionGeneration) return
    const events = InvestigationResults.parseEvents(current.caseJson)
    if (events.length === 0) return
    const triggered = new Set([...current.pendingInvestigationEvents, ...current.revealedInvestigationEvents].map((it) => it.id))
    this.makeInvestigationResultsAvailable(InvestigationResults.detectOrders(learnerTurn, events, triggered), sessionGeneration, 'voice')
  }

  private makeInvestigationResultsAvailable(candidates: readonly InvestigationEvent[], sessionGeneration: number, source: string): void {
    if (candidates.length === 0) return
    let newlyAvailable: InvestigationEvent[] = []
    this.update((state) => {
      if (!state.isActive || this.generation !== sessionGeneration) { newlyAvailable = []; return state }
      const existing = new Set([...state.pendingInvestigationEvents, ...state.revealedInvestigationEvents].map((it) => it.id))
      const seen = new Set<string>()
      newlyAvailable = candidates.filter((it) => !existing.has(it.id) && !seen.has(it.id) && (seen.add(it.id), true))
      return newlyAvailable.length === 0 ? state : { ...state, pendingInvestigationEvents: [...state.pendingInvestigationEvents, ...newlyAvailable] }
    })
    for (const event of newlyAvailable) {
      this.recordLearningEvent('investigation_result_available', { event_id: event.id, title: event.title, source })
    }
  }

  // @android MainViewModel.orderInvestigation
  orderInvestigation(eventId: string): void {
    const sessionGeneration = this.generation
    const current = this.active
    if (!current.isActive) return
    const event = InvestigationResults.parseEvents(current.caseJson).find((it) => it.id === eventId)
    if (event == null) return
    this.makeInvestigationResultsAvailable([event], sessionGeneration, 'ui')
  }

  // @android MainViewModel.revealInvestigationResult
  revealInvestigationResult(eventId: string): void {
    const event = this.active.pendingInvestigationEvents.find((it) => it.id === eventId)
    if (event == null) return
    this.update((s) => {
      const revealed = [...s.revealedInvestigationEvents, event]
      const seen = new Set<string>()
      return {
        ...s,
        pendingInvestigationEvents: s.pendingInvestigationEvents.filter((it) => it.id !== eventId),
        revealedInvestigationEvents: revealed.filter((it) => !seen.has(it.id) && (seen.add(it.id), true)),
      }
    })
    this.recordLearningEvent('investigation_result_viewed', { event_id: event.id, title: event.title })
  }

  /** Korean CPX: authored examination findings revealed by a learner turn (never model-made). */
  private detectExamManeuvers(learnerTurn: string, sessionGeneration: number): void {
    const current = this.active
    if (!current.isActive || this.generation !== sessionGeneration || current.mode !== KmleCpx.SESSION_MODE) return
    const session = KmleCpx.sessionCase(current.caseJson)
    if (session == null || session.maneuvers.size === 0) return
    const found = SpScript.detect(learnerTurn, session.maneuvers.values(), true)
    if (found.length === 0) return
    this.update((s) => {
      if (!s.isActive || this.generation !== sessionGeneration) return s
      const fresh = found.filter((it) => !s.revealedExamManeuvers.includes(it))
      return fresh.length === 0 ? s : { ...s, revealedExamManeuvers: [...s.revealedExamManeuvers, ...fresh] }
    })
  }

  // ── typed turns / persistence / learning events ─────────────────────────────────────────────

  // @android MainViewModel.addLearnerTurn
  /** Returns true only when the turn was accepted for immediate send or pre-ready queueing. */
  addLearnerTurn(text: string): boolean {
    const sessionState = this.active
    const normalizedText = ktTrim(text)
    if (!sessionState.isActive || normalizedText.length === 0) return false
    const sessionGeneration = this.generation
    const manager = this.voiceManager
    if (manager == null || !canAcceptTypedTurn(sessionState.voiceConnectionState, this.activeSupportsPreReadyTextQueue)) {
      this.update((c) => this.generation !== sessionGeneration ? c : {
        ...c,
        error: manager == null
          ? 'Voice session is not available. Please end this session and try again.'
          : c.voiceConnectionState === VoiceConnectionState.CONNECTING
            ? 'Wait until the patient connection is ready before sending this message.'
            : 'Wait for the voice connection to recover before sending, or end this session and try again.',
      })
      return false
    }
    this.interviewPhaseTracker?.updateFromTurn(normalizedText, sessionState.transcript.length)
    let updatedTranscript: TranscriptPair[] | null = null
    this.update((c) => {
      if (this.generation !== sessionGeneration || !c.isActive) return c
      if (!canAcceptTypedTurn(c.voiceConnectionState, this.activeSupportsPreReadyTextQueue)) {
        return { ...c, error: c.voiceConnectionState === VoiceConnectionState.CONNECTING
          ? 'Wait until the patient connection is ready before sending this message.'
          : 'Wait for the voice connection to recover before sending this message.' }
      }
      const next: TranscriptPair[] = [...c.transcript, ['doctor', normalizedText]]
      updatedTranscript = next
      const nextHint = this.interviewPhaseTracker?.getRescueHintParts() ?? null
      return {
        ...c,
        transcript: next,
        isAILoading: true,
        phaseHint: nextHint?.question ?? c.phaseHint,
        phaseHintCategory: nextHint?.category ?? c.phaseHintCategory,
        phaseHintOptions: this.interviewPhaseTracker?.getRescueHintOptions() ?? c.phaseHintOptions,
        error: null,
      }
    })
    const accepted = updatedTranscript as TranscriptPair[] | null
    if (accepted == null) return false
    this.persistTranscriptSnapshot(accepted, sessionGeneration)
    this.updateChecklistCoverage(sessionGeneration)
    this.detectInvestigationOrders(normalizedText, sessionGeneration)
    this.detectExamManeuvers(normalizedText, sessionGeneration)
    void this.track((async () => {
      if (this.generation !== sessionGeneration) return
      if (this.voiceManager !== manager) {
        this.update((c) => this.generation !== sessionGeneration ? c : { ...c, isAILoading: false, error: 'Voice session is not available. Please end this session and try again.' })
        return
      }
      try {
        await manager.sendText(normalizedText)
      } catch (error) {
        this.update((c) => this.generation !== sessionGeneration ? c : { ...c, isAILoading: false, error: `Could not send your message: ${ApiError.userMessage(error)}` })
      }
    })())
    return true
  }

  // @android MainViewModel.persistTranscriptSnapshot
  /**
   * Keep only the newest not-yet-written snapshot per session; one ordered worker writes them, so
   * an older write can never finish after (and overwrite) a newer one.
   */
  persistTranscriptSnapshot(transcript: readonly TranscriptPair[], sessionGeneration: number = this.generation): void {
    const id = this.activeSessionId
    if (id == null || this.generation !== sessionGeneration) return
    const capture = this.activeSessionAudioCapture?.generation === sessionGeneration ? this.activeSessionAudioCapture : null
    if (capture != null) capture.latestTranscript = [...transcript]
    this.pendingTranscriptPersists.set(id, { sessionId: id, transcript: [...transcript], learnerTurns: learnerTurnCount(transcript), capture })
    if (this.transcriptPersistRunning != null) return
    this.transcriptPersistRunning = this.track((async () => {
      try {
        for (;;) {
          const first = this.pendingTranscriptPersists.entries().next()
          if (first.done) return
          this.pendingTranscriptPersists.delete(first.value[0])
          const request = first.value[1]
          try {
            if (request.capture != null) await this.persistAudioCaptureSnapshot(request.capture)
            else await this.repo.updateSessionTranscript(request.sessionId, serializeTranscript(request.transcript), request.learnerTurns)
          } catch { /* the next snapshot retries the whole transcript */ }
        }
      } finally {
        this.transcriptPersistRunning = null
      }
    })())
  }

  /** MainViewModel.persistAudioCaptureSnapshot: the newest transcript with its clip metadata. */
  private persistAudioCaptureSnapshot(capture: SessionAudioCapture): Promise<void> {
    const write = capture.persistQueue.then(async () => {
      const transcript = capture.latestTranscript
      await this.repo.updateSessionTranscript(capture.sessionId, serializeTranscript(transcript, capture.clips), learnerTurnCount(transcript))
    })
    capture.persistQueue = write.catch(() => {})
    return write
  }

  /**
   * MainViewModel.scheduleLearnerAudioCapture: spool the turn for the pronunciation pass (or note
   * why the quality gate skipped it) and save the replayable clip, off the transcript path.
   */
  private scheduleLearnerAudioCapture(sessionGeneration: number, transcriptIndex: number, transcript: readonly TranscriptPair[], pcm: Uint8Array): void {
    const capture = this.activeSessionAudioCapture?.generation === sessionGeneration ? this.activeSessionAudioCapture : null
    if (capture == null) return
    capture.latestTranscript = [...transcript]
    const job = this.track((async () => {
      if (capture.analyzePronunciation) {
        const spool = await this.pronunciationAudioStore.spoolTurn(capture.sessionId, transcriptIndex, pcm)
        if (spool.file != null) capture.pronunciationFiles.set(transcriptIndex, spool.file)
        else if (spool.quality.reason != null) capture.pronunciationQualityWarnings.set(transcriptIndex, spool.quality.reason)
      }
      if (capture.saveLearnerClips) {
        const clip = await this.deps.audio?.learnerAudioStore()?.saveTurn(capture.sessionId, transcriptIndex, pcm) ?? null
        if (clip != null) {
          capture.clips.set(transcriptIndex, clip)
          await this.persistAudioCaptureSnapshot(capture)
        }
      }
    })().catch(() => { /* a clip that could not be kept never interrupts the conversation */ }))
    capture.jobs.push(job)
  }

  /** MainViewModel.awaitLearnerAudioSaves */
  private async awaitLearnerAudioSaves(capture: SessionAudioCapture | null): Promise<void> {
    if (capture != null) await Promise.allSettled([...capture.jobs])
  }
  /** Resolve once every queued transcript snapshot is in IndexedDB (pagehide / tests). */
  async flushTranscriptPersists(): Promise<void> {
    while (this.transcriptPersistRunning != null) await this.transcriptPersistRunning
  }

  // @android MainViewModel.recordLearningEvent
  recordLearningEvent(eventType: string, details: Record<string, unknown> = {}): void {
    const current = this.active
    if (!current.isActive) return
    try {
      const root = new JSONObject(ktIsBlank(current.caseJson) ? '{}' : current.caseJson)
      const events = root.optJSONArray('learning_events') ?? new JSONArray()
      const event = new JSONObject().put('event_type', eventType).put('timestamp', localIsoFormat(new Date(this.now())))
      for (const [key, value] of Object.entries(details)) event.put(key, value ?? JSONObject.NULL)
      events.put(event)
      root.put('learning_events', events)
      const updatedJson = root.toString()
      this.vm._activeSession.value = { ...current, caseJson: updatedJson }
      const id = this.activeSessionId
      if (id != null) void this.track(this.repo.updateSessionCaseSnapshot(id, updatedJson).catch(() => {}))
    } catch { /* supplementary telemetry must never interrupt practice */ }
  }

  // ── cancel / durations ───────────────────────────────────────────────────────────────────────

  private sessionDurationSeconds(state: ActiveSessionState): number {
    const start = parseLocalIso(state.createdAt)
    const t = this.now()
    const wallClockMillis = start != null && start > 0 ? Math.max(0, Math.floor((t - start) / 1000)) * 1000 : 0
    const activePause = state.pausedAtMillis != null ? Math.max(0, t - state.pausedAtMillis) : 0
    return Math.floor(Math.max(0, wallClockMillis - state.totalPausedMillis - activePause) / 1000)
  }

  // @android MainViewModel.cancelSession
  /** End the live session without analyzing it; [endReason] records the learner's decision. */
  cancelSession(endReason: string = SessionEndReason.DISCARDED): void {
    const state = this.active
    const draftId = this.activeSessionId
    if (state.isFinishing) {
      this.finishingJob?.cancel()
      this.finishingJob = null
    }
    const audioCapture = this.activeSessionAudioCapture
    const endingGeneration = this.generation
    const usage = this.activeVoiceUsageGeneration === endingGeneration ? this.activeVoiceUsage : null
    this.generation++
    this.activeSupportsPreReadyTextQueue = false
    this.voiceManager?.stop()
    this.voiceManager = null
    this.platform.holdWakeLock?.(false)
    if (audioCapture != null) {
      void this.track((async () => {
        await this.awaitLearnerAudioSaves(audioCapture)
        await this.pronunciationAudioStore.cleanupSession(audioCapture.sessionId)
      })().catch(() => {}))
    }
    this.activeSessionAudioCapture = null
    this.activeSessionId = null
    if (draftId != null) {
      const duration = this.sessionDurationSeconds(state)
      const patientChars = state.transcript.filter(([r]) => r === 'patient' || r === 'interviewer').reduce((n, [, t]) => n + t.length, 0)
      const backend = this.vm.voiceBackend.value.toLowerCase()
      const voiceModelId = usage?.model ?? this.getVoiceModelForBackend(backend)
      const voiceCost = usage != null ? CostTracker.computeVoiceCost(usage) : backend === 'gemini'
        ? CostTracker.estimateGeminiLiveCost(state.transcript.map(([r, t]) => voiceTurn(r, t)), duration, voiceModelId, CostTracker.systemPromptCharsFor(state.caseJson)).costUsd
        : backend === 'openai' ? CostTracker.computeOpenaiVoiceCost(duration, patientChars) : 0.0
      const pendingPersist = this.transcriptPersistRunning
      void this.track((async () => {
        if (pendingPersist != null) await pendingPersist
        await this.repo.finalizeVoiceOnlySession(draftId, duration, voiceModelId, voiceCost, usage,
          backend === 'gemini' || backend === 'openai', endReason)
      })().catch(() => {}))
    }
    this.interviewPhaseTracker = null
    this.wrapUpDetector = null
    // LIVEP: release a pending pre-visit gate and drop this session's answer sheets.
    this.vm.sessionAids.endSession()
    this.clearSceneTransitionState()
    // Android kmleUngradedResult: reveal only after learner speech, never during a mock circuit.
    if (state.mode === KmleCpx.SESSION_MODE && state.transcript.some(([r, t]) => r === 'doctor' && !ktIsBlank(t)) && KmleCpx.mockExamId(state.caseJson) === '') {
      const session = KmleCpx.sessionCase(state.caseJson)
      if (session != null) this.vm._lastKmleResult.value = {
        sessionId: draftId ?? 0, caseName: state.caseName, createdAt: state.createdAt,
        scorecard: KmleCpxScorecard.build(session, null), transcript: state.transcript,
        analyzed: false, examReview: KmleCpx.examReview(session, state.transcript),
      }
    }
    this.vm._activeSession.value = activeSessionState()
    this.vm._playbackSpeed.value = 1.0
    this.vm._playbackSpeedExperimental.value = false
  }

  // ── finish → analysis ───────────────────────────────────────────────────────────────────────

  /** MainViewModel.generateUnavailableEvaluation */
  /** Also used by the HIST import (MainViewModel.importTranscript). */
  generateUnavailableEvaluation(state: ActiveSessionState, analysisDomain: string, typedDemo: boolean): EvaluationResult {
    const wordCount = state.transcript.filter(([r]) => r === 'doctor')
      .reduce((n, [, t]) => n + t.split(/\s+/).filter((w) => !ktIsBlank(w)).length, 0)
    const everyday = EvalPromptBuilder.isEverydayDomain(analysisDomain)
    const summary = typedDemo
      ? String(FeedbackEngine.mockLockedDemoResult(everyday).get('summary_feedback'))
      : 'AI scoring was not run because the selected feedback provider has no API key. Your offline fluency and intelligibility measurements below are still based on your real words.'
    let referenceSoap = ''
    try { referenceSoap = flattenSoapNote(new JSONObject(ktIsBlank(state.caseJson) ? '{}' : state.caseJson).opt('reference_soap')) } catch { referenceSoap = '' }
    return new EvaluationResult({
      grammarScore: 0, medicalAccuracy: 0, clinicalReasoning: 0, professionalism: 0, fluencyScore: 0,
      summaryFeedback: summary, soapNote: '', corrections: [], rawCorrectionsJson: '[]',
      wordCount, wpm: 0, fillerRate: 0,
      checklistChecked: [...activeSessionChecklistCoverage(state).entries()],
      analysisDomain, caseName: state.caseName, evaluationLocked: true, isTypedDemo: typedDemo, referenceSoap,
    })
  }

  private sessionVoiceCost(voiceUsage: VoiceApiUsage | null, state: ActiveSessionState, durationSeconds: number, voiceBackend: string): number {
    if (voiceUsage != null) return CostTracker.computeVoiceCost(voiceUsage)
    const patientChars = state.transcript.filter(([r]) => r === 'patient' || r === 'interviewer').reduce((n, [, t]) => n + t.length, 0)
    switch (voiceBackend.toLowerCase()) {
      case 'gemini': return CostTracker.estimateGeminiLiveCost(state.transcript.map(([r, t]) => voiceTurn(r, t)), durationSeconds,
        this.getVoiceModelForBackend(voiceBackend), CostTracker.systemPromptCharsFor(state.caseJson)).costUsd
      case 'openai': return CostTracker.computeOpenaiVoiceCost(durationSeconds, patientChars)
      default: return 0.0
    }
  }

  /**
   * MainViewModel.retrySessionAnalysis's runtime half (MainViewModel.kt:4448-4479): a new
   * generation, the stored row as the draft (so finishSession updates it in place), no voice
   * transport, and the row's exact voice usage carried over instead of being re-estimated.
   */
  private prepareRetry(sessionId: number, row: SessionEntity | null): void {
    const sessionGeneration = ++this.generation
    this.activeVoiceUsageGeneration = sessionGeneration
    this.activeVoiceUsage = row?.voiceUsageExact === true ? {
      provider: row.voiceBackend, model: row.voiceModel ?? '',
      inputTextTokens: row.voiceInputTextTokens, inputAudioTokens: row.voiceInputAudioTokens,
      outputTextTokens: row.voiceOutputTextTokens, outputAudioTokens: row.voiceOutputAudioTokens,
      cachedInputTextTokens: row.voiceCachedInputTextTokens, cachedInputAudioTokens: row.voiceCachedInputAudioTokens,
      thinkingTokens: row.voiceThinkingTokens,
    } : null
    this.activeSupportsPreReadyTextQueue = false
    this.voiceManager?.stop()
    this.voiceManager = null
    this.interviewPhaseTracker = null
    this.wrapUpDetector = null
    this.activeSessionId = sessionId
    // MainViewModel.kt:4473 — keep the stored clip metadata; nothing new is captured or analysed.
    const capture = new SessionAudioCapture(sessionGeneration, sessionId, this.active.transcript, false, false)
    for (const [index, clip] of parseLearnerAudioClips(row?.rawTranscript ?? '')) capture.clips.set(index, clip)
    this.activeSessionAudioCapture = capture
  }

  // @android MainViewModel.finishSession
  /** `retrySessionId`/`retryRow`: re-analysis of a stored row (MainViewModel.retrySessionAnalysis). */
  finishSession(retrySessionId?: number, retryRow?: SessionEntity): void {
    if (retrySessionId != null) this.prepareRetry(retrySessionId, retryRow ?? null)
    const initialState = this.active
    if (!initialState.isActive) return
    // One run per finish: only a failed run (error shown) may be retried.
    if (initialState.isFinishing && initialState.error == null) return
    if (!initialState.transcript.some(([role, text]) => role === 'doctor' && !ktIsBlank(text))) {
      this.vm._activeSession.value = { ...initialState, error: 'Say or type at least one response before finishing the session.' }
      return
    }
    const manager = this.voiceManager
    const finishingGeneration = this.generation
    const finishingDraftId = this.activeSessionId
    const finishingVoiceBackend = this.vm.voiceBackend.value
    const finishingAudioCapture = this.activeSessionAudioCapture?.generation === finishingGeneration ? this.activeSessionAudioCapture : null
    const voiceUsageBeforeDrain = this.activeVoiceUsageGeneration === finishingGeneration ? this.activeVoiceUsage : null
    this.clearSceneTransitionState()
    this.update((c) => !c.isActive ? c : {
      ...c, isAILoading: true, isFinishing: true, status: 'Finishing the final turn…', error: null,
      analysisStage: FeedbackAnalysisStage.PREPARING,
    })
    const job = new Job()
    this.finishingJob = job
    const stillOwnsUi = () => SessionCompletionOwnership.stillOwnsUi(finishingGeneration, this.generation)
    const setStage = (stage: FeedbackAnalysisStage) => this.update((c) =>
      this.generation === finishingGeneration && c.isFinishing ? { ...c, analysisStage: stage } : c)

    void this.track((async () => {
      // viewModelScope.launch dispatches after the caller returns (the finishing state lands first).
      await Promise.resolve()
      const audioCapture = finishingAudioCapture
      const releaseAudioCapture = () => { if (this.activeSessionAudioCapture?.generation === finishingGeneration) this.activeSessionAudioCapture = null }
      const cleanupPronunciationAudio = async () => { if (audioCapture != null) await this.pronunciationAudioStore.cleanupSession(audioCapture.sessionId).catch(() => {}) }
      try {
        await manager?.stopAndDrain()
        job.ensureActive()
        if (this.voiceManager === manager) this.voiceManager = null
        if (stillOwnsUi()) this.platform.holdWakeLock?.(false)
        const voiceUsage = (this.activeVoiceUsageGeneration === finishingGeneration ? this.activeVoiceUsage : null) ?? voiceUsageBeforeDrain
        // MainViewModel.kt:5250 — a final provider transcript can land after the last live tick, so
        // phrasebook usage is evaluated once more from the drained transcript and folded into the
        // case snapshot History keeps. (Only for the owner: the aids belong to the live session.)
        const drainedState = stillOwnsUi() ? this.active : initialState
        const finalAids = stillOwnsUi() && this.vm.sessionAids.hasRules()
          ? this.vm.sessionAids.evaluate(drainedState.transcript, this.interviewPhaseTracker?.coverage ?? null, drainedState.caseJson)
          : null
        const state = finalAids == null ? drainedState : { ...drainedState, phrasebookUsage: finalAids.phrasebookUsage, caseJson: finalAids.caseJson }
        await this.awaitLearnerAudioSaves(audioCapture)
        job.ensureActive()
        const transcriptJson = serializeTranscript(state.transcript, audioCapture?.clips ?? new Map())
        const durationSeconds = state.preservedDurationSeconds ?? this.sessionDurationSeconds(state)
        const pythonRoleTranscriptJson = toPythonRoleTranscriptJson(state.transcript)
        const fluencyRaw = FluencyMetrics.computeFluencyMetrics(pythonRoleTranscriptJson)
        const fluencyMetrics: FluencyMetricsResult | null = fluencyRaw != null ? FluencyMetrics.addWpm(fluencyRaw, durationSeconds) : null

        let analysisBackendVal = this.repo.getSetting('analysis_backend', 'gemini')
        let analysisApiKey = this.getApiKeyForBackend(analysisBackendVal)
        if (ktIsBlank(analysisApiKey) && analysisBackendVal !== 'gemini') {
          const geminiFallbackKey = this.getApiKeyForBackend('gemini')
          if (!ktIsBlank(geminiFallbackKey)) { analysisBackendVal = 'gemini'; analysisApiKey = geminiFallbackKey }
        }
        const analysisModel = this.getModelForBackend(analysisBackendVal)
        setStage(FeedbackAnalysisStage.SCORING)

        // Korean CPX sessions have their own Korean grader and card (MainViewModel.kt:5296-5313,
        // ported in src/state/cpx); none of the English steps below apply to them.
        if (state.mode === KmleCpx.SESSION_MODE) {
          await this.vm.completeKmleCpxSession({
            state, transcriptJson, durationSeconds, analysisBackend: analysisBackendVal, analysisApiKey, analysisModel,
            voiceUsage, finishingVoiceBackend, finishingDraftId,
            voiceCost: this.sessionVoiceCost(voiceUsage, state, durationSeconds, finishingVoiceBackend),
            voiceModel: voiceUsage?.model ?? this.getVoiceModelForBackend(finishingVoiceBackend),
            ensureActive: () => job.ensureActive(),
            stillOwnsUi,
            isDetachedAnalysis: () => this.detachedAnalysisGenerations.has(finishingGeneration),
            releaseDraft: () => { if (stillOwnsUi() && this.activeSessionId === finishingDraftId) this.activeSessionId = null },
            finishDetached: () => {
              this.detachedAnalysisGenerations.delete(finishingGeneration)
              if (finishingDraftId != null) {
                const ids = new Set(this.vm._backgroundAnalysisSessionIds.value)
                ids.delete(finishingDraftId)
                this.vm._backgroundAnalysisSessionIds.value = ids
              }
            },
          })
          // MainViewModel.kt:5143-5150 — the spool is temporary whatever the routing was.
          await cleanupPronunciationAudio()
          if (stillOwnsUi() && !this.detachedAnalysisGenerations.has(finishingGeneration)) releaseAudioCapture()
          return
        }
        const caseDataMap = jsonObjectToMap(state.caseJson)
        const analysisDomain = ScoreDomains.inferAnalysisDomain(caseDataMap, null, state.mode, null)
        const evalTemplateName = AnalysisPromptBuilder.resolveEvalTemplateName(caseDataMap, analysisDomain === 'everyday')
        const intelligibilityMetrics = Intelligibility.computeIntelligibilityMetrics(toPythonRoleTranscriptMaps(state.transcript),
          analysisDomain === 'everyday' ? 'everyday' : 'clinical')

        // Pronunciation pass (MainViewModel.kt:5394): started before scoring so the two provider
        // chains overlap. It only reads the captured audio and the transcript; its findings are
        // merged below once both have landed. Never rejects (an empty result on any failure).
        const azureKey = this.vm.azureSpeechKey.value
        const azureRegion = this.vm.azureSpeechRegion.value
        const geminiKeyForAudio = this.getApiKeyForBackend('gemini')
        let pronunciationRun: Promise<PronunciationAnalysisResult> | null = null
        if (!ktIsBlank(analysisApiKey) && audioCapture?.analyzePronunciation === true && audioCapture.pronunciationFiles.size > 0 &&
          ((!ktIsBlank(azureKey) && !ktIsBlank(azureRegion)) || !ktIsBlank(geminiKeyForAudio))) {
          const pythonTranscript = toPythonRoleTranscriptMaps(state.transcript)
          const sources = [...audioCapture.pronunciationFiles.entries()].flatMap(([turnIndex, file]) => {
            const turn = pythonTranscript[turnIndex]
            const text = turn != null && turn.get('role') === 'user' ? ktTrim(String(turn.get('text') ?? '')) : ''
            const bytes = this.pronunciationSpool.read(file)
            return ktIsBlank(text) || bytes == null ? [] : [pronunciationAudioSource({
              turnIndex, transcriptText: text, byteSize: bytes.length, loadAudio: () => this.pronunciationSpool.read(file) ?? new Uint8Array(0),
            })]
          })
          pronunciationRun = runPronunciationAnalysis({
            sources, analysisDomain, azureKey, azureRegion, geminiKey: geminiKeyForAudio, geminiModel: this.getModelForBackend('gemini'),
            nativeLanguage: this.vm.nativeLanguage.value, explanationLanguage: this.vm.nativeExplanationLang(),
            providers: this.deps.audio?.pronunciationProviders?.() ?? pronunciationProviders(),
            now: this.deps.audio?.monotonicNow ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now())),
          })
          pronunciationRun.catch(() => {}) // observed below; never an unhandled rejection
        }

        let evaluation: EvaluationResult
        let rawEvalJsonForStorage: string | null
        let analysisUsage: ProviderEvaluation['usage'] = null
        let rubricCommitmentIds: number[] = []
        if (ktIsBlank(analysisApiKey)) {
          const typedDemo = finishingVoiceBackend === 'demo' || finishingVoiceBackend === 'mock'
          evaluation = this.generateUnavailableEvaluation(state, analysisDomain, typedDemo)
          rawEvalJsonForStorage = new JSONObject().put('_demo', typedDemo).put('_locked', true)
            .put('summary_feedback', evaluation.summaryFeedback).put('corrections', new JSONArray())
            .put('anki_cards', new JSONArray()).put('shadowing_items', new JSONArray()).toString()
        } else {
          const evaluate = this.deps.evaluateWithProvider ?? ((input: ProviderEvaluationInput) => this.vm.evaluateSessionWithProvider(input))
          const result = await evaluate({
            backend: analysisBackendVal, apiKey: analysisApiKey, model: analysisModel, transcriptJson, state,
            analysisDomain, nativeLanguage: this.vm.nativeLanguage.value,
          })
          evaluation = result.evaluation
          rawEvalJsonForStorage = result.rawEvalJson
          analysisUsage = result.usage
          rubricCommitmentIds = result.rubricCommitmentIds ?? []
        }
        job.ensureActive()
        // Calibrate/merge (MainViewModel.kt:5459-5538): name the turns the on-device quality gate
        // skipped, then fold in the pronunciation pass started before scoring.
        if (audioCapture != null) evaluation = withAudioQualityNote(evaluation, audioCapture.pronunciationQualityWarnings)
        if (pronunciationRun != null) {
          const pronAnalysis = await pronunciationRun
          job.ensureActive()
          evaluation = mergePronunciationAnalysis(evaluation, pronAnalysis, intelligibilityMetrics)
        }
        setStage(FeedbackAnalysisStage.BUILDING_CARDS)

        const claudeCost = analysisUsage != null
          ? CostTracker.computeAnalysisCost(analysisBackendVal, analysisUsage.inputTokens, analysisUsage.outputTokens, analysisUsage.cachedTokens, analysisUsage.modelUsed || analysisModel)
          : 0.0
        const voiceCost = this.sessionVoiceCost(voiceUsage, state, durationSeconds, finishingVoiceBackend)
        let rawClaudeResponseJson: string | null = rawEvalJsonForStorage
        try {
          const root = !ktIsBlank(rawEvalJsonForStorage ?? '')
            ? new JSONObject(rawEvalJsonForStorage!.replaceAll('```json', '').replaceAll('```', '').trim())
            : new JSONObject()
          if (fluencyMetrics != null) {
            const fm = new JSONObject()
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
          const combinedIntelligibility = evaluation.intelligibility ?? (intelligibilityMetrics.size > 0 ? intelligibilityMetrics : null)
          if (combinedIntelligibility != null) root.put('intelligibility', mapToJson(combinedIntelligibility))
          root.put('_analysis_prompt_version', EvalPromptBuilder.PROMPT_VERSION)
          root.put('_analysis_model_used', analysisUsage?.modelUsed ?? analysisModel)
          if (evaluation.reliabilityBadge != null) root.put('score_reliability', mapToJson(evaluation.reliabilityBadge))
          if (!evaluation.evaluationLocked) {
            const scores = new JSONObject()
            if (analysisDomain === 'everyday') {
              scores.put('naturalness', evaluation.grammarScore / 10.0)
              scores.put('interaction', evaluation.medicalAccuracy / 10.0)
              scores.put('comprehension_repair', evaluation.clinicalReasoning / 10.0)
            } else {
              scores.put('grammar', evaluation.grammarScore / 10.0)
              scores.put('medical_accuracy', evaluation.medicalAccuracy / 10.0)
              scores.put('clinical_reasoning', evaluation.clinicalReasoning / 10.0)
              scores.put('professionalism', evaluation.professionalism / 10.0)
            }
            scores.put('fluency', evaluation.fluencyScore / 10.0)
            root.put('overall_scores', scores)
          }
          rawClaudeResponseJson = root.toString()
        } catch { rawClaudeResponseJson = rawEvalJsonForStorage }

        const completedSession: SessionEntity = sessionEntity({
          id: finishingDraftId ?? 0,
          createdAt: state.createdAt, mode: state.mode, analysisDomain, caseName: state.caseName, caseId: state.caseId,
          evalTemplate: evalTemplateName, voiceBackend: finishingVoiceBackend,
          voiceModel: voiceUsage?.model ?? this.getVoiceModelForBackend(finishingVoiceBackend),
          analysisModel: analysisUsage?.modelUsed ?? analysisModel,
          rawCaseJson: ktIsBlank(state.caseJson) ? '{}' : state.caseJson,
          rawTranscript: transcriptJson,
          learnerTurnCount: learnerTurnCount(state.transcript),
          durationSeconds,
          rawClaudeResponse: rawClaudeResponseJson,
          rawEvalJson: rawEvalJsonForStorage,
          grammarScore: evaluation.grammarScore,
          medicalAccuracyScore: evaluation.medicalAccuracy,
          clinicalReasoningScore: evaluation.clinicalReasoning,
          professionalismScore: evaluation.professionalism,
          fluencyScore: evaluation.fluencyScore,
          summaryFeedback: evaluation.summaryFeedback,
          studentSoapNote: '',
          soapNote: evaluation.soapNote,
          checklistResults: evaluation.checklistResultsJson,
          historyCompleteness: evaluation.historyCompleteness,
          iceElicited: evaluation.iceElicited ? 1 : 0,
          empathyMarkersFound: evaluation.empathyMarkersJson,
          referenceSoap: evaluation.referenceSoap,
          corrections: evaluation.rawCorrectionsJson,
          ankiCards: evaluation.ankiCardsJson,
          userWordCount: fluencyMetrics?.userWordCount ?? evaluation.wordCount,
          wordsPerMinute: fluencyMetrics?.wordsPerMinute ?? 0.0,
          fillerRate: fluencyMetrics?.fillerRate ?? 0.0,
          talkTimeRatio: fluencyMetrics?.talkTimeRatio ?? 0.0,
          claudeInputTokens: analysisUsage?.inputTokens ?? 0,
          claudeOutputTokens: analysisUsage?.outputTokens ?? 0,
          claudeCachedTokens: analysisUsage?.cachedTokens ?? 0,
          claudeCostUsd: claudeCost,
          voiceCostUsd: voiceCost,
          totalCostUsd: claudeCost + voiceCost,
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
        // A skip (cancelSession while finishing) must win over this run's `completed` write.
        job.ensureActive()
        let completedSessionId: number
        if (finishingDraftId != null) {
          await this.repo.updateSession(completedSession)
          completedSessionId = finishingDraftId
        } else {
          completedSessionId = await this.repo.insertSession(completedSession)
        }
        const isDetachedAnalysis = this.detachedAnalysisGenerations.has(finishingGeneration)
        const mayPresentFeedback = () => stillOwnsUi() && !isDetachedAnalysis
        if (stillOwnsUi() && this.activeSessionId === finishingDraftId) this.activeSessionId = null

        if (finishingVoiceBackend === 'demo') {
          this.vm.recordDemoSessionFinished(state.caseId, analysisDomain, mayPresentFeedback(), await this.repo.getAllSessionsList())
        }

        // FB publish step (MainViewModel.kt:5723-5853): review SRS + commitment checks, the
        // reliability badge, lastSessionId/lastEvaluation and the initial correction decisions.
        await this.vm.publishSessionFeedback({
          evaluation: evaluation.copy({
            reliability: evaluation.reliability,
            fluencyMetrics,
            intelligibility: evaluation.intelligibility ?? (intelligibilityMetrics.size > 0 ? intelligibilityMetrics : null),
          }),
          sessionId: completedSessionId, state, analysisDomain, mayPresentFeedback, rubricCommitmentIds,
        })
        if (mayPresentFeedback()) {
          this.vm._postSessionState.lastCompletedTranscript.value = state.transcript
          this.vm._lastCompletedExamManeuvers.value = PeAtlas.examManeuvers(state.caseJson)
          this.vm._lastCompletedPresentationLaunch.value = PresentationBuilder.buildLaunch(new Map<string, unknown>([
            ['id', completedSessionId], ['mode', state.mode], ['case_name', state.caseName],
            ['raw_case_json', state.caseJson], ['raw_transcript', transcriptJson],
          ]))
          this.vm._postSessionState.lastCompletedAudioClips.value = new Map(
            [...(audioCapture?.clips ?? new Map<number, { relativePath: string; durationMs: number }>())]
              .map(([index, clip]) => [index, { path: clip.relativePath, durationMs: clip.durationMs }]))
        }
        await cleanupPronunciationAudio()
        if (mayPresentFeedback()) {
          releaseAudioCapture()
          this.vm._activeSession.value = activeSessionState()
        }
        if (mayPresentFeedback() && !evaluation.evaluationLocked) {
          try { await this.evaluatePostSessionMoments() } catch { /* supplementary */ }
        }
        if (isDetachedAnalysis) {
          this.detachedAnalysisGenerations.delete(finishingGeneration)
          if (finishingDraftId != null) {
            const ids = new Set(this.vm._backgroundAnalysisSessionIds.value)
            ids.delete(finishingDraftId)
            this.vm._backgroundAnalysisSessionIds.value = ids
          }
          this.vm._feedbackReadyEvent.value = { sessionId: completedSessionId, caseName: state.caseName }
        }
      } catch (e) {
        if (isCancellation(e) || !job.isActive) return
        // An accident the learner did not choose: the row stays recoverable on Home.
        if (finishingDraftId != null) {
          try { await this.repo.updateSessionEndReason(finishingDraftId, SessionEndReason.ANALYSIS_FAILED) } catch { /* best effort */ }
        }
        if (this.detachedAnalysisGenerations.delete(finishingGeneration) && finishingDraftId != null) {
          const ids = new Set(this.vm._backgroundAnalysisSessionIds.value)
          ids.delete(finishingDraftId)
          this.vm._backgroundAnalysisSessionIds.value = ids
        }
        if (stillOwnsUi()) {
          this.vm._activeSession.value = { ...this.active, isAILoading: false, error: `Failed to evaluate session: ${ApiError.userMessage(asError(e))}` }
        }
      } finally {
        if (this.finishingJob === job) this.finishingJob = null
      }
    })())
  }

  // @android MainViewModel.continueAnalysisInBackground
  /** Leave the wait screen without cancelling the saved session or its evaluation. */
  continueAnalysisInBackground(): void {
    const state = this.active
    if (!state.isActive || !state.isFinishing || state.error != null) return
    const sessionId = this.activeSessionId
    if (sessionId == null) return
    this.detachedAnalysisGenerations.add(this.generation)
    this.vm._backgroundAnalysisSessionIds.value = new Set([...this.vm._backgroundAnalysisSessionIds.value, sessionId])
    this.platform.enqueueFeedbackCompletion?.(sessionId, state.caseName)
    this.vm._activeSession.value = activeSessionState()
  }

  /** A milestone takes the modal slot; otherwise the once-a-day "see you tomorrow" toast. */
  /** Also run by the HIST import after a successful, unlocked analysis. */
  async evaluatePostSessionMoments(): Promise<void> {
    const freshSessions = (await this.repo.getAllSessionsList()).filter((it) => !KmleCpx.isKmleSession(it.mode, it.analysisDomain))
    const freshErrorItems = await this.repo.getAllErrorItemsList()
    const masteredCount = freshErrorItems.filter((it) => it.state === 'mastered').length
    const stats = LifetimeStatsEngine.computeLifetimeStats(freshSessions, masteredCount)
    const newMilestones = Milestones.checkAndMarkNew(
      { sessions: stats.sessions, minutes: stats.minutes, streak: stats.streak, mastered: stats.mastered },
      () => this.repo.getSetting(Milestones.SETTING_KEY, '[]'),
      (v) => this.repo.setSetting(Milestones.SETTING_KEY, v),
    )
    if (newMilestones.length > 0) {
      this.setPostSessionMoment({ kind: 'MilestoneMoment', milestones: newMilestones, stats })
      return
    }
    const todayIso = localDateToday()
    const lastToastDate = this.repo.getSetting('tomorrow_toast_date', '')
    if (!TomorrowToast.shouldShow(false, todayIso, lastToastDate)) return
    this.repo.setSetting('tomorrow_toast_date', todayIso)
    const isDemoBackend = this.repo.getSetting('voice_backend', 'gemini') === 'demo'
    let content
    if (isDemoBackend) {
      const everydayExperience = PracticeExperience.fromStorage(this.repo.getSetting(PracticeExperience.SETTING_KEY, '')) === 'EVERYDAY_ENGLISH'
      if (everydayExperience) {
        content = TomorrowToast.buildToastContent(stats.streak, null, true, true)
      } else {
        const completed = DemoTour.getCompletedDemoCases(() => this.repo.getSetting('demo_cases_completed', ''))
        const demoComplete = DemoTour.isTourComplete(completed)
        const nextLabel = !demoComplete ? DemoTour.getFirstUnseenDemoCaseId(completed) : null
        content = TomorrowToast.buildToastContent(stats.streak, null, true, demoComplete, nextLabel)
      }
    } else {
      let missionTitle: string | null = null
      try {
        const tomorrow = new Date(this.now())
        tomorrow.setDate(tomorrow.getDate() + 1)
        const eod = new Date(this.now())
        eod.setDate(eod.getDate() + 2)
        const recentClinical = toAnalysisMaps(await this.repo.listClinicalSessions(30))
        const dueCountTomorrow = await this.repo.getDueCountBy(localIsoFormat(eod))
        const openCommitments = await this.repo.getOpenCommitments(1)
        const pad = (n: number) => String(n).padStart(2, '0')
        missionTitle = DailyMissionEngine.generateMission(recentClinical, dueCountTomorrow, openCommitments,
          `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}`).title
      } catch { missionTitle = null }
      content = TomorrowToast.buildToastContent(stats.streak, missionTitle, false)
    }
    this.setPostSessionMoment({ kind: 'Toast', content })
  }

  private setPostSessionMoment(moment: PostSessionMoment | null): void {
    this.vm._postSessionState.postSessionMoment.value = moment
  }

  // @android MainViewModel.dismissPostSessionMoment
  dismissPostSessionMoment(): void {
    this.setPostSessionMoment(null)
  }

  // ── page lifecycle (MainViewModel.onCleared; UX-PLAT-003/004) ──────────────────────────────────

  /**
   * iOS suspends a hidden page's audio: persist every queued turn, then treat the live session as
   * RECONNECTING-degraded (mic gated, provider closed via a user-style pause) so nothing is
   * captured or played until the learner explicitly resumes. The transcript is never dropped.
   */
  async onPageHidden(): Promise<void> {
    const manager = this.voiceManager
    const state = this.active
    await this.flushTranscriptPersists()
    if (!state.isActive || state.isFinishing || manager == null) return
    const generation = this.generation
    if (manager.usesLiveMicrophone) {
      const paused = await manager.pause()
      if (paused && this.generation === generation) this.platform.holdWakeLock?.(false)
    }
    await this.flushTranscriptPersists()
  }

  // @android MainViewModel.onCleared
  /** onCleared: drop every late callback and close the microphone and socket. */
  dispose(): void {
    this.generation++
    this.activeSupportsPreReadyTextQueue = false
    this.voiceManager?.stop()
    this.voiceManager = null
    this.platform.holdWakeLock?.(false)
  }

  // ── Survival "Advanced Beta": scene transitions ─────────────────────────────────────────────

  private showSceneTransition(proposal: SceneTransitionProposal, sessionGeneration: number): void {
    const previous = this.vm._sceneTransition.value
    if (previous != null && previous.id !== proposal.id) this.declineSceneTransitionInternal(previous, SceneTransitionOutcome.EXPIRED_UNANSWERED)
    this.sceneTransitionTimeoutJob?.cancel()
    this.vm._sceneTransition.value = proposal
    const job = new Job()
    this.sceneTransitionTimeoutJob = job
    void ktDelay(this.vm._sceneTransitionTimeoutMillis.value, job, this.scheduler).then(() => {
      if (this.generation !== sessionGeneration || this.vm._sceneTransition.value?.id !== proposal.id) return
      this.vm._sceneTransition.value = null
      this.declineSceneTransitionInternal(proposal, SceneTransitionOutcome.EXPIRED_UNANSWERED)
    }, () => {})
  }

  private setSceneTransitionsNonBlocking(nonBlocking: boolean): void {
    this.sceneTransitionsNonBlocking = nonBlocking
    this.vm._sceneTransitionTimeoutMillis.value = nonBlocking ? SceneTransitionGate.PROPOSAL_TIMEOUT_MILLIS : SceneTransitionGate.PROPOSAL_TIMEOUT_BLOCKING_MILLIS
  }

  // @android MainViewModel.dismissSceneTransition
  dismissSceneTransition(): void {
    const proposal = this.vm._sceneTransition.value
    if (proposal == null) return
    this.sceneTransitionTimeoutJob?.cancel()
    this.sceneTransitionTimeoutJob = null
    this.vm._sceneTransition.value = null
    this.declineSceneTransitionInternal(proposal, SceneTransitionOutcome.DECLINED_BY_USER)
  }

  private declineSceneTransitionInternal(proposal: SceneTransitionProposal, outcome: SceneTransitionOutcome): void {
    this.recordSceneTransitionOutcome(proposal, outcome)
    const manager = this.voiceManager
    if (manager != null) void this.track(manager.declineSceneTransition(proposal, outcome))
  }

  private recordSceneTransitionOutcome(proposal: SceneTransitionProposal, outcome: SceneTransitionOutcome): void {
    this.recordLearningEvent('scene_transition_outcome', { type: proposal.type.wire, outcome: outcome.wire, blocking_tools: !this.sceneTransitionsNonBlocking })
  }

  // @android MainViewModel.acceptSceneTransition
  /** The stage-direction line is persisted before the live session is told to change scene. */
  acceptSceneTransition(): void {
    const proposal = this.vm._sceneTransition.value
    if (proposal == null) return
    this.sceneTransitionTimeoutJob?.cancel()
    this.sceneTransitionTimeoutJob = null
    this.vm._sceneTransition.value = null
    const manager = this.voiceManager
    if (manager == null) return
    const sessionGeneration = this.generation
    const isSoloErrand = proposal.type === SceneTransitionType.SOLO_ERRAND
    const relayFacts = isSoloErrand ? this.buildRelayFacts(proposal) : []
    if (isSoloErrand && relayFacts.length === 0) {
      this.declineSceneTransitionInternal(proposal, SceneTransitionOutcome.EXPIRED_UNANSWERED)
      this.update((c) => this.generation !== sessionGeneration || !c.isActive ? c : { ...c, status: 'That errand didn\'t work out — carry on where you are.' })
      return
    }
    if (relayFacts.length > 0) {
      this.vm._relayFactCard.value = makeRelayFactCard({ place: ktIsBlank(proposal.place) ? proposal.title : proposal.place, facts: relayFacts, awaitingReturn: true })
      this.recordRelayFacts(proposal, relayFacts)
    }
    this.appendSceneTransitionTurn(proposal, relayFacts, sessionGeneration)
    this.recordLearningEvent('scene_transition', { type: proposal.type.wire, title: proposal.title })
    this.recordSceneTransitionOutcome(proposal, SceneTransitionOutcome.ACCEPTED)
    if (relayFacts.length === 0) {
      void this.track(manager.acceptSceneTransition(proposal))
      return
    }
    void this.track(manager.beginSoloErrand(proposal))
    this.pendingRelayErrand = proposal
    this.relayReleaseJob?.cancel()
    const job = new Job()
    this.relayReleaseJob = job
    void ktDelay(SceneTransitionGate.RELAY_READING_TIMEOUT_MILLIS, job, this.scheduler).then(() => this.releaseRelayErrand(sessionGeneration), () => {})
  }

  // @android MainViewModel.startRelayReport
  startRelayReport(): void {
    this.releaseRelayErrand(this.generation)
  }

  private releaseRelayErrand(sessionGeneration: number): void {
    if (this.generation !== sessionGeneration) return
    this.relayReleaseJob?.cancel()
    this.relayReleaseJob = null
    const proposal = this.pendingRelayErrand
    if (proposal == null) return
    this.pendingRelayErrand = null
    const card = this.vm._relayFactCard.value
    if (card != null) this.vm._relayFactCard.value = { ...card, awaitingReturn: false }
    const manager = this.voiceManager
    if (manager != null) void this.track(manager.acceptSceneTransition(proposal))
  }

  // @android MainViewModel.dismissRelayFactCard
  dismissRelayFactCard(): void {
    this.releaseRelayErrand(this.generation)
    this.vm._relayFactCard.value = null
  }

  // @android MainViewModel.returnToPreviousCharacter
  returnToPreviousCharacter(): void {
    const manager = this.voiceManager
    const currentRole = this.vm._sceneCharacter.value
    if (manager == null || currentRole == null || !manager.canReturnToPreviousCharacter()) return
    this.vm._sceneCharacter.value = null
    const sessionGeneration = this.generation
    const proposal = sceneTransitionProposal({ id: '', type: SceneTransitionType.RETURN_TO_PREVIOUS, title: '', description: '' })
    this.appendSceneTransitionTurn(proposal, [], sessionGeneration)
    this.recordLearningEvent('scene_transition', { type: proposal.type.wire, title: 'learner_initiated' })
    void this.track((async () => {
      if (!(await manager.returnToPreviousCharacter()) && this.generation === sessionGeneration) this.vm._sceneCharacter.value = currentRole
    })())
  }

  private buildRelayFacts(proposal: SceneTransitionProposal): string[] {
    try {
      const category = new JSONObject(ktIsBlank(this.active.caseJson) ? '{}' : this.active.caseJson).optString('category', '')
      return this.sceneCatalog?.errandFacts(category, proposal.place) ?? []
    } catch { return [] }
  }

  private recordRelayFacts(proposal: SceneTransitionProposal, facts: readonly string[]): void {
    const current = this.active
    if (!current.isActive) return
    try {
      const root = new JSONObject(ktIsBlank(current.caseJson) ? '{}' : current.caseJson)
      const entries = root.optJSONArray('relay_facts') ?? new JSONArray()
      const arr = new JSONArray()
      for (const f of facts) arr.put(f)
      entries.put(new JSONObject().put('place', proposal.place).put('facts', arr))
      root.put('relay_facts', entries)
      const updated = root.toString()
      this.vm._activeSession.value = { ...current, caseJson: updated }
      const id = this.activeSessionId
      if (id != null) void this.track(this.repo.updateSessionCaseSnapshot(id, updated).catch(() => {}))
    } catch { /* supplementary */ }
  }

  private appendSceneTransitionTurn(proposal: SceneTransitionProposal, relayFacts: readonly string[], sessionGeneration: number): void {
    const line = SceneTransitionProtocol.transcriptLineFor(proposal, relayFacts)
    let updated: TranscriptPair[] | null = null
    this.update((s) => {
      if (this.generation !== sessionGeneration || !s.isActive) return s
      const next: TranscriptPair[] = [...s.transcript, [SceneTransitionProtocol.NARRATOR_ROLE, line]]
      updated = next
      return { ...s, transcript: next }
    })
    const persisted = updated as TranscriptPair[] | null
    if (persisted != null) this.persistTranscriptSnapshot(persisted, sessionGeneration)
  }

  /** Drop any beta scene-transition UI state; the socket is already gone, so nothing is owed. */
  private clearSceneTransitionState(): void {
    this.sceneTransitionTimeoutJob?.cancel()
    this.sceneTransitionTimeoutJob = null
    this.relayReleaseJob?.cancel()
    this.relayReleaseJob = null
    this.pendingRelayErrand = null
    this.vm._sceneTransition.value = null
    this.vm._relayFactCard.value = null
    this.vm._sceneCharacter.value = null
    this.setSceneTransitionsNonBlocking(true)
  }

  /** Test/diagnostic view of the current voice generation. */
  get currentGeneration(): number { return this.generation }
  /** Test/diagnostic view of the draft row id owned by the live session. */
  get draftSessionId(): number | null { return this.activeSessionId }
  /** Exposed for the microphone-state UI and tests. */
  get hasVoiceManager(): boolean { return this.voiceManager != null }
}

function mapToJson(map: ReadonlyMap<string, unknown>): JSONObject {
  const out = new JSONObject()
  for (const [k, v] of map) out.put(k, v instanceof Map ? mapToJson(v) : (v as never))
  return out
}
