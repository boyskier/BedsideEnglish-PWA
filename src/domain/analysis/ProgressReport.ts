// Port of analysis/ProgressReport.kt — progress report helpers focused on evidence of improvement.
import { JSONObject } from '@/lib/orgjson'
import { intDiv, jFormat, ktDouble, toDoubleOrNull as ktToDoubleOrNull } from '@/lib/kt'
import { ScoreDomains } from './ScoreDomains'
import { type AnyMap, ktAnyToString, mapGet } from './SessionMapper'

export interface ProgressReport {
  hasData: boolean
  headline: string
  summary: string
  bullets: string[]
  sessionCount: number
  recentAverageScore: number | null
  scoreDelta: number | null
  fillerDelta: number | null
  wpmDelta: number | null
  intelligibilityDelta: number | null
  activeErrors: number
  masteredErrors: number
}

/** ProgressReport(...) with the Kotlin defaults. */
export function progressReport(
  init: Pick<ProgressReport, 'hasData' | 'headline' | 'summary' | 'bullets'> & Partial<ProgressReport>,
): ProgressReport {
  return {
    sessionCount: 0,
    recentAverageScore: null,
    scoreDelta: null,
    fillerDelta: null,
    wpmDelta: null,
    intelligibilityDelta: null,
    activeErrors: 0,
    masteredErrors: 0,
    ...init,
  }
}

const SCORE_KEYS = [
  'grammar_score',
  'medical_accuracy_score',
  'clinical_reasoning_score',
  'professionalism_score',
  'fluency_score',
]

/** kotlin.math.round(Double) == Math.rint: nearest, ties to even (sign of zero kept). */
function rint(x: number): number {
  if (!Number.isFinite(x)) return x
  const f = Math.floor(x)
  const d = x - f
  let r: number
  if (d < 0.5) r = f
  else if (d > 0.5) r = f + 1
  else r = f % 2 === 0 ? f : f + 1
  return r === 0 && (x < 0 || Object.is(x, -0)) ? -0 : r
}

function avg(values: readonly number[]): number | null {
  return values.length > 0 ? rint(values.reduce((a, b) => a + b, 0) / values.length * 10) / 10.0 : null
}

function toDoubleOrNull(v: unknown): number | null {
  if (v === null || v === undefined) return null
  if (typeof v === 'number') return v
  if (typeof v === 'string') return ktToDoubleOrNull(v)
  return null
}

function scoreAvg(session: AnyMap): number | null {
  const vals = SCORE_KEYS.map((it) => toDoubleOrNull(mapGet(session, it))).filter((it): it is number => it !== null)
  return avg(vals)
}

function analysisOf(session: AnyMap): JSONObject {
  const raw = mapGet(session, 'raw_claude_response')
  if (raw instanceof JSONObject) return raw
  if (typeof raw === 'string') {
    try { return new JSONObject(raw) } catch { return new JSONObject() }
  }
  return new JSONObject()
}

function metricFromAnalysis(session: AnyMap, section: string, key: string): number | null {
  try {
    const sectionObj = analysisOf(session).optJSONObject(section)
    if (sectionObj === null) return null
    if (!sectionObj.has(key)) return null
    return toDoubleOrNull(sectionObj.get(key))
  } catch {
    return null
  }
}

function windowDelta(values: readonly number[]): number | null {
  if (values.length < 2) return null
  const split = Math.max(1, Math.min(5, intDiv(values.length, 3) === 0 ? 1 : intDiv(values.length, 3)))
  const early = avg(values.slice(0, split))
  if (early === null) return null
  const recent = avg(values.slice(values.length - split))
  if (recent === null) return null
  return rint((recent - early) * 10) / 10.0
}

