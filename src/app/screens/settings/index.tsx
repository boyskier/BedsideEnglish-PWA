import { useCallback } from 'react'
import type { ShellScreenProps, ShellScreenRegistry } from '@/app/shell/MainAppScaffold'
import { providePracticeEmbeds } from '@/app/screens/practice/embeds'
import { browserFeedbackPlatform } from '@/app/screens/feedback/FeedbackPlatform'
import { livePanelSlots } from '@/app/screens/live'
import { APP_VERSION_CODE, APP_VERSION_NAME } from '@/pwa/reportQueue'
import { PreferencesScreen } from './PreferencesScreen'
import { AiResponseReportDialog, ContentIssueReportDialog } from './ReportDialogs'
import { WikiScreen } from './WikiScreen'
import './guide.css'

function PreferencesSlot({ viewModel, shell, updateController }: ShellScreenProps) {
  const setBackHandler = useCallback((handler: (() => void) | null) => shell.setChildBackHandler(handler), [shell])
  return <PreferencesScreen viewModel={viewModel} focusProvider={shell.value.preferencesFocusProvider}
    onNavigateBack={() => shell.closePreferences()} onOpenImport={() => shell.preferencesOpenImport()} onSaved={() => shell.closePreferences()}
    setBackHandler={setBackHandler} versionName={APP_VERSION_NAME} versionCode={APP_VERSION_CODE} updateController={updateController ?? null} />
}

// The report dialogs belong to this port; the surfaces that open them only hold a slot.
providePracticeEmbeds({ ContentIssueReportDialog: (p) => <ContentIssueReportDialog {...p} /> })
livePanelSlots.AiResponseReportDialog = (p) => <AiResponseReportDialog {...p} />
browserFeedbackPlatform.renderAiReportDialog = (args, onDismiss) => <AiResponseReportDialog {...args} onDismiss={onDismiss} />

export const settingsScreens: ShellScreenRegistry = {
  Preferences: (p) => <PreferencesSlot {...p} />,
  Guide: ({ viewModel, shell }) => <WikiScreen viewModel={viewModel} onNavigateBack={() => shell.closeGuide()} />,
}

export { PreferencesScreen } from './PreferencesScreen'
export { WikiScreen } from './WikiScreen'
export { AiResponseReportDialog, ContentIssueReportDialog } from './ReportDialogs'
