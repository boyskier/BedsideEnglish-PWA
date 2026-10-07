// Port of analysis/MisconceptionReview.kt — evidence gate and second-pass teaching prompt for
// post-encounter clinical misconceptions.
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { ktIsBlank, ktTrim } from '@/lib/kt'
import { trimIndent } from './ktText'
import type { TranscriptPair } from './SessionMapper'

/** Kotlin IllegalArgumentException (thrown by `require`). */
class IllegalArgumentException extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'IllegalArgumentException'
  }
}

/** MisconceptionReview.kt:7 data class MisconceptionFinding. */
export interface MisconceptionFinding {
  turnIndex: number
  learnerClaim: string
  classification: string
  topic: string
  severity: string
  verdict: string
  correctConcept: string
  whyInThisPatient: string[]
  reasoningRepair: string
  scoreImpact: string[]
  confidence: number
  deepReviewJson: string
}

export function misconceptionFinding(
  init: Omit<MisconceptionFinding, 'deepReviewJson'> & Partial<Pick<MisconceptionFinding, 'deepReviewJson'>>,
): MisconceptionFinding {
  return { deepReviewJson: '', ...init }
}

/** MisconceptionFinding.key — `"$turnIndex:${learnerClaim.lowercase(Locale.ROOT).trim()}"`. */
export function misconceptionFindingKey(f: MisconceptionFinding): string {
  return `${f.turnIndex}:${ktTrim(f.learnerClaim.toLowerCase())}`
}

/** MisconceptionFinding.toJson() — MisconceptionReview.kt:23. */
export function misconceptionFindingToJson(f: MisconceptionFinding): JSONObject {
  const target = new JSONObject()
    .put('turn_index', f.turnIndex)
    .put('learner_claim', f.learnerClaim)
    .put('classification', f.classification)
    .put('topic', f.topic)
    .put('severity', f.severity)
    .put('verdict', f.verdict)
    .put('correct_concept', f.correctConcept)
    .put('why_in_this_patient', new JSONArray(f.whyInThisPatient))
    .put('reasoning_repair', f.reasoningRepair)
    .put('score_impact', new JSONArray(f.scoreImpact))
    .put('confidence', f.confidence)
  if (!ktIsBlank(f.deepReviewJson)) {
    try {
      target.put('deep_review', new JSONObject(f.deepReviewJson))
    } catch {
      // runCatching: an unparsable stored review is simply omitted.
    }
  }
  return target
}

const CLASSIFICATIONS = new Set([
  'incorrect_claim', 'faulty_reasoning', 'unsafe_recommendation',
  'overgeneralization', 'terminology_confusion',
])
const SEVERITIES = new Set(['low', 'moderate', 'high', 'critical'])
const VERDICTS = new Set(['incorrect_for_this_case', 'misleading', 'unsafe'])
const SCORE_KEYS = new Set(['medical_accuracy', 'clinical_reasoning'])
const LEARNER_ROLES = new Set(['doctor', 'user', 'learner'])

/** `\s+` in java.util.regex: ASCII whitespace. */
const WS_RUN = /[ \t\n\x0B\f\r]+/g

/** MisconceptionReview.kt:203 containsExactQuote */
function containsExactQuote(turn: string, quote: string): boolean {
  const normalize = (value: string): string => ktTrim(value.replace(WS_RUN, ' ')).toLowerCase()
  return normalize(turn).includes(normalize(quote))
}

/** MisconceptionReview.kt:211 stringArray */
function stringArray(array: JSONArray | null, limit: number): string[] {
  const out: string[] = []
  if (array == null) return out
  const n = Math.min(array.length(), limit)
  for (let index = 0; index < n; index++) {
    const v = ktTrim(array.optString(index))
    if (!ktIsBlank(v)) out.push(v.slice(0, 1_000))
  }
  return out
}

