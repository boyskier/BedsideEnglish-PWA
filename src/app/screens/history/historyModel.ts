// Non-composable helpers of ui/screens/HistoryScreen.kt, ApiCostAnalyticsScreen.kt and the
// TranscriptAudioUi.kt stored-transcript parser (HISTORY_IMPORT_COST.md §9 "Non-composable helpers
// that tests should port"). Pure functions: no React, no DOM, no IndexedDB.
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { jFormat, ktIsBlank, ktTrim } from '@/lib/kt'
import { CostTracker, type SessionCostReport } from '@/domain/analysis/CostTracker'
import { SafetyDisclaimerFilter } from '@/domain/analysis/SafetyDisclaimerFilter'
import type { ApiUsageEventEntity, SessionEntity } from '@/domain/db/Entities'
import { SceneTransitionProtocol } from '@/domain/voice/SceneTransition'
import type { StoredTranscriptTurn } from '@/app/screens/feedback/feedbackModel'

// ── HistoryScreen.kt ────────────────────────────────────────────────────────────────────────────

/** HistoryScreen.kt:51 HistoryModeFilter — chip label and the historyModeKey it matches. */
export interface HistoryModeFilter { readonly name: string; readonly label: string; readonly modeKey: string | null }

const mf = (name: string, label: string, modeKey: string | null): HistoryModeFilter => ({ name, label, modeKey })

export const HistoryModeFilter = {
  ALL: mf('ALL', 'All', null),
  ENCOUNTER: mf('ENCOUNTER', 'Encounter', 'encounter'),
  FOLLOW_UP: mf('FOLLOW_UP', 'Follow-up', 'follow_up'),
  TEAM_COMMUNICATION: mf('TEAM_COMMUNICATION', 'Team communication', 'team_communication'),
  NURSING: mf('NURSING', 'Nursing', 'nursing'),
  PRESENTATION: mf('PRESENTATION', 'Presentation', 'presentation'),
  EXAM: mf('EXAM', 'Exam', 'exam'),
  SURVIVAL: mf('SURVIVAL', 'Survival', 'survival'),
  INTERVIEW: mf('INTERVIEW', 'Interview', 'interview'),
  TEACHBACK: mf('TEACHBACK', 'Teachback', 'teachback'),
  LOUNGE: mf('LOUNGE', 'Lounge', 'lounge'),
  CUSTOM: mf('CUSTOM', 'Custom', 'custom'),
} as const

/** `HistoryModeFilter.entries` in declaration order. */
export const HISTORY_MODE_FILTERS: readonly HistoryModeFilter[] = Object.values(HistoryModeFilter)

export function historyModeFilterByName(name: string): HistoryModeFilter {
  return HISTORY_MODE_FILTERS.find((it) => it.name === name) ?? HistoryModeFilter.ALL
}

/** The chips shown: the Nursing chip only when BuildConfig.NURSING_TRACK_ENABLED (HistoryScreen.kt:477). */
export function visibleHistoryModeFilters(nursingTrackEnabled: boolean): HistoryModeFilter[] {
  return HISTORY_MODE_FILTERS.filter((it) => it !== HistoryModeFilter.NURSING || nursingTrackEnabled)
}

const jsonStringFieldPatterns = new Map<string, RegExp>()

/** HistoryScreen.kt:71 — first `"key": "value"` string field (case-insensitive key), no JSON parse. */
function jsonStringField(rawJson: string, key: string): string | null {
  let pattern = jsonStringFieldPatterns.get(key)
  if (pattern == null) {
    pattern = new RegExp(`"${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s*:\\s*"([^"]*)"`, 'i')
    jsonStringFieldPatterns.set(key, pattern)
  }
  return pattern.exec(rawJson)?.[1] ?? null
}

const equalsIgnoreCase = (a: string | null, b: string): boolean => a != null && a.toLowerCase() === b.toLowerCase()

