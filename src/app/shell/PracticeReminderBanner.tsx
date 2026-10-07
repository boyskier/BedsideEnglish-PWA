// PLATFORM_MAPPING.md §1 (POST_NOTIFICATIONS / PracticeReminderReceiver → web): an iOS home-screen
// app cannot schedule a local notification and this build has no Web Push server, so an enabled
// daily reminder surfaces in-app on Home on a day without practice instead of failing silently.
// The copy is the Android reminder notification's (PreferencesScreen.kt reminder switch).
import { useState } from 'react'
import { TextButton } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { useFlow } from '@/state/useFlow'
import type { MainViewModel } from '@/state/MainViewModel'

export const PRACTICE_REMINDER_TITLE = "Ready for today's practice?"
export const PRACTICE_REMINDER_BODY = 'A few minutes of speaking keeps your English sharp. Tap to start a session.'

/** Local `yyyy-MM-dd`, the date part of a stored session `createdAt`. */
function localDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** True when the reminder must be shown in-app: enabled, no push delivery, nothing practised today. */
export function inAppPracticeReminderDue(args: { enabled: boolean; pushConfigured: boolean; sessionDates: readonly string[]; now: Date }): boolean {
  if (!args.enabled || args.pushConfigured) return false
  const today = localDate(args.now)
  return !args.sessionDates.some((createdAt) => createdAt.startsWith(today))
}

/** Dismissal lasts for the day in this page; the setting itself is never changed here. */
let dismissedOn: string | null = null
export function resetPracticeReminderDismissal(): void { dismissedOn = null }

export function PracticeReminderBanner({ viewModel: vm, onStart, pushConfigured = false, now = () => new Date(), className }: {
  viewModel: MainViewModel
  onStart: () => void
  /** A Web Push registrar is delivering the reminder (none in this build). */
  pushConfigured?: boolean
  now?: () => Date
  className?: string
}) {
  const sessions = useFlow(vm.sessions)
  const kmleSessions = useFlow(vm.kmleSessions)
  const today = localDate(now())
  const [dismissed, setDismissed] = useState(dismissedOn === today)
  if (dismissed) return null
  const due = inAppPracticeReminderDue({
    enabled: vm.isPracticeReminderEnabled(), pushConfigured, now: now(),
    sessionDates: [...sessions, ...kmleSessions].map((s) => s.createdAt),
  })
  if (!due) return null
  return (
    <div className={['practice-reminder', className ?? ''].filter(Boolean).join(' ')} role="region" aria-label={PRACTICE_REMINDER_TITLE}>
      <div className="update-banner__title-row">
        <Icon name="Schedule" contentDescription={null} size={18} />
        <p className="type-title-small update-banner__title">{PRACTICE_REMINDER_TITLE}</p>
      </div>
      <p className="type-body-small">{PRACTICE_REMINDER_BODY}</p>
      <div className="update-banner__actions">
        <TextButton onClick={() => { dismissedOn = today; setDismissed(true) }}>Not now</TextButton>
        <TextButton className="update-banner__restart" onClick={onStart}>Start a session</TextButton>
      </div>
    </div>
  )
}
