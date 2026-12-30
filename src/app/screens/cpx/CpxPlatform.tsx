// Browser capabilities of the Korean CPX screens (KOREAN_CPX.md §8 "Web/iOS adaptation"),
// injectable so tests can observe external links, the microphone prompt, recordings, the wake lock
// and the wall clock. Nothing here decides CPX behaviour; it only carries it out.
import { isIosDevice } from '@/pwa/homeScreenTipEligibility'
import { createContext, useContext } from 'react'
import type { PeerRecording } from '@/state/cpx/KmleCpxController'
import { browserLivePlatform } from '@/pwa/liveSessionPlatform'
import { PEER_AUDIO_CONSTRAINTS, PeerRecorder } from './PeerRecorder'

/** What S52 needs from a recorder (voice/PeerRecorder.kt start / stop / stopQuietly). */
export interface PeerRecorderLike {
  start(): Promise<void>
  stop(): Promise<PeerRecording | null>
  stopQuietly(): void
}

export interface MicrophoneRequest { granted: boolean; message?: string }

export interface CpxPlatform {
  /** `uriHandler.openUri` → a new browsing context (`_blank`, `noopener`); failures are swallowed. */
  openExternal(url: string): void
  /** `clipboard.getText()`; call it inside the tap (iOS). Rejects when denied or unsupported. */
  readClipboardText(): Promise<string>
  copyText(text: string): Promise<void>
  /** iPhone or iPad, whichever browser. */
  isIos(): boolean
  /** `checkSelfPermission(RECORD_AUDIO)`: whether the microphone is already granted. */
  hasMicrophonePermission(): Promise<boolean>
  /** The runtime permission request → the `getUserMedia` prompt (inside the tap). */
  requestMicrophone(): Promise<MicrophoneRequest>
  createPeerRecorder(): PeerRecorderLike
  /** `view.keepScreenOn` → the Screen Wake Lock API (best effort). */
  keepScreenOn(on: boolean): void
  /** `System.currentTimeMillis()`. */
  now(): number
}

const wakeLock = (() => {
  let platform: ReturnType<typeof browserLivePlatform> | null = null
  return (on: boolean) => {
    try {
      platform ??= browserLivePlatform()
      platform.holdWakeLock?.(on)
    } catch { /* unsupported: the screen may dim (KOREAN_CPX.md §8 Background) */ }
  }
})()

export const browserCpxPlatform: CpxPlatform = {
  openExternal(url) {
    try { window.open(url, '_blank', 'noopener') } catch { /* runCatching */ }
  },
  async readClipboardText() {
    if (navigator.clipboard?.readText == null) throw new Error('clipboard unavailable')
    return navigator.clipboard.readText()
  },
  async copyText(text) {
    if (navigator.clipboard?.writeText == null) throw new Error('clipboard unavailable')
    await navigator.clipboard.writeText(text)
  },
  isIos: () => isIosDevice(navigator),
  async hasMicrophonePermission() {
    try {
      const status = await navigator.permissions?.query({ name: 'microphone' as PermissionName })
      return status?.state === 'granted'
    } catch {
      // Safari has no microphone permission query: unknown counts as not granted yet.
      return false
    }
  },
  async requestMicrophone() {
    try {
      const media = navigator.mediaDevices
      if (media?.getUserMedia == null) return { granted: false, message: '이 브라우저에서는 마이크를 쓸 수 없어요.' }
      const stream = await media.getUserMedia(PEER_AUDIO_CONSTRAINTS)
      stream.getTracks().forEach((t) => t.stop())
      return { granted: true }
    } catch (e) {
      return { granted: false, message: e instanceof Error ? e.message : String(e) }
    }
  },
  createPeerRecorder: () => new PeerRecorder(),
  keepScreenOn: wakeLock,
  now: () => Date.now(),
}

const Ctx = createContext<CpxPlatform>(browserCpxPlatform)
export const CpxPlatformProvider = Ctx.Provider
export function useCpxPlatform(): CpxPlatform { return useContext(Ctx) }
