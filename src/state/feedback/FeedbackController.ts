// Port of the post-session feedback ops of ui/MainViewModel.kt (VM_OPERATIONS_A/B.md rows for
// FEEDBACK.md): publishing a finished evaluation (finishSession :5723-5853), correction triage
// (:4094-4266), History triage (:4268-4373), self-assessment/SOAP/reflection (:4033-4092, :4375),
// CSV export (:4384), deep clinical review (:1807-1891), My Phrasebook (:1927), speaking judges and
// the feedback redo (:6738-6995, :6998-7082), SRS writes (:6457-6652).
//
// Kotlin launches these on viewModelScope; here every async effect is tracked so tests (and the
// screen) can await `idle()`. SRS writes are serialized, like the single-threaded Main dispatcher
// that orders Android's launches.
import { MutableStateFlow, type StateFlow } from '@/state/flow'
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { ktIsBlank, ktTrim, toIntOrNull } from '@/lib/kt'
import type { Repository } from '@/data/Repository'
import { AnalysisEngine } from '@/domain/analysis/AnalysisEngine'
import { AnkiExporter } from '@/domain/export/AnkiExporter'
import { CommitmentResults } from '@/domain/analysis/CommitmentResults'
import { CorrectionFeedbackMemory } from '@/domain/analysis/CorrectionFeedbackMemory'
import { CorrectionPatternId } from '@/domain/analysis/CorrectionPatternId'
import { KmleCpx } from '@/domain/analysis/KmleCpx'
import { L1InterferenceCatalog } from '@/domain/analysis/L1InterferenceCatalog'
import { MisconceptionReview, misconceptionFindingKey, misconceptionFindingToJson } from '@/domain/analysis/MisconceptionReview'
import { MyPhrasebook, myPhrase, type MyPhrase } from '@/domain/analysis/MyPhrasebook'
import { PronunciationEvidencePolicy } from '@/domain/analysis/PronunciationEvidencePolicy'
import { PronunciationProgressTracker } from '@/domain/analysis/PronunciationProgressTracker'
import { ScoringCalibration } from '@/domain/analysis/ScoringCalibration'
import { SessionReflection, localDateNowEpochDay, type SessionFeeling } from '@/domain/analysis/SessionReflection'
import { SpeakingAttemptJudge, type SpeakingJudgment } from '@/domain/analysis/SpeakingAttemptJudge'
import { SpokenReviewJudge } from '@/domain/analysis/SpokenReviewJudge'
import { SrsEngine } from '@/domain/analysis/SrsEngine'
import { reviewTarget } from '@/domain/analysis/ReviewBuilder'
import { toAnalysisMap, toPythonRoleTranscriptMaps, type TranscriptPair } from '@/domain/analysis/SessionMapper'
import { ErrorIdentity } from '@/domain/db/ErrorIdentity'
import { EverydayPhrasebook, type PhrasebookAidsUsed } from '@/domain/analysis/EverydayPhrasebook'
import { openBookAidsUsed, type OpenBookAidsUsed } from '@/domain/analysis/OpenBookEngine'
import { errorItemEntity, type ErrorItemEntity, type SessionEntity } from '@/domain/db/Entities'
import { localIsoFormat } from '@/domain/ui/DashboardAnalysis'
import {
  CorrectionDecision, EvaluationResult, autoSaveCorrectionDecision, correctionDecisionOf,
  deepClinicalReviewUiState, isBulkAcceptableCorrection, sessionReflectionUiState,
  type ActiveSessionState, type DeepClinicalReviewUiState, type HistoryTriageState,
  type SessionReflectionUiState, type SrsCorrection,
} from '@/domain/ui/MainViewModelModels'
import type { HistoryCorrectionRecord } from '@/domain/ui/SessionEvaluationMapper'
import { jsonObjectToMap } from '@/state/live/LiveSessionRuntime'
import {
  checklistResultsToMaps, createProviderEvaluator, overallScoresForReliability, parseReviewTargets,
  type FbProviderEvaluation,
} from './ProviderAnalysis'
import type { ProviderEvaluationInput } from '@/state/live/LiveSessionRuntime'

/** The Repository surface the feedback ops use (the real IndexedDB Repository in the app). */
export type FeedbackRepository = Pick<Repository,
  | 'getSetting' | 'setSetting' | 'getGeminiApiKey' | 'getGeminiModel' | 'loadAssetFile' | 'getSessionById'
  | 'getAllSessionsList' | 'updateSessionCorrections' | 'updateSessionRawEvaluation' | 'saveStudentSoap'
  | 'saveSelfScores' | 'insertErrorItem' | 'updateErrorItem' | 'deleteErrorItemByKey' | 'getAllErrorItemsList'
  | 'getErrorItemByKey' | 'recordCommitmentCheck'> & {
  readonly errorItems: { first(): Promise<ErrorItemEntity[]> }
  readonly commitments: { first(): Promise<import('@/domain/db/Entities').DebriefCommitmentEntity[]> }
}

/** What the controller reads from / writes into the ViewModel. */
export interface FeedbackHost {
  readonly _lastEvaluation: MutableStateFlow<EvaluationResult | null>
  readonly _postSessionState: {
    correctionDecisions: MutableStateFlow<ReadonlyMap<string, unknown>>
    correctionPredictions: MutableStateFlow<ReadonlyMap<string, unknown>>
    lastCompletedTranscript: MutableStateFlow<readonly unknown[]>
    lastCompletedAudioClips: MutableStateFlow<ReadonlyMap<number, unknown>>
    deepClinicalReview: MutableStateFlow<unknown>
    sessionReflection: MutableStateFlow<unknown>
  }
  readonly nativeLanguage: StateFlow<string>
  handleUiException(source: string, throwable: unknown): void
  recordLearningEvent(eventType: string, details?: Record<string, unknown>): void
}

/** A CSV file ready to share (Android returns a java.io.File in cacheDir/shared_cards). */
export interface ExportedCsv {
  name: string
  mimeType: 'text/csv'
  text: string
}

