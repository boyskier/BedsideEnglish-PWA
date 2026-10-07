// Port of ui/SessionEvaluationMapper.kt — rebuilds the FeedbackScreen EvaluationResult (and the
// stored correction triage) from a persisted SessionEntity, so History shows the identical report.
import { JSONArray, JSONObject, isJsonNull } from '@/lib/orgjson'
import { ktIsBlank, ktTrim } from '@/lib/kt'
import type { SessionEntity } from '@/domain/db/Entities'
import { EvalPromptBuilder } from '@/domain/analysis/EvalPromptBuilder'
import { FluencyMetrics } from '@/domain/analysis/FluencyMetrics'
import { FollowUpEvaluation } from '@/domain/analysis/FollowUpEvaluation'
import { Intelligibility } from '@/domain/analysis/Intelligibility'
import { MisconceptionReview } from '@/domain/analysis/MisconceptionReview'
import { NursingScorecard } from '@/domain/analysis/NursingScorecard'
import { ScoringCalibration } from '@/domain/analysis/ScoringCalibration'
import { ktToStringOrNull, mapGet, transcriptWithPythonRoles, type TranscriptPair } from '@/domain/analysis/SessionMapper'
import { ktEqualsIgnoreCase } from '@/domain/analysis/ktText'
import { EvaluationResult, IllegalArgumentException, SrsCorrection } from './MainViewModelModels'

/**
 * SessionEvaluationMapper.kt:19 — a stored correction plus the final triage decision the learner
 * made in the live feedback screen (persisted by MainViewModel.persistCorrectionDecisions).
 */
export interface HistoryCorrectionRecord {
  correction: SrsCorrection
  decision: string
  learnerPrediction: string | null
}

/** SessionEvaluationMapper.kt:25 */
function jsonToShallowMap(json: string): Map<string, unknown> {
  try {
    const obj = new JSONObject(ktIsBlank(json) ? '{}' : json)
    const map = new Map<string, unknown>()
    for (const key of obj.keys()) map.set(key, obj.opt(key))
    return map
  } catch {
    return new Map()
  }
}

/** SessionEvaluationMapper.kt:34 — nested arrays inside arrays stay JSONArray, as in the Kotlin. */
function jsonObjectToMap(obj: JSONObject): Map<string, unknown> {
  const out = new Map<string, unknown>()
  for (const key of obj.keys()) {
    const value = obj.opt(key)
    let v: unknown
    if (value == null || isJsonNull(value)) v = null
    else if (value instanceof JSONObject) v = jsonObjectToMap(value)
    else if (value instanceof JSONArray) {
      const list: unknown[] = []
      for (let index = 0; index < value.length(); index++) {
        const child = value.opt(index)
        list.push(child instanceof JSONObject ? jsonObjectToMap(child) : isJsonNull(child) ? null : child)
      }
      v = list
    } else v = value
    out.set(key, v)
  }
  return out
}

/** `obj.opt(key)?.takeUnless { it == JSONObject.NULL }?.toString()` */
function optNonNullString(obj: JSONObject, key: string): string | null {
  const raw = obj.opt(key)
  return raw == null || isJsonNull(raw) ? null : obj.optString(key)
}

/** SessionEntity.parsedHistoryCorrections() — SessionEvaluationMapper.kt:52. */
export function parsedHistoryCorrections(session: Pick<SessionEntity, 'corrections'>): HistoryCorrectionRecord[] {
  const result: HistoryCorrectionRecord[] = []
  let array: JSONArray
  try {
    const c = session.corrections
    array = new JSONArray(c == null ? '[]' : ktIsBlank(c) ? '[]' : c)
  } catch {
    array = new JSONArray()
  }
  for (let i = 0; i < array.length(); i++) {
    const item = array.optJSONObject(i)
    if (item == null) continue
    const original = ktTrim(item.optString('original'))
    const corrected = ktTrim(item.optString('corrected'))
    if (ktIsBlank(original) || ktIsBlank(corrected) || ktEqualsIgnoreCase(original, corrected)) continue
    let turnIndex: number | null = null
    if (item.has('turn_index') && !item.isNull('turn_index')) {
      const t = item.optInt('turn_index', -1)
      turnIndex = t >= 0 ? t : null
    }
    const l1Hypothesis = ktTrim(optNonNullString(item, 'l1_hypothesis') ?? '')
    let correction: SrsCorrection
    try {
      correction = new SrsCorrection(original, corrected, item.optString('explanation'), {
        category: item.optString('category', 'other'),
        turnIndex,
        confidence: item.optDouble('confidence', 1.0),
        feedbackType: item.optString('feedback_type', 'error'),
        l1Hypothesis,
        evidenceSource: item.optString('evidence_source', 'transcript'),
        patternId: item.optString('pattern_id'),
      })
    } catch (e) {
      if (e instanceof IllegalArgumentException) continue
      throw e
    }
    result.push({
      correction,
      decision: item.optString('decision', 'pending'),
      learnerPrediction: optNonNullString(item, 'learner_prediction'),
    })
  }
  return result
}

