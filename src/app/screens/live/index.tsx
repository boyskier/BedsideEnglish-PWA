// LIVE screens plugged into the shell router (SHELL_NAVIGATION.md §2.0 rule 12 live overlay,
// MainActivity.kt:965-971; PostSessionMomentHost over Feedback/Debrief, MainActivity.kt:507).
import { useCallback } from 'react'
import type { ShellScreenProps, ShellScreenRegistry } from '@/app/shell/MainAppScaffold'
import { useFlow } from '@/state/useFlow'
import { ActiveSessionView, type LivePanelSlots } from './ActiveSessionView'
// LIVEP: fills the chart / results / team brief / SOAP slots and registers the Practice embeds.
import { liveSessionPanels } from '@/app/screens/livepanels'
import { PostSessionMomentHost } from './PostSessionMomentDialogs'

/**
 * Panels owned by LIVE_PANELS.md / KOREAN_CPX.md / SET register here (LIVEP, CPX and SET ports);
 * an unregistered panel opens an explicit "not available yet" sheet.
 */
export const livePanelSlots: LivePanelSlots = { ...liveSessionPanels }

function ActiveSessionSlot({ viewModel, shell }: ShellScreenProps) {
  const activeSession = useFlow(viewModel.activeSession)
  const register = useCallback((handler: (() => void) | null) => shell.setChildBackHandler(handler), [shell])
  if (!activeSession.isActive) return null
  return <ActiveSessionView viewModel={viewModel} activeSession={activeSession} registerBackHandler={register} panels={livePanelSlots} />
}

export const liveScreens: ShellScreenRegistry = {
  ActiveSessionView: (props) => <ActiveSessionSlot {...props} />,
  PostSessionMomentHost: ({ viewModel }) => <PostSessionMomentHost viewModel={viewModel} />,
}

export { ActiveSessionView, type LivePanelSlots } from './ActiveSessionView'
export { PostSessionMomentHost, MilestoneDialog, TomorrowToastBar } from './PostSessionMomentDialogs'
export { VoiceWaveform } from './VoiceWaveform'
