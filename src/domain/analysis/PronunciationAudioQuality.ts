// Port of analysis/PronunciationAudioQuality.kt — deterministic, offline pre-flight gate for
// PCM16LE mono learner audio. Integer/double arithmetic mirrors the Kotlin line by line.

export interface PronunciationAudioQuality {
  accepted: boolean
  durationMs: number
  rms: number
  peak: number
  voicedFrameRatio: number
  clippingRatio: number
  estimatedSnrDb: number
  reason: string | null
  /** Stable machine-readable form of [reason] (see PronunciationAudioQualityAnalyzer.Reason). */
  reasonCode: string | null
}

/** Stable reason codes; the UI maps these to localized "what to do about it" hints. */
const Reason = {
  NO_AUDIO: 'no_audio',
  TOO_SHORT: 'too_short',
  TOO_QUIET: 'too_quiet',
  CLIPPED: 'clipped',
  BROADBAND_NOISE: 'broadband_noise',
  NO_SPEECH: 'no_speech',
  LOW_SNR: 'low_snr',
} as const

const BYTES_PER_SAMPLE = 2
const FRAME_MS = 20
const MIN_DURATION_MS = 350
const MIN_PEAK = 500
const MIN_RMS = 120.0
const MAX_CLIPPING_RATIO = 0.02
const MIN_VOICED_RATIO = 0.10
const MIN_SNR_DB = 7.0

/** Kotlin Long division (truncates toward zero). */
const longDiv = (a: number, b: number): number => {
  if (b === 0) throw new Error('/ by zero')
  return Math.trunc(a / b)
}

function analyze(pcm: Uint8Array, sampleRate = 16_000): PronunciationAudioQuality {
  const usable = pcm.length - (pcm.length % BYTES_PER_SAMPLE)
  if (usable < BYTES_PER_SAMPLE || sampleRate <= 0) {
    return rejected('No usable microphone audio was captured.', Reason.NO_AUDIO)
  }
  const samples = new Int32Array(Math.trunc(usable / 2))
  let sumSquares = 0.0
  let peak = 0
  let clipped = 0
  let zeroCrossings = 0
  let byteIndex = 0
  for (let i = 0; i < samples.length; i++) {
    const low = pcm[byteIndex] & 0xff
    // Kotlin Byte.toInt() is sign-extended.
    const high = (pcm[byteIndex + 1] << 24) >> 24
    // ((high shl 8) or low).toShort().toInt()
    const sample = (((high << 8) | low) << 16) >> 16
    samples[i] = sample
    if (i > 0 && (samples[i - 1] < 0) !== (sample < 0)) zeroCrossings += 1
    const magnitude = Math.abs(sample)
    peak = Math.max(peak, magnitude)
    if (magnitude >= 32_500) clipped += 1
    sumSquares += sample * sample
    byteIndex += 2
  }

  const durationMs = longDiv(samples.length * 1_000, sampleRate)
  const rms = Math.sqrt(sumSquares / samples.length)
  const clippingRatio = clipped / samples.length
  const zeroCrossingRate = zeroCrossings / samples.length
  // (sampleRate * FRAME_MS / 1_000) is Int arithmetic (Int overflow wraps like Kotlin).
  const frameSamples = Math.max(Math.trunc(Math.imul(sampleRate, FRAME_MS) / 1_000), 1)
  const frameRms: number[] = []
  for (let start = 0; start < samples.length; start += frameSamples) {
    const end = Math.min(start + frameSamples, samples.length)
    let sum = 0.0
    for (let j = start; j < end; j++) sum += samples[j] * samples[j]
    frameRms.push(Math.sqrt(sum / (end - start)))
  }
  frameRms.sort((a, b) => a - b)
  const noise = Math.max(percentile(frameRms, 0.2), 20.0)
  const speech = Math.max(percentile(frameRms, 0.85), noise)
  const hasMeasurableNoiseFloor = speech >= noise * 1.8
  const voicedThreshold = Math.max(220.0, noise * 2.5)
  let voicedRatio: number
  if (hasMeasurableNoiseFloor) {
    voicedRatio = frameRms.filter((it) => it >= voicedThreshold).length / frameRms.length
  } else if (rms >= MIN_RMS) {
    // A short, continuously voiced word may contain no silence from which to estimate a
    // floor. Treat it as voiced and let Gemini judge it instead of inventing bad SNR.
    voicedRatio = 1.0
  } else {
    voicedRatio = 0.0
  }
  const snr = hasMeasurableNoiseFloor ? 20.0 * Math.log10((speech + 1.0) / (noise + 1.0)) : 99.0

  let reason: string | null
  let reasonCode: string | null
  if (durationMs < MIN_DURATION_MS) {
    reason = 'The learner turn was too short for reliable pronunciation analysis.'
    reasonCode = Reason.TOO_SHORT
  } else if (peak < MIN_PEAK || rms < MIN_RMS) {
    reason = 'The microphone signal was too quiet; move closer or check microphone gain.'
    reasonCode = Reason.TOO_QUIET
  } else if (clippingRatio > MAX_CLIPPING_RATIO) {
    reason = 'The microphone signal clipped; move farther from the microphone.'
    reasonCode = Reason.CLIPPED
  } else if (!hasMeasurableNoiseFloor && zeroCrossingRate > 0.35) {
    reason = 'The recording was dominated by steady broadband noise rather than clear speech.'
    reasonCode = Reason.BROADBAND_NOISE
  } else if (voicedRatio < MIN_VOICED_RATIO) {
    reason = 'Too little clear speech was detected in this learner turn.'
    reasonCode = Reason.NO_SPEECH
  } else if (snr < MIN_SNR_DB) {
    reason = 'Background noise or speaker echo was too strong for reliable pronunciation feedback.'
    reasonCode = Reason.LOW_SNR
  } else {
    reason = null
    reasonCode = null
  }
  return {
    accepted: reason === null,
    durationMs,
    rms,
    peak,
    voicedFrameRatio: voicedRatio,
    clippingRatio,
    estimatedSnrDb: snr,
    reason,
    reasonCode,
  }
}

function percentile(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) return 0.0
  const lastIndex = sorted.length - 1
  // ((lastIndex) * fraction).toInt().coerceIn(sorted.indices)
  const raw = Math.trunc(lastIndex * fraction)
  const index = Math.min(Math.max(raw, 0), lastIndex)
  return sorted[index]
}

function rejected(reason: string, reasonCode: string): PronunciationAudioQuality {
  return {
    accepted: false,
    durationMs: 0,
    rms: 0.0,
    peak: 0,
    voicedFrameRatio: 0.0,
    clippingRatio: 0.0,
    estimatedSnrDb: 0.0,
    reason,
    reasonCode,
  }
}

export const PronunciationAudioQualityAnalyzer = {
  Reason,
  analyze,
}
