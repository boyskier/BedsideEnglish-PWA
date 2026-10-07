// Port of the provider-analysis half of MainViewModel.finishSession (ui/MainViewModel.kt):
//   rubric context             :5329-5376  -> buildAnalysisRubricContext
//   AnalysisEngine call        :5438-5450  -> createProviderEvaluator (the LIVE runtime's evaluateWithProvider)
//   parseEvaluationJson        :6064-6344  -> parseEvaluationJson
//   applyEvidenceConfidence    :6691-6733  -> applyEvidenceConfidence
//   referenceSoapFromCase      :6020-6024  -> referenceSoapFromCase
//   generateUnavailableEvaluation :6026   (stays in LiveSessionRuntime)
//
// The provider call goes through AnalysisEngine over whatever HttpTransport is installed
// (docs/API_SECURITY.md: same-origin gateway when present). Nothing here touches fetch/DOM; tests
// inject an AnalysisEngine built on a fake transport.
import { JSONArray, JSONObject, isJsonNull } from '@/lib/orgjson'
import { coerceIn, ktIsBlank, ktTrim } from '@/lib/kt'
import { AnalysisEngine } from '@/domain/analysis/AnalysisEngine'
import { AnalysisPromptBuilder } from '@/domain/analysis/AnalysisPromptBuilder'
import { CorrectionEvidence } from '@/domain/analysis/CorrectionEvidence'
import { CorrectionFeedbackMemory } from '@/domain/analysis/CorrectionFeedbackMemory'
import { CorrectionPatternId } from '@/domain/analysis/CorrectionPatternId'
import { EvalPromptBuilder } from '@/domain/analysis/EvalPromptBuilder'
import { FollowUpEvaluation } from '@/domain/analysis/FollowUpEvaluation'
import { FreeTalk } from '@/domain/analysis/FreeTalk'
import { MisconceptionReview } from '@/domain/analysis/MisconceptionReview'
import { NursingScorecard } from '@/domain/analysis/NursingScorecard'
import { ScoringCalibration } from '@/domain/analysis/ScoringCalibration'
import { toPythonRoleTranscriptJson, toPythonRoleTranscriptMaps } from '@/domain/analysis/SessionMapper'
import type { DebriefCommitmentEntity } from '@/domain/db/Entities'
import { flattenSoapNote } from '@/domain/ui/SoapNoteFormatter'
import {
  EvaluationResult, SrsCorrection, activeSessionChecklistCoverage, type ActiveSessionState,
} from '@/domain/ui/MainViewModelModels'
import { jsonObjectToMap, type ProviderEvaluation, type ProviderEvaluationInput } from '@/state/live/LiveSessionRuntime'

const stripFences = (raw: string): string => ktTrim(raw.replaceAll('```json', '').replaceAll('```', ''))

function doctorWordCount(state: ActiveSessionState): number {
  return state.transcript.filter(([role]) => role === 'doctor')
    .reduce((n, [, text]) => n + text.split(/\s+/).filter((it) => !ktIsBlank(it)).length, 0)
}

/** MainViewModel.referenceSoapFromCase */
export function referenceSoapFromCase(caseJson: string): string {
  try {
    const v = new JSONObject(ktIsBlank(caseJson) ? '{}' : caseJson).opt('reference_soap')
    return flattenSoapNote(isJsonNull(v) ? null : v)
  } catch {
    return ''
  }
}

/** MainViewModel.checklistResultsToMaps — a checklist_results array as the List<Map> SrsEngine reads. */
export function checklistResultsToMaps(json: string): Map<string, unknown>[] {
  try {
    const arr = new JSONArray(ktIsBlank(json) ? '[]' : json)
    const out: Map<string, unknown>[] = []
    for (let i = 0; i < arr.length(); i++) {
      const o = arr.optJSONObject(i)
      if (o == null) continue
      const m = new Map<string, unknown>()
      for (const k of o.keys()) m.set(k, o.opt(k))
      out.push(m)
    }
    return out
  } catch {
    return []
  }
}

// @android MainViewModel.parseEvaluationJson
/**
 * The provider reply → EvaluationResult. Corrections survive only when grounded verbatim in a
 * learner turn, at ≥ MIN_TEXT_CONFIDENCE, not pronunciation (transcript analysis cannot hear), and
 * (for errors) an atomic minimal edit. Study cards and shadowing come only from those survivors.
 */
