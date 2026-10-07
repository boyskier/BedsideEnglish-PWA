// Port of export/ShareReport.kt — de-identified text share cards.
// `LocalDate.now()` in buildWeeklyConfidenceCard is injected as `today` ("yyyy-MM-dd").
import { ScoreDomains } from '@/domain/analysis/ScoreDomains'
import { type AnyMap, ktAnyToString, mapGet } from '@/domain/analysis/SessionMapper'
import { JSONObject, isJsonNull } from '@/lib/orgjson'
import { capitalizeFirst, jFormat, toDoubleOrNull } from '@/lib/kt'
import { formatOffsetDate, localDateString, parseOffsetDateTime } from './JavaTime'

/** ShareReport.kt:12 */
function analysisOf(session: AnyMap): JSONObject {
  const raw = mapGet(session, 'raw_claude_response')
  if (raw instanceof JSONObject) return raw
  if (typeof raw === 'string') {
    try { return new JSONObject(raw) } catch { return new JSONObject() }
  }
  return new JSONObject()
}

/** Java Math.round(double) (a Long; never -0). */
const javaRound = (x: number): number => Math.round(x) + 0

/** ShareReport.kt:21 — mean of numeric/numeric-string scores, rounded to one decimal. */
function avgScore(scores: JSONObject): number | null {
  const vals: number[] = []
  for (const key of scores.keys()) {
    const v = scores.opt(key)
    const d = typeof v === 'number' ? v : typeof v === 'string' ? toDoubleOrNull(v) : null
    if (d !== null) vals.push(d)
  }
  if (vals.length === 0) return null
  let sum = 0
  for (const x of vals) sum += x
  return javaRound((sum / vals.length) * 10) / 10.0
}

/** Kotlin Double.toInt(): truncates toward zero, NaN -> 0, saturates at Int bounds. */
function doubleToInt(x: number): number {
  if (Number.isNaN(x)) return 0
  if (x >= 2147483647) return 2147483647
  if (x <= -2147483648) return -2147483648
  return Math.trunc(x) + 0
}

/** `"${obj.opt(key)}"` — Java toString of the stored value ("null" for JSONObject.NULL). */
function optToString(obj: JSONObject, key: string): string {
  const v = obj.opt(key)
  if (v === null || v === undefined) return 'null'
  if (isJsonNull(v)) return 'null'
  return obj.optString(key)
}

/** Kotlin `split(Regex("\\s+"))` — ASCII whitespace in java.util.regex. */
const splitWs = (s: string): string[] => s.split(/[ \t\n\x0B\f\r]+/)

export interface WeeklyConfidenceInput {
  totalSpeakingMinutes: number
  sessionCount: number
  avgWpm: number | null
  avgFillerRate: number | null
  mastered: number
  active: number
  streak: number
}