export interface FeedbackDeps {
  /** Wall clock (Date()). */
  now?: () => Date
  /** Test seam for provider calls (deep review, analysis): an engine over a fake transport. */
  engine?: () => AnalysisEngine
  /** Test seam for the speaking judges. */
  judges?: {
    judge?: typeof SpeakingAttemptJudge.judge
    judgeWithAzure?: typeof SpeakingAttemptJudge.judgeWithAzure
    judgeRedo?: typeof SpokenReviewJudge.judgeRedo
    judgeTransfer?: typeof SpokenReviewJudge.judgeTransfer
  }
}

const lower = (d: CorrectionDecision): string => d.toLowerCase()

export class FeedbackController {
  /** MainViewModel.lastSessionId — the row the feedback on screen belongs to. */
  lastSessionId: number | null = null
  private readonly pending = new Set<Promise<unknown>>()
  private srsQueue: Promise<unknown> = Promise.resolve()
  private readonly now: () => Date

  readonly _correctionAutoSaveEnabled: MutableStateFlow<boolean>
  readonly _pronunciationAnalysisEnabled: MutableStateFlow<boolean>
  readonly _analysisBackend: MutableStateFlow<string>
  readonly _myPhrasebook: MutableStateFlow<readonly MyPhrase[]>
  readonly _historyTriage = new MutableStateFlow<HistoryTriageState | null>(null)
  readonly _lastCompletedOpenBookAids = new MutableStateFlow<OpenBookAidsUsed | null>(null)
  readonly _lastCompletedPhrasebookAids = new MutableStateFlow<PhrasebookAidsUsed | null>(null)

  constructor(private readonly host: FeedbackHost, private readonly repo: FeedbackRepository, private readonly deps: FeedbackDeps = {}) {
    this.now = deps.now ?? (() => new Date())
    this._correctionAutoSaveEnabled = new MutableStateFlow(repo.getSetting('correction_auto_save_enabled', 'true') === 'true')
    this._pronunciationAnalysisEnabled = new MutableStateFlow(repo.getSetting('pronunciation_analysis_enabled', 'true') === 'true')
    this._analysisBackend = new MutableStateFlow(repo.getSetting('analysis_backend', 'gemini'))
    this._myPhrasebook = new MutableStateFlow<readonly MyPhrase[]>(MyPhrasebook.read(repo.getSetting(MyPhrasebook.SETTING_KEY, '[]')))
  }

