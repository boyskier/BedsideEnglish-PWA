// Platform capabilities the onboarding surfaces use (ONBOARDING.md §8), injectable so tests run
// against fakes: the external AI Studio link (LocalUriHandler), the clipboard
// (LocalClipboardManager), the on-demand locale loader (I18n.ensureLanguage) and the audio
// preflight microphone meter (AudioIO + RECORD_AUDIO permission in CoachDialogs.kt).
import { createContext, useContext, type ReactNode } from 'react'
import { fetchLocaleText } from '@/i18n'
import { isIosDevice } from '@/pwa/homeScreenTipEligibility'
import type { LocaleTextLoader } from '@/domain/ui/I18n'

/**
 * A short microphone capture that reports RMS levels on Android's 16-bit PCM scale (0..~3000 for
 * speech; `Coach.MIC_OK_PEAK` = 200 keeps its meaning). Started only from the Test tap.
 */
export interface MicMeter {
  /** Cached permission (iOS Safari cannot pre-check: false until a grant is observed). */
  hasPermission(): boolean
  /** Ask for the microphone (must start inside the user gesture). */
  requestPermission(): Promise<boolean>
  /**
   * Open the microphone and stream levels. Rejects when the microphone cannot be opened (the
   * dialog shows `preflight.mic_error` with the message); `onError` reports a later failure.
   */
  start(onLevel: (rms: number) => void, onError: (message: string) => void): Promise<void>
  /** Stop the capture and release every track. Safe to call twice. */
  stop(): void
}

export interface OnboardingPlatform {
  /** `uriHandler.openUri(url)`: the system browser, never an in-app frame. */
  openExternal(url: string): void
  /** `clipboard.getText()?.text.orEmpty()` — must be called inside the tap handler (iOS). */
  readClipboardText(): Promise<string>
  /** iPhone or iPad, whichever browser. */
  isIos(): boolean
  /** Loads `i18n/locales/<code>.json` for the wizard's temporary display language. */
  localeLoader: LocaleTextLoader
  micMeter(): MicMeter
}

/** Kotlin `pcm16Rms` scale: a float sample in [-1, 1] × 32768 gives the 16-bit amplitude. */
export function rmsOnPcm16Scale(samples: ArrayLike<number>): number {
  if (samples.length < 1) return 0
  let sum = 0
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-32768, Math.min(32767, Math.trunc(samples[i] * 32768)))
    sum += s * s
  }
  return Math.sqrt(sum / samples.length)
}

let micGranted = false

/** getUserMedia + AnalyserNode meter, polled every 100 ms like the Android meter loop. */
export function browserMicMeter(win: Window = window): MicMeter {
  let stream: MediaStream | null = null
  let context: AudioContext | null = null
  let timer: ReturnType<typeof setInterval> | null = null
  try {
    void win.navigator.permissions?.query({ name: 'microphone' as PermissionName }).then((s) => { micGranted = micGranted || s.state === 'granted' }, () => {})
  } catch { /* unsupported */ }
  const stop = () => {
    if (timer) clearInterval(timer)
    timer = null
    stream?.getTracks().forEach((t) => t.stop())
    stream = null
    void context?.close().catch(() => {})
    context = null
  }
  return {
    hasPermission: () => micGranted,
    requestPermission() {
      const md = win.navigator.mediaDevices
      if (!md?.getUserMedia) return Promise.resolve(false)
      return md.getUserMedia({ audio: true }).then((s) => {
        s.getTracks().forEach((t) => t.stop())
        micGranted = true
        return true
      }, () => false)
    },
    async start(onLevel, onError) {
      const md = win.navigator.mediaDevices
      if (!md?.getUserMedia) throw new Error('Microphone capture is not supported in this browser')
      stream = await md.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } })
      micGranted = true
      const audioWin = win as Window & { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }
      const Ctx = audioWin.AudioContext ?? audioWin.webkitAudioContext
      if (!Ctx) { stop(); throw new Error('Web Audio is not available') }
      const ctx = new Ctx()
      context = ctx
      const source = ctx.createMediaStreamSource(stream)
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 2048
      source.connect(analyser)
      const buf = new Float32Array(analyser.fftSize)
      stream.getAudioTracks()[0]?.addEventListener('ended', () => { stop(); onError('Microphone disconnected') })
      timer = setInterval(() => {
        analyser.getFloatTimeDomainData(buf)
        onLevel(rmsOnPcm16Scale(buf))
      }, 100)
    },
    stop,
  }
}

export const browserOnboardingPlatform: OnboardingPlatform = {
  openExternal(url) { window.open(url, '_blank', 'noopener') },
  readClipboardText() {
    return navigator.clipboard?.readText ? navigator.clipboard.readText() : Promise.reject(new Error('clipboard unavailable'))
  },
  isIos: () => isIosDevice(navigator),
  localeLoader: fetchLocaleText,
  micMeter: () => browserMicMeter(),
}

const PlatformContext = createContext<OnboardingPlatform>(browserOnboardingPlatform)

export function OnboardingPlatformProvider({ platform, children }: { platform: OnboardingPlatform; children: ReactNode }) {
  return <PlatformContext.Provider value={platform}>{children}</PlatformContext.Provider>
}

export function useOnboardingPlatform(): OnboardingPlatform {
  return useContext(PlatformContext)
}
