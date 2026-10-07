// DashboardScreen.kt's derived values (L47-119, L138-460), framework-free so each rule is testable
// without rendering: stage, greeting, recovery age label, due count, weekly cost, collapsed-header
// figures, presentation launch and the error-rate trend windows.
import type { ApiUsageEventEntity, ErrorItemEntity, SessionEntity } from '@/domain/db/Entities'
import { SessionRecovery } from '@/domain/db/SessionRecovery'
import { isDueReview, REVIEWABLE_DOMAINS } from '@/domain/ui/DashboardAnalysis'
import { toAnalysisMap, ktAnyToString } from '@/domain/analysis/SessionMapper'
import { PresentationBuilder, type Launch } from '@/domain/analysis/PresentationBuilder'
import { L1Stats, type CategoryProfile, type CategoryTrend } from '@/domain/analysis/L1Stats'
import type { MistakeGenome, MistakeGenomeTrend } from '@/domain/analysis/MistakeGenome'
import type { RoadmapCard } from '@/domain/analysis/LearningRoadmap'
import { ktStartsWithIgnoreCase } from '@/domain/analysis/KtStringCompat'
import { jFormat, ktIsBlank, ktIsNotBlank } from '@/lib/kt'

/** DashboardScreen.kt:47 */
export type DashStage = 'NEW' | 'DEMO' | 'RETURNING' | 'POWER'

/** §5 (early-UX): analyzed sessions before the "Next Practice" group opens by default. */
export const INSIGHTS_HABIT_THRESHOLD = 4
export const HOME_ROADMAP_CARDS = 2
export const HOME_DIAGNOSTIC_PRIORITIES = 2
export const HOME_PROGRESS_BULLETS = 2
export const HOME_ERROR_CLUSTERS = 5
export const HOME_VOCAB_TERMS = 3

/** Persisted in `opened_insight_groups`: never rename. */
export const INSIGHT_GROUP_PATHWAY = 'pathway'
export const INSIGHT_GROUP_STANDING = 'standing'
export const INSIGHT_GROUP_WEAK_SPOTS = 'weak_spots'

/** DashboardScreen.kt:365 — evaluated in this order; demo overrides everything. */
export function dashStage(voiceBackend: string, sessionCount: number): DashStage {
  if (voiceBackend === 'demo') return 'DEMO'
  if (sessionCount === 0) return 'NEW'
  if (sessionCount >= 12) return 'POWER'
  return 'RETURNING'
}

/** DashboardScreen.kt:86 timeOfDayGreetingKey */
export function timeOfDayGreetingKey(hour: number, daySeed: number): string {
  let band: string
  let variantCount: number
  if (hour >= 0 && hour <= 4) { band = 'late_night'; variantCount = 2 }
  else if (hour >= 5 && hour <= 7) { band = 'early_morning'; variantCount = 2 }
  else if (hour >= 8 && hour <= 11) { band = 'morning'; variantCount = 1 }
  else if (hour >= 12 && hour <= 16) { band = 'afternoon'; variantCount = 1 }
  else if (hour >= 17 && hour <= 20) { band = 'evening'; variantCount = 1 }
  else { band = 'late_evening'; variantCount = 2 }
  const variant = (daySeed % variantCount) + 1
  return `dashboard.greeting.${band}.${variant}`
}

/** java.time `LocalDateTime.dayOfYear` (1-based) of a local Date. */
export function dayOfYear(date: Date): number {
  const start = Date.UTC(date.getFullYear(), 0, 1)
  const today = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
  return Math.round((today - start) / 86_400_000) + 1
}

/** DashboardScreen.kt:105 recoveryAgeLabel — "just now" / "23 min ago" / "6 h ago", "" if unreadable. */
export function recoveryAgeLabel(session: Pick<SessionEntity, 'createdAt'>, nowLocalMs: number, t: (key: string) => string): string {
  const age = SessionRecovery.ageOf(session, nowLocalMs)
  if (age === null) return ''
  // Duration.toMinutes() truncates toward zero; then coerceAtLeast(0).
  const minutes = Math.max(Math.trunc(age / 60_000), 0)
  if (minutes < 2) return t('just now')
  if (minutes < 60) return `${minutes} ` + t('min ago')
  return `${Math.trunc(minutes / 60)} ` + t('h ago')
}

