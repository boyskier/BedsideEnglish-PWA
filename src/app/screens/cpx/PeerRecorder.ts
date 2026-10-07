// Web adaptation of voice/PeerRecorder.kt (KOREAN_CPX.md §8 "Recording (S52)"). Android records a
// whole in-person role-play with MediaRecorder(MIC) to an ADTS AAC file (mono, 16 kHz, 32 kbps) in
// the cache dir; the browser records with the MediaRecorder API into memory instead:
//   - the capture uses `getUserMedia` with echo cancellation and noise suppression OFF and auto gain
//     ON, so the far speaker is not gated out (Android picks MIC over VOICE_RECOGNITION for this);
//   - the container is whatever the browser encodes (iOS Safari: `audio/mp4` AAC) and the blob is
//     sent to Gemini with that real MIME type, not the Android `audio/aac` constant;
//   - `stop()` keeps the Android rule "nothing usable was captured" = at most 1,000 bytes → null;
//   - the recording stays in memory until the session row is written, so "다시 채점" can reuse it.
// It only captures; nothing is streamed. Not re-entrant: drive it from one place (the screen).
import type { PeerRecording } from '@/state/cpx/KmleCpxController'

/** The `getUserMedia` audio constraints of a peer recording. */
export const PEER_AUDIO_CONSTRAINTS: MediaStreamConstraints = {
  audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true, channelCount: 1 },
}

/** `setAudioEncodingBitRate(32_000)`. */
export const PEER_AUDIO_BITS_PER_SECOND = 32_000

/** A capture of at most this many bytes is "nothing usable" (PeerRecorder.kt:51). */
export const PEER_MIN_USABLE_BYTES = 1_000

/** Containers tried in order; the first the browser can record wins (AAC first, like Android). */
export const PEER_MIME_CANDIDATES: readonly string[] = [
  'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/aac', 'audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/webm',
]

/** The slice of the MediaRecorder API the recorder uses. */
export interface MediaRecorderLike {
  readonly mimeType: string
  readonly state: string
  ondataavailable: ((event: { data: Blob }) => void) | null
  onstop: (() => void) | null
  onerror: ((event: unknown) => void) | null
  start(timeslice?: number): void
  stop(): void
}

export interface PeerRecorderDeps {
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>
  isTypeSupported(mimeType: string): boolean
  createMediaRecorder(stream: MediaStream, options: { mimeType?: string; audioBitsPerSecond: number }): MediaRecorderLike
}

/** The real browser APIs; `start()` throws when the browser cannot record at all. */
export function browserPeerRecorderDeps(): PeerRecorderDeps {
  return {
    getUserMedia: (constraints) => {
      const media = globalThis.navigator?.mediaDevices
      if (media?.getUserMedia == null) return Promise.reject(new Error('이 브라우저에서는 마이크를 쓸 수 없어요.'))
      return media.getUserMedia(constraints)
    },
    isTypeSupported: (mimeType) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mimeType),
    createMediaRecorder: (stream, options) => {
      if (typeof MediaRecorder === 'undefined') throw new Error('이 브라우저는 녹음을 지원하지 않아요.')
      return new MediaRecorder(stream, options) as unknown as MediaRecorderLike
    },
  }
}

/** `audio/mp4;codecs=mp4a.40.2` → `audio/mp4` (Gemini's inline `mimeType` takes the bare type). */
export function bareMimeType(mimeType: string): string {
  return mimeType.split(';')[0].trim().toLowerCase()
}

function stopTracks(stream: MediaStream | null): void {
  try { stream?.getTracks().forEach((t) => t.stop()) } catch { /* already released */ }
}

export class PeerRecorder {
  private recorder: MediaRecorderLike | null = null
  private stream: MediaStream | null = null
  private chunks: Blob[] = []
  private failed = false

  constructor(private readonly deps: PeerRecorderDeps = browserPeerRecorderDeps()) {}

  get isRecording(): boolean { return this.recorder != null }

  /** Start capturing; throws (with the browser's message) when the microphone cannot be opened. */
  async start(): Promise<void> {
    this.stopQuietly()
    const stream = await this.deps.getUserMedia(PEER_AUDIO_CONSTRAINTS)
    try {
      const mimeType = PEER_MIME_CANDIDATES.find((it) => this.deps.isTypeSupported(it))
      const recorder = this.deps.createMediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: PEER_AUDIO_BITS_PER_SECOND })
      this.chunks = []
      this.failed = false
      recorder.ondataavailable = (event) => { if (event.data.size > 0) this.chunks.push(event.data) }
      recorder.onerror = () => { this.failed = true }
      recorder.start(1_000)
      this.recorder = recorder
      this.stream = stream
    } catch (e) {
      stopTracks(stream)
      throw e
    }
  }

  /** Stop and return the recording, or null when nothing usable was captured. */
  async stop(): Promise<PeerRecording | null> {
    const recorder = this.recorder
    if (recorder == null) return null
    this.recorder = null
    let ok = true
    try {
      await new Promise<void>((resolve) => {
        recorder.onstop = () => resolve()
        if (recorder.state === 'inactive') resolve()
        else recorder.stop()
      })
    } catch {
      ok = false
    }
    stopTracks(this.stream)
    this.stream = null
    const chunks = this.chunks
    this.chunks = []
    const size = chunks.reduce((n, c) => n + c.size, 0)
    if (!ok || this.failed || size <= PEER_MIN_USABLE_BYTES) return null
    const mimeType = bareMimeType(recorder.mimeType || chunks[0]?.type || '')
    let blob: Blob | null = new Blob(chunks, { type: mimeType })
    return {
      mimeType,
      async readBytes() {
        if (blob == null) throw new Error('녹음이 이미 지워졌어요. 다시 녹음해 주세요.')
        return new Uint8Array(await blob.arrayBuffer())
      },
      delete() { blob = null },
    }
  }

  /** Abandon a capture in progress without producing a recording. */
  stopQuietly(): void {
    const recorder = this.recorder
    this.recorder = null
    if (recorder != null) {
      try { if (recorder.state !== 'inactive') recorder.stop() } catch { /* best effort */ }
    }
    stopTracks(this.stream)
    this.stream = null
    this.chunks = []
  }
}
