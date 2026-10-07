// Every ported screen area contributes a partial ShellScreenRegistry here (one import + one spread
// per area). Areas follow docs/ux: onboarding (ONB), home (HOME), practice (PRAC), live (LIVE/LIVEP),
// feedback (FB), review (SRS), labs (LAB), history (HIST), settings (SET), Korean CPX (CPX).
// Slots not provided by any area render NotPortedScreen.
import type { ShellScreenRegistry } from '@/app/shell/MainAppScaffold'
import { onboardingScreens } from './onboarding'
import { homeScreens } from '@/app/screens/home'
import { liveScreens } from './live'
import { practiceScreens } from '@/app/screens/practice'
import { feedbackScreens } from './feedback'
import { reviewScreens } from '@/app/screens/review'
import { historyScreens } from './history'
import { labScreens } from './lab'
import { settingsScreens } from './settings'
import { cpxScreens } from './cpx'

export const portedScreens: ShellScreenRegistry = {
  ...onboardingScreens,
  ...homeScreens,
  ...liveScreens,
  ...practiceScreens,
  ...feedbackScreens,
  ...reviewScreens,
  ...historyScreens,
  ...labScreens,
  ...settingsScreens,
  ...cpxScreens,
}