export const ShareReport = {
  /** ShareReport.kt:36 — a PHI-safe text card for clipboard or social sharing. */
  buildShareCard(session: AnyMap): string {
    const everyday = ScoreDomains.isEverydaySession(session)
    const analysis = analysisOf(session)
    const scores = analysis.optJSONObject('overall_scores') ?? new JSONObject()
    let avg = avgScore(scores)
    if (avg === null) {
      // Older rows stored only scalar Room columns instead of nested overall_scores.
      const keys = everyday
        ? ['grammar_score', 'medical_accuracy_score', 'clinical_reasoning_score', 'fluency_score']
        : ['grammar_score', 'medical_accuracy_score', 'clinical_reasoning_score', 'professionalism_score', 'fluency_score']
      const values = keys
        .map((key) => mapGet(session, key))
        .filter((v): v is number => typeof v === 'number')
        .filter((it) => it > 0.0)
      if (values.length > 0) {
        let sum = 0
        for (const x of values) sum += x
        avg = javaRound((sum / values.length) * 10) / 10.0
      }
    }
    const fluency = analysis.optJSONObject('fluency_metrics') ?? new JSONObject()
    const intel = analysis.optJSONObject('intelligibility') ?? new JSONObject()
    const reliability = analysis.optJSONObject('score_reliability') ?? new JSONObject()
    const corrections = analysis.optJSONArray('corrections')
    const correctionsCount = corrections?.length() ?? 0

    const createdAtV = mapGet(session, 'created_at')
    const createdAtRaw = createdAtV == null ? '' : ktAnyToString(createdAtV)
    let created: string
    try {
      created = formatOffsetDate(parseOffsetDateTime(createdAtRaw))
    } catch {
      created = createdAtRaw.slice(0, 10)
    }

    const modeV = mapGet(session, 'mode')
    const mode = modeV == null ? 'session' : ktAnyToString(modeV)
    const lines = [
      'Bedside English Practice Card',
      `Date: ${created.length === 0 ? 'N/A' : created}`,
      `Mode: ${capitalizeFirst(mode)}`,
    ]
    if (avg !== null && !analysis.optBoolean('_locked', false)) {
      lines.push(`Average practice score: ${jFormat('%.1f', avg)}/10`)
    }
    const confidence = reliability.optString('confidence', '')
    if (confidence.length > 0) lines.push(`Score confidence: ${confidence} (AI-estimated practice feedback)`)
    if (fluency.has('wpm') && fluency.opt('wpm') != null) {
      const filler = fluency.opt('filler_density') == null ? '0' : optToString(fluency, 'filler_density')
      lines.push(`Fluency: ${optToString(fluency, 'wpm')} WPM, fillers ${filler}%`)
    }
    const grade = intel.optString('grade', '')
    if (grade.length > 0) {
      const score = intel.has('score') ? optToString(intel, 'score') : 'N/A'
      lines.push(`Communication clarity (transcript): ${grade} (${score}/10)`)
    }
    lines.push(`Corrections saved: ${correctionsCount}`)
    const summaryFeedback = analysis.optString('summary_feedback', '')
    if (summaryFeedback.length > 0) {
      const summary = splitWs(summaryFeedback).filter((it) => it.length > 0).join(' ')
      const truncated = summary.slice(0, 220) + (summary.length > 220 ? '...' : '')
      lines.push(`Focus: ${truncated}`)
    }
    if (everyday) lines.push('No personal conversation details or transcript included.')
    else lines.push('No patient-identifying details or transcript included.')
    return lines.join('\n')
  },

  /**
   * ShareReport.kt:103 — de-identified weekly confidence card. `today` replaces LocalDate.now()
   * (defaults to the JS runtime's local date).
   */
  buildWeeklyConfidenceCard(input: WeeklyConfidenceInput, today: string = localDateString(Date.now())): string {
    const { totalSpeakingMinutes, sessionCount, avgWpm, avgFillerRate, mastered, active, streak } = input
    const lines = [
      'Bedside English — Weekly Confidence Card',
      `Week ending: ${today}`,
      '─'.repeat(36),
    ]
    if (sessionCount !== 0) lines.push(`Sessions this week:     ${sessionCount}`)
    if (totalSpeakingMinutes !== 0.0) lines.push(`Speaking time:          ${javaRound(totalSpeakingMinutes)} min`)
    if (avgWpm !== null && avgWpm !== 0.0) lines.push(`Avg words/min:          ${doubleToInt(avgWpm)}`)
    if (avgFillerRate !== null) lines.push(`Filler rate:            ${jFormat('%.1f', avgFillerRate)}%`)
    if (mastered !== 0) lines.push(`Errors graduated:       ${mastered}`)
    if (active !== 0) lines.push(`Errors still training:  ${active}`)
    if (streak > 0) lines.push(`Streak:                 ${streak} day(s)`)
    lines.push('─'.repeat(36))
    lines.push('No transcript or identifying details included.')
    lines.push('Bedside English — free, private, BYO-key.')
    return lines.join('\n')
  },
}
