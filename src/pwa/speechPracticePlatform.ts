// Browser implementation of the practice speech seams (src/app/screens/shared/speechPractice.tsx):
// attempt capture reuses the live session's getUserMedia + AudioWorklet 16 kHz PCM16 path
// (BrowserAudioIO), attempt playback is a one-shot Web Audio buffer at the recorder's own rate,
// the model voice is `speechSynthesis` with an English voice, and kept takes play through one
// shared HTMLAudioElement.
//
// Evidence status: browser-only; desktop/iPhone checks are NOT_RUN (docs/IMPLEMENTATION_STATUS.md).
// iOS: speechSynthesis and Web Audio need a user gesture before the first sound — every call here
// is made from a tap handler.
import type { ClipPlayer, PcmPlayback, SpeechPracticePlatform, TtsEngine } from '@/app/screens/shared/speechPractice'
import { BrowserAudioIO, pcm16ToFloat32 } from './liveSessionPlatform'

function synth(): SpeechSynthesis | null {
  try { return typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : null } catch { return null }
}

function englishVoice(s: SpeechSynthesis): SpeechSynthesisVoice | null {
  const voices = s.getVoices()
  return voices.find((v) => v.lang === 'en-US') ?? voices.find((v) => v.lang.toLowerCase().startsWith('en')) ?? null
}

function speechTts(): TtsEngine {
  let timers: ReturnType<typeof setTimeout>[] = []
  const clearTimers = () => { timers.forEach(clearTimeout); timers = [] }
  const utter = (s: SpeechSynthesis, text: string) => {
    const u = new SpeechSynthesisUtterance(text)
    const voice = englishVoice(s)
    if (voice) u.voice = voice
    u.lang = voice?.lang ?? 'en-US'
    return u
  }
  return {
    isReady() { const s = synth(); return s != null && typeof SpeechSynthesisUtterance !== 'undefined' && englishVoice(s) != null },
    onReadyChange(listener) {
      const s = synth()
      if (s == null) return () => {}
      s.addEventListener?.('voiceschanged', listener)
      return () => s.removeEventListener?.('voiceschanged', listener)
    },
    speakSegments(segments, pauseMs) {
      const s = synth()
      if (s == null) return
      clearTimers()
      s.cancel()
      // speechSynthesis has no silent utterance: the next part is queued after a timed gap.
      const speakFrom = (i: number) => {
        if (i >= segments.length) return
        const u = utter(s, segments[i])
        if (i + 1 < segments.length) u.onend = () => { timers.push(setTimeout(() => speakFrom(i + 1), pauseMs)) }
        s.speak(u)
      }
      speakFrom(0)
    },
    stop() { clearTimers(); synth()?.cancel() },
  }
}

function webAudioPcm(pcm: Uint8Array, sampleRate: number, onComplete: () => void): PcmPlayback | null {
  if (pcm.length < 2) return null
  try {
    let ctx: AudioContext
    try {
      ctx = new AudioContext({ sampleRate, latencyHint: 'interactive' })
    } catch {
      ctx = new AudioContext()
    }
    const samples = pcm16ToFloat32(pcm)
    const buffer = ctx.createBuffer(1, samples.length, sampleRate)
    buffer.copyToChannel(samples, 0)
    const src = ctx.createBufferSource()
    src.buffer = buffer
    src.connect(ctx.destination)
    let done = false
    src.onended = () => { if (!done) { done = true; onComplete() }; void ctx.close().catch(() => {}) }
    src.start()
    return {
      stop() {
        done = true
        try { src.stop() } catch { /* already ended */ }
        void ctx.close().catch(() => {})
      },
    }
  } catch {
    return null
  }
}

function audioElementPlayer(): ClipPlayer {
  let audio: HTMLAudioElement | null = null
  let url: string | null = null
  const clear = () => {
    if (audio) { audio.onended = null; audio.onerror = null; audio.pause(); audio.removeAttribute('src'); audio.load?.() }
    if (url) URL.revokeObjectURL(url)
    url = null
  }
  return {
    play(bytes, mimeType, onEnd, onError) {
      clear()
      try {
        audio ??= new Audio()
        url = URL.createObjectURL(new Blob([bytes.slice().buffer as ArrayBuffer], { type: mimeType }))
        audio.onended = () => onEnd()
        audio.onerror = () => onError()
        audio.src = url
        void audio.play().catch(() => onError())
      } catch {
        onError()
      }
    },
    stop() { clear() },
    release() { clear(); audio = null },
  }
}

export function browserSpeechPracticePlatform(): SpeechPracticePlatform {
  let micDenied = false
  try {
    void navigator.permissions?.query({ name: 'microphone' as PermissionName }).then((s) => { micDenied = s.state === 'denied' }, () => {})
  } catch { /* Permissions API unavailable (older iOS): the Record tap prompts */ }
  return {
    createCapture: () => new BrowserAudioIO({ enhanceForSpeech: true }),
    micPermissionGranted: () => !micDenied,
    async requestMicPermission() {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
        stream.getTracks().forEach((t) => t.stop())
        micDenied = false
        return true
      } catch {
        micDenied = true
        return false
      }
    },
    playPcm: webAudioPcm,
    createTts: speechTts,
    createClipPlayer: audioElementPlayer,
    random: () => Math.random(),
  }
}
