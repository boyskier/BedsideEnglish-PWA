// PWA-only learner-audio encoder (docs/DRIFT_LOG.md SRS-PORT): Android encodes kept learner
// takes as AAC-LC in an M4A container with MediaCodec/MediaMuxer. A browser has no portable AAC
// encoder (WebCodecs AudioEncoder AAC support is not available on every iOS Safari the PWA
// targets), so the PWA stores the same trimmed PCM16 mono as a RIFF/WAVE container. Paths and
// the take index keep Android's `take_<ms>.m4a` names so backups and deletion stay compatible;
// playback sniffs the container instead of trusting the extension.
import type { LearnerAudioEncoder } from './LearnerAudioStore'

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
}

/** PCM16 LE mono at [sampleRate] → a 44-byte-header WAV file. */
export function pcm16ToWav(pcm: Uint8Array, sampleRate: number): Uint8Array {
  const dataSize = pcm.length - (pcm.length % 2)
  const out = new Uint8Array(44 + dataSize)
  const view = new DataView(out.buffer)
  writeAscii(view, 0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeAscii(view, 8, 'WAVE')
  writeAscii(view, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeAscii(view, 36, 'data')
  view.setUint32(40, dataSize, true)
  out.set(pcm.subarray(0, dataSize), 44)
  return out
}

export const wavLearnerAudioEncoder: LearnerAudioEncoder = {
  encodeAacM4a: async (pcm, sampleRate) => pcm16ToWav(pcm, sampleRate),
}

/** The playable MIME type of stored clip bytes: WAV by its RIFF/WAVE header, else [fallback]. */
export function sniffAudioMimeType(bytes: Uint8Array, fallback: string): string {
  const tag = (o: number) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3])
  if (bytes.length >= 12 && tag(0) === 'RIFF' && tag(8) === 'WAVE') return 'audio/wav'
  return fallback
}