/** HistoryScreen.kt:83 — the stable mode a History filter/row label uses. */
export function historyModeKey(session: Pick<SessionEntity, 'mode' | 'caseId' | 'rawCaseJson'>): string {
  const storedMode = ktTrim(session.mode).toLowerCase()
  if (storedMode !== 'encounter') return storedMode
  const caseId = ktTrim(session.caseId ?? '').toLowerCase()
  if (caseId === 'custom_case' || caseId.startsWith('custom_')) return 'custom'
  if (caseId.startsWith('lounge_')) return 'lounge'
  if (equalsIgnoreCase(jsonStringField(session.rawCaseJson, 'system'), 'lounge')) return 'lounge'
  if (equalsIgnoreCase(jsonStringField(session.rawCaseJson, 'eval_template'), 'lounge')) return 'lounge'
  if (equalsIgnoreCase(jsonStringField(session.rawCaseJson, 'id'), 'custom_case')) return 'custom'
  return storedMode
}

/** HistoryScreen.kt:99 — case-insensitive name substring (trimmed query) AND the chip's mode. */
export function filterHistorySessions<T extends Pick<SessionEntity, 'mode' | 'caseId' | 'rawCaseJson' | 'caseName'>>(
  sessions: readonly T[], caseNameQuery: string, modeFilter: HistoryModeFilter,
): T[] {
  const query = ktTrim(caseNameQuery).toLowerCase()
  return sessions.filter((session) => {
    const matchesName = query.length === 0 || session.caseName.toLowerCase().includes(query)
    const matchesMode = modeFilter.modeKey == null || historyModeKey(session) === modeFilter.modeKey
    return matchesName && matchesMode
  })
}

/** HistoryScreen.kt:118 — no summary was ever written for the row. */
export function isUnanalyzedSession(session: Pick<SessionEntity, 'summaryFeedback'>): boolean {
  return ktIsBlank(session.summaryFeedback)
}

type ScoreColumns = Pick<SessionEntity, 'analysisDomain' | 'grammarScore' | 'medicalAccuracyScore' | 'clinicalReasoningScore' | 'professionalismScore' | 'fluencyScore'>

/**
 * HistoryScreen.kt:123 — everyday rows average naturalness/interaction/repair/fluency (the four
 * clinical-named columns; professionalism only mirrors fluency there), clinical rows all five
 * (ODDITY HIST-7, the same overall score Feedback shows).
 */
export function averageSessionScore(session: ScoreColumns): number {
  const values = session.analysisDomain === 'everyday'
    ? [session.grammarScore, session.medicalAccuracyScore, session.clinicalReasoningScore, session.fluencyScore]
    : [session.grammarScore, session.medicalAccuracyScore, session.clinicalReasoningScore, session.professionalismScore, session.fluencyScore]
  return mean(values)
}

function mean(values: readonly number[]): number {
  return values.length === 0 ? Number.NaN : values.reduce((a, b) => a + b, 0) / values.length
}

/** HistoryScreen.kt:140 — later half mean minus earlier half mean. */
export function trendDeltaOf(scores: readonly number[]): number {
  if (scores.length < 2) return 0.0
  const half = Math.max(1, Math.trunc(scores.length / 2))
  const earlierAvg = mean(scores.slice(0, half))
  const laterAvg = mean(scores.slice(scores.length - Math.max(1, scores.length - half)))
  return laterAvg - earlierAvg
}

/** HistoryScreen.kt:1491 — "▲"/"▼" beyond ±0.05, else "—", then |delta| to one decimal (Locale.US). */
export function formatScoreDelta(delta: number): string {
  const arrow = delta > 0.05 ? '▲' : delta < -0.05 ? '▼' : '—'
  return arrow + jFormat('%.1f', Math.abs(delta))
}

/** One ScoreTrendChart point: (createdAt, averageSessionScore) of an analyzed row. */
export interface ScoreTrendPoint { createdAt: string; score: number }

/** HistoryScreen.kt:509 — analyzed rows of the *filtered* list, createdAt ascending (stable). */
export function scoreTrendPoints(sessions: readonly (ScoreColumns & Pick<SessionEntity, 'summaryFeedback' | 'createdAt'>)[]): ScoreTrendPoint[] {
  return sessions
    .filter((it) => !isUnanalyzedSession(it))
    .map((it, index) => ({ it, index }))
    .sort((a, b) => (a.it.createdAt < b.it.createdAt ? -1 : a.it.createdAt > b.it.createdAt ? 1 : a.index - b.index))
    .map(({ it }) => ({ createdAt: it.createdAt, score: averageSessionScore(it) }))
}

