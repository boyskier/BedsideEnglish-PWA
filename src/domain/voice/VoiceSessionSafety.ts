// Port of voice/VoiceSessionSafety.kt — the deterministic echo-guard / quiet-mic / playback-token
// state machine VoiceManager drives. JS is single-threaded, so `synchronized(lock)` blocks are
// plain method bodies.
//
// Long nanosecond timestamps are JS numbers (exact below 2^53 ns ≈ 104 days of monotonic time).
// Kotlin's Long.MIN_VALUE / Long.MAX_VALUE sentinels become -Infinity / +Infinity: every place the
// Kotlin compares against them (`now < echoTailUntilNanos`, `now >= echoTailUntilNanos`,
// saturatingAdd's clamp) behaves identically for any finite clock value.
import { ktIsBlank as isBlankKt } from '@/lib/kt'
import { pcm16At } from './support'

const NANOS_PER_MILLI = 1_000_000
const LONG_MIN = -Infinity
const LONG_MAX = Infinity

export class VoiceSessionSafety {
  static readonly DEFAULT_ECHO_PREVENTION = true
  static readonly ECHO_TAIL_MILLIS = 250
  static readonly MIC_WARNING_AFTER_MILLIS = 12_000
  static readonly QUIET_MIC_RMS_THRESHOLD = 200.0

  // §5 DEGRADED frame ("Retrying… (attempt N of RECONNECT_MAX_ATTEMPTS)").
  static readonly RECONNECT_MAX_ATTEMPTS = 5
  static readonly RECONNECT_BASE_DELAY_MILLIS = 1_000
  static readonly RECONNECT_MAX_DELAY_MILLIS = 16_000

  private readonly nowNanos: () => number
  private readonly quietMicThreshold: number
  private readonly echoTailNanos: number
  private readonly micWarningAfterNanos: number

  private running = false
  private sessionStartedAtNanos = 0
  private micPeakRms = 0.0
  private micWarningDelivered = false

  private aiAudioActive = false
  private echoTailUntilNanos = LONG_MIN
  private playbackStateVersion = 0
  private cachedSilence = new Uint8Array(0)

  constructor(
    nowNanos: () => number = defaultNanoClock,
    echoTailMillis: number = VoiceSessionSafety.ECHO_TAIL_MILLIS,
    micWarningAfterMillis: number = VoiceSessionSafety.MIC_WARNING_AFTER_MILLIS,
    quietMicThreshold: number = VoiceSessionSafety.QUIET_MIC_RMS_THRESHOLD,
  ) {
    this.nowNanos = nowNanos
    this.quietMicThreshold = quietMicThreshold
    this.echoTailNanos = Math.max(echoTailMillis, 0) * NANOS_PER_MILLI
    this.micWarningAfterNanos = Math.max(micWarningAfterMillis, 0) * NANOS_PER_MILLI
  }

  startSession(): void {
    this.running = true
    this.sessionStartedAtNanos = this.nowNanos()
    this.micPeakRms = 0.0
    this.micWarningDelivered = false
    this.aiAudioActive = false
    this.echoTailUntilNanos = LONG_MIN
    this.playbackStateVersion += 1
  }

  stopSession(): void {
    this.running = false
    this.aiAudioActive = false
    this.echoTailUntilNanos = LONG_MIN
    this.playbackStateVersion += 1
  }

  /** Returns true only for the first audio chunk of a model turn. */
  markAiAudioStarted(): boolean {
    if (!this.running) return false
    const isNewTurn = !this.aiAudioActive
    if (isNewTurn) this.playbackStateVersion += 1
    this.aiAudioActive = true
    // While a turn is active, a finite tail deadline from the previous turn is irrelevant.
    this.echoTailUntilNanos = LONG_MAX
    return isNewTurn
  }

  /** Returns a token with which a delayed "Listening" status can reject stale turns. */
  markAiTurnComplete(): number {
    return this.markAiTurnCompleteLocked()
  }

