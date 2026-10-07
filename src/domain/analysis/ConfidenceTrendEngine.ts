// Port of analysis/ConfidenceTrendEngine.kt (group B2-srs).
//
// queries.py's get_confidence_trend(): fluency averages + session counts for a period, compared
// with the equal-length period before it. Takes already-loaded sessions and ISO cutoff strings
// (same local-time convention as SessionEntity.createdAt) — no DB access.
import type { SessionEntity } from '@/domain/db/Entities'

export interface ConfidenceWindow {
  sessionCount: number
  totalSpeakingMinutes: number
  avgWordCount: number | null
  avgWpm: number | null
  avgFillerRate: number | null
  avgTalkTimeRatio: number | null
}

export interface ConfidenceTrend {
  thisWeek: ConfidenceWindow | null
  priorWeek: ConfidenceWindow | null
}

const LONG_MAX = 9223372036854775807n
const LONG_MIN = -9223372036854775808n

/**
 * java.lang.Math.round(double): closest long, ties toward +infinity; NaN -> 0; saturates at the
 * Long range. JS Math.round has the same tie rule (and no 0.49999999999999994 bug).
 */
function javaMathRound(x: number): bigint {
  if (Number.isNaN(x)) return 0n
  if (x >= 9223372036854775807) return LONG_MAX
  if (x <= -9223372036854775808) return LONG_MIN
  return BigInt(Math.round(x))
}

/** Kotlin `Long.toDouble()`. */
const longToDouble = (l: bigint): number => Number(l)

/** Kotlin `Long.toInt()` (low 32 bits). */
const longToInt = (l: bigint): number => Number(BigInt.asIntN(32, l))

/** Kotlin `Iterable<Double>.average()` (sequential sum, NaN for empty). */
function average(values: readonly number[]): number {
  let sum = 0.0
  let count = 0
  for (const v of values) {
    sum += v
    count++
  }
  return count === 0 ? NaN : sum / count
}

/** ConfidenceTrendEngine.kt:25 */
function avg(values: readonly number[]): number | null {
  return values.length > 0 ? longToDouble(javaMathRound(average(values) * 100)) / 100.0 : null
}

/** ConfidenceTrendEngine.kt:29 */
function windowStats(sessions: readonly SessionEntity[], fromIso: string, toIso: string): ConfidenceWindow | null {
  // Matches Python's `user_word_count IS NOT NULL` filter — only sessions with real fluency
  // metrics computed (userWordCount > 0) count. String comparison is Kotlin String.compareTo
  // (UTF-16 code units), which JS relational operators on strings also use.
  const rows = sessions.filter((it) => it.userWordCount > 0 && it.createdAt >= fromIso && it.createdAt < toIso)
  if (rows.length === 0) return null
  let minutes = 0.0
  for (const it of rows) minutes += it.durationSeconds / 60.0
  return {
    sessionCount: rows.length,
    totalSpeakingMinutes: longToDouble(javaMathRound(minutes * 10)) / 10.0,
    avgWordCount: avg(rows.map((it) => it.userWordCount)),
    avgWpm: avg(rows.map((it) => it.wordsPerMinute)),
    avgFillerRate: avg(rows.map((it) => it.fillerRate)),
    avgTalkTimeRatio: avg(rows.map((it) => it.talkTimeRatio)),
  }
}

export const ConfidenceTrendEngine = {
  /**
   * ConfidenceTrendEngine.kt:50 — [nowIso] the current instant, [weekAgoIso] `days` days before,
   * [priorAgoIso] `2 * days` days before, all in the app's local ISO timestamp format.
   */
  computeTrend(sessions: readonly SessionEntity[], nowIso: string, weekAgoIso: string, priorAgoIso: string): ConfidenceTrend {
    return {
      thisWeek: windowStats(sessions, weekAgoIso, nowIso),
      priorWeek: windowStats(sessions, priorAgoIso, weekAgoIso),
    }
  },

  /** ConfidenceTrendEngine.kt:58 — percent change, flipped so positive always reads "better". */
  pctDelta(vNow: number | null, vPrev: number | null, lowerIsBetter = false): number | null {
    if (vNow === null || vPrev === null || vPrev === 0.0) return null
    const pct = longToInt(javaMathRound(((vNow - vPrev) / vPrev) * 100))
    // Kotlin Int unary minus wraps (-Int.MIN_VALUE == Int.MIN_VALUE).
    return lowerIsBetter ? -pct | 0 : pct
  },
}
