// Port of voice/AttemptRecorder.kt — the short single-attempt recorder for pronunciation practice
// (Say It, SRS speaking review / transfer challenge). It wraps its own injected AudioIO capture
// (never the live-session one) and produces 16 kHz PCM16 mono capped at MAX_SECONDS. Starting is
// async in a browser (getUserMedia), so `start` resolves the Kotlin Boolean.
import type { AudioIO } from './AudioIO'
import { AUDIO_CAPTURE_SAMPLE_RATE } from './AudioIO'
import { pcm16MicLevel } from './MicLevel'

export const ATTEMPT_SAMPLE_RATE = AUDIO_CAPTURE_SAMPLE_RATE
const MAX_SECONDS = 45
const MAX_BYTES = ATTEMPT_SAMPLE_RATE * 2 * MAX_SECONDS

export type AttemptCapture = Pick<AudioIO, 'startRecording' | 'stopRecording'>

export class AttemptRecorder {
  static readonly SAMPLE_RATE = ATTEMPT_SAMPLE_RATE
  static readonly MAX_SECONDS = MAX_SECONDS

  private chunks: Uint8Array[] = []
  private size = 0
  isRecording = false
  /** A stop/cancel that lands while the microphone is still opening. */
  private generation = 0

  constructor(private readonly audioIO: AttemptCapture) {}

  /** Start capturing; resolves false if the microphone could not start. */
  async start(onLevel: ((level: number) => void) | null = null, onError: (message: string) => void = () => {}): Promise<boolean> {
    if (this.isRecording) return false
    this.reset()
    const generation = ++this.generation
    const result = await this.audioIO.startRecording(
      (chunk) => {
        if (generation !== this.generation) return
        const remaining = MAX_BYTES - this.size
        if (remaining > 0) {
          const part = chunk.length > remaining ? chunk.slice(0, remaining) : chunk
          this.chunks.push(part)
          this.size += part.length
        }
        // A meter must never be able to kill the recording it is metering.
        if (onLevel) { try { onLevel(pcm16MicLevel(chunk)) } catch { /* ignored */ } }
      },
      (message) => {
        this.isRecording = false
        onError(message)
      },
    )
    if (generation !== this.generation) {
      if (result.ok) this.audioIO.stopRecording()
      return false
    }
    this.isRecording = result.ok
    return this.isRecording
  }

  /** Stop capturing and return the recorded PCM (possibly empty). */
  stop(): Uint8Array {
    this.generation++
    this.audioIO.stopRecording()
    this.isRecording = false
    const out = new Uint8Array(this.size)
    let o = 0
    for (const c of this.chunks) { out.set(c, o); o += c.length }
    this.reset()
    return out
  }

  /** Stop capturing and discard whatever was recorded. */
  cancel(): void {
    this.generation++
    this.audioIO.stopRecording()
    this.isRecording = false
    this.reset()
  }

  private reset(): void {
    this.chunks = []
    this.size = 0
  }
}
