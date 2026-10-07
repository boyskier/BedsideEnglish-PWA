// ONB screens plugged into the shell router (SHELL_NAVIGATION.md §2.0, MainActivity.kt:310-357,
// 509-546, 580-636, 686-688, 996-1020). KmleOnboarding belongs to the Korean CPX port.
import type { ShellScreenProps, ShellScreenRegistry } from '@/app/shell/MainAppScaffold'
import { useFlow } from '@/state/useFlow'
import { PracticeExperienceScreen, PracticeExperiencePromptDialog } from './PracticeExperienceScreen'
import { OnboardingScreen } from './OnboardingScreen'
import { FirstRunTutorialOverlay } from './FirstRunTutorial'
import { DemoNextDialog } from './DemoDialogs'
import { AudioPreflightDialog } from './CoachDialogs'

function DemoNextSlot({ viewModel, shell }: ShellScreenProps) {
  const status = useFlow(viewModel.demoTourStatus)
  if (status == null) return null
  return (
    <DemoNextDialog
      tourComplete={status.tourComplete}
      doneCount={status.doneCount}
      totalCount={status.totalCount}
      everyday={status.everyday}
      onUnlockNow={() => shell.demoUnlockNow()}
      onNextDemoPatient={shell.demoNextPatientAction()}
      onDecideLater={() => shell.demoDecideLater()}
    />
  )
}

export const onboardingScreens: ShellScreenRegistry = {
  // Rule 1: fresh install, no experience chosen yet.
  PracticeExperience: ({ viewModel }) => <PracticeExperienceScreen onSelect={(e) => viewModel.updatePracticeExperience(e)} />,
  // Rule 3: first-run wizard (resumes at the persisted step).
  Onboarding: ({ viewModel, shell }) => <OnboardingScreen viewModel={viewModel} shell={shell} onComplete={() => {}} />,
  // Rule 4: onboarded but the selected voice backend has no credentials — the repair route.
  ConnectRepair: ({ viewModel, shell }) => (
    <OnboardingScreen viewModel={viewModel} shell={shell} startAtConnect onComplete={() => {}} onDismiss={() => shell.dismissConnectRepair()} />
  ),
  // Rule 5: the connect step reused after a demo / from the dashboard.
  ApiSetup: ({ viewModel, shell }) => (
    <OnboardingScreen viewModel={viewModel} shell={shell} startAtConnect onComplete={() => viewModel.closeApiSetup()} onDismiss={() => viewModel.closeApiSetup()} />
  ),
  AudioPreflightDialog: ({ shell }) => (
    <AudioPreflightDialog onProceed={() => shell.audioPreflightProceed()} onCancel={() => shell.audioPreflightCancel()} />
  ),
  FirstRunTutorialOverlay: ({ shell, anchors, coachFabPresent }) => (
    <FirstRunTutorialOverlay anchors={anchors} coachFabPresent={coachFabPresent} onFinish={() => shell.finishHomeTour()} />
  ),
  PracticeExperiencePromptDialog: ({ viewModel, shell }) => (
    <PracticeExperiencePromptDialog onSelect={(e) => viewModel.updatePracticeExperience(e)} onNotNow={() => shell.experiencePromptNotNow()} />
  ),
  DemoNextDialog: (props) => <DemoNextSlot {...props} />,
}

export { PracticeExperienceScreen, PracticeExperiencePromptDialog } from './PracticeExperienceScreen'
export { OnboardingScreen, GEMINI_API_KEY_URL, onboardingInitialDisplayLanguage } from './OnboardingScreen'
export { FirstRunTutorialOverlay, tutorialSteps, tourGeometry } from './FirstRunTutorial'
export { DemoIntroDialog, DemoNextDialog, localizedDemoCase } from './DemoDialogs'
export { InfoBanner, HowItWorksDialog, HowItWorksInfoButton, AudioPreflightDialog } from './CoachDialogs'
export { EnglishFirstIntroDialog, shouldShowEnglishFirstIntro } from './EnglishFirstIntroDialog'
export { OnboardingPlatformProvider, browserOnboardingPlatform, type OnboardingPlatform, type MicMeter } from './OnboardingPlatform'
