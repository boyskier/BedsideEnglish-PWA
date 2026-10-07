// Port of voice/LearnerAudioStore.kt — learner-only turn clips.
//
// The Android class writes AAC/M4A files under Context.filesDir with MediaCodec + MediaMuxer.
// Neither exists in a browser, so both are behind injected interfaces:
//   - [LearnerAudioFiles]: an app-private blob store keyed by the same relative paths Android
//     stores in transcripts ("learner_audio/session_12/turn_003.m4a"), e.g. IndexedDB/OPFS.
//   - [LearnerAudioEncoder]: PCM16 mono 16 kHz -> AAC-LC M4A at BIT_RATE (e.g. WebCodecs
//     AudioEncoder + an MP4 muxer in the browser runtime).
// Everything else — bounding, edge-silence trimming, directory naming, path containment and the
// transcript-driven delete — is ported line by line. Methods that touched the file system are async.
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { ktIsBlank, orEmpty } from '@/lib/kt'
import { javaStringHash } from '@/lib/orgjson'
import { pcm16At } from './support'

/** `data class LearnerAudioClip(val relativePath: String, val durationMs: Long)` */
export interface LearnerAudioClip {
  readonly relativePath: string
  readonly durationMs: number
}

/** App-private storage rooted at the equivalent of `Context.filesDir`. Paths use '/'. */
export interface LearnerAudioFiles {
  /** Write (create or replace) a file; parent "directories" are implicit. */
  write(relativePath: string, bytes: Uint8Array): Promise<void>
  /** `File.delete()`; returns whether something was deleted. Must not throw for a missing file. */
  delete(relativePath: string): Promise<boolean>
  /** `File.isFile` for a normalized relative path. */
  isFile(relativePath: string): Promise<boolean>
}

/** The MediaCodec/MediaMuxer pipeline: PCM16 LE mono -> AAC-LC in an MPEG-4 container. */
export interface LearnerAudioEncoder {
  encodeAacM4a(pcm: Uint8Array, sampleRate: number, bitRate: number): Promise<Uint8Array>
}

const SAMPLE_RATE = 16_000
const BIT_RATE = 32_000
const MAX_TURN_SECONDS = 120
const BYTES_PER_SAMPLE = 2
const AUDIO_DIR = 'learner_audio'
const DRILL_DIR = 'drills'
const SILENCE_FRAME_MS = 20
const SILENCE_RMS_THRESHOLD = 120.0
const EDGE_PADDING_MS = 180

/** (LearnerAudioStore.kt:32) */
function trimEdgeSilence(pcm: Uint8Array): Uint8Array {
  const usableSize = pcm.length - (pcm.length % BYTES_PER_SAMPLE)
  if (usableSize <= 0) return new Uint8Array(0)
  const samplesPerFrame = Math.trunc(SAMPLE_RATE * SILENCE_FRAME_MS / 1_000)
  const bytesPerFrame = samplesPerFrame * BYTES_PER_SAMPLE
  const paddingBytes = Math.trunc(SAMPLE_RATE * EDGE_PADDING_MS / 1_000) * BYTES_PER_SAMPLE
  let firstVoiced = -1
  let lastVoicedEnd = -1
  let frameStart = 0
  while (frameStart < usableSize) {
    const frameEnd = Math.min(usableSize, frameStart + bytesPerFrame)
    let sumSquares = 0
    let samples = 0
    let index = frameStart
    while (index + 1 < frameEnd) {
      const sample = pcm16At(pcm, index)
      sumSquares += sample * sample
      samples += 1
      index += 2
    }
    const rms = samples === 0 ? 0.0 : Math.sqrt(sumSquares / samples)
    if (rms >= SILENCE_RMS_THRESHOLD) {
      if (firstVoiced < 0) firstVoiced = frameStart
      lastVoicedEnd = frameEnd
    }
    frameStart = frameEnd
  }
  if (firstVoiced < 0) return new Uint8Array(0)
  const s0 = Math.max(firstVoiced - paddingBytes, 0)
  const start = s0 - (s0 % 2)
  const e0 = Math.min(lastVoicedEnd + paddingBytes, usableSize)
  const end = e0 - (e0 % 2)
  return pcm.slice(start, end)
}

/** Readable prefix + `Integer.toHexString(slotId.hashCode())`. (LearnerAudioStore.kt:71) */
function slotDirName(slotId: string): string {
  const readable = trimChar(slotId.toLowerCase().replace(/[^a-z0-9]+/g, '_'), '_').slice(0, 40)
  const suffix = (javaStringHash(slotId) >>> 0).toString(16)
  return readable.length === 0 ? `slot_${suffix}` : `${readable}_${suffix}`
}

