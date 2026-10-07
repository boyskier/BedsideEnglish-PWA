// Port of analysis/FeedbackEngine.kt — offline mock results and the self-assessment delta.
import { toDoubleOrNull } from '@/lib/kt'
import { KxJson } from './FluencyMetrics'
import { pyRound } from './ScoringCalibration'
import { type AnyMap, mapEntries, mapGet } from './SessionMapper'

/** FeedbackEngine.kt:111 asFloat */
function asFloat(value: unknown): number | null {
  if (value == null) return null
  if (typeof value === 'number') return value
  if (typeof value === 'string') return toDoubleOrNull(value)
  return null
}

export const FeedbackEngine = {
  /** FeedbackEngine.kt:9 */
  mockEverydayResult(): Map<string, unknown> {
    return new Map<string, unknown>([
      ['overall_scores', new Map<string, unknown>([
        ['naturalness', 7.5],
        ['interaction', 7.0],
        ['comprehension_repair', 7.0],
        ['fluency', 6.5],
      ])],
      ['checklist_results', []],
      ['corrections', [
        new Map<string, unknown>([
          ['turn_index', 1],
          ['original', 'I want this one.'],
          ['corrected', "I'll go with this one, thanks."],
          ['explanation', 'This is a natural, polite choice in an everyday interaction.'],
          ['category', 'register'],
        ]),
      ]],
      ['anki_cards', [
        new Map<string, unknown>([
          ['front', 'Choose something naturally'],
          ['back', "I'll go with this one, thanks."],
          ['tags', ['everyday-english', 'interaction']],
        ]),
      ]],
      ['soap_note', null],
      ['summary_feedback', 'You completed the everyday interaction clearly. Practise one shorter, more natural version, then reuse it in a different real-life scene.'],
    ])
  },

  /** FeedbackEngine.kt:39 */
  mockLockedDemoResult(everyday = false): Map<string, unknown> {
    return new Map<string, unknown>([
      ['_demo', true],
      ['overall_scores', new Map<string, unknown>()],
      ['checklist_results', []],
      ['soap_note', null],
      ['corrections', []],
      ['anki_cards', []],
      ['shadowing_items', []],
      ['summary_feedback', everyday
        ? 'This was a guided sample scenario with prepared lines. It is not an assessment ' +
          'of your English. Add a free Gemini key to practise with your own voice and ' +
          'receive everyday-speaking feedback.'
        : 'This was a guided sample scenario. The doctor and patient lines were prepared ' +
          'examples, so these are not results for your own English. Add a free Gemini ' +
          'key to practise with your voice and receive AI feedback.'],
    ])
  },

  /** FeedbackEngine.kt:60 — kotlinx Json parse; any shape error means "not everyday". */
  mockRun(caseDataJson: string, lockedDemo = false): Map<string, unknown> {
    let isEveryday: boolean
    try {
      const el = KxJson.jsonObject(KxJson.parseToJsonElement(caseDataJson))
      const tagsEl = el.get('tags')
      const tags = tagsEl === undefined ? '' : KxJson.content(tagsEl)
      const idEl = el.get('id')
      isEveryday = tags.includes('everyday-english') || tags.includes('everyday') ||
        (idEl !== undefined && KxJson.content(idEl).startsWith('everyday_'))
    } catch {
      isEveryday = false
    }
    if (lockedDemo) return FeedbackEngine.mockLockedDemoResult(isEveryday)
    return FeedbackEngine.mockEverydayResult()
  },

  /**
   * FeedbackEngine.kt:93 — faithful port of `_compute_self_delta`: per-metric (AI − self), with
   * the fluency/communication_fluency alias fallback, skip-on-missing/non-numeric, and Python
   * half-to-even rounding. Output order follows `aiScores`.
   */
  computeSelfDelta(aiScores: AnyMap, selfScores: AnyMap): Map<string, number> {
    const delta = new Map<string, number>()
    for (const [key, aiVal] of mapEntries(aiScores)) {
      const aiF = asFloat(aiVal)
      if (aiF === null) continue
      let selfVal = mapGet(selfScores, key)
      if (selfVal == null && (key === 'fluency' || key === 'communication_fluency')) {
        selfVal = mapGet(selfScores, key === 'fluency' ? 'communication_fluency' : 'fluency')
      }
      if (selfVal == null) continue
      const selfF = asFloat(selfVal)
      if (selfF === null) continue
      delta.set(key, pyRound(aiF - selfF, 1))
    }
    return delta
  },
}
