// HOME area (docs/ux/HOME.md): tab-0 content for the English experiences. The callbacks are the
// MainActivity.kt:852-918 lambdas, as SHELL_NAVIGATION.md §2.0 "Main scaffold tab content" lists.
import type { ShellScreenRegistry } from '@/app/shell/MainAppScaffold'
import { DashboardScreen } from './DashboardScreen'
import { EverydayDashboardScreen } from './EverydayDashboardScreen'

export const homeScreens: ShellScreenRegistry = {
  Dashboard: (p) => (
    <DashboardScreen
      viewModel={p.viewModel}
      onNavigateToTab={p.onNavigateToTab}
      onStartCase={p.startGenericCase}
      onStartExam={(id, name, json) => p.startMode('exam', id, name, json)}
      onOpenSettings={() => p.shell.dashboardOpenSettings()}
      onOpenImport={() => p.shell.openImport()}
    />
  ),
  EverydayDashboard: (p) => (
    <EverydayDashboardScreen
      viewModel={p.viewModel}
      onStartConversation={() => p.shell.everydayStartConversation()}
      onOpenPracticeMode={(mode) => p.shell.openEverydayPracticeMode(mode)}
      onOpenPronunciation={() => p.shell.selectTab(4)}
      onOpenSettings={() => p.shell.openPreferences()}
    />
  ),
}
