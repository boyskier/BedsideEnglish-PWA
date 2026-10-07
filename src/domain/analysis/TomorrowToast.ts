// Port of analysis/TomorrowToast.kt (Android HEAD fbb2da4e; unchanged since a39adacf).
// Decision/content logic for the session-end "see you tomorrow" toast (D1 retention hook).
import { ktIsBlank, ktTrim } from '@/lib/kt'

export interface ToastContent {
  readonly headline: string
  readonly subline: string | null
  readonly footer: string
}

export const TomorrowToast = {
  AUTO_CLOSE_MS: 12_000,

  /** Whether the toast should fire: not today already, and no milestone celebration active. */
  shouldShow(milestoneShown: boolean, todayIso: string, lastShownDateIso: string): boolean {
    if (milestoneShown) return false
    return lastShownDateIso !== todayIso
  },

  /** Build the toast's text content. */
  buildToastContent(
    streak: number,
    missionTitle: string | null,
    isDemoBackend: boolean,
    demoTourComplete = false,
    nextDemoCaseLabel: string | null = null,
  ): ToastContent {
    const headline = streak <= 1
      ? '🔥 Day 1 done — come back tomorrow to make it a streak!'
      : `🔥 ${streak}-day streak secured — tomorrow makes it ${streak + 1}!`

    let subline: string | null
    if (isDemoBackend) {
      if (demoTourComplete) {
        subline = 'Ready for live AI voice? Add your free key any time — about a minute.'
      } else if (!ktIsBlank(nextDemoCaseLabel)) {
        subline = `${nextDemoCaseLabel} is waiting — 2 minutes`
      } else {
        subline = null
      }
    } else {
      const t = missionTitle == null ? null : ktTrim(missionTitle)
      subline = t != null && t.length > 0 ? `Tomorrow's 5-minute mission: ${t}` : null
    }

    return {
      headline,
      subline,
      footer: "It'll be one click on the Dashboard. See you tomorrow!",
    }
  },
}
