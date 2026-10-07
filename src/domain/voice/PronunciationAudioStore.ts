// Port of voice/PronunciationAudioStore.kt — short-lived WAV spool for post-session pronunciation
// analysis. Android writes under Context.cacheDir; here the cache is an injected
// [PronunciationSpoolFiles] store keyed by the same relative paths
// ("pronunciation_analysis/session_7/turn_003.wav"). `File?` results become those paths.
import { PronunciationAudioQualityAnalyzer, type PronunciationAudioQuality } from '@/domain/analysis/PronunciationAudioQuality'
import { LearnerAudioStore } from './LearnerAudioStore'

export interface PronunciationSpoolFiles {
  write(relativePath: string, bytes: Uint8Array): Promise<void>
  /** `File.delete()` (no throw for a missing file). */
  delete(relativePath: string): Promise<boolean>
  /** `dir.exists()` */
  exists(relativePath: string): Promise<boolean>
  /** `dir.listFiles()` filtered to files: relative paths of the direct children that are files. */
  listFiles(relativeDir: string): Promise<string[] | null>
}

/** `data class SpoolResult(val file: File?, val quality: PronunciationAudioQuality)` */
export interface SpoolResult {
  readonly file: string | null
  readonly quality: PronunciationAudioQuality
}

const CACHE_DIR = 'pronunciation_analysis'
const MIN_PCM_BYTES = 3_200

function asciiBytes(s: string): number[] {
  return [...s].map((c) => c.charCodeAt(0) & 0x7f)
}

/** 44-byte little-endian RIFF/WAVE header for PCM16 mono at LearnerAudioStore.SAMPLE_RATE. */
function wavHeader(pcmBytes: number): Uint8Array {
  const buf = new Uint8Array(44)
  const view = new DataView(buf.buffer)
  let p = 0
  const put = (bytes: number[]) => { for (const b of bytes) buf[p++] = b }
  const putInt = (v: number) => { view.setInt32(p, v | 0, true); p += 4 }
  const putShort = (v: number) => { view.setInt16(p, v, true); p += 2 }
  put(asciiBytes('RIFF'))
  putInt(36 + pcmBytes)
  put(asciiBytes('WAVE'))
  put(asciiBytes('fmt '))
  putInt(16)
  putShort(1) // PCM
  putShort(1) // mono
  putInt(LearnerAudioStore.SAMPLE_RATE)
  putInt(LearnerAudioStore.SAMPLE_RATE * 2)
  putShort(2)
  putShort(16)
  put(asciiBytes('data'))
  putInt(pcmBytes)
  return buf
}

export class PronunciationAudioStore {
  constructor(private readonly files: PronunciationSpoolFiles) {}

  async saveTurn(sessionId: number, transcriptIndex: number, rawPcm: Uint8Array): Promise<string | null> {
    return (await this.spoolTurn(sessionId, transcriptIndex, rawPcm)).file
  }

  async spoolTurn(sessionId: number, transcriptIndex: number, rawPcm: Uint8Array): Promise<SpoolResult> {
    const maxBytes = LearnerAudioStore.SAMPLE_RATE * 2 * LearnerAudioStore.MAX_TURN_SECONDS
    const bounded = rawPcm.length > maxBytes ? rawPcm.slice(0, maxBytes) : rawPcm
    const pcm = LearnerAudioStore.trimEdgeSilence(bounded)
    const quality = PronunciationAudioQualityAnalyzer.analyze(pcm, LearnerAudioStore.SAMPLE_RATE)
    if (pcm.length < MIN_PCM_BYTES || !quality.accepted) return { file: null, quality }

    const output = `${this.sessionDirectory(sessionId)}/turn_${String(transcriptIndex).padStart(3, '0')}.wav`
    let file: string | null
    try {
      const bytes = new Uint8Array(44 + pcm.length)
      bytes.set(wavHeader(pcm.length), 0)
      bytes.set(pcm, 44)
      await this.files.write(output, bytes)
      file = output
    } catch {
      try { await this.files.delete(output) } catch { /* File.delete() never throws */ }
      file = null
    }
    return { file, quality }
  }

  async cleanupSession(sessionId: number): Promise<void> {
    const dir = this.sessionDirectory(sessionId)
    if (!(await this.files.exists(dir))) return
    // Targets are fixed children under cacheDir; avoid a broad recursive target.
    const children = await this.files.listFiles(dir)
    if (children != null) for (const child of children) await this.files.delete(child)
    await this.files.delete(dir)
  }

  private sessionDirectory(sessionId: number): string {
    return `${CACHE_DIR}/session_${Math.max(sessionId, 0)}`
  }

  /** Exposed for tests: the exact header bytes Android writes. */
  static wavHeader(pcmBytes: number): Uint8Array {
    return wavHeader(pcmBytes)
  }
}
