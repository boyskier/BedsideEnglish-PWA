// Platform seams for the record-and-check practice surfaces (PronunciationPracticeUi.kt,
// SayItTakesUi.kt; REVIEW_SAYIT.md §8, LABS_DEBRIEF.md): the attempt microphone, one-shot PCM
// playback of an attempt, the model voice (Android TextToSpeech → speechSynthesis) and the kept
// take player (MediaPlayer → HTMLAudioElement). The browser implementation lives in
// src/pwa/speechPracticePlatform.ts; tests pass a fake through SpeechPracticeContext.
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { AttemptCapture } from '@/domain/voice/AttemptRecorder'
import { PhraseBlanks } from '@/domain/analysis/PhraseBlanks'
import { browserSpeechPracticePlatform } from '@/pwa/speechPracticePlatform'

export interface PcmPlayback { stop(): void }

export interface ClipPlayer {
  /** Play encoded clip bytes; exactly one of onEnd/onError fires unless stopped first. */
  play(bytes: Uint8Array, mimeType: string, onEnd: () => void, onError: () => void): void
  stop(): void
  release(): void
}

export interface TtsEngine {
  /** Android `status == TextToSpeech.SUCCESS` (an English voice is available). */
  isReady(): boolean
  onReadyChange(listener: () => void): () => void
  /** QUEUE_FLUSH the first segment, then QUEUE_ADD a silence of [pauseMs] before each next one. */
  speakSegments(segments: readonly string[], pauseMs: number): void
  stop(): void
}

export interface SpeechPracticePlatform {
  createCapture(): AttemptCapture
  /** `checkSelfPermission(RECORD_AUDIO) == GRANTED` (unknown on the web counts as granted: the tap prompts). */
  micPermissionGranted(): boolean
  requestMicPermission(): Promise<boolean>
  /** `playAttemptPcm`: null when the attempt cannot be played. */
  playPcm(pcm: Uint8Array, sampleRate: number, onComplete: () => void): PcmPlayback | null
  createTts(): TtsEngine
  createClipPlayer(): ClipPlayer
  /** `kotlin.random.Random` for the discrimination quiz. */
  random(): number
}

let defaultPlatform: SpeechPracticePlatform | null = null
function browserDefault(): SpeechPracticePlatform {
  return defaultPlatform ??= browserSpeechPracticePlatform()
}

export const SpeechPracticeContext = createContext<SpeechPracticePlatform | null>(null)

export function useSpeechPractice(): SpeechPracticePlatform {
  return useContext(SpeechPracticeContext) ?? browserDefault()
}

/**
 * PronunciationPracticeUi.kt `ModelSpeechControl`: the model voice currently loaded on screen, so
 * starting a recording or a kept take can silence it without threading a callback through.
 */
export const ModelSpeechControl = {
  stopper: null as (() => void) | null,
  register(stop: () => void): void { ModelSpeechControl.stopper = stop },
  unregister(stop: () => void): void { if (ModelSpeechControl.stopper === stop) ModelSpeechControl.stopper = null },
  stopSpeaking(): void { try { ModelSpeechControl.stopper?.() } catch { /* runCatching */ } },
}

/** PronunciationPracticeUi.kt `EnglishTtsHandle`. */
export interface EnglishTtsHandle {
  readonly ready: boolean
  /** Speaks a cloze phrase as its parts with a real silence where each blank is. */
  speak(text: string): void
  stop(): void
}

// @android rememberEnglishTts
/** One screen-scoped English voice, registered with ModelSpeechControl and stopped on dispose. */
export function useEnglishTtsHandle(): EnglishTtsHandle {
  const platform = useSpeechPractice()
  const engine = useMemo(() => platform.createTts(), [platform])
  const [ready, setReady] = useState(() => engine.isReady())
  const readyRef = useRef(ready)
  readyRef.current = ready
  useEffect(() => {
    const update = () => setReady(engine.isReady())
    update()
    return engine.onReadyChange(update)
  }, [engine])
  const handle = useMemo<EnglishTtsHandle>(() => ({
    get ready() { return readyRef.current },
    speak(text: string) {
      if (!readyRef.current || text.trim() === '') return
      const segments = PhraseBlanks.segments(text)
      if (segments.length === 0) return
      engine.speakSegments(segments, PhraseBlanks.BLANK_PAUSE_MS)
    },
    stop() { try { engine.stop() } catch { /* runCatching */ } },
  }), [engine])
  useEffect(() => {
    const stop = handle.stop
    ModelSpeechControl.register(stop)
    return () => {
      ModelSpeechControl.unregister(stop)
      engine.stop()
    }
  }, [handle, engine])
  return { ready, speak: handle.speak, stop: handle.stop }
}
