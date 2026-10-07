// Port of voice/AudioEffects.kt — environment noise profiles, telephone band-limit, speech
// normalization and PCM measurement. Kotlin Float arithmetic is reproduced with Math.fround /
// Float32Array; Doubles stay JS numbers. `applyEnvironment` keeps the JVM noise source
// (java.util.Random seeded from SHA-256(seed), Marsaglia polar nextGaussian) so a seed produces
// the same noise the Android app adds.
import { JavaUtilRandom, jvmToInt, pcm16At, sha256, toShort, utf8Bytes } from './support'

const f = Math.fround

export interface NoiseProfile {
  readonly label: string
  readonly targetSnrDb: number | null
  readonly description: string
}

/** `AudioEffects.NOISE_PROFILES`, also exported by name for consumers that import it directly. */
export const NOISE_PROFILES: ReadonlyMap<string, NoiseProfile> = new Map<string, NoiseProfile>([
  ['clean', { label: 'Clean studio', targetSnrDb: null, description: 'No added environment; use for clean replay and baseline scoring.' }],
  ['cafe', { label: 'Busy cafe', targetSnrDb: 15.0, description: 'Moderate broadband room noise with low conversational modulation.' }],
  ['transit', { label: 'Bus / station', targetSnrDb: 11.0, description: 'Stronger low-frequency vehicle hum plus broadband station noise.' }],
  ['hallway', { label: 'Echoing hallway', targetSnrDb: 20.0, description: 'Light delayed reflection and quiet room noise.' }],
  ['phone', { label: 'Phone call', targetSnrDb: 18.0, description: 'Telephone-band filtering with low background noise.' }],
])

/** Peak a normalized attempt is lifted to: loud, with ~3 dB of headroom before clipping. */
const SPEECH_TARGET_PEAK = f(22_000)
/** Ceiling on the lift, so room tone in a genuinely silent recording is not amplified into "speech". */
const MAX_SPEECH_GAIN = f(12)
/** Below this peak there is no speech to rescue. */
const MIN_NORMALIZABLE_PEAK = f(200)

/** `ByteBuffer.wrap(pcm, 0, usableLen).order(LITTLE_ENDIAN).asShortBuffer()` read into floats. */
function samplesOf(pcm: Uint8Array, usableLen: number): Float32Array {
  const count = Math.trunc(usableLen / 2)
  const samples = new Float32Array(count)
  for (let i = 0; i < count; i++) samples[i] = pcm16At(pcm, i * 2)
  return samples
}

/** `ByteBuffer.allocate(len).order(LITTLE_ENDIAN)` + `putShort(s.toInt().toShort())` per sample. */
function shortsToBytes(samples: Float32Array, usableLen: number): Uint8Array {
  const out = new Uint8Array(usableLen)
  for (let i = 0; i < samples.length; i++) {
    const s = toShort(jvmToInt(samples[i]))
    out[i * 2] = s & 0xff
    out[i * 2 + 1] = (s >> 8) & 0xff
  }
  return out
}

function rms(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sum = 0.0
  for (const s of samples) {
    const v = Number.isNaN(s) || !Number.isFinite(s) ? 0 : s
    sum += f(v * v)
  }
  return f(Math.sqrt(sum / samples.length))
}

function sanitizePcm(samples: Float32Array): Float32Array {
  if (samples.length === 0) return new Float32Array(0)
  const out = new Float32Array(samples.length)
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]
    out[i] = Number.isNaN(s) || !Number.isFinite(s) ? 0 : s
  }
  return out
}

function applySafetyLimiter(samples: Float32Array, peak: number = f(30000)): Float32Array {
  if (samples.length === 0) return new Float32Array(0)
  const clean = sanitizePcm(samples)
  let maxAbs = f(0)
  for (const s of clean) {
    const a = Math.abs(s)
    if (a > maxAbs) maxAbs = a
  }
  const out = new Float32Array(samples.length)
  const scale = maxAbs > peak ? f(peak / maxAbs) : f(1)
  for (let i = 0; i < samples.length; i++) {
    let v = f(samples[i] * scale)
    if (v < -32768) v = f(-32768)
    if (v > 32767) v = f(32767)
    out[i] = v
  }
  return out
}