/** DashboardScreen.kt:148 dueErrorsList.size */
export function dueReviewCount(errorItems: readonly ErrorItemEntity[], nowIso: string): number {
  return errorItems.filter((it) => isDueReview(it, nowIso)).length
}

/** DashboardScreen.kt:210 masteredThisWeek */
export function masteredThisWeek(errorItems: readonly ErrorItemEntity[], weekAgoIso: string): number {
  return errorItems.filter((it) =>
    (REVIEWABLE_DOMAINS.has(it.domain) || ktStartsWithIgnoreCase(it.category, 'pronunciation')) &&
    it.state === 'mastered' && it.lastSeen >= weekAgoIso).length
}

/** DashboardScreen.kt:350-357 weeklyCostUsd + weeklyCostEstimated */
export function weeklyCost(sessions: readonly SessionEntity[], events: readonly ApiUsageEventEntity[], weekAgoIso: string): { usd: number; estimated: boolean } {
  const s = sessions.filter((it) => it.createdAt >= weekAgoIso)
  const e = events.filter((it) => it.createdAt >= weekAgoIso)
  return {
    usd: s.reduce((acc, it) => acc + it.totalCostUsd, 0) + e.reduce((acc, it) => acc + it.costUsd, 0),
    estimated: s.some((it) => it.costEstimated) || e.some((it) => it.estimated),
  }
}

/** `(estimated ? t("Estimated") + " " : "") + "$" + String.format(Locale.US, "%.2f", usd)` */
export function weeklyCostText(usd: number, estimated: boolean, t: (key: string) => string): string {
  return (estimated ? t('Estimated') + ' ' : '') + '$' + jFormat('%.2f', usd)
}

/** Kotlin `sortedByDescending` (stable). */
function sortedByDescending<T>(xs: readonly T[], key: (x: T) => string | number): T[] {
  return xs.map((x, i) => [x, i] as const)
    .sort((a, b) => {
      const ka = key(a[0]), kb = key(b[0])
      return ka < kb ? 1 : ka > kb ? -1 : a[1] - b[1]
    })
    .map(([x]) => x)
}

/** DashboardScreen.kt:228 latestPresentationLaunch: newest session a presentation can be built from. */
export function latestPresentationLaunch(sessions: readonly SessionEntity[]): Launch | null {
  for (const s of sortedByDescending(sessions, (it) => it.createdAt)) {
    const launch = PresentationBuilder.buildLaunch(toAnalysisMap(s))
    if (launch !== null) return launch
  }
  return null
}

/** DashboardScreen.kt:421 pathwayValue */
export function pathwayValue(roadmapCards: readonly RoadmapCard[], missionTitle: string): string {
  const status = roadmapCards[0]?.status
  return status !== undefined && ktIsNotBlank(status) ? status : missionTitle
}

/** DashboardScreen.kt:426 standingValue: the diagnosed band ("B2+"), else the vocab meter "<n>%". */
export function standingValue(diagnosticProfile: ReadonlyMap<string, unknown>, vocabPercentage: number): string {
  const diagnosed = diagnosticProfile.get('has_profile') === true
  const level = diagnosticProfile.get('level')
  const levelText = level === undefined || level === null ? null : ktAnyToString(level)
  const band = levelText === null ? null : (levelText.includes(' ') ? levelText.slice(0, levelText.indexOf(' ')) : levelText)
  if (diagnosed && band !== null && !ktIsBlank(band)) return band
  return `${vocabPercentage}%`
}

/** L1Stats.CATEGORY_LABELS[key] ?: key */
export function categoryLabel(key: string): string {
  return L1Stats.CATEGORY_LABELS.get(key) ?? key
}

