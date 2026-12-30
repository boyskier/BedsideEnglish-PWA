// Browser capabilities of a live session (LIVE_SESSION.md §8, PLATFORM_MAPPING.md, VOICE_DESIGN.md
// §1-§3): microphone capture (getUserMedia → AudioWorklet → 16 kHz PCM16), patient playback
// (24 kHz PCM16 → Web Audio), the screen wake lock (VoiceSessionService), the page-hide pause
// (iOS suspends hidden pages' audio) and the feedback-ready notification (FeedbackCompletionWorker).
//
// Evidence status: these run only in a browser. Desktop/iPhone checks are NOT_RUN (see
// docs/IMPLEMENTATION_STATUS.md); unit tests cover the pure conversions below.
import type { AudioIO, AudioResult } from '@/domain/voice/AudioIO'
import { AUDIO_CAPTURE_SAMPLE_RATE, AUDIO_PLAYBACK_SAMPLE_RATE } from '@/domain/voice/AudioIO'
import type { RealtimeSocket, RealtimeSocketFactory, RealtimeSocketListener, RealtimeSocketRequest } from '@/domain/voice/RealtimeSocket'
import { GeminiLiveClient } from '@/domain/voice/GeminiLiveClient'
import { KmleCpx } from '@/domain/analysis/KmleCpx'
import type { VoiceClient } from '@/domain/voice/VoiceClient'
import type { LivePlatform } from '@/state/live/LiveSessionRuntime'
import type { MainViewModel } from '@/state/MainViewModel'

/** Float32 [-1,1] mono at `fromRate` → PCM16 LE mono at `toRate` (linear interpolation). */
export function float32ToPcm16(input: Float32Array, fromRate: number, toRate: number = AUDIO_CAPTURE_SAMPLE_RATE): Uint8Array {
  const ratio = fromRate / toRate
  const outLength = Math.floor(input.length / ratio)
  const out = new Uint8Array(outLength * 2)
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio
    const i0 = Math.floor(pos)
    const i1 = Math.min(i0 + 1, input.length - 1)
    const frac = pos - i0
    const v = Math.max(-1, Math.min(1, input[i0] * (1 - frac) + input[i1] * frac))
    const s = v < 0 ? Math.round(v * 0x8000) : Math.round(v * 0x7fff)
    out[i * 2] = s & 0xff
    out[i * 2 + 1] = (s >> 8) & 0xff
  }
  return out
}

/** PCM16 LE mono → Float32 samples. */
export function pcm16ToFloat32(pcm: Uint8Array): Float32Array<ArrayBuffer> {
  const n = Math.floor(pcm.length / 2)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    let s = pcm[i * 2] | (pcm[i * 2 + 1] << 8)
    if (s >= 0x8000) s -= 0x10000
    out[i] = s / 0x8000
  }
  return out
}

const WORKLET = `class Tap extends AudioWorkletProcessor { process(inputs) { const ch = inputs[0] && inputs[0][0]; if (ch) this.port.postMessage(ch.slice(0)); return true } } registerProcessor('bse-mic-tap', Tap)`

/** Small lead-in when starting a fresh playback burst so Web Audio does not clip the current render quantum. */
const PLAYBACK_LEAD_IN_SECONDS = 0.02

export interface BrowserAudioIOOptions {
  /**
   * Mirrors Android `AudioIO.startRecording(enhanceForSpeech)`:
   * - `false` (default, live session): disables browser/OS AEC, NS, and AGC so the OS does not switch
   *   speaker output into muffled telephony/voice-call DSP mode (`VoiceSessionSafety` already gates
   *   the mic while the AI speaks).
   * - `true` (`AttemptRecorder` single-phrase capture): enables speech enhancement when no AI audio is playing.
   */
  enhanceForSpeech?: boolean
}

function createAudioContext(sampleRate?: number): AudioContext {
  if (sampleRate != null) {
    try {
      return new AudioContext({ sampleRate, latencyHint: 'interactive' })
    } catch {
      // Fallback for browsers that reject a non-hardware AudioContext sampleRate.
    }
  }
  return new AudioContext()
}

