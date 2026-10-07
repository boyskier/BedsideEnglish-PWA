// Port of voice/MicLevel.kt — normalized 0f..1f loudness of a PCM16 LE mono chunk.
import { pcm16At } from './support'

/** RMS of 16-bit PCM that maps to a full-scale mic-level reading. */
export const MIC_LEVEL_FULL_SCALE = 6000.0

/**
 * Shared by the live-session meter and the push-to-talk recorder. Returns a Kotlin Float
 * (float32-rounded via Math.fround). (MicLevel.kt:20)
 */
export function pcm16MicLevel(pcm: Uint8Array): number {
  let index = 0
  let sumSquares = 0.0
  let count = 0
  while (index + 1 < pcm.length) {
    const sample = pcm16At(pcm, index)
    sumSquares += sample * sample
    count += 1
    index += 2
  }
  if (count === 0) return 0
  const rms = Math.sqrt(sumSquares / count)
  const normalized = Math.min(Math.max(rms / MIC_LEVEL_FULL_SCALE, 0.0), 1.0)
  return Math.fround(Math.sqrt(normalized))
}