  /** Atomically completes playback only when audio is still active. */
  markAiTurnCompleteIfActive(): number | null {
    if (!this.running || !this.aiAudioActive) return null
    return this.markAiTurnCompleteLocked()
  }

  private markAiTurnCompleteLocked(): number {
    if (!this.running || !this.aiAudioActive) return this.playbackStateVersion
    this.aiAudioActive = false
    this.echoTailUntilNanos = saturatingAdd(this.nowNanos(), this.echoTailNanos)
    this.playbackStateVersion += 1
    return this.playbackStateVersion
  }

  /** Provider-side barge-in/cancellation stops output immediately, without an echo tail. */
  markAiAudioInterrupted(): number {
    if (!this.running) return this.playbackStateVersion
    this.aiAudioActive = false
    this.echoTailUntilNanos = LONG_MIN
    this.playbackStateVersion += 1
    return this.playbackStateVersion
  }

  canAnnounceListening(turnToken: number): boolean {
    return this.running &&
      turnToken === this.playbackStateVersion &&
      !this.aiAudioActive &&
      this.nowNanos() >= this.echoTailUntilNanos
  }

  /**
   * Select the exact bytes that should go to the provider for this recorder callback. The
   * original [chunk] instance is returned when live speech is allowed; callers may use
   * referential equality to decide whether the real chunk belongs in pronunciation capture.
   */
  prepareMicChunk(chunk: Uint8Array, echoPrevention: boolean = VoiceSessionSafety.DEFAULT_ECHO_PREVENTION): Uint8Array {
    const now = this.nowNanos()
    const suppress = this.running && echoPrevention &&
      (this.aiAudioActive || now < this.echoTailUntilNanos)
    if (suppress) {
      return this.silenceOfSizeLocked(chunk.length)
    }
    if (this.running) this.updateMicPeakLocked(chunk)
    return chunk
  }

  emergencyMute(chunk: Uint8Array): Uint8Array {
    chunk.fill(0)
    return chunk
  }

  /** Marks and returns the quiet-mic warning exactly once per session. */
  shouldEmitMicWarning(): boolean {
    if (!this.running || this.micWarningDelivered) return false
    if (this.nowNanos() - this.sessionStartedAtNanos < this.micWarningAfterNanos) return false
    if (this.micPeakRms >= this.quietMicThreshold) return false
    this.micWarningDelivered = true
    return true
  }

  peakMicRms(): number {
    return this.micPeakRms
  }

  private silenceOfSizeLocked(size: number): Uint8Array {
    if (this.cachedSilence.length !== size) this.cachedSilence = new Uint8Array(size)
    return this.cachedSilence
  }

  private updateMicPeakLocked(chunk: Uint8Array): void {
    let index = 0
    let sampleCount = 0
    let sumSquares = 0 // Kotlin Long; exact in a double up to 2^53 (≥ 8M full-scale samples)
    while (index + 1 < chunk.length) {
      const sample = pcm16At(chunk, index)
      sumSquares += sample * sample
      sampleCount += 1
      index += 2
    }
    if (sampleCount === 0) return
    const rms = Math.sqrt(sumSquares / sampleCount)
    if (rms > this.micPeakRms) this.micPeakRms = rms
  }
}

function saturatingAdd(value: number, increment: number): number {
  if (increment <= 0) return value
  return value > LONG_MAX - increment ? LONG_MAX : value + increment
}

/** `System.nanoTime()` stand-in: a monotonic nanosecond clock (performance.now when present). */
export function defaultNanoClock(): number {
  const perf = (globalThis as { performance?: { now(): number } }).performance
  return perf ? Math.round(perf.now() * 1_000_000) : Date.now() * 1_000_000
}

/** Typed demo/dev mock is a strict no-microphone path. (VoiceSessionSafety.kt:179) */
export function shouldStartLiveMicrophone(isMock: boolean, apiKey: string): boolean {
  return !isMock && !isBlankKt(apiKey)
}
