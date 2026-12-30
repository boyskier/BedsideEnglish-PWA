// IndexedDB implementation of the voice port's `LearnerAudioFiles` (src/domain/voice/LearnerAudioStore.ts):
// learner clips live in the `learner_audio` store instead of files under Android's
// `filesDir/learner_audio/`. Records are keyed by the same filesDir-relative path Android writes
// into a transcript turn's `learner_audio_path` ("learner_audio/session_7/turn_000.m4a"), so
// transcripts, `.bsebackup` audio entries ("audio/session_7/turn_000.m4a") and deletion stay
// compatible. Transcript-driven deletion/containment logic stays in LearnerAudioStore.
import { WebStores, openTransaction, promisifyRequest, transactionDone } from './db'
import type { LearnerAudioFiles } from '@/domain/voice/LearnerAudioStore'

export const AUDIO_DIR = 'learner_audio'

export interface LearnerAudioRecord {
  /** filesDir-relative, canonical ("learner_audio/…"). */
  path: string
  bytes: ArrayBuffer
  mimeType: string
  /** Session id parsed from "learner_audio/session_<id>/…", null for drill takes. */
  sessionId: number | null
  sizeBytes: number
}

/**
 * java.io.File(filesDir, relativePath).canonicalFile relative to filesDir, or null when it escapes
 * filesDir. '/' is the only separator on Android; a leading "/" is appended to the parent by
 * File(parent, child), so it is not an escape.
 */
export function canonicalRelativePath(relativePath: string): string | null {
  const out: string[] = []
  for (const part of relativePath.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (out.length === 0) return null
      out.pop()
      continue
    }
    out.push(part)
  }
  return out.join('/')
}

/** Containment rule of LearnerAudioStore.resolve: canonical path strictly inside learner_audio/. */
export function containedAudioPath(relativePath: string): string | null {
  const canonical = canonicalRelativePath(relativePath)
  if (canonical == null || !canonical.startsWith(AUDIO_DIR + '/')) return null
  return canonical
}

function sessionIdOf(path: string): number | null {
  const m = /^learner_audio\/session_(-?\d+)\//.exec(path)
  return m ? Number(m[1]) : null
}

function toArrayBuffer(bytes: ArrayBuffer | Uint8Array): ArrayBuffer {
  return bytes instanceof Uint8Array
    ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    : bytes
}

export class LearnerAudioBlobStore implements LearnerAudioFiles {
  constructor(private readonly db: IDBDatabase) {}

  static record(path: string, bytes: ArrayBuffer | Uint8Array, mimeType: string = LearnerAudioBlobStore.mimeTypeFor(path)): LearnerAudioRecord {
    const buffer = toArrayBuffer(bytes)
    return { path, bytes: buffer, mimeType, sessionId: sessionIdOf(path), sizeBytes: buffer.byteLength }
  }

  /** MIME type for a clip, from its extension. */
  static mimeTypeFor(path: string): string {
    const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
    switch (ext) {
      case 'm4a': case 'mp4': case 'aac': return 'audio/mp4'
      case 'webm': return 'audio/webm'
      case 'ogg': case 'oga': return 'audio/ogg'
      case 'wav': return 'audio/wav'
      default: return 'application/octet-stream'
    }
  }

  /** LearnerAudioFiles.write: create or replace one clip under learner_audio/. */
  async write(relativePath: string, bytes: Uint8Array, mimeType?: string): Promise<void> {
    const path = containedAudioPath(relativePath)
    if (path == null) throw new Error(`Learner audio path outside ${AUDIO_DIR}/: ${relativePath}`)
    const tx = await openTransaction(this.db, [WebStores.LEARNER_AUDIO], 'readwrite')
    const done = transactionDone(tx)
    tx.objectStore(WebStores.LEARNER_AUDIO).put(LearnerAudioBlobStore.record(path, bytes, mimeType))
    await done
  }

  /** LearnerAudioFiles.delete (File.delete): true when something was deleted; never throws for a miss. */
  async delete(relativePath: string): Promise<boolean> {
    const path = canonicalRelativePath(relativePath)
    if (path == null) return false
    const tx = await openTransaction(this.db, [WebStores.LEARNER_AUDIO], 'readwrite')
    const done = transactionDone(tx)
    const store = tx.objectStore(WebStores.LEARNER_AUDIO)
    const existed = (await promisifyRequest(store.count(path))) > 0
    if (existed) store.delete(path)
    await done
    return existed
  }

  /** LearnerAudioFiles.isFile */
  async isFile(relativePath: string): Promise<boolean> {
    const path = canonicalRelativePath(relativePath)
    if (path == null) return false
    const tx = await openTransaction(this.db, [WebStores.LEARNER_AUDIO], 'readonly')
    return (await promisifyRequest(tx.objectStore(WebStores.LEARNER_AUDIO).count(path))) > 0
  }

  /** The stored clip, or null (playback). */
  async read(relativePath: string): Promise<LearnerAudioRecord | null> {
    const path = canonicalRelativePath(relativePath)
    if (path == null) return null
    const tx = await openTransaction(this.db, [WebStores.LEARNER_AUDIO], 'readonly')
    const rec = await promisifyRequest(tx.objectStore(WebStores.LEARNER_AUDIO).get(path))
    return (rec as LearnerAudioRecord | undefined) ?? null
  }

  /** Every stored clip, in path order (UserBackupManager.learnerAudioFiles). */
  async listAll(): Promise<LearnerAudioRecord[]> {
    const tx = await openTransaction(this.db, [WebStores.LEARNER_AUDIO], 'readonly')
    return (await promisifyRequest(tx.objectStore(WebStores.LEARNER_AUDIO).getAll())) as LearnerAudioRecord[]
  }

  /**
   * Replace every clip with [records] inside an existing transaction that includes the
   * learner_audio store (the restore's live/staged directory swap, done atomically).
   */
  static replaceAllIn(tx: IDBTransaction, records: readonly LearnerAudioRecord[]): void {
    const store = tx.objectStore(WebStores.LEARNER_AUDIO)
    store.clear()
    for (const r of records) store.put(r)
  }
}