/** Second-order Butterworth (Q≈0.707), RBJ-cookbook coefficients, applied in place. */
function biquad(samples: Float32Array, sampleRate: number, cutoffHz: number, highpass: boolean): void {
  if (samples.length === 0 || sampleRate <= 0) return
  const w0 = 2.0 * Math.PI * (cutoffHz / sampleRate)
  const cosW0 = Math.cos(w0)
  const sinW0 = Math.sin(w0)
  const alpha = sinW0 / (2.0 * 0.70710678)
  let b0: number
  let b1: number
  let b2: number
  if (highpass) {
    b0 = (1.0 + cosW0) / 2.0
    b1 = -(1.0 + cosW0)
    b2 = (1.0 + cosW0) / 2.0
  } else {
    b0 = (1.0 - cosW0) / 2.0
    b1 = 1.0 - cosW0
    b2 = (1.0 - cosW0) / 2.0
  }
  const a0 = 1.0 + alpha
  const a1 = -2.0 * cosW0
  const a2 = 1.0 - alpha
  const nb0 = b0 / a0
  const nb1 = b1 / a0
  const nb2 = b2 / a0
  const na1 = a1 / a0
  const na2 = a2 / a0
  let x1 = 0.0
  let x2 = 0.0
  let y1 = 0.0
  let y2 = 0.0
  for (let i = 0; i < samples.length; i++) {
    const x0 = samples[i]
    const y0 = nb0 * x0 + nb1 * x1 + nb2 * x2 - na1 * y1 - na2 * y2
    samples[i] = y0
    x2 = x1; x1 = x0; y2 = y1; y1 = y0
  }
}