export const ProgressReportEngine = {
  buildProgressReport(allSessions: readonly AnyMap[], errorStats: AnyMap = new Map()): ProgressReport {
    const sessions = ScoreDomains.clinicalSessions(allSessions)
      .filter((it) => {
        const raw = mapGet(it, 'raw_claude_response')
        return (typeof raw === 'string' && raw.length > 0) || raw instanceof JSONObject
      })
      .map((it) => {
        const c = mapGet(it, 'created_at')
        return { it, key: c === null || c === undefined ? '' : ktAnyToString(c) }
      })
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .map(({ it }) => it)

    if (sessions.length === 0) {
      return progressReport({
        hasData: false,
        headline: 'No progress report yet',
        summary: 'Complete at least two analyzed sessions to see improvement evidence.',
        bullets: [],
      })
    }

    const notNull = (xs: Array<number | null>): number[] => xs.filter((it): it is number => it !== null)
    const scoreValues = notNull(sessions.map((it) => scoreAvg(it)))
    const fillerValues = notNull(sessions.map((it) => metricFromAnalysis(it, 'fluency_metrics', 'filler_density')))
    const wpmValues = notNull(sessions.map((it) => metricFromAnalysis(it, 'fluency_metrics', 'wpm')))
    const intelligibilityValues = notNull(sessions.map((it) => metricFromAnalysis(it, 'intelligibility', 'score')))

    const scoreDelta = windowDelta(scoreValues)
    const fillerDelta = windowDelta(fillerValues)
    const wpmDelta = windowDelta(wpmValues)
    const intelDelta = windowDelta(intelligibilityValues)

    const bullets: string[] = []
    if (scoreDelta !== null) {
      const direction = scoreDelta >= 0 ? 'up' : 'down'
      bullets.push(`Average practice score is ${direction} ${jFormat('%.1f', Math.abs(scoreDelta))} points from your early sessions.`)
    }
    if (fillerDelta !== null) {
      const direction = fillerDelta <= 0 ? 'down' : 'up'
      bullets.push(`Filler-word density is ${direction} ${jFormat('%.1f', Math.abs(fillerDelta))} percentage points.`)
    }
    if (wpmDelta !== null) {
      const direction = wpmDelta >= 0 ? 'up' : 'down'
      bullets.push(`Speaking pace is ${direction} ${jFormat('%.1f', Math.abs(wpmDelta))} WPM.`)
    }
    if (intelDelta !== null) {
      const direction = intelDelta >= 0 ? 'up' : 'down'
      bullets.push(`Intelligibility coaching score is ${direction} ${jFormat('%.1f', Math.abs(intelDelta))} points.`)
    }
    const mastered = (mapGet(errorStats, 'mastered') as number | null) ?? 0
    const active = (mapGet(errorStats, 'active') as number | null) ?? 0
    if (mastered !== 0 || active !== 0) {
      bullets.push(`Error tracker: ${mastered} mastered, ${active} still active.`)
    }
    if (bullets.length === 0) {
      bullets.push('Keep practicing: trend metrics need more sessions before they become meaningful.')
    }

    const recentAvg = scoreValues.length > 0 ? avg(scoreValues.slice(Math.max(0, scoreValues.length - 5))) : null
    let headline = 'Your clinical English is building evidence'
    if (scoreDelta !== null && scoreDelta > 0) {
      headline = 'Your clinical English is improving'
    } else if (scoreDelta !== null && scoreDelta < -0.5) {
      headline = 'Recent sessions show a dip to review'
    }

    return progressReport({
      hasData: true,
      headline,
      sessionCount: sessions.length,
      recentAverageScore: recentAvg,
      scoreDelta,
      fillerDelta,
      wpmDelta,
      intelligibilityDelta: intelDelta,
      activeErrors: active,
      masteredErrors: mastered,
      summary: `${sessions.length} analyzed session(s). Recent average: ${recentAvg !== null ? ktDouble(recentAvg) : 'N/A'}/10.`,
      bullets,
    })
  },

  formatProgressReport(report: ProgressReport): string {
    const lines: string[] = [
      'Bedside English Progress Report',
      report.headline,
      report.summary,
    ]
    for (const bullet of report.bullets) {
      lines.push(`- ${bullet}`)
    }
    lines.push('Scores are practice estimates; trends across repeated sessions are more meaningful than one score.')
    return lines.filter((it) => it.length > 0).join('\n')
  },
}
