// Port of analysis/ScoringCalibration.kt — score reliability badge and the legacy calibrate().
import { ktTrim, toDoubleOrNull } from '@/lib/kt'
import type { EvaluationResult } from '@/domain/ui/MainViewModelModels'
import { ScoreDomains } from './ScoreDomains'
import { type AnyMap, isAnyMap, mapGet, mapSize, mapValues } from './SessionMapper'

/** java.lang.NumberFormatException (BigDecimal.valueOf of a non-finite double). */
export class NumberFormatException extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NumberFormatException'
  }
}

/**
 * ScoringCalibration.kt:17 pyRound — `BigDecimal.valueOf(value).setScale(digits, HALF_EVEN).toDouble()`.
 *
 * BigDecimal.valueOf uses Double.toString, i.e. the shortest round-trip decimal (the same digits
 * JS `Number#toString` produces), so ties are judged on that decimal — `pyRound(2.25, 1) == 2.2`,
 * `pyRound(0.125, 2) == 0.12`. BigDecimal has no negative zero, so a result of zero is `0.0`.
 */
export function pyRound(value: number, digits: number): number {
  if (!Number.isFinite(value)) throw new NumberFormatException('Infinite or NaN')
  const neg = value < 0
  const m = /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(Math.abs(value).toString())
  if (!m) throw new NumberFormatException(`unexpected number repr ${value}`)
  const frac = m[2] ?? ''
  const exp = m[3] ? parseInt(m[3], 10) : 0
  // |value| = unscaled * 10^-scale
  let unscaled = BigInt(m[1] + frac)
  let scale = frac.length - exp
  if (scale < 0) { unscaled *= 10n ** BigInt(-scale); scale = 0 }
  let q: bigint
  let outScale: number
  if (scale <= digits) {
    q = unscaled
    outScale = scale
  } else {
    const divisor = 10n ** BigInt(scale - digits)
    q = unscaled / divisor
    const r2 = (unscaled % divisor) * 2n
    if (r2 > divisor || (r2 === divisor && q % 2n === 1n)) q += 1n
    outScale = digits
  }
  if (q === 0n) return 0
  const abs = Number(`${q.toString()}e-${outScale}`)
  return neg ? -abs : abs
}

const NOTICE_CLINICAL =
  'Scores are AI-estimated practice feedback, not an official OET, OSCE, ' +
  'residency, or institutional result. Use checklist evidence and trend ' +
  'over repeated attempts to judge readiness.'
const NOTICE_EVERYDAY =
  'Scores are AI-estimated everyday speaking feedback, not a proficiency test. ' +
  'Use the cited turns, unaided listening evidence, and repeated retries to judge progress.'

/** ScoringCalibration.kt:151 asFloat */
function asFloat(value: unknown): number | null {
  if (value == null) return null
  if (typeof value === 'number') return value
  if (typeof value === 'string') return toDoubleOrNull(value)
  return null
}

/** `\s+` (ASCII whitespace in java.util.regex). */
const WS_RE = /[ \t\n\x0B\f\r]+/

/** ScoringCalibration.kt:164 — Python `str.split()` word count. */
function wordCount(text: string): number {
  const trimmed = ktTrim(text)
  return trimmed.length === 0 ? 0 : trimmed.split(WS_RE).length
}

/** `(v as? String) ?: ""` */
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** ScoringCalibration.kt:158 */
function userWordCount(transcript: readonly AnyMap[]): number {
  let sum = 0
  for (const t of transcript) sum += mapGet(t, 'role') === 'user' ? wordCount(str(mapGet(t, 'text'))) : 0
  return sum
}

/** ScoringCalibration.kt:171 truthy — Python truthiness over Kotlin-typed values. */
function truthy(v: unknown): boolean {
  if (v == null) return false
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0.0
  if (typeof v === 'string') return v.length > 0 && v !== 'false' && v !== '0'
  if (Array.isArray(v)) return v.length > 0
  if (v instanceof Set) return v.size > 0
  if (isAnyMap(v)) return mapSize(v) > 0
  return true
}

