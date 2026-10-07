// Browser capabilities of the feedback screen (FEEDBACK.md §8 "Web/iOS adaptation"), injectable
// so tests can drive clip playback, clipboard, CSV sharing and the reminder opt-in without a DOM
// media stack. Nothing here decides feedback behaviour; it only carries it out.
import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react'
import type { ExportedCsv } from '@/state/feedback/FeedbackController'
import { PracticeReminder, browserNotificationPlatform } from '@/pwa/Notifications'
import { useEnglishTts, type EnglishTts } from '@/app/screens/live/tts'
import { learnerClipUrls } from '@/pwa/learnerClipUrls'

/** One shared HTMLAudioElement per list (§8: `play()` inside the tap handler for iOS). */
export interface ClipPlayer {
  src: string
  currentTime: number
  play(): Promise<void>
  pause(): void
  onended: (() => void) | null
  onerror: (() => void) | null
}

export interface AiReportArgs { aiResponse: string; surface: string; provider: string; model: string }

export interface FeedbackPlatform {
  /** rememberEnglishTts → speechSynthesis; `ready` = an English voice is loaded. */
  useTts(): EnglishTts
  createPlayer(): ClipPlayer
  /** A playable URL for a saved learner clip path, or null when the clip no longer exists. */
  resolveClip(path: string): string | null
  /** Told when a clip lookup settles, so rows waiting on a clip re-render (absent: lookups are immediate). */
  subscribeClips?(listener: () => void): () => void
  clipsSnapshot?(): number
  copyText(text: string): Promise<void>
  /** navigator.share({files}) when canShare, else a download. */
  shareCsv(file: ExportedCsv): Promise<void>
  /** Notification permission (iOS 16.4+ home-screen PWAs only). Resolves true when granted. */
  requestReminderPermission(): Promise<boolean>
  /** Registers the single pending reminder; returns false when nothing could be registered. */
  scheduleReminder(delayMs: number, title: string, body: string, settings: { getSetting(k: string, d: string): string; setSetting(k: string, v: string): void }): boolean
  /** BuildConfig.AI_REPORT_ENDPOINT → build-time env; blank hides "Report this AI feedback". */
  aiReportEndpoint: string
  /** AiResponseReportDialog (SETTINGS_GUIDE_REPORTS.md, owned by the SET port). */
  renderAiReportDialog?: (args: AiReportArgs, onDismiss: () => void) => ReactNode
  /** Long-press duration for hold-to-copy (§8: 500 ms). */
  longPressMs: number
}

function browserPlayer(): ClipPlayer {
  if (typeof Audio === 'undefined') {
    return { src: '', currentTime: 0, play: () => Promise.reject(new Error('no audio')), pause() {}, onended: null, onerror: null }
  }
  const el = new Audio()
  const player: ClipPlayer = {
    get src() { return el.src },
    set src(v: string) { el.src = v },
    get currentTime() { return el.currentTime },
    set currentTime(v: number) { el.currentTime = v },
    play: () => el.play(),
    pause: () => el.pause(),
    onended: null,
    onerror: null,
  }
  el.onended = () => player.onended?.()
  el.onerror = () => player.onerror?.()
  return player
}

export const browserFeedbackPlatform: FeedbackPlatform = {
  useTts: () => useEnglishTts(),
  createPlayer: browserPlayer,
  // Saved learner turns are blobs in IndexedDB; the first lookup reads the clip, later ones are instant.
  resolveClip: (path) => learnerClipUrls()?.resolve(path) ?? null,
  subscribeClips: (listener) => learnerClipUrls()?.subscribe(listener) ?? (() => {}),
  clipsSnapshot: () => learnerClipUrls()?.snapshot() ?? 0,
  copyText: (text) => navigator.clipboard?.writeText(text) ?? Promise.reject(new Error('clipboard unavailable')),
  async shareCsv(file) {
    const blob = new File([file.text], file.name, { type: file.mimeType })
    const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean }
    if (nav.share && nav.canShare?.({ files: [blob] })) {
      await nav.share({ files: [blob], title: 'Export cards as CSV' })
      return
    }
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = file.name
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  },
  async requestReminderPermission() {
    if (typeof Notification === 'undefined') return false
    if (Notification.permission === 'granted') return true
    try { return (await Notification.requestPermission()) === 'granted' } catch { return false }
  },
  scheduleReminder(delayMs, title, body, settings) {
    if (typeof Notification === 'undefined') return false
    new PracticeReminder(settings, browserNotificationPlatform(), {
      now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    }).schedule(delayMs, title, body)
    return true
  },
  aiReportEndpoint: (import.meta.env?.VITE_AI_REPORT_ENDPOINT as string | undefined) ?? '',
  longPressMs: 500,
}

const Ctx = createContext<FeedbackPlatform>(browserFeedbackPlatform)
export const FeedbackPlatformProvider = Ctx.Provider
export function useFeedbackPlatform(): FeedbackPlatform { return useContext(Ctx) }

const NO_SUBSCRIPTION = () => () => {}
const ZERO = () => 0
/** Re-render the calling component when a clip it asked for becomes playable. */
export function useClipLookups(platform: FeedbackPlatform): void {
  useSyncExternalStore(platform.subscribeClips ?? NO_SUBSCRIPTION, platform.clipsSnapshot ?? ZERO, ZERO)
}