/** `createdAt.substringBefore("T")` */
export function datePart(createdAt: string): string {
  const i = createdAt.indexOf('T')
  return i < 0 ? createdAt : createdAt.slice(0, i)
}

export interface SessionMetricDelta { label: string; delta: number }

export interface SessionAttemptComparison {
  attemptNumber: number
  totalAttempts: number
  previousCreatedAt: string | null
  overallDelta: number | null
  metricDeltas: SessionMetricDelta[]
}

/** HistoryScreen.kt:158 — the attempt immediately before `current` on the same trimmed caseId. */
export function buildSessionAttemptComparison<T extends ScoreColumns & Pick<SessionEntity, 'id' | 'caseId' | 'createdAt'>>(
  current: T, sessions: readonly T[],
): SessionAttemptComparison | null {
  const caseId = current.caseId != null ? ktTrim(current.caseId) : ''
  if (caseId.length === 0) return null
  const seen = new Set<number>()
  const attempts = [...sessions, current]
    .filter((it) => it.caseId != null && ktTrim(it.caseId) === caseId)
    .filter((it) => { if (seen.has(it.id)) return false; seen.add(it.id); return true })
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id - b.id))
  const currentIndex = attempts.findIndex((it) => it.id === current.id)
  if (currentIndex < 0) return null
  const previous = attempts[currentIndex - 1]
  if (previous == null) return { attemptNumber: currentIndex + 1, totalAttempts: attempts.length, previousCreatedAt: null, overallDelta: null, metricDeltas: [] }
  const currentMetrics: [string, number][] = [
    ['Grammar', current.grammarScore], ['Accuracy', current.medicalAccuracyScore], ['Reasoning', current.clinicalReasoningScore],
    ['Professionalism', current.professionalismScore], ['Fluency', current.fluencyScore],
  ]
  const previousMetrics = [previous.grammarScore, previous.medicalAccuracyScore, previous.clinicalReasoningScore, previous.professionalismScore, previous.fluencyScore]
  return {
    attemptNumber: currentIndex + 1,
    totalAttempts: attempts.length,
    previousCreatedAt: previous.createdAt,
    overallDelta: averageSessionScore(current) - averageSessionScore(previous),
    metricDeltas: currentMetrics.map(([label, score], index) => ({ label, delta: score - previousMetrics[index] })),
  }
}

/** HistoryScreen.kt:1435 — "S: …\nO: …\nA: …\nP: …" from the saved JSON, raw text when not JSON. */
export function formatStudentSoap(json: string): string {
  try {
    const obj = new JSONObject(json)
    return ([['subjective', 'S'], ['objective', 'O'], ['assessment', 'A'], ['plan', 'P']] as const)
      .map(([key, label]) => `${label}: ${obj.optString(key)}`).join('\n')
  } catch {
    return json
  }
}

/** HistoryScreen.kt:1500 — lenient (role, text) list; [] when the JSON is bad. */
export function parseTranscriptHelper(rawJson: string): [string, string][] {
  const list: [string, string][] = []
  try {
    const turns = new JSONArray(rawJson)
    for (let i = 0; i < turns.length(); i++) {
      const turn = turns.getJSONObject(i)
      list.push([turn.getString('role'), turn.getString('text')])
    }
  } catch {
    // ignore: the turns read so far are kept, like the Kotlin loop
  }
  return list
}

/**
 * TranscriptAudioUi.kt:58 parseStoredTranscript — stored turns for the History replay. AI turns are
 * cleaned of provider safety boilerplate (learner and narrator turns never), blank turns dropped.
 */
export function parseStoredTranscript(rawJson: string): StoredTranscriptTurn[] {
  try {
    const turns = new JSONArray(ktIsBlank(rawJson) ? '[]' : rawJson)
    const out: StoredTranscriptTurn[] = []
    for (let index = 0; index < turns.length(); index++) {
      const turn = turns.optJSONObject(index)
      if (turn == null) continue
      const role = turn.optString('role')
      const text = role === 'doctor' || role === SceneTransitionProtocol.NARRATOR_ROLE
        ? turn.optString('text')
        : SafetyDisclaimerFilter.strip(turn.optString('text'))
      if (ktIsBlank(text)) continue
      const path = turn.optString('learner_audio_path')
      out.push({
        role, text,
        learnerAudioPath: ktIsBlank(path) ? null : path,
        learnerAudioDurationMs: turn.optLong('learner_audio_duration_ms', 0),
      })
    }
    return out
  } catch {
    return []
  }
}