export const ScoringCalibration = {
  /** enum class Reliability */
  Reliability: { HIGH: 'HIGH', MEDIUM: 'MEDIUM', LOW: 'LOW' } as const,

  /** ScoringCalibration.kt:25 — legacy calibrate(), kept for its compatibility tests. */
  calibrate(rawEval: EvaluationResult): [EvaluationResult, 'HIGH' | 'MEDIUM' | 'LOW'] {
    const wc = rawEval.wordCount
    const checkedCount = rawEval.checklistChecked.filter((it) => it[1]).length
    const totalChecklist = rawEval.checklistChecked.length
    const checklistRatio = totalChecklist > 0 ? checkedCount / totalChecklist : 1.0

    let reliability: 'HIGH' | 'MEDIUM' | 'LOW' = 'HIGH'
    if (wc < 50) {
      reliability = wc >= 30 && checklistRatio >= 0.8 && totalChecklist >= 5 ? 'MEDIUM' : 'LOW'
    } else if (wc < 150) {
      reliability = 'MEDIUM'
    }
    if (checklistRatio < 0.2 && reliability === 'HIGH') reliability = 'MEDIUM'
    if (rawEval.summaryFeedback === 'No checklist case.') reliability = 'MEDIUM'
    return [rawEval, reliability]
  },

  /**
   * ScoringCalibration.kt:79 — faithful port of `build_score_reliability`: how much evidence the
   * app had for an AI-estimated practice score. Never changes the numeric scores.
   */
  buildScoreReliability(
    analysis: AnyMap | null,
    transcript: readonly AnyMap[] | null,
    evalData: AnyMap | null = null,
    caseData: AnyMap | null = null,
  ): Map<string, unknown> {
    void evalData
    const analysisMap: AnyMap = analysis ?? new Map()
    const transcriptList = transcript ?? []
    const caseDataMap: AnyMap = caseData ?? new Map()
    const everyday = ScoreDomains.isEverydayCase(caseDataMap)

    const scoresRaw = mapGet(analysisMap, 'overall_scores')
    const scores: AnyMap = isAnyMap(scoresRaw) ? scoresRaw : new Map()
    const numericScores = mapValues(scores).map(asFloat).filter((it): it is number => it !== null)
    const avgScore: number | null = numericScores.length > 0
      ? pyRound(numericScores.reduce((a, b) => a + b, 0) / numericScores.length, 1)
      : null

    const checklistRaw = mapGet(analysisMap, 'checklist_results')
    const checklist: AnyMap[] = Array.isArray(checklistRaw) ? checklistRaw.filter(isAnyMap) : []
    const required = checklist.filter((it) => truthy(mapGet(it, 'required')))
    const evidenceItems = required.filter((it) => mapGet(it, 'passed') === false || ktTrim(str(mapGet(it, 'evidence'))).length > 0)
    const evidenceRate: number = required.length > 0
      ? evidenceItems.length / required.length
      : everyday ? (numericScores.length > 0 ? 1.0 : 0.0)
        : (checklist.length > 0 ? 1.0 : 0.0)
    const words = userWordCount(transcriptList)

    const flags: string[] = []
    if (words < 80) flags.push('short_transcript')
    if (required.length > 0 && evidenceRate < 0.65) flags.push('limited_checklist_evidence')
    if (numericScores.length === 0) flags.push('missing_scores')
    if (truthy(mapGet(caseDataMap, 'exam_mode'))) flags.push('practice_estimate_not_official')

    const confidence = flags.includes('missing_scores') ? 'low'
      : words >= 180 && evidenceRate >= 0.75 ? 'high'
        : words >= 80 && evidenceRate >= 0.5 ? 'medium'
          : 'low'

    let practiceBand: string | null = null
    if (avgScore != null) {
      const percent = avgScore * 10.0
      practiceBand = everyday && percent >= 80 ? 'strong real-life response'
        : everyday && percent >= 70 ? 'functional with a clear next step'
          : everyday && percent >= 60 ? 'developing'
            : everyday ? 'needs guided retry'
              : percent >= 80 ? 'strong'
                : percent >= 70 ? 'likely pass range'
                  : percent >= 60 ? 'borderline'
                    : 'high risk'
    }

    // Insertion order mirrors the Python dict so the canonical serialization matches.
    return new Map<string, unknown>([
      ['confidence', confidence],
      ['avg_score', avgScore],
      ['practice_percent', avgScore != null ? pyRound(avgScore * 10.0, 1) : null],
      ['practice_band', practiceBand],
      ['evidence_rate', pyRound(evidenceRate, 2)],
      ['user_word_count', words],
      ['flags', flags],
      ['notice', everyday ? NOTICE_EVERYDAY : NOTICE_CLINICAL],
    ])
  },
}
