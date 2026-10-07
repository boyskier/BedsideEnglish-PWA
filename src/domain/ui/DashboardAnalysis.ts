// Port of MainViewModel.kt `DashboardAnalysisState` + `buildDashboardAnalysis` (L64-107): the
// Home analytics bundle computed off the UI thread from one (sessions, error items, commitments)
// snapshot. Framework-free; the clock is injected (Android reads `Date()` / `LocalDate.now()`).
import type { DebriefCommitmentEntity, ErrorItemEntity, SessionEntity } from '@/domain/db/Entities'
import { toAnalysisMaps } from '@/domain/analysis/SessionMapper'
import { ErrorTrackerStats, type ErrorTrackerStatsValue } from '@/domain/analysis/ErrorTrackerStats'
import { L1Stats, type CategoryProfile } from '@/domain/analysis/L1Stats'
import { GuidedPath, type GuidedPathResult } from '@/domain/analysis/GuidedPath'
import { Diagnostic } from '@/domain/analysis/Diagnostic'
import { ProgressReportEngine, type ProgressReport } from '@/domain/analysis/ProgressReport'
import { DailyMissionEngine, type DailyMission } from '@/domain/analysis/DailyMissionEngine'
import { LearningRoadmap, type RoadmapCard } from '@/domain/analysis/LearningRoadmap'
import { ktStartsWithIgnoreCase } from '@/domain/analysis/KtStringCompat'

/** MainViewModel.kt:64 DashboardAnalysisState */
export interface DashboardAnalysisState {
  sessionMaps: Map<string, unknown>[]
  errorProfiles: Map<string, CategoryProfile>
  guidedPath: GuidedPathResult
  diagnosticProfile: Map<string, unknown>
  errorStats: ErrorTrackerStatsValue
  progressReport: ProgressReport
  mission: DailyMission
  roadmapCards: RoadmapCard[]
}

/** Error-item domains that belong to the review queue (DashboardScreen.kt REVIEWABLE_DOMAINS). */
export const REVIEWABLE_DOMAINS: ReadonlySet<string> = new Set(['clinical', 'everyday'])

/**
 * The due-review predicate shared by buildDashboardAnalysis and DashboardScreen `dueErrorsList`:
 * reviewable domain (or a pronunciation category of any domain), not mastered/observed, and
 * `dueAt <= nowIso` (string comparison of `yyyy-MM-dd'T'HH:mm:ss`, as in Kotlin).
 */
export function isDueReview(item: ErrorItemEntity, nowIso: string): boolean {
  return (REVIEWABLE_DOMAINS.has(item.domain) || ktStartsWithIgnoreCase(item.category, 'pronunciation')) &&
    item.state !== 'mastered' && item.state !== 'observed' && item.dueAt <= nowIso
}

const pad = (n: number, w = 2): string => String(n).padStart(w, '0')

/** `SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US).format(date)` in local time. */
export function localIsoFormat(date: Date): string {
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** `LocalDateTime.now()` as "local epoch millis" (wall-clock fields read as UTC; see kt.parseLocalDateTime). */
export function localWallClockMs(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds(), date.getMilliseconds())
}

/** `Calendar.add(DAY_OF_YEAR, days)` on a local calendar. */
export function addLocalDays(date: Date, days: number): Date {
  const d = new Date(date.getTime())
  d.setDate(d.getDate() + days)
  return d
}

/** LocalDate.now() as ISO `yyyy-MM-dd` in local time. */
function localDateIso(now: Date): string {
  return localIsoFormat(now).slice(0, 10)
}

/** MainViewModel.kt:75 buildDashboardAnalysis */
export function buildDashboardAnalysis(
  sessions: readonly SessionEntity[],
  errorItems: readonly ErrorItemEntity[],
  commitments: readonly DebriefCommitmentEntity[],
  now: Date = new Date(),
): DashboardAnalysisState {
  const sessionMaps = toAnalysisMaps(sessions)
  const errorStats = ErrorTrackerStats.stats(errorItems)
  const nowIso = localIsoFormat(now)
  const dueCount = errorItems.filter((it) => isDueReview(it, nowIso)).length
  // filter { status == "open" }.sortedByDescending { createdAt }: a stable sort, like Kotlin's.
  const openCommitments = commitments
    .filter((it) => it.status === 'open')
    .map((it, i) => [it, i] as const)
    .sort((a, b) => (a[0].createdAt < b[0].createdAt ? 1 : a[0].createdAt > b[0].createdAt ? -1 : a[1] - b[1]))
    .map(([it]) => it)
  return {
    sessionMaps,
    errorProfiles: L1Stats.aggregateProfiles(sessionMaps),
    guidedPath: GuidedPath.buildGuidedPath(sessionMaps),
    diagnosticProfile: Diagnostic.buildDiagnosticProfile(sessionMaps),
    errorStats,
    progressReport: ProgressReportEngine.buildProgressReport(
      sessionMaps,
      new Map<string, unknown>([['mastered', errorStats.mastered], ['active', errorStats.active]]),
    ),
    mission: DailyMissionEngine.generateMission(sessionMaps, dueCount, openCommitments, localDateIso(now)),
    roadmapCards: LearningRoadmap.buildUsClinicalEnglishRoadmap(sessionMaps, dueCount),
  }
}