/** `voiceBackend.equals("demo", true) || voiceBackend.equals("mock", true)` */
const isDemoBackend = (backend: string): boolean => ktEqualsIgnoreCase(backend, 'demo') || ktEqualsIgnoreCase(backend, 'mock')

/**
 * SessionEntity.toEvaluationResult() — SessionEvaluationMapper.kt:105. Fluency/intelligibility are
 * recomputed from the stored transcript; everything else reads the entity's own columns.
 */
export function toEvaluationResult(s: SessionEntity): EvaluationResult {
  // The evaluation response records why feedback was unavailable. Preserve it in History so a
  // real session with no analysis key is not presented as the fully local scripted demo.
  let evaluationMetadata: JSONObject | null
  try {
    evaluationMetadata = new JSONObject(s.rawEvalJson ?? '')
  } catch {
    evaluationMetadata = null
  }
  const evaluationLocked = evaluationMetadata?.optBoolean('_locked', false) === true
  const isTypedDemo = evaluationMetadata != null
    ? evaluationMetadata.optBoolean('_demo', isDemoBackend(s.voiceBackend))
    : isDemoBackend(s.voiceBackend)

  const historyCorrections = parsedHistoryCorrections(s)
  const corrections = historyCorrections.map((it) => it.correction)

  const checklistChecked: [string, boolean][] = []
  const checklistMaps: Map<string, unknown>[] = []
  let storedChecklistArray: JSONArray | null = null
  try {
    const c = s.checklistResults
    const arr = new JSONArray(c == null ? '[]' : ktIsBlank(c) ? '[]' : c)
    storedChecklistArray = arr
    for (let i = 0; i < arr.length(); i++) {
      const item = arr.optJSONObject(i)
      if (item == null) continue
      const passed = item.has('passed') ? item.optBoolean('passed') : item.optBoolean('elicited')
      checklistChecked.push([item.optString('item'), passed])
      checklistMaps.push(jsonObjectToMap(item))
    }
  } catch {
    // Leave empty — ChecklistContent renders its own "no checklist" empty state.
  }

  const everyday = EvalPromptBuilder.isEverydayDomain(s.analysisDomain)
  const pythonTranscriptJson = transcriptWithPythonRoles(s)
  const computed = FluencyMetrics.computeFluencyMetrics(pythonTranscriptJson)
  const fluencyMetrics = computed == null ? null : FluencyMetrics.addWpm(computed, s.durationSeconds)

  let transcriptMaps: Map<string, unknown>[]
  try {
    const arr = new JSONArray(pythonTranscriptJson)
    transcriptMaps = []
    for (let i = 0; i < arr.length(); i++) {
      const turn = arr.optJSONObject(i)
      transcriptMaps.push(new Map<string, unknown>([
        ['role', turn?.optString('role') ?? null],
        ['text', turn?.optString('text') ?? null],
      ]))
    }
  } catch {
    transcriptMaps = []
  }
  const misconceptionTranscript: TranscriptPair[] = transcriptMaps.map((turn) => {
    const r = ktToStringOrNull(mapGet(turn, 'role'))?.toLowerCase()
    const role = r === 'user' || r === 'learner' || r === 'doctor' ? 'doctor' : 'patient'
    return [role, ktToStringOrNull(mapGet(turn, 'text')) ?? ''] as const
  })
  const misconceptionReviewJson = everyday
    ? '[]'
    : MisconceptionReview.sanitizeEvaluationArray(
      evaluationMetadata?.optJSONArray('misconception_review') ?? null,
      misconceptionTranscript,
    ).toString()

  const intelligibilityMap = Intelligibility.computeIntelligibilityMetrics(transcriptMaps, everyday ? 'everyday' : 'clinical')
  const intelligibility = intelligibilityMap.size === 0 ? null : intelligibilityMap

  const caseDataMap = jsonToShallowMap(s.rawCaseJson)
  let storedReliabilityBadge: Map<string, unknown> | null
  try {
    const badge = new JSONObject(s.rawClaudeResponse ?? '').optJSONObject('score_reliability')
    storedReliabilityBadge = badge != null && badge.has('user_word_count') && badge.has('evidence_rate')
      ? jsonObjectToMap(badge)
      : null
  } catch {
    storedReliabilityBadge = null
  }
  let reliabilityBadge: Map<string, unknown> | null = storedReliabilityBadge
  if (reliabilityBadge == null) {
    try {
      const overallScores = everyday
        ? new Map<string, unknown>([
          ['naturalness_score', s.grammarScore / 10.0],
          ['interaction_score', s.medicalAccuracyScore / 10.0],
          ['comprehension_repair_score', s.clinicalReasoningScore / 10.0],
          ['fluency_score', s.fluencyScore / 10.0],
        ])
        : new Map<string, unknown>([
          ['grammar_score', s.grammarScore / 10.0],
          ['medical_accuracy_score', s.medicalAccuracyScore / 10.0],
          ['clinical_reasoning_score', s.clinicalReasoningScore / 10.0],
          ['professionalism_score', s.professionalismScore / 10.0],
          ['fluency_score', s.fluencyScore / 10.0],
        ])
      reliabilityBadge = ScoringCalibration.buildScoreReliability(
        new Map<string, unknown>([['overall_scores', overallScores], ['checklist_results', checklistMaps]]),
        transcriptMaps,
        null,
        caseDataMap,
      )
    } catch {
      reliabilityBadge = null
    }
  }

  let followUpFeedbackJson: string
  try {
    const caseRoot = new JSONObject(ktIsBlank(s.rawCaseJson) ? '{}' : s.rawCaseJson)
    const isFollowUp = s.mode === 'follow_up' || caseRoot.optString('encounter_type') === 'follow_up'
    if (!isFollowUp) {
      followUpFeedbackJson = '{}'
    } else {
      const cleanRaw = s.rawEvalJson == null ? '' : ktTrim(s.rawEvalJson.replaceAll('```json', '').replaceAll('```', ''))
      const rawRoot = new JSONObject(ktIsBlank(cleanRaw) ? '{}' : cleanRaw)
      const legacy = rawRoot.opt('follow_up_completeness')
      const completeness = FollowUpEvaluation.completeness(storedChecklistArray) ??
        FollowUpEvaluation.boundedLegacyCompleteness(legacy == null || isJsonNull(legacy) ? null : legacy)
      followUpFeedbackJson = new JSONObject()
        .put('is_follow_up', true)
        .put('follow_up_completeness', completeness ?? JSONObject.NULL)
        .put('shared_plan', rawRoot.optJSONObject('shared_plan') ?? new JSONObject())
        .toString()
    }
  } catch {
    followUpFeedbackJson = '{}'
  }

  const confidence = reliabilityBadge?.get('confidence')
  return new EvaluationResult({
    grammarScore: s.grammarScore,
    medicalAccuracy: s.medicalAccuracyScore,
    clinicalReasoning: s.clinicalReasoningScore,
    professionalism: s.professionalismScore,
    fluencyScore: s.fluencyScore,
    summaryFeedback: s.summaryFeedback ?? '',
    soapNote: s.soapNote ?? '',
    corrections,
    rawCorrectionsJson: s.corrections ?? '[]',
    wordCount: s.userWordCount,
    wpm: s.wordsPerMinute,
    fillerRate: 0.0,
    checklistChecked,
    reliability: typeof confidence === 'string' ? confidence.toUpperCase() : 'MEDIUM',
    analysisDomain: s.analysisDomain,
    caseName: s.caseName,
    evaluationLocked,
    isTypedDemo,
    checklistResultsJson: s.checklistResults ?? '[]',
    historyCompleteness: s.historyCompleteness,
    iceElicited: s.iceElicited !== 0,
    empathyMarkersJson: s.empathyMarkersFound ?? '[]',
    ankiCardsJson: s.ankiCards ?? '[]',
    shadowingItemsJson: '[]',
    commitmentResultsJson: '[]',
    referenceSoap: s.referenceSoap ?? '',
    fluencyMetrics,
    intelligibility,
    reliabilityBadge,
    followUpFeedbackJson,
    misconceptionReviewJson,
    // Rebuilt, not stored: the same inputs the live finish used, so History shows the same card.
    nursingScorecardJson: everyday
      ? '{}'
      : NursingScorecard.buildJson(
        s.rawCaseJson,
        s.rawEvalJson,
        transcriptMaps.map((it) => [ktToStringOrNull(mapGet(it, 'role')) ?? '', ktToStringOrNull(mapGet(it, 'text')) ?? ''] as const),
      ),
  })
}

export const SessionEvaluationMapper = { parsedHistoryCorrections, toEvaluationResult }