const SYSTEM_PROMPT_RAW = `
            You are a careful clinical educator repairing one misconception already identified in a
            simulated-patient transcript. You are teaching, not rescoring the encounter and not giving
            personal medical advice. Ground every statement in the supplied case knowledge. If curated
            clinical_knowledge is absent or the fallback case details do not support a detail, omit it or
            state the uncertainty. Do not invent citations, quotations, doses, contraindications, or patient
            facts. Explain in the learner's requested language where practical, while preserving standard
            English medical terms that help clinical-English learning.

            Return ONLY valid JSON with this exact schema:
            {
              "explanation": "clear explanation of the misconception",
              "patient_specific_reasoning": ["how a supplied clue changes the reasoning"],
              "general_rule": "portable rule for the next patient",
              "boundaries_and_exceptions": ["when the rule may not apply or needs senior/local guidance"],
              "memory_hook": "short memorable contrast",
              "check_question": "one retrieval question",
              "check_answer": "brief answer",
              "uncertainty_note": "what could not be established from supplied ground truth, or empty string"
            }
        `

export const MisconceptionReview = {
  MIN_CONFIDENCE: 0.80,

  /** MisconceptionReview.kt:57 — the first five grounded findings as the stored JSON array. */
  sanitizeEvaluationArray(raw: JSONArray | null, transcript: readonly TranscriptPair[] | null = null): JSONArray {
    const out = new JSONArray()
    for (const it of MisconceptionReview.parse(raw, transcript).slice(0, 5)) out.put(misconceptionFindingToJson(it))
    return out
  },

  /** MisconceptionReview.kt:64 */
  parseJson(rawJson: string): MisconceptionFinding[] {
    try {
      return MisconceptionReview.parse(new JSONArray(ktIsBlank(rawJson) ? '[]' : rawJson), null)
    } catch {
      return []
    }
  },

  /** MisconceptionReview.kt:72 — drop anything not grounded in an exact learner quote. */
  parse(raw: JSONArray | null, transcript: readonly TranscriptPair[] | null = null): MisconceptionFinding[] {
    if (raw == null) return []
    const results: MisconceptionFinding[] = []
    const seen = new Set<string>()
    for (let index = 0; index < raw.length(); index++) {
      const item = raw.optJSONObject(index)
      if (item == null) continue
      const turnIndex = item.optInt('turn_index', -1)
      const claim = ktTrim(item.optString('learner_claim'))
      const confidence = item.optDouble('confidence', 0.0)
      if (turnIndex < 0 || ktIsBlank(claim) || !Number.isFinite(confidence) || confidence < MisconceptionReview.MIN_CONFIDENCE) continue

      if (transcript != null) {
        const turn = transcript[turnIndex]
        if (turn === undefined) continue
        const role = ktTrim(turn[0]).toLowerCase()
        if (!LEARNER_ROLES.has(role)) continue
        if (!containsExactQuote(turn[1], claim)) continue
      }

      const classification = item.optString('classification').toLowerCase()
      const severity = item.optString('severity').toLowerCase()
      const verdict = item.optString('verdict').toLowerCase()
      if (!CLASSIFICATIONS.has(classification) || !SEVERITIES.has(severity) || !VERDICTS.has(verdict)) continue

      const correctConcept = ktTrim(item.optString('correct_concept'))
      if (ktIsBlank(correctConcept)) continue
      const why = stringArray(item.optJSONArray('why_in_this_patient'), 4)
      const scoreImpact = [...new Set(
        stringArray(item.optJSONArray('score_impact'), 2)
          .map((it) => it.toLowerCase())
          .filter((it) => SCORE_KEYS.has(it)),
      )]
      if (scoreImpact.length === 0) continue

      const finding = misconceptionFinding({
        turnIndex,
        learnerClaim: claim.slice(0, 500),
        classification,
        topic: ktTrim(item.optString('topic')).slice(0, 100),
        severity,
        verdict,
        correctConcept: correctConcept.slice(0, 1_000),
        whyInThisPatient: why,
        reasoningRepair: ktTrim(item.optString('reasoning_repair')).slice(0, 1_000),
        scoreImpact,
        confidence: Math.min(Math.max(confidence, MisconceptionReview.MIN_CONFIDENCE), 1.0),
        deepReviewJson: item.optJSONObject('deep_review')?.toString() ?? '',
      })
      const key = misconceptionFindingKey(finding)
      if (!seen.has(key)) {
        seen.add(key)
        results.push(finding)
      }
    }
    return results
  },

  /** MisconceptionReview.kt:126 — (system, user) prompts for the on-demand deep review. */
  buildDeepReviewPrompts(findingJson: string, caseJson: string, nativeLanguage: string): [string, string] {
    let caseRoot: JSONObject
    try {
      caseRoot = new JSONObject(ktIsBlank(caseJson) ? '{}' : caseJson)
    } catch {
      caseRoot = new JSONObject()
    }
    const curated = caseRoot.optJSONObject('clinical_knowledge')
    let grounding: JSONObject
    if (curated != null) {
      grounding = curated
    } else {
      grounding = new JSONObject()
      const selectedCaseDetails = new JSONObject()
      for (const key of [
        'chief_complaint', 'hpi_details', 'pmh', 'medications', 'social_hx',
        'reference_soap', 'learning_objectives', 'teaching',
      ]) {
        if (caseRoot.has(key)) selectedCaseDetails.put(key, caseRoot.opt(key))
      }
      grounding.put('fallback_case_details', selectedCaseDetails)
      grounding.put(
        'fallback_warning',
        'No curated clinical_knowledge is available. Be conservative and explicitly state uncertainty.',
      )
    }
    const system = trimIndent(SYSTEM_PROMPT_RAW)
    // trimIndent runs on the interpolated text, exactly like Kotlin's `"""...""".trimIndent()`.
    const user = trimIndent(`
            LEARNER LANGUAGE: ${nativeLanguage}

            CONFIRMED, TRANSCRIPT-GROUNDED FINDING:
            ${findingJson}

            CASE KNOWLEDGE ${curated != null ? '(CURATED)' : '(FALLBACK; NOT CURATED)'}:
            ${grounding.toString(2)}

            Produce the focused concept-repair JSON now. Do not repeat numeric scores.
        `)
    return [system, user]
  },

  /** MisconceptionReview.kt:182 — validates and clips the deep-review response; throws if incomplete. */
  sanitizeDeepReview(raw: string): JSONObject {
    const clean = ktTrim(raw.replaceAll('```json', '').replaceAll('```', ''))
    const root = new JSONObject(clean)
    const explanation = ktTrim(root.optString('explanation'))
    const generalRule = ktTrim(root.optString('general_rule'))
    const question = ktTrim(root.optString('check_question'))
    const answer = ktTrim(root.optString('check_answer'))
    if (!(!ktIsBlank(explanation) && !ktIsBlank(generalRule) && !ktIsBlank(question) && !ktIsBlank(answer))) {
      throw new IllegalArgumentException('Clinical review response was incomplete')
    }
    return new JSONObject()
      .put('explanation', explanation.slice(0, 2_000))
      .put('patient_specific_reasoning', new JSONArray(stringArray(root.optJSONArray('patient_specific_reasoning'), 5)))
      .put('general_rule', generalRule.slice(0, 1_000))
      .put('boundaries_and_exceptions', new JSONArray(stringArray(root.optJSONArray('boundaries_and_exceptions'), 4)))
      .put('memory_hook', ktTrim(root.optString('memory_hook')).slice(0, 500))
      .put('check_question', question.slice(0, 1_000))
      .put('check_answer', answer.slice(0, 1_000))
      .put('uncertainty_note', ktTrim(root.optString('uncertainty_note')).slice(0, 1_000))
  },
}