export function parseEvaluationJson(rawJson: string, state: ActiveSessionState, analysisDomain = 'clinical'): EvaluationResult {
  const root = new JSONObject(stripFences(rawJson))

  const correctionsList: SrsCorrection[] = []
  const groundedCorrectionsArray = new JSONArray()
  const correctionsArray = root.optJSONArray('corrections')
  if (correctionsArray != null) {
    for (let i = 0; i < correctionsArray.length(); i++) {
      const item = correctionsArray.optJSONObject(i)
      if (item == null) continue
      const original = ktTrim(item.optString('original'))
      const corrected = ktTrim(item.optString('corrected'))
      const category = CorrectionEvidence.sanitizeTextCategory(item.optString('category', 'other'))
      if (category == null) continue
      // Transcript-only analysis can never create pronunciation evidence.
      if (category.toLowerCase().startsWith('pronunciation')) continue
      const confidence = item.optDouble('confidence', 0.0)
      if (!Number.isFinite(confidence) || confidence < CorrectionEvidence.MIN_TEXT_CONFIDENCE) continue
      let requestedTurn: number | null = null
      if (item.has('turn_index') && !item.isNull('turn_index')) {
        const t = item.optInt('turn_index', -1)
        requestedTurn = t >= 0 ? t : null
      }
      const groundedTurn = CorrectionEvidence.groundedTurnIndex(requestedTurn, original, state.transcript)
      if (groundedTurn == null) continue
      const feedbackType = CorrectionEvidence.sanitizeFeedbackType(item.optString('feedback_type', 'error'))
      if (feedbackType === 'error' && !CorrectionEvidence.isAtomicMinimalEdit(original, corrected)) continue
      const l1Raw = item.opt('l1_hypothesis')
      const l1Hypothesis = l1Raw == null || isJsonNull(l1Raw) ? '' : ktTrim(String(l1Raw))
      let correction: SrsCorrection
      try {
        correction = new SrsCorrection(original, corrected, item.optString('explanation'), {
          category,
          turnIndex: groundedTurn,
          confidence,
          feedbackType,
          l1Hypothesis,
          evidenceSource: 'transcript',
          patternId: CorrectionPatternId.derive(item.optString('pattern_id'), category, original, corrected),
        })
      } catch {
        continue
      }
      correctionsList.push(correction)
      groundedCorrectionsArray.put(new JSONObject()
        .put('turn_index', groundedTurn)
        .put('original', correction.original)
        .put('corrected', correction.corrected)
        .put('explanation', correction.explanation)
        .put('category', correction.category)
        .put('feedback_type', correction.feedbackType)
        .put('confidence', correction.confidence)
        .put('l1_hypothesis', ktIsBlank(correction.l1Hypothesis) ? JSONObject.NULL : correction.l1Hypothesis)
        .put('pattern_id', correction.patternId)
        .put('evidence_source', correction.evidenceSource)
        .put('decision', 'pending'))
    }
  }

  const isFollowUp = FollowUpEvaluation.isFollowUp(state.mode, state.caseJson)
  const checklistChecked: [string, boolean][] = []
  let caseHasChecklist = false
  try { caseHasChecklist = new JSONObject(state.caseJson).has('evaluation_checklist') } catch { caseHasChecklist = false }
  const returnedChecklist = root.optJSONArray('checklist_results') ?? root.optJSONArray('checklist_checked') ??
    (caseHasChecklist ? new JSONArray() : null)
  const checklistArray = isFollowUp ? FollowUpEvaluation.canonicalChecklist(state.caseJson, returnedChecklist) : returnedChecklist
  // Case-authored applicability is authoritative: an impossible task can never become a fail.
  if (!isFollowUp) {
    try {
      const authored = new JSONObject(state.caseJson).optJSONArray('evaluation_checklist')
      const result = checklistArray
      if (authored != null && result != null) {
        for (let index = 0; index < authored.length(); index++) {
          const spec = authored.optJSONObject(index)
          if (spec == null) continue
          if (spec.optBoolean('applicable', true)) continue
          const name = spec.optString('item')
          let found: JSONObject | null = null
          for (let r = 0; r < result.length(); r++) {
            const candidate = result.optJSONObject(r)
            if (candidate != null && candidate.optString('item') === name) { found = candidate; break }
          }
          const target = found ?? (() => { const o = new JSONObject().put('item', name); result.put(o); return o })()
          target.put('required', false).put('passed', false).put('status', 'not_applicable')
            .put('evidence', spec.optString('not_applicable_reason', 'Not applicable to this visit.'))
        }
      }
    } catch { /* runCatching */ }
  }
  if (checklistArray != null) {
    for (let i = 0; i < checklistArray.length(); i++) {
      const item = checklistArray.optJSONObject(i)
      if (item == null) continue
      const passed = item.has('passed') ? item.optBoolean('passed') : item.optBoolean('elicited')
      checklistChecked.push([item.optString('item'), passed])
    }
  } else {
    for (const [k, v] of activeSessionChecklistCoverage(state)) checklistChecked.push([k, v])
  }

  const wordCount = doctorWordCount(state)
  const everyday = EvalPromptBuilder.isEverydayDomain(analysisDomain)
  const misconceptionReviewJson = everyday
    ? '[]'
    : MisconceptionReview.sanitizeEvaluationArray(root.optJSONArray('misconception_review'), state.transcript).toString()

  // Both flat and nested shapes are 0-100 per schema; a stray 0-10 value is rescaled, then clamped.
  const nestedScores = root.optJSONObject('overall_scores')
  const score = (flatKey: string, nestedKey: string): number => {
    let raw: number
    if (root.has(flatKey)) raw = root.optDouble(flatKey, 0.0)
    else if (nestedScores?.has(nestedKey) === true) raw = nestedScores.optDouble(nestedKey, 0.0)
    else return 0.0
    return coerceIn(raw >= 0.0 && raw <= 10.0 ? raw * 10.0 : raw, 0.0, 100.0)
  }
  const grammarOrNaturalness = everyday ? score('naturalness_score', 'naturalness') : score('grammar_score', 'grammar')
  const medicalAccuracyOrInteraction = everyday ? score('interaction_score', 'interaction') : score('medical_accuracy_score', 'medical_accuracy')
  const clinicalReasoningOrRepair = everyday ? score('comprehension_repair_score', 'comprehension_repair') : score('clinical_reasoning_score', 'clinical_reasoning')
  const fluency = score('fluency_score', 'fluency')

  const empathy = root.optJSONArray('empathy_markers_found') ?? new JSONArray()
  // Study artifacts derive only from grounded corrections, never a separate model card list.
  const anki = new JSONArray()
  for (const c of correctionsList) {
    anki.put(new JSONObject().put('front', c.original).put('back', c.corrected).put('tags', new JSONArray().put(c.category)))
  }
  const shadowing = new JSONArray()
  for (const c of correctionsList.slice(0, 5)) {
    shadowing.put(new JSONObject().put('original', c.original).put('target', c.corrected).put('focus', c.explanation))
  }
  const commitments = root.optJSONArray('commitment_results') ?? new JSONArray()
  const soapRaw = root.opt('soap_note')
  const soap = everyday ? '' : flattenSoapNote(isJsonNull(soapRaw) ? null : soapRaw)
  let followUpCompleteness: number | null = null
  if (isFollowUp) {
    const legacy = root.opt('follow_up_completeness')
    followUpCompleteness = FollowUpEvaluation.completeness(checklistArray) ??
      FollowUpEvaluation.boundedLegacyCompleteness(legacy == null || isJsonNull(legacy) ? null : legacy)
  }
  const followUpFeedbackJson = isFollowUp
    ? new JSONObject()
      .put('is_follow_up', true)
      .put('follow_up_completeness', followUpCompleteness ?? JSONObject.NULL)
      .put('shared_plan', root.optJSONObject('shared_plan') ?? new JSONObject())
      .toString()
    : '{}'
  let checklistResultsJson: string
  if (checklistArray != null) {
    checklistResultsJson = checklistArray.toString()
  } else {
    const arr = new JSONArray()
    for (const [item, passed] of checklistChecked) {
      arr.put(new JSONObject().put('item', item).put('required', true).put('passed', passed).put('evidence', JSONObject.NULL))
    }
    checklistResultsJson = arr.toString()
  }
  const rawIce = root.opt('ice_elicited')
  const iceElicited = typeof rawIce === 'boolean' ? rawIce
    : typeof rawIce === 'number' ? Math.trunc(rawIce) !== 0
      : typeof rawIce === 'string' ? rawIce.toLowerCase() === 'true' || rawIce === '1'
        : false
  let nursingScorecardJson = '{}'
  if (!everyday) {
    const card = NursingScorecard.build(state.caseJson, root, state.transcript)
    if (card != null) nursingScorecardJson = NursingScorecard.toJson(card).toString()
  }

  return new EvaluationResult({
    grammarScore: grammarOrNaturalness,
    medicalAccuracy: medicalAccuracyOrInteraction,
    clinicalReasoning: clinicalReasoningOrRepair,
    professionalism: everyday ? fluency : score('professionalism_score', 'professionalism'),
    fluencyScore: fluency,
    summaryFeedback: root.optString('summary_feedback', 'AI feedback returned no summary.'),
    soapNote: soap,
    corrections: correctionsList,
    rawCorrectionsJson: groundedCorrectionsArray.toString(),
    wordCount,
    wpm: 0.0,
    fillerRate: 0.0,
    checklistChecked,
    analysisDomain,
    caseName: state.caseName,
    checklistResultsJson,
    historyCompleteness: coerceIn(root.optDouble('history_completeness', 0.0), 0.0, 1.0),
    iceElicited,
    empathyMarkersJson: empathy.toString(),
    ankiCardsJson: anki.toString(),
    shadowingItemsJson: shadowing.toString(),
    commitmentResultsJson: commitments.toString(),
    referenceSoap: referenceSoapFromCase(state.caseJson),
    followUpFeedbackJson,
    misconceptionReviewJson,
    nursingScorecardJson,
  })
}