/** DashboardScreen.kt:431 weakSpotsValue */
export function weakSpotsValue(genome: MistakeGenome, errorProfiles: ReadonlyMap<string, CategoryProfile>): string | null {
  const top = genome.topCategories[0]
  if (top !== undefined) return `${top.percentage}% ${top.label}`
  // maxByOrNull: the first entry holding the maximum wins.
  let best: [string, CategoryProfile] | null = null
  for (const entry of errorProfiles) if (best === null || entry[1].count > best[1].count) best = entry
  return best === null ? null : `${best[1].count} ` + categoryLabel(best[0])
}

/** DashboardScreen.kt:438 weakSpotsSummary */
export function weakSpotsSummary(genome: MistakeGenome, trend: MistakeGenomeTrend, t: (key: string) => string): string | null {
  if (genome.totalItems <= 0) return null
  let recurrence: string | null
  if (!trend.hasData) {
    recurrence = null
  } else if (!trend.hasPriorWindow) {
    recurrence = t('dashboard.genome_summary_recent').replaceAll('{count}', String(trend.recentTotal))
  } else {
    const delta = trend.totalDelta
    const signed = delta > 0 ? `+${delta}` : String(delta)
    recurrence = t('dashboard.genome_summary_delta')
      .replaceAll('{count}', String(trend.recentTotal))
      .replaceAll('{delta}', signed)
  }
  return [genome.headline, recurrence].filter((it): it is string => it !== null).join(' · ')
}

/** DashboardScreen.kt:1241 topCategories: the 5 largest L1 error categories, count descending. */
export function topErrorClusters(errorProfiles: ReadonlyMap<string, CategoryProfile>): Array<[string, CategoryProfile]> {
  return sortedByDescending([...errorProfiles.entries()], (it) => it[1].count).slice(0, HOME_ERROR_CLUSTERS)
}

/** DashboardScreen.kt:1279 the per-category figure. */
export function errorClusterFigure(profile: CategoryProfile): string {
  return profile.opportunities > 0
    ? `${profile.count}/${profile.opportunities} · ` + jFormat('%.1f%%', profile.errorRatePercent ?? 0)
    : `${profile.count} · ` + jFormat('%.1f/100 words', profile.per100Words)
}

/** DashboardScreen.kt:397 errorTrend: first half = recent, second half = earlier; needs ≥4 maps. */
export function errorTrend(sessionMaps: readonly Map<string, unknown>[]): CategoryTrend[] {
  if (sessionMaps.length < 4) return []
  const half = Math.trunc(sessionMaps.length / 2)
  return L1Stats.categoryErrorRateTrend(sessionMaps.slice(0, half), sessionMaps.slice(half))
}

/** DashboardScreen.kt:1641 arrow for an error-rate trend row. */
export function trendArrow(trend: CategoryTrend): { arrow: '▼' | '▲' | '→'; tone: 'success' | 'danger' | 'neutral' } {
  if (trend.improved) return { arrow: '▼', tone: 'success' }
  if (trend.delta > 0) return { arrow: '▲', tone: 'danger' }
  return { arrow: '→', tone: 'neutral' }
}

/** `String.format(Locale.US, "%.1f → %.1f /100w %s", previous, recent, arrow)` */
export function trendFigure(trend: CategoryTrend): string {
  return jFormat('%.1f → %.1f /100w %s', trend.previousPer100, trend.recentPer100, trendArrow(trend).arrow)
}

/** Guided-path hero step (DashboardScreen.kt:651): skip the "demo" step for a key-entered learner. */
export function heroGuidedStep<S extends { key: string; completed: boolean }>(nextStep: S | null, steps: readonly S[]): S | null {
  if (nextStep === null) return null
  if (nextStep.key !== 'demo') return nextStep
  return steps.find((it) => it.key !== 'demo' && !it.completed) ?? nextStep
}