  /** Resolves once every launched effect (and those it launched) has settled. */
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending])
  }

  private launch(work: () => Promise<unknown>): void {
    const p = work().catch((e: unknown) => { console.error('Feedback operation failed', e) })
    this.pending.add(p)
    void p.finally(() => this.pending.delete(p))
  }

  private serialSrs(work: () => Promise<void>): void {
    const next = this.srsQueue.then(work, work)
    this.srsQueue = next.catch(() => {})
    this.launch(() => next)
  }

  private get decisions(): ReadonlyMap<string, CorrectionDecision> {
    return this.host._postSessionState.correctionDecisions.value as ReadonlyMap<string, CorrectionDecision>
  }
  private set decisions(v: ReadonlyMap<string, CorrectionDecision>) { this.host._postSessionState.correctionDecisions.value = v }
  private get predictions(): ReadonlyMap<string, string> {
    return this.host._postSessionState.correctionPredictions.value as ReadonlyMap<string, string>
  }
  private set predictions(v: ReadonlyMap<string, string>) { this.host._postSessionState.correctionPredictions.value = v }

  get correctionDecisions(): StateFlow<ReadonlyMap<string, CorrectionDecision>> {
    return this.host._postSessionState.correctionDecisions as unknown as StateFlow<ReadonlyMap<string, CorrectionDecision>>
  }
  get correctionPredictions(): StateFlow<ReadonlyMap<string, string>> {
    return this.host._postSessionState.correctionPredictions as unknown as StateFlow<ReadonlyMap<string, string>>
  }
  get sessionReflectionFlow(): MutableStateFlow<SessionReflectionUiState> {
    const flow = this.host._postSessionState.sessionReflection as MutableStateFlow<unknown>
    if (flow.value == null) flow.value = sessionReflectionUiState()
    return flow as MutableStateFlow<SessionReflectionUiState>
  }
  get deepReviewFlow(): MutableStateFlow<DeepClinicalReviewUiState> {
    const flow = this.host._postSessionState.deepClinicalReview as MutableStateFlow<unknown>
    if (flow.value == null) flow.value = deepClinicalReviewUiState()
    return flow as MutableStateFlow<DeepClinicalReviewUiState>
  }

  // ── settings-backed reads ─────────────────────────────────────────────────────────────────────

  /** MainViewModel.getApiKeyForBackend (trimmed; demo/mock stay offline). */
  apiKeyFor(backend: string): string {
    switch (ktTrim(backend).toLowerCase()) {
      case 'claude': return ktTrim(this.repo.getSetting('claude_api_key', ''))
      case 'openai': return ktTrim(this.repo.getSetting('openai_api_key', ''))
      case 'gemini': return this.repo.getGeminiApiKey()
      default: return ''
    }
  }

  /** MainViewModel.getModelForBackend */
  modelFor(backend: string): string {
    switch (ktTrim(backend).toLowerCase()) {
      case 'claude': return this.repo.getSetting('claude_model', 'claude-sonnet-5')
      case 'openai': return this.repo.getSetting('openai_model', 'gpt-5.1')
      default: return this.repo.getGeminiModel()
    }
  }

  // @android MainViewModel.nativeExplanationNote
  nativeExplanationNote(): string {
    if (this.repo.getSetting('native_explanations_enabled', 'false') !== 'true') return ''
    const lang = ktTrim(this.host.nativeLanguage.value)
    if (lang.length === 0 || lang.toLowerCase() === 'en' || lang.toLowerCase() === 'english') return ''
    return 'OUTPUT LANGUAGE: Write every `explanation` field and `summary_feedback` in the ' +
      `learner's native language (${lang}) so the grammar rationale is easy to absorb. Keep ` +
      '`original`, `corrected`, `category`, `pattern_id`, and any English example phrase in ' +
      'English exactly — only the explanatory prose is translated.'
  }

  private hasAzureSpeechCredentials(): boolean {
    return !ktIsBlank(this.repo.getSetting('azure_speech_key', '')) && !ktIsBlank(this.repo.getSetting('azure_speech_region', ''))
  }

  // ── analysis (finishSession's provider step and publish step) ──────────────────────────────────

  /** The default LIVE `evaluateWithProvider` (installed when no test evaluator is configured). */
  readonly evaluateWithProvider = (input: ProviderEvaluationInput): Promise<FbProviderEvaluation> =>
    createProviderEvaluator({
      getSetting: (k, d) => this.repo.getSetting(k, d),
      loadAssetFile: (p) => this.repo.loadAssetFile(p),
      openCommitments: () => this.repo.commitments.first(),
      nativeExplanationNote: () => this.nativeExplanationNote(),
      engine: this.deps.engine,
    })(input)

  /**
   * MainViewModel.kt:5723-5853 — after the row is saved: review-session SRS grading and commitment
   * checks (clinical, unlocked), the reliability badge, and — only while this finish still owns the
   * UI — lastSessionId, lastEvaluation, correction decisions and the practice-aid recaps.
   */
  async publishSessionFeedback(args: {
    evaluation: EvaluationResult
    sessionId: number
    state: ActiveSessionState
    analysisDomain: string
    mayPresentFeedback: () => boolean
    rubricCommitmentIds: readonly number[]
  }): Promise<void> {
    const { evaluation, sessionId, state, analysisDomain } = args
    const caseDataMap = jsonObjectToMap(state.caseJson)
    if (analysisDomain === 'clinical' && !evaluation.evaluationLocked) {
      const isReviewSession = caseDataMap.get('id') === 'review_corrections' || state.caseId === 'review_corrections'
      if (isReviewSession) {
        const targets = parseReviewTargets(state.caseJson).map((t) => reviewTarget(t))
        await SrsEngine.updateAfterReview(checklistResultsToMaps(evaluation.checklistResultsJson), targets, this.repo)
      }
      const validIds = new Set(args.rubricCommitmentIds)
      const parsed: Map<string, unknown>[] = []
      const commitmentResults = new JSONArray(evaluation.commitmentResultsJson)
      for (let i = 0; i < commitmentResults.length(); i++) {
        const item = commitmentResults.optJSONObject(i)
        if (item == null) continue
        parsed.push(new Map<string, unknown>([['id', item.opt('id')], ['result', item.opt('result')]]))
      }
      for (const [id, result] of CommitmentResults.plannedChecks(parsed, validIds)) {
        await this.repo.recordCommitmentCheck(id, result, sessionId)
      }
    }

    let reliabilityBadge = evaluation.reliabilityBadge
    if (reliabilityBadge == null) {
      try {
        reliabilityBadge = ScoringCalibration.buildScoreReliability(
          new Map<string, unknown>([
            ['overall_scores', overallScoresForReliability(evaluation, analysisDomain === 'everyday')],
            ['checklist_results', checklistResultsToMaps(evaluation.checklistResultsJson)],
          ]),
          toPythonRoleTranscriptMaps(state.transcript), null, caseDataMap,
        )
      } catch { reliabilityBadge = null }
    }

    if (!args.mayPresentFeedback()) return
    this.lastSessionId = sessionId
    const published = evaluation.copy({ reliabilityBadge })
    this.host._lastEvaluation.value = published
    this.initializeCorrectionDecisions(published, sessionId)
    this.host._postSessionState.lastCompletedTranscript.value = state.transcript
    let briefed = false
    let level = 0
    let closingLevel = 0
    try {
      const aids = new JSONObject(ktIsBlank(state.caseJson) ? '{}' : state.caseJson).optJSONObject('practice_aids')
      briefed = aids?.optBoolean('briefed', false) === true
      level = aids?.optInt('sections_revealed', 0) ?? 0
      closingLevel = aids?.optInt('closing_revealed', 0) ?? 0
    } catch { /* runCatching */ }
    this._lastCompletedOpenBookAids.value = openBookAidsUsed({ level, closingLevel, briefed })
    this._lastCompletedPhrasebookAids.value = EverydayPhrasebook.aidsFromCaseJson(state.caseJson)
  }

  // ── correction triage ─────────────────────────────────────────────────────────────────────────

  /** One category resolver shared by session tracking, exports, SRS save and SRS undo. */
  private refinedL1Category(correction: SrsCorrection): string {
    if (PronunciationEvidencePolicy.isPronunciation(correction.category)) return correction.category
    return L1InterferenceCatalog.classify(this.host.nativeLanguage.value, correction.original, correction.corrected,
      correction.explanation, correction.category) ?? correction.category
  }

  private rememberCorrectionDecision(correction: SrsCorrection, decision: CorrectionDecision): void {
    let patternId = correction.patternId
    if (ktIsBlank(patternId)) {
      patternId = PronunciationEvidencePolicy.isPronunciation(correction.category)
        ? PronunciationEvidencePolicy.evidenceKey(correction.category, correction.corrected)
        : CorrectionPatternId.derive(null, correction.category, correction.original, correction.corrected)
    }
    const key = 'correction_feedback_memory'
    this.repo.setSetting(key, CorrectionFeedbackMemory.record(this.repo.getSetting(key, '{}'), patternId, lower(decision)))
  }

  /** Also called by the HIST import (MainViewModel.importTranscript), as on Android. */
  initializeCorrectionDecisions(evaluation: EvaluationResult, sessionId: number): void {
    if (evaluation.evaluationLocked) {
      this.decisions = new Map()
      this.predictions = new Map()
      return
    }
    const autoSave = this._correctionAutoSaveEnabled.value
    const decisions = new Map<string, CorrectionDecision>()
    for (const c of evaluation.corrections) decisions.set(c.decisionKey(), autoSaveCorrectionDecision(c, autoSave))
    this.decisions = decisions
    this.predictions = new Map()
    if (autoSave) {
      const accepted = evaluation.corrections.filter((it) => decisions.get(it.decisionKey()) === CorrectionDecision.ACCEPTED)
      if (accepted.length > 0) {
        accepted.forEach((it) => this.rememberCorrectionDecision(it, CorrectionDecision.ACCEPTED))
        this.saveCorrectionsToSRS(accepted, sessionId, evaluation.analysisDomain)
      }
    }
    this.persistCorrectionDecisions(evaluation, decisions, sessionId)
  }

  // @android MainViewModel.decideCorrection
  /** Manually classify a correction; PENDING is ignored (use resetCorrectionDecision). */
  decideCorrection(correction: SrsCorrection, decision: CorrectionDecision): void {
    if (decision === CorrectionDecision.PENDING) return
    const evaluation = this.host._lastEvaluation.value
    if (evaluation == null) return
    if (evaluation.evaluationLocked || !evaluation.corrections.some((it) => it.equals(correction))) return
    const key = correction.decisionKey()
    const previous = this.decisions.get(key)
    if (previous === decision) return
    const decisions = new Map(this.decisions).set(key, decision)
    this.decisions = decisions
    this.rememberCorrectionDecision(correction, decision)
    if (decision === CorrectionDecision.ACCEPTED && previous !== CorrectionDecision.ACCEPTED) {
      this.saveCorrectionsToSRS([correction], this.lastSessionId, evaluation.analysisDomain)
    } else if (previous === CorrectionDecision.ACCEPTED && decision !== CorrectionDecision.ACCEPTED) {
      this.removeCorrectionFromSRS(correction, this.lastSessionId)
    }
    if (this.lastSessionId == null) return
    this.persistCorrectionDecisions(evaluation, decisions, this.lastSessionId)
  }

  // @android MainViewModel.predictCorrection
  predictCorrection(correction: SrsCorrection, predictsError: boolean): void {
    const evaluation = this.host._lastEvaluation.value
    if (evaluation == null) return
    if (evaluation.evaluationLocked || !evaluation.corrections.some((it) => it.equals(correction))) return
    this.predictions = new Map(this.predictions).set(correction.decisionKey(), predictsError ? 'error' : 'okay')
    if (this.lastSessionId != null) this.persistCorrectionDecisions(evaluation, this.decisions, this.lastSessionId)
  }

  // @android MainViewModel.resetCorrectionDecision
  resetCorrectionDecision(correction: SrsCorrection): void {
    const evaluation = this.host._lastEvaluation.value
    if (evaluation == null) return
    if (evaluation.evaluationLocked || !evaluation.corrections.some((it) => it.equals(correction))) return
    const key = correction.decisionKey()
    const previous = this.decisions.get(key)
    if (previous == null || previous === CorrectionDecision.PENDING) return
    if (previous === CorrectionDecision.ACCEPTED) this.removeCorrectionFromSRS(correction, this.lastSessionId)
    const decisions = new Map(this.decisions).set(key, CorrectionDecision.PENDING)
    this.decisions = decisions
    if (this.lastSessionId != null) this.persistCorrectionDecisions(evaluation, decisions, this.lastSessionId)
  }

  // @android MainViewModel.acceptAllHighConfidenceCorrections
  /** Bulk save of every still-pending error with confidence ≥ 0.85, via decideCorrection. */
  acceptAllHighConfidenceCorrections(): void {
    const evaluation = this.host._lastEvaluation.value
    if (evaluation == null || evaluation.evaluationLocked) return
    const pendingItems = evaluation.corrections.filter((it) => isBulkAcceptableCorrection(it) &&
      (this.decisions.get(it.decisionKey()) ?? CorrectionDecision.PENDING) === CorrectionDecision.PENDING)
    pendingItems.forEach((it) => this.decideCorrection(it, CorrectionDecision.ACCEPTED))
  }

  /** Audit JSON written back onto `sessions.corrections`: refined category, decision, prediction. */
  private auditedCorrections(evaluation: EvaluationResult, decisions: ReadonlyMap<string, CorrectionDecision>, predictions: ReadonlyMap<string, string>): JSONArray {
    const persisted = new JSONArray(ktIsBlank(evaluation.rawCorrectionsJson) ? '[]' : evaluation.rawCorrectionsJson)
    evaluation.corrections.forEach((candidate, index) => {
      const o = persisted.optJSONObject(index)
      if (o == null) return
      o.put('category', this.refinedL1Category(candidate))
      o.put('decision', lower(decisions.get(candidate.decisionKey()) ?? CorrectionDecision.PENDING))
      const prediction = predictions.get(candidate.decisionKey())
      if (prediction != null) o.put('learner_prediction', prediction)
    })
    return persisted
  }

  private persistCorrectionDecisions(
    evaluation: EvaluationResult, decisions: ReadonlyMap<string, CorrectionDecision>, sessionId: number,
    predictions: ReadonlyMap<string, string> = this.predictions,
  ): void {
    this.launch(async () => {
      try {
        await this.repo.updateSessionCorrections(sessionId, this.auditedCorrections(evaluation, decisions, predictions).toString())
      } catch { /* Feedback and SRS remain usable even when audit metadata cannot be persisted. */ }
    })
  }

  // ── History triage ────────────────────────────────────────────────────────────────────────────

  // @android MainViewModel.historyTriage
  get historyTriage(): StateFlow<HistoryTriageState | null> { return this._historyTriage }

  // @android MainViewModel.beginHistoryTriage
  beginHistoryTriage(sessionId: number, evaluation: EvaluationResult, records: readonly HistoryCorrectionRecord[]): void {
    if (evaluation.corrections.length === 0) {
      this._historyTriage.value = null
      return
    }
    const decisions = new Map<string, CorrectionDecision>()
    const predictions = new Map<string, string>()
    for (const r of records) {
      decisions.set(r.correction.decisionKey(), correctionDecisionOf(r.decision))
      if (r.learnerPrediction != null) predictions.set(r.correction.decisionKey(), r.learnerPrediction)
    }
    this._historyTriage.value = { sessionId, evaluation, decisions, predictions }
  }

  // @android MainViewModel.endHistoryTriage
  endHistoryTriage(): void { this._historyTriage.value = null }

  // @android MainViewModel.decideHistoryCorrection
  decideHistoryCorrection(correction: SrsCorrection, decision: CorrectionDecision): void {
    if (decision === CorrectionDecision.PENDING) return
    const state = this._historyTriage.value
    if (state == null || !state.evaluation.corrections.some((it) => it.equals(correction))) return
    const key = correction.decisionKey()
    const previous = state.decisions.get(key) ?? CorrectionDecision.PENDING
    if (previous === decision) return
    const decisions = new Map(state.decisions).set(key, decision)
    this._historyTriage.value = { ...state, decisions }
    this.rememberCorrectionDecision(correction, decision)
    if (decision === CorrectionDecision.ACCEPTED) {
      this.saveCorrectionsToSRS([correction], state.sessionId, state.evaluation.analysisDomain)
    } else if (previous === CorrectionDecision.ACCEPTED) {
      this.removeCorrectionFromSRS(correction, state.sessionId)
    }
    if (state.sessionId === this.lastSessionId) this.decisions = new Map(this.decisions).set(key, decision)
    this.persistCorrectionDecisions(state.evaluation, decisions, state.sessionId, state.predictions)
  }

  // @android MainViewModel.resetHistoryCorrectionDecision
  resetHistoryCorrectionDecision(correction: SrsCorrection): void {
    const state = this._historyTriage.value
    if (state == null || !state.evaluation.corrections.some((it) => it.equals(correction))) return
    const key = correction.decisionKey()
    const previous = state.decisions.get(key)
    if (previous == null || previous === CorrectionDecision.PENDING) return
    if (previous === CorrectionDecision.ACCEPTED) this.removeCorrectionFromSRS(correction, state.sessionId)
    const decisions = new Map(state.decisions).set(key, CorrectionDecision.PENDING)
    this._historyTriage.value = { ...state, decisions }
    if (state.sessionId === this.lastSessionId) this.decisions = new Map(this.decisions).set(key, CorrectionDecision.PENDING)
    this.persistCorrectionDecisions(state.evaluation, decisions, state.sessionId, state.predictions)
  }

  // @android MainViewModel.acceptAllHistoryHighConfidenceCorrections
  acceptAllHistoryHighConfidenceCorrections(): void {
    const state = this._historyTriage.value
    if (state == null) return
    state.evaluation.corrections
      .filter((it) => isBulkAcceptableCorrection(it) && (state.decisions.get(it.decisionKey()) ?? CorrectionDecision.PENDING) === CorrectionDecision.PENDING)
      .forEach((it) => this.decideHistoryCorrection(it, CorrectionDecision.ACCEPTED))
  }

  // ── SRS writes ────────────────────────────────────────────────────────────────────────────────

  /** MainViewModel.saveCorrectionsToSRS — upsert learner-approved corrections. */
  private saveCorrectionsToSRS(corrections: readonly SrsCorrection[], sessionId: number | null, domain = 'clinical'): void {
    this.serialSrs(async () => {
      const now = this.now()
      const nowIso = localIsoFormat(now)
      const tomorrow = new Date(now.getTime()); tomorrow.setDate(tomorrow.getDate() + 1)
      const dueTomorrowIso = localIsoFormat(tomorrow)
      const observed = new Date(now.getTime()); observed.setFullYear(observed.getFullYear() + 10)
      const observedDueIso = localIsoFormat(observed)
      let existingItems: ErrorItemEntity[]
      try { existingItems = [...await this.repo.errorItems.first()] } catch { existingItems = [] }

      for (const corr of corrections) {
        const correctedVal = ktTrim(corr.corrected)
        const originalVal = ktTrim(corr.original)
        if (originalVal.length === 0 || correctedVal.length === 0) continue
        const refined = this.refinedL1Category(corr)
        const categoryVal = !ktIsBlank(refined) && refined !== 'other' ? refined
          : corr.category.length > 0 && corr.category !== 'other' ? corr.category
            : corr.explanation.length > 0 ? corr.explanation
              : 'Grammar/Vocabulary'
        const isPronunciation = PronunciationEvidencePolicy.isPronunciation(categoryVal)
        const patternId = isPronunciation
          ? PronunciationEvidencePolicy.evidenceKey(categoryVal, correctedVal)
          : CorrectionPatternId.derive(corr.patternId, categoryVal, originalVal, correctedVal)
        const hasPrior = PronunciationEvidencePolicy.hasPriorSessionEvidence(categoryVal, correctedVal, sessionId, existingItems)
        if (isPronunciation && hasPrior) {
          for (const observedItem of existingItems.filter((it) => it.state === PronunciationEvidencePolicy.OBSERVED_STATE && it.patternId === patternId)) {
            const promoted = { ...observedItem, state: 'new', dueAt: nowIso }
            await this.repo.updateErrorItem(promoted)
            existingItems[existingItems.indexOf(observedItem)] = promoted
          }
        }
        const matchedKey = ErrorIdentity.bestMatch(correctedVal, originalVal, categoryVal, existingItems, ErrorIdentity.MATCH_THRESHOLD, patternId)
        if (matchedKey != null) {
          const matched = existingItems.find((it) => it.key === matchedKey)
          if (matched != null) {
            const nextState = matched.state === PronunciationEvidencePolicy.OBSERVED_STATE && !hasPrior
              ? PronunciationEvidencePolicy.OBSERVED_STATE
              : matched.state === 'mastered' ? 'learning' : matched.state
            const updated: ErrorItemEntity = {
              ...matched, original: originalVal, corrected: correctedVal, explanation: corr.explanation,
              seenCount: matched.seenCount + 1, correctStreak: 0, intervalDays: 1, absentStreak: 0,
              dueAt: nextState === PronunciationEvidencePolicy.OBSERVED_STATE ? matched.dueAt : nowIso,
              lastSeen: nowIso, lastSessionId: sessionId, state: nextState, patternId,
            }
            await this.repo.updateErrorItem(updated)
            existingItems[existingItems.indexOf(matched)] = updated
          }
        } else {
          const initialState = isPronunciation && !hasPrior ? PronunciationEvidencePolicy.OBSERVED_STATE : 'new'
          const item = errorItemEntity({
            key: isPronunciation ? `pron:${patternId}` : `pattern:${patternId}`,
            category: categoryVal, original: originalVal, corrected: correctedVal, explanation: corr.explanation,
            state: initialState, seenCount: 1, correctStreak: 0, intervalDays: 1,
            dueAt: initialState === PronunciationEvidencePolicy.OBSERVED_STATE ? observedDueIso : dueTomorrowIso,
            firstSeen: nowIso, lastSeen: nowIso, lastSessionId: sessionId, absentStreak: 0, lapses: 0, domain, patternId,
          })
          await this.repo.insertErrorItem(item)
          existingItems.push(item)
        }
      }
    })
  }

  /** MainViewModel.removeCorrectionFromSRS — undo only this session's contribution. */
  private removeCorrectionFromSRS(correction: SrsCorrection, sessionId: number | null): void {
    this.serialSrs(async () => {
      let items: ErrorItemEntity[]
      try { items = await this.repo.errorItems.first() } catch { return }
      const category = this.refinedL1Category(correction)
      const patternId = PronunciationEvidencePolicy.isPronunciation(category)
        ? PronunciationEvidencePolicy.evidenceKey(category, correction.corrected)
        : CorrectionPatternId.derive(correction.patternId, category, correction.original, correction.corrected)
      const key = ErrorIdentity.bestMatch(correction.corrected, correction.original, category, items, ErrorIdentity.MATCH_THRESHOLD, patternId)
      if (key == null) return
      const item = items.find((it) => it.key === key)
      if (item == null || item.lastSessionId !== sessionId) return
      if (item.seenCount <= 1) {
        await this.repo.deleteErrorItemByKey(item.key)
      } else {
        await this.repo.updateErrorItem({
          ...item, seenCount: item.seenCount - 1, lastSessionId: null, correctStreak: 0,
          state: item.state === 'mastered' ? 'learning' : item.state,
        })
      }
    })
  }

  // @android MainViewModel.submitSrsAnswer
  /** Grade one SRS item; `countsTowardMastery=false` (feedback redo) is encoding practice only. */
  submitSrsAnswer(item: ErrorItemEntity, wasCorrect: boolean, countsTowardMastery = true): Promise<void> {
    return new Promise((resolve) => this.serialSrs(async () => {
      try { await this.applySrsAnswer(item, wasCorrect, countsTowardMastery) } finally { resolve() }
    }))
  }

  private async applySrsAnswer(item: ErrorItemEntity, wasCorrect: boolean, countsTowardMastery: boolean): Promise<void> {
    const now = this.now()
    const nowIso = localIsoFormat(now)
    const due = (days: number) => { const d = new Date(now.getTime()); d.setDate(d.getDate() + days); return localIsoFormat(d) }
    const srsIntervals = [1, 3, 7, 14, 30]
    const masteryStreak = 3
    let updated: ErrorItemEntity
    if (item.state === PronunciationEvidencePolicy.OBSERVED_STATE && wasCorrect) {
      updated = { ...item, correctStreak: 1, intervalDays: 7, dueAt: due(7), lastSeen: nowIso, seenCount: item.seenCount + 1, state: PronunciationEvidencePolicy.OBSERVED_STATE }
    } else if (wasCorrect && !countsTowardMastery) {
      updated = { ...item, dueAt: due(1), lastSeen: nowIso, seenCount: item.seenCount + 1, absentStreak: 0, state: 'learning' }
    } else if (wasCorrect) {
      const newStreak = item.correctStreak + 1
      const newInterval = srsIntervals[Math.min(newStreak, srsIntervals.length - 1)]
      updated = {
        ...item, correctStreak: newStreak, intervalDays: newInterval, dueAt: due(newInterval), lastSeen: nowIso,
        seenCount: item.seenCount + 1, absentStreak: 0, state: newStreak >= masteryStreak ? 'mastered' : 'learning',
      }
    } else {
      updated = { ...item, correctStreak: 0, intervalDays: 1, dueAt: due(1), lastSeen: nowIso, seenCount: item.seenCount + 1, absentStreak: 0, lapses: item.lapses + 1, state: 'learning' }
    }
    await this.repo.updateErrorItem(updated)
    if (PronunciationEvidencePolicy.isPronunciation(item.category)) {
      const key = 'pronunciation_practice_history'
      this.repo.setSetting(key, PronunciationProgressTracker.append(this.repo.getSetting(key, '[]'), nowIso, item.category, item.corrected, wasCorrect))
    }
  }

  // @android MainViewModel.applySpokenRedoResult
  /** Grade the SRS item behind a feedback redo (never counts toward mastery); no-op when none matches. */
  applySpokenRedoResult(original: string, corrected: string, category: string, pass: boolean): void {
    this.launch(async () => {
      try {
        const items = await this.repo.errorItems.first()
        const key = ErrorIdentity.bestMatch(ktTrim(corrected), ktTrim(original), category, items)
        if (key == null) return
        const item = items.find((it) => it.key === key)
        if (item == null) return
        await this.submitSrsAnswer(item, pass, false)
      } catch { /* SRS credit is best-effort; never break the feedback screen. */ }
    })
  }

  // ── self-assessment, SOAP, reflection ─────────────────────────────────────────────────────────

  // @android MainViewModel.saveSelfAssessment
  /** Save self scores without mutating the AI score. */
  saveSelfAssessment(scores: ReadonlyMap<string, number>, everyday: boolean): void {
    const id = this.lastSessionId
    if (id == null) return
    this.launch(() => this.repo.saveSelfScores(id, scores, everyday))
  }

  // @android MainViewModel.saveStudentSoapNote
  saveStudentSoapNote(text: string): void {
    const id = this.lastSessionId
    if (id == null) return
    this.launch(() => this.repo.saveStudentSoap(id, ktTrim(text)))
  }

  // @android MainViewModel.prepareSessionReflection
  /** Prepare the optional, local-only reflection card; claimed synchronously per session. */
  prepareSessionReflection(): void {
    const sessionId = this.lastSessionId
    if (sessionId == null) return
    const flow = this.sessionReflectionFlow
    if (flow.value.sessionId === sessionId) return
    flow.value = sessionReflectionUiState({ sessionId })
    this.launch(async () => {
      const history = this.repo.getSetting(SessionReflection.HISTORY_KEY, '[]')
      const existing = SessionReflection.parseHistory(history).filter((it) => it.sessionId === sessionId).at(-1) ?? null
      let reason = null
      if (existing == null) {
        const sessions = (await this.repo.getAllSessionsList()).filter((it) => !KmleCpx.isKmleSession(it.mode, it.analysisDomain))
        reason = SessionReflection.automaticPromptReason(
          sessions, sessionId,
          this.repo.getSetting(SessionReflection.LAST_AUTO_DATE_KEY, ''),
          toIntOrNull(this.repo.getSetting(SessionReflection.LAST_AUTO_SESSION_KEY, '0')) ?? 0,
          localDateNowEpochDay(this.now().getTime()),
        )
        if (reason != null) {
          this.repo.setSetting(SessionReflection.LAST_AUTO_DATE_KEY, this.localDateToday())
          this.repo.setSetting(SessionReflection.LAST_AUTO_SESSION_KEY, String(sessionId))
        }
      }
      const current = flow.value
      flow.value = sessionReflectionUiState({
        sessionId,
        autoPromptReason: reason,
        selectedFeeling: existing?.feeling ?? (current.sessionId === sessionId ? current.selectedFeeling : null),
      })
    })
  }

  private localDateToday(): string {
    const d = this.now()
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  }

  // @android MainViewModel.submitSessionFeeling
  submitSessionFeeling(feeling: SessionFeeling): void {
    const state = this.sessionReflectionFlow.value
    const sessionId = state.sessionId ?? this.lastSessionId
    if (sessionId == null) return
    this.launch(async () => {
      const history = this.repo.getSetting(SessionReflection.HISTORY_KEY, '[]')
      this.repo.setSetting(SessionReflection.HISTORY_KEY, SessionReflection.record(
        history, sessionId, feeling, this.localDateToday(), state.autoPromptReason?.wireName ?? 'manual'))
      this.sessionReflectionFlow.value = { ...state, selectedFeeling: feeling }
    })
  }

  // ── CSV export ────────────────────────────────────────────────────────────────────────────────

  // @android MainViewModel.exportLastSessionCsv
  /** The just-completed session's audited corrections as CSV (AnkiExporter.buildCsv), or null. */
  async exportLastSessionCsv(): Promise<ExportedCsv | null> {
    try {
      const id = this.lastSessionId
      if (id == null) return null
      const session = await this.repo.getSessionById(id)
      if (session == null) return null
      const sessionMap = toAnalysisMap(session)
      const evaluation = this.host._lastEvaluation.value
      if (evaluation != null) {
        sessionMap.set('corrections', this.auditedCorrections(evaluation, this.decisions, this.predictions).toString())
      }
      const content = AnkiExporter.exportSessionsToCsv([sessionMap])
      if (content == null) return null
      return { name: `BedsideEnglish_Cards_${id}.csv`, mimeType: 'text/csv', text: content }
    } catch (e) {
      this.host.handleUiException('exporting cards as CSV', e)
      return null
    }
  }

  // ── deep clinical review ──────────────────────────────────────────────────────────────────────

  // @android MainViewModel.deepClinicalReviewState
  get deepClinicalReviewState(): StateFlow<DeepClinicalReviewUiState> { return this.deepReviewFlow }

  // @android MainViewModel.requestDeepClinicalReview
  /** Optional stage-two concept repair for one grounded finding; never changes scores. */
  requestDeepClinicalReview(findingJson: string): void {
    let finding
    try { finding = MisconceptionReview.parse(new JSONArray().put(new JSONObject(findingJson)))[0] ?? null } catch { finding = null }
    if (finding == null || !ktIsBlank(finding.deepReviewJson)) return
    const currentEvaluation = this.host._lastEvaluation.value
    if (currentEvaluation == null) return
    if (currentEvaluation.evaluationLocked || currentEvaluation.analysisDomain === 'everyday') return
    const flow = this.deepReviewFlow
    if (flow.value.loadingKey != null) return
    const findingKey = misconceptionFindingKey(finding)
    flow.value = deepClinicalReviewUiState({ loadingKey: findingKey })
    this.launch(async () => {
      try {
        const sessionId = this.lastSessionId
        if (sessionId == null) throw new Error('The completed session is no longer available.')
        const session = await this.repo.getSessionById(sessionId)
        if (session == null) throw new Error('The completed session could not be loaded.')
        let backend = this._analysisBackend.value
        let apiKey = this.apiKeyFor(backend)
        if (ktIsBlank(apiKey) && backend !== 'gemini') {
          const gemini = this.apiKeyFor('gemini')
          if (!ktIsBlank(gemini)) { backend = 'gemini'; apiKey = gemini }
        }
        if (ktIsBlank(apiKey)) throw new Error('Add an analysis API key to generate a detailed concept review.')
        const model = this.modelFor(backend)
        const [systemPrompt, userPrompt] = MisconceptionReview.buildDeepReviewPrompts(
          misconceptionFindingToJson(finding).toString(), session.rawCaseJson, this.host.nativeLanguage.value)
        const engine = this.deps.engine?.() ?? AnalysisEngine.shared
        const raw = await engine.generateContent(backend, apiKey, model, userPrompt, systemPrompt)
        const deepReview = MisconceptionReview.sanitizeDeepReview(raw)
        const latest = this.host._lastEvaluation.value
        if (latest == null) return
        const updatedArray = new JSONArray()
        for (const existing of MisconceptionReview.parseJson(latest.misconceptionReviewJson)) {
          const item = misconceptionFindingToJson(existing)
          if (misconceptionFindingKey(existing) === findingKey) item.put('deep_review', deepReview)
          updatedArray.put(item)
        }
        let storedRoot: JSONObject
        try {
          storedRoot = new JSONObject(ktTrim((session.rawEvalJson ?? '').replaceAll('```json', '').replaceAll('```', '')))
        } catch { storedRoot = new JSONObject() }
        storedRoot.put('misconception_review', updatedArray)
        await this.repo.updateSessionRawEvaluation(sessionId, storedRoot.toString())
        const now = this.host._lastEvaluation.value
        if (now != null) this.host._lastEvaluation.value = now.copy({ misconceptionReviewJson: updatedArray.toString() })
        flow.value = deepClinicalReviewUiState()
      } catch (e) {
        const message = e instanceof Error && e.message ? e.message : 'Detailed clinical review could not be generated.'
        flow.value = deepClinicalReviewUiState({ errorKey: findingKey, errorMessage: message })
      }
    })
  }

  // @android MainViewModel.clearDeepClinicalReviewError
  clearDeepClinicalReviewError(): void {
    const flow = this.deepReviewFlow
    if (flow.value.loadingKey == null) flow.value = deepClinicalReviewUiState()
  }

  // ── My Phrasebook ─────────────────────────────────────────────────────────────────────────────

  // @android MainViewModel.addToMyPhrasebook
  /** Keep one expression for "Say It: Everyday"; blank text is ignored. */
  addToMyPhrasebook(english: string, original = '', note = '', source = ''): void {
    const updated = MyPhrasebook.add(this._myPhrasebook.value, myPhrase({
      en: ktTrim(english), original: ktTrim(original), note: ktTrim(note), source: ktTrim(source), addedAt: this.now().getTime(),
    }))
    if (updated === this._myPhrasebook.value) return
    this._myPhrasebook.value = updated
    this.repo.setSetting(MyPhrasebook.SETTING_KEY, MyPhrasebook.write(updated))
    try { this.host.recordLearningEvent('phrasebook_kept', { source }) } catch { /* no active session */ }
  }

  // ── speaking judges ───────────────────────────────────────────────────────────────────────────

  // @android MainViewModel.isSpeakingJudgeAvailable
  /** Azure when configured; Gemini is the automatic fallback. */
  isSpeakingJudgeAvailable(): boolean {
    return this.hasAzureSpeechCredentials() || !ktIsBlank(this.apiKeyFor('gemini'))
  }

  // @android MainViewModel.isTransferJudgeAvailable
  isTransferJudgeAvailable(): boolean { return !ktIsBlank(this.apiKeyFor('gemini')) }

  // @android MainViewModel.judgeSpeakingAttempt
  async judgeSpeakingAttempt(targetText: string, audioPcm: Uint8Array, sampleRate = 16_000, focusHint = ''): Promise<SpeakingJudgment | null> {
    const geminiKey = this.apiKeyFor('gemini')
    const strict = this.repo.getSetting('strict_listener_enabled', 'false') === 'true'
    const j = this.deps.judges ?? {}
    if (this.hasAzureSpeechCredentials()) {
      let azure: SpeakingJudgment | null = null
      try {
        azure = await (j.judgeWithAzure ?? SpeakingAttemptJudge.judgeWithAzure.bind(SpeakingAttemptJudge))({
          azureKey: this.repo.getSetting('azure_speech_key', ''), azureRegion: this.repo.getSetting('azure_speech_region', ''),
          geminiApiKey: geminiKey, geminiModel: this.modelFor('gemini'), audioBytes: audioPcm, sampleRate, targetText,
          l1Lang: this.host.nativeLanguage.value, focusHint, strict,
        })
      } catch { azure = null }
      if (azure != null) return azure
    }
    if (ktIsBlank(geminiKey)) return null
    try {
      return await (j.judge ?? SpeakingAttemptJudge.judge.bind(SpeakingAttemptJudge))({
        apiKey: geminiKey, model: this.modelFor('gemini'), audioBytes: audioPcm, sampleRate, targetText,
        l1Lang: this.host.nativeLanguage.value, focusHint, strict,
      })
    } catch { return null }
  }

  // @android MainViewModel.judgeRedoAttempt
  /** Judge one spoken redo; also fails attempts that reproduce the old mistake. Null without a Gemini key. */
  async judgeRedoAttempt(targetText: string, originalText: string, audioPcm: Uint8Array, sampleRate = 16_000, focusHint = ''): Promise<SpeakingJudgment | null> {
    const apiKey = this.apiKeyFor('gemini')
    if (ktIsBlank(apiKey)) return null
    try {
      return await (this.deps.judges?.judgeRedo ?? SpokenReviewJudge.judgeRedo)({
        apiKey, model: this.modelFor('gemini'), audioBytes: audioPcm, sampleRate, targetText, originalText,
        l1Lang: this.host.nativeLanguage.value, focusHint,
      })
    } catch { return null }
  }

  // @android MainViewModel.judgeTransferAttempt
  async judgeTransferAttempt(scenario: string, targetText: string, originalText: string, audioPcm: Uint8Array, sampleRate = 16_000): Promise<SpeakingJudgment | null> {
    const apiKey = this.apiKeyFor('gemini')
    if (ktIsBlank(apiKey)) return null
    try {
      return await (this.deps.judges?.judgeTransfer ?? SpokenReviewJudge.judgeTransfer)({
        apiKey, model: this.modelFor('gemini'), audioBytes: audioPcm, sampleRate, scenario, targetText, originalText,
        l1Lang: this.host.nativeLanguage.value,
      })
    } catch { return null }
  }
}

export type { TranscriptPair, SessionEntity }
