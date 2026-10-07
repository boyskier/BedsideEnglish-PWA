// FB screens plugged into the shell router (SHELL_NAVIGATION.md §2.0 rule 11, MainActivity.kt
// 455-510): back / "Exit feedback" → dismissFeedback(); Tutor → shell.openDebrief();
// attending hand-off → shell.presentToAttending(); phrase drill → props.openPhraseDrill.
// PostSessionMomentHost over Feedback is registered by the LIVE port.
import type { ShellScreenProps, ShellScreenRegistry } from '@/app/shell/MainAppScaffold'
import { useFlow } from '@/state/useFlow'
import { FeedbackScreen } from './FeedbackScreen'

function FeedbackSlot({ viewModel, shell, openPhraseDrill }: ShellScreenProps) {
  const evaluation = useFlow(viewModel.lastEvaluation)
  const launch = useFlow(viewModel.lastCompletedPresentationLaunch)
  if (evaluation == null) return null
  return (
    <FeedbackScreen
      viewModel={viewModel}
      evaluation={evaluation}
      onNavigateBack={() => viewModel.dismissFeedback()}
      onNavigateToDebrief={() => shell.openDebrief()}
      onPresentToAttending={launch != null ? () => shell.presentToAttending() : null}
      onOpenPhraseDrill={(phrases) => openPhraseDrill(phrases)}
    />
  )
}

export const feedbackScreens: ShellScreenRegistry = {
  Feedback: (props) => <FeedbackSlot {...props} />,
}

export { FeedbackScreen } from './FeedbackScreen'
export { FeedbackPlatformProvider, browserFeedbackPlatform, type FeedbackPlatform } from './FeedbackPlatform'