export function buildMicConstraints(enhanceForSpeech: boolean): MediaStreamConstraints {
  return {
    audio: {
      echoCancellation: enhanceForSpeech,
      noiseSuppression: enhanceForSpeech,
      autoGainControl: enhanceForSpeech,
      channelCount: 1,
    },
  }
}

async function openMicStream(enhanceForSpeech: boolean): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia(buildMicConstraints(enhanceForSpeech))
  } catch {
    return await navigator.mediaDevices.getUserMedia({ audio: true })
  }
}

/** getUserMedia + AudioWorklet capture and a gapless playback queue. */
export class BrowserAudioIO implements AudioIO {
  private readonly enhanceForSpeech: boolean
  private ctx: AudioContext | null = null
  private stream: MediaStream | null = null
  private node: AudioWorkletNode | null = null
  private playCtx: AudioContext | null = null
  private playHead = 0
  private sources = new Set<AudioBufferSourceNode>()

  constructor(options: BrowserAudioIOOptions = {}) {
    this.enhanceForSpeech = options.enhanceForSpeech ?? false
  }

  async startRecording(onChunk: (chunk: Uint8Array) => void, onError: (message: string) => void): Promise<AudioResult> {
    try {
      const stream = await openMicStream(this.enhanceForSpeech)
      const ctx = createAudioContext()
      await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' })))
      const source = ctx.createMediaStreamSource(stream)
      const node = new AudioWorkletNode(ctx, 'bse-mic-tap')
      node.port.onmessage = (e: MessageEvent<Float32Array>) => onChunk(float32ToPcm16(e.data, ctx.sampleRate))
      source.connect(node)
      stream.getAudioTracks()[0]?.addEventListener('ended', () => onError('Microphone input ended'))
      this.ctx = ctx
      this.stream = stream
      this.node = node
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e : new Error(String(e)) }
    }
  }

  stopRecording(): void {
    this.node?.port.close()
    this.node?.disconnect()
    this.stream?.getTracks().forEach((t) => t.stop())
    void this.ctx?.close().catch(() => {})
    this.node = null
    this.stream = null
    this.ctx = null
  }

  playAudio(pcm: Uint8Array): AudioResult {
    if (pcm.length < 2) return { ok: true }
    try {
      const ctx = this.playCtx ?? (this.playCtx = createAudioContext(AUDIO_PLAYBACK_SAMPLE_RATE))
      if (ctx.state === 'suspended') void ctx.resume()
      const samples = pcm16ToFloat32(pcm)
      const buffer = ctx.createBuffer(1, samples.length, AUDIO_PLAYBACK_SAMPLE_RATE)
      buffer.copyToChannel(samples, 0)
      const src = ctx.createBufferSource()
      src.buffer = buffer
      src.connect(ctx.destination)
      const now = ctx.currentTime
      const at = this.playHead > now ? this.playHead : now + PLAYBACK_LEAD_IN_SECONDS
      src.start(at)
      this.playHead = at + buffer.duration
      this.sources.add(src)
      src.onended = () => this.sources.delete(src)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e : new Error(String(e)) }
    }
  }

  clearPlaybackQueue(): void {
    for (const s of this.sources) { try { s.stop() } catch { /* already ended */ } }
    this.sources.clear()
    this.playHead = 0
  }

  stopPlayback(): void {
    this.clearPlaybackQueue()
    void this.playCtx?.close().catch(() => {})
    this.playCtx = null
  }
}

/**
 * `WebSocket`-backed transport for GeminiLiveClient. Browsers cannot set request headers on a
 * WebSocket, so a request that needs headers (OpenAI Realtime) is refused.
 */
