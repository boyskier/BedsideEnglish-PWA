// Port seam for voice/AudioIO.kt (AudioRecord capture + AudioTrack playback). The domain layer
// only sees PCM16 mono little-endian chunks; the browser implementation (getUserMedia +
// AudioWorklet / Web Audio playback) lives in src/pwa/BrowserAudioIO.ts and tests inject a fake.

/** AudioIO.kt companion constants: capture 16 kHz, playback 24 kHz, PCM16 mono. */
export const AUDIO_CAPTURE_SAMPLE_RATE = 16_000
export const AUDIO_PLAYBACK_SAMPLE_RATE = 24_000

/** Kotlin `Result<Unit>`. */
export type AudioResult = { ok: true } | { ok: false; error: Error }

export interface AudioIO {
  /**
   * Start capturing. Chunks arrive on `onChunkReceived`; a capture failure after start is reported
   * through `onError`. Resolves to failure when the microphone could not be opened at all.
   */
  startRecording(onChunkReceived: (chunk: Uint8Array) => void, onError: (message: string) => void): Promise<AudioResult>
  stopRecording(): void
  /** Queue PCM16 24 kHz for playback; failure means the chunk was not queued. */
  playAudio(pcm: Uint8Array): AudioResult
  /** Drop queued playback (barge-in / reconnect). */
  clearPlaybackQueue(): void
  stopPlayback(): void
}

/** The typed demo / dev mock never touches audio hardware; used when no browser audio exists. */
export const SILENT_AUDIO_IO: AudioIO = {
  startRecording: async () => ({ ok: false, error: new Error('No microphone is available in this environment') }),
  stopRecording() {},
  playAudio: () => ({ ok: true }),
  clearPlaybackQueue() {},
  stopPlayback() {},
}
