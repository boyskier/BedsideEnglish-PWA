// PracticeReminder.kt and FeedbackCompletionWorker.kt (FeedbackNotification) for the web
// (SHELL_NAVIGATION.md §5.6, §8 "Reminders → web", "Feedback-completion worker → web").
//
// iOS PWAs cannot schedule local notifications, so the reminder persists its due time
// (`practice_reminder_due_at`) and hands it to an optional Web Push registrar; while the page is
// alive an in-page timer is the best-effort fallback. Only one reminder is ever pending.
// Feedback-ready/interrupted notices share one tag (ODDITY SHELL-8) and are shown only when the
// page is hidden and permission is granted — the in-app snackbar covers everything else.

export interface NotificationPlatform {
  /** 'granted' | 'denied' | 'default' | 'unsupported' */
  permission(): string
  isHidden(): boolean
  show(title: string, options: { body: string; tag: string; data?: Record<string, unknown> }): Promise<void>
}

export interface ReminderSettings {
  getSetting(key: string, defaultValue: string): string
  setSetting(key: string, value: string): void
}

/** Gateway Web Push registration; absent when push is not configured. */
export interface ReminderPushRegistrar {
  register(dueAtMs: number, title: string, body: string): Promise<void>
  cancel(): Promise<void>
}

export interface TimerHost {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export const REMINDER_DUE_AT_KEY = 'practice_reminder_due_at'
const REMINDER_TITLE_KEY = 'practice_reminder_title'
const REMINDER_BODY_KEY = 'practice_reminder_body'
const MIN_DELAY_MS = 60_000

export class PracticeReminder {
  private timer: unknown = null

  constructor(
    private readonly settings: ReminderSettings,
    private readonly notifications: NotificationPlatform,
    private readonly timers: TimerHost,
    private readonly push: ReminderPushRegistrar | null = null,
  ) {}

  /** Schedule (or replace) the single pending reminder `delayMillis` from now (min 60 s). */
  schedule(delayMillis: number, title: string, body: string): number {
    const dueAt = this.timers.now() + Math.max(delayMillis, MIN_DELAY_MS)
    this.settings.setSetting(REMINDER_DUE_AT_KEY, String(dueAt))
    this.settings.setSetting(REMINDER_TITLE_KEY, title)
    this.settings.setSetting(REMINDER_BODY_KEY, body)
    this.arm()
    void this.push?.register(dueAt, title, body).catch(() => { /* best effort */ })
    return dueAt
  }

  cancel(): void {
    if (this.timer != null) this.timers.clearTimeout(this.timer)
    this.timer = null
    this.settings.setSetting(REMINDER_DUE_AT_KEY, '')
    void this.push?.cancel().catch(() => {})
  }

  /** Re-arm the in-page timer after a reload (the persisted due time is the source of truth). */
  arm(): void {
    if (this.timer != null) this.timers.clearTimeout(this.timer)
    this.timer = null
    const dueAt = Number(this.settings.getSetting(REMINDER_DUE_AT_KEY, ''))
    if (!Number.isFinite(dueAt) || dueAt <= 0) return
    this.timer = this.timers.setTimeout(() => {
      this.timer = null
      this.settings.setSetting(REMINDER_DUE_AT_KEY, '')
      void this.post(this.settings.getSetting(REMINDER_TITLE_KEY, ''), this.settings.getSetting(REMINDER_BODY_KEY, ''))
    }, Math.max(0, dueAt - this.timers.now()))
  }

  /** PracticeReminder.post: blank caller copy falls back to the built-in wording. */
  async post(title: string, body: string): Promise<boolean> {
    const safeTitle = title.trim() === '' ? "Ready for today's practice?" : title
    const safeBody = body.trim() === '' ? 'Tap to start a session.' : body
    if (this.notifications.permission() !== 'granted') return false
    try {
      await this.notifications.show(safeTitle, { body: safeBody, tag: 'practice-reminder' })
      return true
    } catch {
      return false
    }
  }
}

/** FeedbackNotification copy (FeedbackCompletionWorker.kt:73-91). */
export const FeedbackNotification = {
  TAG: 'feedback-ready',
  ready(caseName: string): { title: string; body: string } {
    const safeName = caseName.trim() === '' ? 'Your session' : caseName
    return { title: 'Your session feedback is ready', body: `${safeName} feedback is ready. Review it in History and study your corrections.` }
  },
  interrupted(caseName: string): { title: string; body: string } {
    const safeName = caseName.trim() === '' ? 'Your session' : caseName
    return { title: 'Feedback needs another try', body: `${safeName} was saved, but analysis was interrupted. Open History to retry it.` }
  },
  /** Shown only when hidden + granted; otherwise the in-app snackbar is the whole notice. */
  async post(platform: NotificationPlatform, copy: { title: string; body: string }): Promise<boolean> {
    if (platform.permission() !== 'granted' || !platform.isHidden()) return false
    try {
      await platform.show(copy.title, { body: copy.body, tag: FeedbackNotification.TAG, data: { openHistory: true } })
      return true
    } catch {
      return false
    }
  },
}

export type FeedbackWatchOutcome = 'ready' | 'interrupted' | 'missing'

/**
 * FeedbackCompletionWorker.doWork: polls the session row every 2 s up to 150 times (5 min).
 * Missing row → no notification; non-blank summary → ready; timeout → interrupted.
 */
export async function watchFeedbackCompletion(
  sessionId: number,
  caseName: string,
  getSummary: (sessionId: number) => Promise<string | null | undefined | false>,
  platform: NotificationPlatform,
  sleep: (ms: number) => Promise<void>,
  maxPolls = 150,
  pollIntervalMs = 2_000,
): Promise<FeedbackWatchOutcome> {
  if (sessionId <= 0) return 'missing'
  for (let i = 0; i < maxPolls; i++) {
    const summary = await getSummary(sessionId)
    if (summary === false) return 'missing'
    if (summary != null && summary.trim() !== '') {
      await FeedbackNotification.post(platform, FeedbackNotification.ready(caseName))
      return 'ready'
    }
    await sleep(pollIntervalMs)
  }
  await FeedbackNotification.post(platform, FeedbackNotification.interrupted(caseName))
  return 'interrupted'
}

export function browserNotificationPlatform(): NotificationPlatform {
  return {
    permission: () => (typeof Notification === 'undefined' ? 'unsupported' : Notification.permission),
    isHidden: () => document.visibilityState === 'hidden',
    async show(title, options) {
      const reg = await navigator.serviceWorker?.getRegistration()
      if (reg) await reg.showNotification(title, options)
      else new Notification(title, options)
    },
  }
}