/** The five (or four everyday) scores on the 0-10 scale buildScoreReliability expects. */
export function overallScoresForReliability(evaluation: EvaluationResult, everyday: boolean): Map<string, unknown> {
  return everyday
    ? new Map<string, unknown>([
      ['naturalness_score', evaluation.grammarScore / 10.0],
      ['interaction_score', evaluation.medicalAccuracy / 10.0],
      ['comprehension_repair_score', evaluation.clinicalReasoning / 10.0],
      ['fluency_score', evaluation.fluencyScore / 10.0],
    ])
    : new Map<string, unknown>([
      ['grammar_score', evaluation.grammarScore / 10.0],
      ['medical_accuracy_score', evaluation.medicalAccuracy / 10.0],
      ['clinical_reasoning_score', evaluation.clinicalReasoning / 10.0],
      ['professionalism_score', evaluation.professionalism / 10.0],
      ['fluency_score', evaluation.fluencyScore / 10.0],
    ])
}

// @android MainViewModel.applyEvidenceConfidence
/** Attach evidence-confidence metadata; never changes the model's numeric scores. */
export function applyEvidenceConfidence(
  evaluation: EvaluationResult,
  transcript: readonly Map<string, unknown>[],
  caseData: Map<string, unknown>,
): EvaluationResult {
  if (evaluation.evaluationLocked) return evaluation
  try {
    const badge = ScoringCalibration.buildScoreReliability(
      new Map<string, unknown>([
        ['overall_scores', overallScoresForReliability(evaluation, evaluation.analysisDomain === 'everyday')],
        ['checklist_results', checklistResultsToMaps(evaluation.checklistResultsJson)],
      ]),
      transcript, null, caseData,
    )
    const raw = badge.get('confidence')
    const upper = typeof raw === 'string' ? raw.toUpperCase() : null
    const confidence = upper != null && ['HIGH', 'MEDIUM', 'LOW'].includes(upper) ? upper : 'LOW'
    return evaluation.copy({ reliability: confidence, reliabilityBadge: badge })
  } catch {
    return evaluation.copy({ reliability: 'LOW' })
  }
}

