// DashboardScreen.kt route resolvers (L246-341): mission / roadmap / quick-start routes and the
// NEW-stage guided step. Framework-free (the host passes the callbacks), so every branch is
// testable without rendering.
//
// ODDITY HOME-6 (ANDROID-FIX, "PWA must"): a missing case asset falls back to Practice (tab 1) and
// an empty review to SRS Reviews (tab 2). Repository.loadAssetFile reports a failed read as ""
// rather than throwing (Repository.kt:659, ported as-is), so an empty read counts as a failure here;
// see docs/DRIFT_LOG.md HOME-PORT.
import { JSONObject } from '@/lib/orgjson'
import { CancellationError } from '@/state/flow'
import { ExamMode } from '@/domain/analysis/ExamMode'
import { Telemetry } from '@/domain/analysis/Telemetry'
import type { Launch } from '@/domain/analysis/PresentationBuilder'
import type { MissionRoute } from '@/domain/analysis/DailyMissionEngine'
import type { RoadmapRoute } from '@/domain/analysis/LearningRoadmap'
import type { GuidedStep } from '@/domain/analysis/GuidedPath'
import type { TabIndex } from '@/app/shell/ShellController'

export interface DashboardRouteHost {
  loadAsset(path: string): Promise<string>
  buildReviewSessionCase(): Promise<readonly [string, string, string] | null>
  onStartCase(id: string, name: string, json: string): void
  onStartExam(id: string, name: string, json: string): void
  onNavigateToTab(tab: TabIndex): void
  latestPresentationLaunch: Launch | null
}

/** The asset directory for a route's `system` (DashboardScreen.kt:269). */
export function caseAssetDir(system: string | null): string {
  if (system === 'foundations') return 'cases/foundations'
  if (system === 'drills') return 'cases/drills'
  if (system === null) return 'cases'
  return `cases/${system}`
}

/** `withContext(IO) { try { loadAsset(path) } catch (CancellationException) { throw } catch { null } }` */
async function loadCaseJson(host: DashboardRouteHost, path: string): Promise<string | null> {
  try {
    const json = await host.loadAsset(path)
    return json.length > 0 ? json : null
  } catch (e) {
    if (e instanceof CancellationError) throw e
    return null
  }
}

/** DashboardScreen.kt:246 startRouteCase */
export async function startRouteCase(
  host: DashboardRouteHost, tab: string, system: string | null, caseId: string | null, action: string | null, title: string,
): Promise<void> {
  if (action === 'present_latest') {
    const launch = host.latestPresentationLaunch
    if (launch !== null) {
      Telemetry.track('team_communication_started', { surface: 'home', task: 'attending_presentation' })
      host.onStartCase(launch.id, launch.title, launch.caseJson)
    } else {
      host.onNavigateToTab(3)
    }
  } else if (action === 'review') {
    const review = await host.buildReviewSessionCase()
    if (review !== null) {
      const [id, name, json] = review
      host.onStartCase(id, name, json)
    } else {
      // Too few review targets for a spoken review: the SRS queue still has them.
      host.onNavigateToTab(2)
    }
  } else if (tab === 'interview') {
    host.onNavigateToTab(1)
  } else if (caseId !== null) {
    const json = await loadCaseJson(host, `${caseAssetDir(system)}/${caseId}.json`)
    if (json !== null) host.onStartCase(caseId, title, json)
    else host.onNavigateToTab(1)
  } else {
    host.onNavigateToTab(1)
  }
}

/** DashboardScreen.kt:292 startMissionRoute */
export function startMissionRoute(host: DashboardRouteHost, route: MissionRoute | null, title: string): Promise<void> {
  if (route === null) {
    host.onNavigateToTab(1)
    return Promise.resolve()
  }
  return startRouteCase(host, route.tab, route.system, route.caseId, route.action, title)
}

/** DashboardScreen.kt:300 startRoadmapRoute */
export function startRoadmapRoute(host: DashboardRouteHost, route: RoadmapRoute, title: string): Promise<void> {
  return startRouteCase(host, route.tab, route.system, route.caseId, route.action, title)
}

/** DashboardScreen.kt:304 startGuidedStep */
export async function startGuidedStep(host: DashboardRouteHost, step: GuidedStep): Promise<void> {
  const route = step.route
  if (route.tab === 'exam') {
    const scenario = ExamMode.listExamScenarios(route.kind).find((it) => it.get('id') === route.scenarioId)
    if (scenario === undefined) return
    const obj = new JSONObject()
    scenario.forEach((v, k) => { obj.put(k, v) })
    host.onStartExam(route.scenarioId ?? step.key, step.title, obj.toString())
  } else {
    const json = await loadCaseJson(host, `${caseAssetDir(route.system)}/${route.caseId}.json`)
    if (json !== null) host.onStartCase(route.caseId ?? step.key, step.title, json)
    else host.onNavigateToTab(1)
  }
}
