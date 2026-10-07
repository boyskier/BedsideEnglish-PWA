// Port of analysis/CorrectionFeedbackMemory.kt (group B2-srs).
//
// Local active-learning memory from learner decisions. It does not silently suppress findings; it
// tells the next evaluator which rule families have produced false alarms and therefore need
// stronger evidence. Storage is an org.json object string, so the port stays on src/lib/orgjson
// (lenient parse, HashMap key order in golden mode, toString escaping).
import { compareValues, ktIsBlank, ktTrim } from '@/lib/kt'
import { JSONObject } from '@/lib/orgjson'
import { trimIndent } from './ktText'

const decisions = new Set(['accepted', 'not_error', 'stt_error', 'style_only'])

/** Kotlin `ifBlank { "{}" }`. */
const orEmptyObject = (s: string): string => (ktIsBlank(s) ? '{}' : s)

/** Kotlin `coerceAtLeast(0)`. */
const atLeastZero = (n: number): number => (n < 0 ? 0 : n)

export const CorrectionFeedbackMemory = {
  /** CorrectionFeedbackMemory.kt:13 */
  record(existingJson: string, patternId: string, decision: string): string {
    const pattern = ktTrim(patternId).slice(0, 120)
    const normalizedDecision = ktTrim(decision).toLowerCase()
    if (ktIsBlank(pattern) || !decisions.has(normalizedDecision)) return existingJson
    let root: JSONObject
    try {
      root = new JSONObject(orEmptyObject(existingJson))
    } catch {
      root = new JSONObject()
    }
    const counts = root.optJSONObject(pattern) ?? new JSONObject()
    counts.put(normalizedDecision, (atLeastZero(counts.optInt(normalizedDecision, 0)) + 1) | 0)
    root.put(pattern, counts)
    return root.toString()
  },

  /** CorrectionFeedbackMemory.kt:31 */
  promptNote(existingJson: string): string {
    let root: JSONObject
    try {
      root = new JSONObject(orEmptyObject(existingJson))
    } catch {
      return ''
    }
    const collected: [string, number, number][] = []
    for (const pattern of root.keys()) {
      const counts = root.optJSONObject(pattern)
      if (counts == null) continue
      const accepted = atLeastZero(counts.optInt('accepted', 0))
      const rejected = (atLeastZero(counts.optInt('not_error', 0)) + atLeastZero(counts.optInt('stt_error', 0))) | 0
      const style = atLeastZero(counts.optInt('style_only', 0))
      const total = (((accepted + rejected) | 0) + style) | 0
      if (total >= 2) collected.push([pattern, accepted, (rejected + style) | 0])
    }
    // sortedByDescending { second + third } (Int arithmetic wraps like Kotlin Int) is a stable
    // sort; take(8). Int arithmetic below uses `| 0` to keep Kotlin Int overflow semantics.
    const key = (e: [string, number, number]): number => (e[1] + e[2]) | 0
    const entries = [...collected].sort((a, b) => compareValues(key(b), key(a))).slice(0, 8)
    if (entries.length === 0) return ''
    const rows = entries
      .map(([pattern, accepted, challenged]) => `- ${pattern}: learner accepted ${accepted}; challenged or marked style ${challenged}`)
      .join('\n')
    // The Kotlin raw string is a template: trimIndent runs after `$rows` is interpolated, so a
    // second row (no indent) collapses the common indent — reproduced by interpolating first.
    return trimIndent(`
            LEARNER FEEDBACK MEMORY:
            ${rows}
            Treat this only as calibration evidence. For frequently challenged patterns, require
            especially clear verbatim evidence and prefer omission over another speculative flag.
            Never suppress a genuine meaning-changing error solely because of past feedback.
        `)
  },
}