/** Settings + asset reads the provider evaluator needs (the real Repository in the app). */
export interface ProviderAnalysisPorts {
  getSetting(key: string, defaultValue: string): string
  loadAssetFile(path: string): Promise<string>
  /** All open debrief commitments (MainViewModel `commitments.value.filter { status == "open" }`). */
  openCommitments(): Promise<readonly DebriefCommitmentEntity[]>
  /** MainViewModel.nativeExplanationNote */
  nativeExplanationNote(): string
  /** Test seam: the AnalysisEngine over an injected transport; default the installed singleton. */
  engine?: () => AnalysisEngine
}

/** What the LIVE runtime hands back after saving, so the FB publish step can check commitments. */
export interface FbProviderEvaluation extends ProviderEvaluation {
  /** Ids of the open commitments that were sent in this session's rubric context. */
  rubricCommitmentIds: number[]
}

/**
 * MainViewModel.kt:5329-5376 — the scoring-anchor/checklist/empathy/commitment block, plus the
 * Free Talk note, the correction feedback memory and the native-explanation note.
 */
export async function buildAnalysisRubricContext(
  ports: ProviderAnalysisPorts, state: ActiveSessionState, analysisDomain: string,
): Promise<{ rubricContext: string; commitmentIds: number[] }> {
  const caseDataMap = jsonObjectToMap(state.caseJson)
  const everyday = analysisDomain === 'everyday'
  const templateName = AnalysisPromptBuilder.resolveEvalTemplateName(caseDataMap, everyday)
  const templateText = ktIsBlank(templateName) ? '' : await ports.loadAssetFile(`eval/${templateName}.json`)
  const evalData = AnalysisPromptBuilder.loadEvalTemplate({
    readAssetText: (path) => {
      if (path !== `eval/${templateName}.json` || ktIsBlank(templateText)) throw new Error(`missing asset ${path}`)
      return templateText
    },
  }, templateName)
  const isReviewSession = caseDataMap.get('id') === 'review_corrections' || state.caseId === 'review_corrections'
  const reviewTargets = isReviewSession ? parseReviewTargets(state.caseJson) : []
  const evalDataForRubric = isReviewSession && reviewTargets.length > 0
    ? new Map<string, unknown>([...evalData, ['checklist', reviewTargets.map((it) => new Map<string, unknown>([
      ['item', `used the improved form: "${it.corrected}"`], ['required', true],
    ]))]])
    : evalData
  const open = (await ports.openCommitments()).filter((it) => it.status === 'open')
  const commitmentMaps = open.map((it) => new Map<string, unknown>([['id', it.id], ['text', it.text], ['focus_area', it.focusArea]]))
  const base = AnalysisPromptBuilder.buildRubricContext(caseDataMap, evalDataForRubric, everyday, null, null, commitmentMaps)
  const rubricContext = [
    base,
    FreeTalk.analysisNote(caseDataMap, toPythonRoleTranscriptJson(state.transcript)),
    CorrectionFeedbackMemory.promptNote(ports.getSetting('correction_feedback_memory', '{}')),
    ports.nativeExplanationNote(),
  ].filter((it) => !ktIsBlank(it)).join('\n\n')
  return { rubricContext, commitmentIds: open.map((it) => it.id) }
}