export const AudioEffects = {
  NOISE_PROFILES,

  sanitizePcm,

  /** Band-limit PCM16 to the ~300–3400 Hz telephone band. (AudioEffects.kt:112) */
  telephoneBandlimit(pcm: Uint8Array, sampleRate: number): Uint8Array {
    if (pcm.length === 0 || sampleRate <= 0) return pcm
    const usableLen = pcm.length - (pcm.length % 2)
    if (usableLen <= 0) return pcm
    const samples = samplesOf(pcm, usableLen)
    if (samples.length === 0) return pcm
    biquad(samples, sampleRate, 300.0, true)
    biquad(samples, sampleRate, Math.min(3400.0, sampleRate / 2.0 - 100.0), false)
    const limited = applySafetyLimiter(samples)
    return shortsToBytes(limited, usableLen)
  },

  /** Peak-normalize a quiet attempt before it is sent to an ASR/LLM listener. (AudioEffects.kt:146) */
  normalizeForSpeech(pcm: Uint8Array, sampleRate = 16_000): Uint8Array {
    if (sampleRate <= 0) return pcm
    const usableLen = pcm.length - (pcm.length % 2)
    if (usableLen < 2) return pcm
    let peak = 0
    let index = 0
    while (index < usableLen) {
      const magnitude = Math.abs(pcm16At(pcm, index))
      if (magnitude > peak) peak = magnitude
      index += 2
    }
    if (peak < MIN_NORMALIZABLE_PEAK || peak >= SPEECH_TARGET_PEAK) return pcm
    const gain = Math.min(MAX_SPEECH_GAIN, f(SPEECH_TARGET_PEAK / peak))
    if (gain <= f(1.05)) return pcm

    const out = new Uint8Array(usableLen)
    index = 0
    while (index < usableLen) {
      const sample = pcm16At(pcm, index)
      const raw = jvmToInt(f(sample * gain))
      const scaled = raw < -32_768 ? -32_768 : raw > 32_767 ? 32_767 : raw
      out[index] = scaled & 0xff
      out[index + 1] = (scaled >> 8) & 0xff
      index += 2
    }
    return out
  },

  /** Deterministic environment simulation (seeded noise, reflections, phone band). (AudioEffects.kt:177) */
  applyEnvironment(pcm: Uint8Array, sampleRate: number, profile = 'clean', seed = '0'): Uint8Array {
    if (pcm.length === 0 || profile === 'clean' || !NOISE_PROFILES.has(profile)) {
      return pcm
    }

    // Telephone-band filtering is a real band-limit, not just background noise.
    const prefiltered = profile === 'phone' ? AudioEffects.telephoneBandlimit(pcm, sampleRate) : pcm

    const usableLen = prefiltered.length - (prefiltered.length % 2)
    const samples = samplesOf(prefiltered, usableLen)

    if (samples.length === 0) return pcm

    const digest = sha256(utf8Bytes(seed))
    let seedLong = 0n
    for (let i = 0; i <= 7; i++) {
      seedLong = seedLong | (BigInt(digest[i] & 0xff) << BigInt(8 * i))
    }
    const rng = new JavaUtilRandom(seedLong)

    let currentSamples = samples

    if (profile === 'hallway') {
      const delay = Math.max(1, Math.trunc(sampleRate * 0.075))
      const reflected = new Float32Array(samples.length)
      for (let i = delay; i < samples.length; i++) {
        reflected[i] = f(samples[i - delay] * f(0.24))
      }
      for (let i = 0; i < samples.length; i++) {
        currentSamples[i] = f(currentSamples[i] + reflected[i])
      }
    }

    const signalRms = Math.max(rms(currentSamples), f(1.0))
    const noise = new Float32Array(samples.length)
    for (let i = 0; i < noise.length; i++) {
      noise[i] = f(rng.nextGaussian())
    }

    if (profile === 'cafe') {
      for (let i = 0; i < noise.length; i++) {
        const t = f(f(i) / sampleRate)
        const s = f(Math.sin(2.0 * Math.PI * 3.7 * t))
        const env = f(f(0.72) + f(f(f(0.28) * s) * s))
        noise[i] = f(noise[i] * env)
      }
    } else if (profile === 'transit') {
      for (let i = 0; i < noise.length; i++) {
        const t = f(f(i) / sampleRate)
        noise[i] = f(noise[i] + f(f(1.8) * f(Math.sin(2.0 * Math.PI * 78.0 * t))))
      }
    }

    const noiseRms = Math.max(rms(noise), f(1e-6))
    const snrDb = NOISE_PROFILES.get(profile)?.targetSnrDb ?? 60.0
    const targetNoiseRms = f(signalRms / Math.pow(10.0, snrDb / 20.0))

    const noiseScale = f(targetNoiseRms / noiseRms)
    for (let i = 0; i < samples.length; i++) {
      currentSamples[i] = f(currentSamples[i] + f(noise[i] * noiseScale))
    }

    currentSamples = applySafetyLimiter(currentSamples)

    return shortsToBytes(currentSamples, usableLen)
  },

  /** Duration / RMS dBFS / peak dBFS / clipped-sample count, in the Kotlin map's key order. */
  measurePcm(pcm: Uint8Array, sampleRate: number): Map<string, number | null> {
    if (pcm.length === 0) {
      return new Map<string, number | null>([
        ['duration_seconds', 0.0],
        ['rms_dbfs', null],
        ['peak_dbfs', null],
        ['clipped_samples', null],
      ])
    }
    const usableLen = pcm.length - (pcm.length % 2)
    const samples = samplesOf(pcm, usableLen)
    let maxAbs = f(0)
    let clipped = 0
    for (let i = 0; i < samples.length; i++) {
      const v = samples[i]
      const a = Math.abs(v)
      if (a > maxAbs) maxAbs = a
      if (a >= 32767) clipped++
    }

    const rmsVal = rms(samples)

    return new Map<string, number | null>([
      ['duration_seconds', samples.length / Math.max(1, sampleRate)],
      ['rms_dbfs', 20 * Math.log10(Math.max(rmsVal, f(1e-9)) / 32768.0)],
      ['peak_dbfs', 20 * Math.log10(Math.max(maxAbs, f(1e-9)) / 32768.0)],
      ['clipped_samples', clipped],
    ])
  },
}