function trimChar(s: string, ch: string): string {
  let a = 0
  let b = s.length
  while (a < b && s[a] === ch) a++
  while (b > a && s[b - 1] === ch) b--
  return s.slice(a, b)
}

/** `File(filesDir, relativePath).canonicalFile` relative to filesDir, or null when it escapes it. */
function canonicalRelative(relativePath: string): string | null {
  const parts: string[] = []
  for (const seg of relativePath.split(/[\\/]+/)) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (parts.length === 0) return null
      parts.pop()
      continue
    }
    parts.push(seg)
  }
  return parts.join('/')
}

export class LearnerAudioStore {
  static readonly SAMPLE_RATE = SAMPLE_RATE
  static readonly BIT_RATE = BIT_RATE
  static readonly MAX_TURN_SECONDS = MAX_TURN_SECONDS
  static readonly trimEdgeSilence = trimEdgeSilence
  static readonly slotDirName = slotDirName

  constructor(
    private readonly files: LearnerAudioFiles,
    private readonly encoder: LearnerAudioEncoder,
    private readonly nowMillis: () => number = () => Date.now(),
  ) {}

  async saveTurn(sessionId: number, transcriptIndex: number, rawPcm: Uint8Array): Promise<LearnerAudioClip | null> {
    const maxBytes = SAMPLE_RATE * BYTES_PER_SAMPLE * MAX_TURN_SECONDS
    const bounded = rawPcm.length > maxBytes ? rawPcm.slice(0, maxBytes) : rawPcm
    const pcm = trimEdgeSilence(bounded)
    if (pcm.length === 0) return null

    const output = `${AUDIO_DIR}/session_${sessionId}/turn_${String(transcriptIndex).padStart(3, '0')}.m4a`
    return this.encodeTo(pcm, output)
  }

  /** One practice take for a drill slot (Say It listen-and-repeat), named by [recordedAt]. */
  async saveDrillTake(slotId: string, rawPcm: Uint8Array, recordedAt: number = this.nowMillis()): Promise<LearnerAudioClip | null> {
    if (ktIsBlank(slotId)) return null
    const maxBytes = SAMPLE_RATE * BYTES_PER_SAMPLE * MAX_TURN_SECONDS
    const bounded = rawPcm.length > maxBytes ? rawPcm.slice(0, maxBytes) : rawPcm
    const pcm = trimEdgeSilence(bounded)
    if (pcm.length === 0) return null

    const output = `${AUDIO_DIR}/${DRILL_DIR}/${slotDirName(slotId)}/take_${recordedAt}.m4a`
    return this.encodeTo(pcm, output)
  }

  private async encodeTo(pcm: Uint8Array, output: string): Promise<LearnerAudioClip | null> {
    try {
      const encoded = await this.encoder.encodeAacM4a(pcm, SAMPLE_RATE, BIT_RATE)
      await this.files.write(output, encoded)
      return {
        relativePath: output,
        durationMs: Math.trunc(Math.trunc(pcm.length / BYTES_PER_SAMPLE) * 1_000 / SAMPLE_RATE),
      }
    } catch {
      try { await this.files.delete(output) } catch { /* output.delete() never throws */ }
      return null
    }
  }

  /** Delete one clip by its stored relative path (containment-checked by [resolve]). */
  async deleteClip(relativePath: string): Promise<void> {
    const resolved = await this.resolve(relativePath)
    if (resolved != null) await this.files.delete(resolved)
  }

  /** The canonical relative path of an existing file under `learner_audio/`, else null. */
  async resolve(relativePath: string): Promise<string | null> {
    if (ktIsBlank(relativePath)) return null
    try {
      const root = AUDIO_DIR
      const candidate = canonicalRelative(relativePath)
      if (candidate == null) return null
      if (!candidate.startsWith(root + '/')) return null
      return (await this.files.isFile(candidate)) ? candidate : null
    } catch {
      return null
    }
  }

  async deleteAudioReferencedBy(rawTranscript: string): Promise<void> {
    try {
      const turns = new JSONArray(ktIsBlank(rawTranscript) ? '[]' : rawTranscript)
      for (let index = 0; index < turns.length(); index++) {
        const turn: JSONObject | null = turns.optJSONObject(index)
        const path = orEmpty(turn?.optString('learner_audio_path'))
        const resolved = await this.resolve(path)
        if (resolved != null) await this.files.delete(resolved)
      }
    } catch {
      // runCatching { ... }
    }
  }
}