/** MainViewModel.parseReviewTargets — a review case's `target_corrections` with their DB keys. */
export function parseReviewTargets(caseJson: string): { key: string | null; original: string; corrected: string; explanation: string; count: number }[] {
  try {
    const arr = new JSONObject(ktIsBlank(caseJson) ? '{}' : caseJson).optJSONArray('target_corrections')
    if (arr == null) return []
    const out: { key: string | null; original: string; corrected: string; explanation: string; count: number }[] = []
    for (let i = 0; i < arr.length(); i++) {
      const o = arr.optJSONObject(i)
      if (o == null) continue
      const key = o.optString('key')
      out.push({ key: ktIsBlank(key) ? null : key, original: o.optString('original'), corrected: o.optString('corrected'), explanation: o.optString('explanation'), count: 1 })
    }
    return out
  } catch {
    return []
  }
}

/**
 * The LIVE runtime's `evaluateWithProvider`: rubric context → AnalysisEngine.evaluateSessionWithUsage
 * → parseEvaluationJson → applyEvidenceConfidence. Provider errors propagate so finishSession
 * reports "Failed to evaluate session: …" and marks the row analysis_failed.
 */
export function createProviderEvaluator(ports: ProviderAnalysisPorts): (input: ProviderEvaluationInput) => Promise<FbProviderEvaluation> {
  return async (input) => {
    const { state, analysisDomain } = input
    const { rubricContext, commitmentIds } = await buildAnalysisRubricContext(ports, state, analysisDomain)
    const engine = ports.engine?.() ?? AnalysisEngine.shared
    const [rawEval, usage] = await engine.evaluateSessionWithUsage(
      input.backend, input.apiKey, input.model, input.transcriptJson, state.caseJson,
      input.nativeLanguage, analysisDomain, rubricContext,
    )
    const parsed = parseEvaluationJson(rawEval, state, analysisDomain)
    const calibrated = applyEvidenceConfidence(parsed, toPythonRoleTranscriptMaps(state.transcript), jsonObjectToMap(state.caseJson))
    return {
      evaluation: calibrated,
      rawEvalJson: rawEval,
      usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cachedTokens: usage.cachedTokens, modelUsed: usage.modelUsed },
      rubricCommitmentIds: commitmentIds,
    }
  }
}
