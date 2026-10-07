// HIST area (docs/ux/HISTORY_IMPORT_COST.md) plugged into the shell router (SHELL_NAVIGATION.md
// §2.0): tab 3 `History` (MainActivity.kt:951-959) — onNavigateToTab, onStartCase →
// startGated { startSession("presentation", …) }, onOpenPhraseDrill → Practice tab Say It; rule 6
// `Import` (MainActivity.kt:393-402) — prefill pendingImportText, consume it, back → closeImport().
// E5 (shell) closes Import once the imported evaluation is published.
//
// ApiCostAnalyticsScreen is also opened from Preferences → About (PreferencesScreen.kt:651); the
// SET port mounts the exported component with `sessions`/`apiUsageEvents` from the ViewModel
// (useApiCostAnalyticsProps) and closes only the cost screen on Close/Back (UX-HIST-091).
import { useCallback } from 'react'
import type { ShellScreenProps, ShellScreenRegistry } from '@/app/shell/MainAppScaffold'
import { useFlow } from '@/state/useFlow'
import type { MainViewModel } from '@/state/MainViewModel'
import { HistoryScreen } from './HistoryScreen'
import { ImportTranscriptScreen } from './ImportTranscriptScreen'
import type { ApiCostAnalyticsScreenProps } from './ApiCostAnalyticsScreen'

function HistoryTab(p: ShellScreenProps) {
  const shell = p.shell
  const setBackHandler = useCallback((handler: (() => void) | null) => shell.setChildBackHandler(handler), [shell])
  return (
    <HistoryScreen
      viewModel={p.viewModel}
      onNavigateToTab={p.onNavigateToTab}
      onStartCase={(id, name, json) => p.startMode('presentation', id, name, json)}
      onOpenPhraseDrill={(phrases) => p.openPhraseDrill(phrases)}
      setBackHandler={setBackHandler}
    />
  )
}

function ImportSlot({ viewModel, shell }: ShellScreenProps) {
  const prefill = useFlow(viewModel.pendingImportText)
  return (
    <ImportTranscriptScreen
      viewModel={viewModel}
      prefillText={prefill}
      onConsumedPrefill={() => viewModel.consumePendingImportText()}
      onNavigateBack={() => shell.closeImport()}
    />
  )
}

/** The data both hosts pass to ApiCostAnalyticsScreen (`viewModel.sessions`, `viewModel.apiUsageEvents`). */
export function useApiCostAnalyticsProps(viewModel: MainViewModel, onClose: () => void): ApiCostAnalyticsScreenProps {
  return { sessions: useFlow(viewModel.sessions), apiUsageEvents: useFlow(viewModel.apiUsageEvents), onClose }
}

export const historyScreens: ShellScreenRegistry = {
  History: (p) => <HistoryTab {...p} />,
  Import: (p) => <ImportSlot {...p} />,
}

export { HistoryScreen } from './HistoryScreen'
export { ImportTranscriptScreen } from './ImportTranscriptScreen'
export { ApiCostAnalyticsScreen } from './ApiCostAnalyticsScreen'
export { HistoryPlatformProvider, browserHistoryPlatform, type HistoryPlatform } from './HistoryPlatform'