// ── ApiCostAnalyticsScreen.kt ──────────────────────────────────────────────────────────────────

/** OnboardingScreen.kt:125 GOOGLE_AI_STUDIO_USAGE_URL */
export const GOOGLE_AI_STUDIO_USAGE_URL = 'https://aistudio.google.com/usage'

/** `"$%.4f".format(x)` — always en-US (ODDITY HIST-10). */
export const usd4 = (x: number): string => '$' + jFormat('%.4f', x)
/** `"%,d".format(n)` — en-US grouping. */
export const grouped = (n: number): string => jFormat('%,d', n)

export interface CostAnalytics {
  reports: SessionCostReport[]
  sessionsById: ReadonlyMap<number, SessionEntity>
  otherApiCostUsd: number
  totalCostUsd: number
  totalAnalysisCostUsd: number
  totalVoiceCostUsd: number
  totalInputTokens: number
  totalOutputTokens: number
  containsEstimates: boolean
}

/** ApiCostAnalyticsScreen.kt:44-75 — which rows get a cost report, and the screen totals. */
export function buildCostAnalytics(sessions: readonly SessionEntity[], apiUsageEvents: readonly ApiUsageEventEntity[]): CostAnalytics {
  const included = sessions.filter((it) =>
    !ktIsBlank(it.summaryFeedback) ||
    (it.rawClaudeResponse != null && !ktIsBlank(it.rawClaudeResponse)) ||
    (['gemini', 'openai'].includes(it.voiceBackend.toLowerCase()) && it.durationSeconds > 0))
  // sortedByDescending { createdAt } is stable.
  const reports = included.map((it) => CostTracker.buildReportFromSession(it))
    .map((r, index) => ({ r, index }))
    .sort((a, b) => (a.r.createdAt < b.r.createdAt ? 1 : a.r.createdAt > b.r.createdAt ? -1 : a.index - b.index))
    .map(({ r }) => r)
  const sessionsById = new Map(sessions.map((it) => [it.id, it] as const))
  const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0)
  const otherApiCostUsd = sum(apiUsageEvents.map((it) => it.costUsd))
  return {
    reports,
    sessionsById,
    otherApiCostUsd,
    totalCostUsd: sum(reports.map((it) => it.totalCostUsd)) + otherApiCostUsd,
    totalAnalysisCostUsd: sum(reports.map((it) => it.claudeCostUsd)),
    totalVoiceCostUsd: sum(reports.map((it) => it.voiceCostUsd)),
    totalInputTokens: sum(reports.map((it) => it.claudeInputTokens + it.voiceEstimatedInputTokens)) + sum(apiUsageEvents.map((it) => it.inputTokens)),
    totalOutputTokens: sum(reports.map((it) => it.claudeOutputTokens + it.voiceEstimatedOutputTokens)) + sum(apiUsageEvents.map((it) => it.outputTokens)),
    // Every report comes from a row of this same list, so the Kotlin "no matching session" fallback
    // is unreachable and not ported (ODDITY HIST-9).
    containsEstimates: included.some((it) => it.costEstimated) || apiUsageEvents.some((it) => it.estimated),
  }
}

/** SessionCostCard.kt:444 — "skipped" when analysis was skipped on a session that used live voice. */
export function costCardFacts(report: SessionCostReport, session: SessionEntity | undefined): {
  usedAnalysisApi: boolean; usedVoiceApi: boolean; estimated: boolean; badgeProvider: string
} {
  const usedAnalysisApi = report.analysisProvider !== 'demo'
  const usedVoiceApi = report.voiceCostUsd > 0.0 || ['gemini', 'openai'].includes(report.voiceBackend.toLowerCase())
  return {
    usedAnalysisApi,
    usedVoiceApi,
    estimated: session?.costEstimated !== false,
    badgeProvider: report.analysisProvider === 'demo' && usedVoiceApi ? 'skipped' : report.analysisProvider,
  }
}
