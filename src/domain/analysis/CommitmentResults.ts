// Port of analysis/CommitmentResults.kt (group B2-srs).
//
// The pure selection half of feedback_engine.py's `_record_commitment_results`: the
// anti-hallucination guard around debrief commitment verdicts. Only ids that were actually sent to
// the evaluator this session are accepted; the raw result string passes through unchanged (the
// Repository normalizes/validates it in recordCommitmentCheck).
import type { KMap } from './ktText'
import { mapGet } from './SessionMapper'

/**
 * Kotlin `(x as? Number)?.toInt()`. JS numbers cannot say whether Kotlin held an Int, Long or
 * Double; integral values within Int range are identical under every interpretation, and the
 * fractional/overflow case follows Double.toInt() (truncate toward zero, saturate, NaN -> 0).
 */
function numberToIntOrNull(v: unknown): number | null {
  if (typeof v !== 'number') return null
  if (Number.isNaN(v)) return 0
  if (v >= 2147483647) return 2147483647
  if (v <= -2147483648) return -2147483648
  const t = Math.trunc(v)
  return t === 0 ? 0 : t
}

export const CommitmentResults = {
  /**
   * CommitmentResults.kt:29 plannedChecks — filter a parsed `commitment_results` array to the
   * (id, rawResult) pairs whose id was among [validIds]. Order is preserved.
   */
  plannedChecks(commitmentResults: readonly KMap[], validIds: ReadonlySet<number>): [number, string][] {
    const out: [number, string][] = []
    for (const item of commitmentResults) {
      const id = numberToIntOrNull(mapGet(item, 'id'))
      if (id === null) continue
      if (!validIds.has(id)) continue
      const raw = mapGet(item, 'result')
      const result = typeof raw === 'string' ? raw : ''
      out.push([id, result])
    }
    return out
  },
}