export const browserRealtimeSocketFactory: RealtimeSocketFactory = {
  newWebSocket(request: RealtimeSocketRequest, listener: RealtimeSocketListener): RealtimeSocket {
    if (request.headers.length > 0) throw new Error('This realtime provider needs request headers a browser WebSocket cannot send.')
    const ws = new WebSocket(request.url)
    let closed = false
    const socket: RealtimeSocket = {
      send: (text) => {
        if (closed || ws.readyState !== WebSocket.OPEN) return false
        ws.send(text)
        return true
      },
      close: (code, reason) => {
        if (closed) return false
        closed = true
        ws.close(code, reason ?? undefined)
        return true
      },
      cancel: () => { closed = true; ws.close() },
    }
    ws.binaryType = 'arraybuffer'
    ws.onopen = () => listener.onOpen(socket)
    ws.onmessage = (e) => listener.onMessage(socket, typeof e.data === 'string' ? e.data : new TextDecoder().decode(e.data as ArrayBuffer))
    ws.onclose = (e) => { listener.onClosing(socket, e.code, e.reason); listener.onClosed(socket, e.code, e.reason) }
    ws.onerror = () => { if (!closed) listener.onFailure(socket, new Error('WebSocket error'), null) }
    return socket
  },
}

/** The live platform the app installs on MainViewModel.configureLiveSession. */
export function browserLivePlatform(): LivePlatform {
  let lock: { release(): Promise<void> } | null = null
  let wantLock = false
  const acquire = () => {
    const nav = navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } }
    void nav.wakeLock?.request('screen').then((l) => {
      if (!wantLock) { void l.release(); return }
      lock = l
    }, () => {})
  }
  document.addEventListener('visibilitychange', () => {
    // A wake lock is dropped by the browser when hidden; take it back on return.
    if (document.visibilityState === 'visible' && wantLock && lock == null) acquire()
  })
  return {
    audioIO: () => new BrowserAudioIO(),
    createProviderClient: (provider: string, apiKey: string, mode: string): VoiceClient => {
      // The Korean CPX patient is pinned to Korean speech and transcription (VoiceManager.kt newClient).
      if (provider === 'gemini') return new GeminiLiveClient(apiKey, browserRealtimeSocketFactory, { languageCode: mode === KmleCpx.SESSION_MODE ? 'ko-KR' : '' })
      throw new Error(`The ${provider} live voice transport is not available in this build.`)
    },
    holdWakeLock(hold: boolean) {
      wantLock = hold
      if (hold) { if (lock == null) acquire() } else { void lock?.release().catch(() => {}); lock = null }
    },
    enqueueFeedbackCompletion() { /* the feedback-ready notification is raised from feedbackReadyEvent (installLivePageLifecycle) */ },
  }
}

/**
 * Page lifecycle for the live session: a hidden page persists and pauses (UX-PLAT-003/004), and
 * a detached analysis that completes while the page is hidden posts a Web Notification if the
 * learner granted it (the in-app snackbar covers everything else).
 */
export function installLivePageLifecycle(vm: MainViewModel, doc: Document = document): () => void {
  const onHidden = () => { if (doc.visibilityState === 'hidden') void vm.live.onPageHidden() }
  const onPageHide = () => { void vm.live.onPageHidden() }
  doc.addEventListener('visibilitychange', onHidden)
  window.addEventListener('pagehide', onPageHide)
  const off = vm.feedbackReadyEvent.subscribe((event) => {
    if (event == null || doc.visibilityState !== 'hidden') return
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        new Notification(`${event.caseName} feedback is ready. Review it and study your corrections.`)
      }
    } catch { /* display-only */ }
  })
  return () => { doc.removeEventListener('visibilitychange', onHidden); window.removeEventListener('pagehide', onPageHide); off() }
}

/** StationChime's ToneGenerator: a short Web Audio beep (TONE_PROP_BEEP ≈ 1 kHz). */
export const webAudioStationChime = {
  createTone(_stream: 'STREAM_NOTIFICATION', volume: number) {
    const ctx = new AudioContext()
    return {
      startTone(_tone: 'TONE_PROP_BEEP', durationMs: number) {
        const osc = ctx.createOscillator()
        const gain = ctx.createGain()
        gain.gain.value = Math.max(0, Math.min(1, volume / 100)) * 0.3
        osc.frequency.value = 1000
        osc.connect(gain).connect(ctx.destination)
        osc.start()
        osc.stop(ctx.currentTime + durationMs / 1000)
      },
      release() { void ctx.close().catch(() => {}) },
    }
  },
  delay: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
}
