// Port of export/UserBackupManager.kt for the browser.
//
// Same archive, limits, checks, messages and progress stages as Android. Platform mapping:
//  - SAF picker Uri / MediaStore Downloads -> a BackupDestination (e.g. a File System Access handle
//    or an in-memory buffer the UI downloads); `openTruncating()` must replace the whole file and a
//    failed export calls `delete()` (DocumentsContract.deleteDocument).
//  - Restore source Uri -> the file's bytes (Uint8Array or Blob).
//  - `learner_audio/` directory -> the repository's learner-audio store; the live/staged directory
//    swap plus Room restore become one IndexedDB transaction (restoreUserBackupPayloadReplacingAudio).
//  - StatFs free space -> navigator.storage.estimate() (quota - usage), when available.
//  - Streams -> whole buffers (Web Crypto AES-GCM is one-shot), so an archive is held in memory.
import { BackupCrypto, type BackupCryptoRuntime } from './BackupCrypto'
import {
  SerializationException, UserBackupException, UserBackupFailure, UserBackupPayload, UserBackupStage,
  decodeUserBackupPayload, encodeUserBackupPayload, userBackupProgress,
  type UserBackupProgress, type UserBackupSummary,
} from './UserBackupModels'
import { DEFLATED, STORED, ZipInputStream, writeZip, type ZipWriteEntry } from './ZipStreams'
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { ktIsBlank } from '@/lib/kt'

/** One learner clip as the repository stores it (filesDir-relative path under learner_audio/). */
export interface BackupAudioFile {
  path: string
  bytes: ArrayBuffer | Uint8Array
  sizeBytes: number
}

/** The Repository calls this manager makes. */
export interface UserBackupRepositoryPort {
  createUserBackupPayload(exportedAt: string, appVersion: string, includesLearnerAudio: boolean): Promise<UserBackupPayload>
  /** Replace audio + tables atomically, then preferences (Repository.restoreUserBackupPayload). */
  restoreUserBackupPayloadReplacingAudio(payload: UserBackupPayload, audio: readonly { path: string; bytes: Uint8Array }[]): Promise<void>
}

export interface LearnerAudioSource {
  listAll(): Promise<BackupAudioFile[]>
}

export interface BackupWriter {
  write(bytes: Uint8Array): Promise<void>
  close(): Promise<void>
}

export interface BackupDestination {
  /** openTruncatingOutput: a writer that replaces the whole destination (never appends). */
  openTruncating(): Promise<BackupWriter>
  /** Remove a half-written destination after a failed export. */
  delete(): Promise<void>
}

/** A destination that keeps the archive in memory (for a download link / share sheet). */
export function memoryDestination(): BackupDestination & { bytes: Uint8Array | null } {
  const dest = {
    bytes: null as Uint8Array | null,
    async openTruncating(): Promise<BackupWriter> {
      const chunks: Uint8Array[] = []
      return {
        write: async (b: Uint8Array) => { chunks.push(b) },
        close: async () => {
          const out = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0))
          let o = 0
          for (const c of chunks) { out.set(c, o); o += c.length }
          dest.bytes = out
        },
      }
    },
    async delete() { dest.bytes = null },
  }
  return dest
}

export interface UserBackupManagerOptions {
  /** BuildConfig.VERSION_NAME */
  appVersion: string
  /** Wall clock for OffsetDateTime.now()/LocalDate.now()/ZIP entry times. */
  clock?: () => Date
  /** System.currentTimeMillis() for the progress throttle. */
  nowMs?: () => number
  /** StatFs(cacheDir).availableBytes analog; omitted or failing = unknown (no pre-check). */
  storageEstimate?: () => Promise<{ quota?: number; usage?: number }>
  crypto?: BackupCryptoRuntime
}

/** Rate-limits progress callbacks (one per 200 ms), always delivering forced reports. */
class ProgressThrottle {
  private lastReportedAt = 0
  constructor(private readonly report: (p: UserBackupProgress) => void, private readonly nowMs: () => number) {}

  offer(progress: UserBackupProgress): void {
    const now = this.nowMs()
    if (now - this.lastReportedAt < ProgressThrottle.MIN_INTERVAL_MS) return
    this.lastReportedAt = now
    this.report(progress)
  }

  force(progress: UserBackupProgress): void {
    this.lastReportedAt = this.nowMs()
    this.report(progress)
  }

  static readonly MIN_INTERVAL_MS = 200
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0')

/** Unguessable stand-in for Android's backup_restore_<UUID> staging folder name. */
const STAGING_DIR = `backup_restore_${'\u0000'}staging`

/** java.time.OffsetDateTime.now().toString() at millisecond precision. */
export function offsetDateTimeString(date: Date): string {
  const time = date.getSeconds() === 0 && date.getMilliseconds() === 0
    ? `${pad(date.getHours())}:${pad(date.getMinutes())}`
    : `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
      (date.getMilliseconds() === 0 ? '' : '.' + pad(date.getMilliseconds(), 3))
  const offsetMin = -date.getTimezoneOffset()
  const offset = offsetMin === 0
    ? 'Z'
    : (offsetMin > 0 ? '+' : '-') + pad(Math.trunc(Math.abs(offsetMin) / 60)) + ':' + pad(Math.abs(offsetMin) % 60)
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${time}${offset}`
}

function toBytes(b: ArrayBuffer | Uint8Array): Uint8Array {
  return b instanceof Uint8Array ? b : new Uint8Array(b)
}

export class UserBackupManager {
  static readonly MIME_TYPE = 'application/octet-stream'
  static readonly FILE_EXTENSION = 'bsebackup'
  static readonly MIN_PASSWORD_LENGTH = 8
  static readonly DATA_ENTRY = 'user-data.json'
  static readonly TRAILER_ENTRY = 'backup-complete'
  static readonly TRAILER_MARKER = 'BSEBACKUP-END'
  /** Android opens destinations only in these truncating modes; BackupDestination.openTruncating is the web equivalent. */
  static readonly TRUNCATING_WRITE_MODES: readonly string[] = ['wt', 'rwt']
  static readonly AUDIO_PREFIX = 'audio/'
  static readonly LEARNER_AUDIO_ROOT = 'learner_audio'
  static readonly MAX_JSON_BYTES = 64 * 1024 * 1024
  static readonly MAX_AUDIO_FILE_BYTES = 32 * 1024 * 1024
  static readonly MAX_TOTAL_AUDIO_BYTES = 1024 * 1024 * 1024
  static readonly MAX_AUDIO_FILES = 20_000
  static readonly FREE_SPACE_HEADROOM_BYTES = 64 * 1024 * 1024

  private readonly clock: () => Date
  private readonly nowMs: () => number

  constructor(
    private readonly repository: UserBackupRepositoryPort,
    private readonly audio: LearnerAudioSource,
    private readonly options: UserBackupManagerOptions,
  ) {
    this.clock = options.clock ?? (() => new Date())
    this.nowMs = options.nowMs ?? (() => Date.now())
  }

  /** UserBackupManager.exportTo. */
  async exportTo(
    destination: BackupDestination,
    password: string,
    includeAudio: boolean,
    onProgress: (p: UserBackupProgress) => void = () => {},
  ): Promise<UserBackupSummary> {
    UserBackupManager.requirePassword(password)
    const reporter = new ProgressThrottle(onProgress, this.nowMs)
    reporter.force(userBackupProgress(UserBackupStage.PREPARING))

    let payload = await this.repository.createUserBackupPayload(
      offsetDateTimeString(this.clock()), this.options.appVersion, includeAudio,
    )
    if (!includeAudio) {
      payload = {
        ...payload,
        sessions: payload.sessions.map((session) => ({ ...session, rawTranscript: UserBackupManager.removeAudioReferences(session.rawTranscript) })),
      }
    }

    const audioFiles = includeAudio ? await this.learnerAudioFiles() : []
    const totalAudioBytes = audioFiles.reduce((s, a) => s + a.sizeBytes, 0)
    if (audioFiles.length > UserBackupManager.MAX_AUDIO_FILES || totalAudioBytes > UserBackupManager.MAX_TOTAL_AUDIO_BYTES ||
      audioFiles.some((a) => a.sizeBytes > UserBackupManager.MAX_AUDIO_FILE_BYTES)) {
      throw new UserBackupException(UserBackupFailure.TOO_MUCH_AUDIO, 'Saved audio is too large to back up')
    }

    let completed = false
    let destinationOpened = false
    try {
      const output = await destination.openTruncating()
      destinationOpened = true
      reporter.force(userBackupProgress(UserBackupStage.WRITING_DATA, { totalFiles: audioFiles.length }))
      const json = new TextEncoder().encode(encodeUserBackupPayload(payload))
      if (json.length > UserBackupManager.MAX_JSON_BYTES) {
        throw new UserBackupException(UserBackupFailure.TOO_LARGE, 'Backup data is too large to write')
      }
      const entries: ZipWriteEntry[] = [{ name: UserBackupManager.DATA_ENTRY, data: json, method: DEFLATED }]
      // Learner audio is already-compressed; store it rather than deflate it.
      let filesDone = 0
      let bytesDone = 0
      for (const a of audioFiles) {
        const relative = a.path.slice(UserBackupManager.LEARNER_AUDIO_ROOT.length + 1)
        entries.push({ name: UserBackupManager.AUDIO_PREFIX + relative, data: toBytes(a.bytes), method: STORED })
        filesDone += 1
        bytesDone += a.sizeBytes
        const step = userBackupProgress(UserBackupStage.WRITING_AUDIO, {
          completedFiles: filesDone, totalFiles: audioFiles.length, completedBytes: bytesDone, totalBytes: totalAudioBytes,
        })
        if (filesDone === audioFiles.length) reporter.force(step)
        else reporter.offer(step)
      }
      // Last entry, so a stream that stopped early can never look complete.
      entries.push({ name: UserBackupManager.TRAILER_ENTRY, data: new TextEncoder().encode(UserBackupManager.TRAILER_MARKER), method: DEFLATED })
      const zip = await writeZip(entries, this.clock())
      const encrypted = await BackupCrypto.encrypt(password, zip, this.options.crypto)
      await output.write(encrypted)
      await output.close()
      completed = true
      return {
        sessionCount: payload.sessions.length,
        errorItemCount: payload.errorItems.length,
        listeningAttemptCount: payload.listeningAttempts.length,
        commitmentCount: payload.commitments.length,
        audioFileCount: audioFiles.length,
      }
    } catch (error) {
      // Whatever the picker created is empty or half-written; remove it so a learner never keeps a
      // .bsebackup that looks real and cannot be restored.
      if (!completed && destinationOpened) {
        try { await destination.delete() } catch { /* runCatching */ }
      }
      throw error
    }
  }

  /** Export into memory and return the archive bytes (the web stand-in for exportToDownloads). */
  async exportToBytes(password: string, includeAudio: boolean, onProgress?: (p: UserBackupProgress) => void): Promise<{ bytes: Uint8Array; summary: UserBackupSummary; fileName: string }> {
    const dest = memoryDestination()
    const summary = await this.exportTo(dest, password, includeAudio, onProgress)
    return { bytes: dest.bytes!, summary, fileName: this.defaultFileName() }
  }

  /** UserBackupManager.restoreFrom. */
  async restoreFrom(
    source: Uint8Array | Blob,
    password: string,
    onProgress: (p: UserBackupProgress) => void = () => {},
  ): Promise<UserBackupSummary> {
    UserBackupManager.requirePassword(password)
    const reporter = new ProgressThrottle(onProgress, this.nowMs)
    reporter.force(userBackupProgress(UserBackupStage.PREPARING))
    const size = source instanceof Uint8Array ? source.length : source.size
    await this.requireRestoreSpace(size)
    const bytes = source instanceof Uint8Array ? source : new Uint8Array(await source.arrayBuffer())

    let payload: UserBackupPayload | null = null
    let audioFileCount = 0
    let expandedBytes = 0
    let sawTrailer = false
    const staged = new Map<string, Uint8Array>()
    await BackupCrypto.decrypt(bytes, password, (decrypted) => {
      const zip = new ZipInputStream(decrypted)
      const seenEntries = new Set<string>()
      for (;;) {
        const entry = zip.nextEntry()
        if (entry == null) break
        const name = entry.name.replace(/\\/g, '/')
        if (seenEntries.has(name)) throw new UserBackupException(UserBackupFailure.DAMAGED, 'Duplicate backup entry')
        seenEntries.add(name)
        if (entry.isDirectory && !name.startsWith(UserBackupManager.AUDIO_PREFIX)) {
          throw new UserBackupException(UserBackupFailure.DAMAGED, 'Invalid backup entry')
        }
        if (name === UserBackupManager.DATA_ENTRY) {
          reporter.force(userBackupProgress(UserBackupStage.READING_DATA))
          const json = zip.readEntry(UserBackupManager.MAX_JSON_BYTES, () => {
            throw new UserBackupException(UserBackupFailure.TOO_LARGE, 'Backup data is too large to read')
          })
          payload = decodeUserBackupPayload(new TextDecoder('utf-8').decode(json))
        } else if (name === UserBackupManager.TRAILER_ENTRY) {
          sawTrailer = true
        } else if (name.startsWith(UserBackupManager.AUDIO_PREFIX) && !entry.isDirectory) {
          const relative = name.slice(UserBackupManager.AUDIO_PREFIX.length)
          const target = UserBackupManager.safeAudioTarget(relative)
          const data = zip.readEntry(UserBackupManager.MAX_AUDIO_FILE_BYTES, () => {
            throw new UserBackupException(UserBackupFailure.TOO_MUCH_AUDIO, 'Backup entry is too large')
          })
          staged.set(target, data)
          expandedBytes += data.length
          if (expandedBytes > UserBackupManager.MAX_TOTAL_AUDIO_BYTES) {
            throw new UserBackupException(UserBackupFailure.TOO_MUCH_AUDIO, 'Backup audio is too large')
          }
          audioFileCount += 1
          if (audioFileCount > UserBackupManager.MAX_AUDIO_FILES) {
            throw new UserBackupException(UserBackupFailure.TOO_MUCH_AUDIO, 'Backup contains too many audio files')
          }
          reporter.offer(userBackupProgress(UserBackupStage.READING_AUDIO, { completedFiles: audioFileCount, completedBytes: expandedBytes }))
        } else if (entry.isDirectory) {
          // audio/ folder entries carry nothing
        } else {
          throw new UserBackupException(UserBackupFailure.NEWER_VERSION, 'Unknown backup entry')
        }
        zip.closeEntry()
      }
    }, this.options.crypto)

    const restored = payload as UserBackupPayload | null
    if (restored == null) throw new UserBackupException(UserBackupFailure.DAMAGED, 'Backup data is missing')
    if (restored.formatVersion > UserBackupPayload.CURRENT_FORMAT_VERSION) {
      throw new UserBackupException(UserBackupFailure.NEWER_VERSION, 'This backup was created by a newer app version')
    }
    if (restored.formatVersion < 1) {
      throw new UserBackupException(UserBackupFailure.DAMAGED, 'Unsupported backup format')
    }
    if (restored.formatVersion >= UserBackupPayload.TRAILER_FORMAT_VERSION && !sawTrailer) {
      throw new UserBackupException(UserBackupFailure.DAMAGED, 'This backup file is incomplete and cannot be restored')
    }
    if (!restored.includesLearnerAudio && audioFileCount > 0) {
      throw new UserBackupException(UserBackupFailure.DAMAGED, 'Backup audio metadata is inconsistent')
    }
    reporter.force(userBackupProgress(UserBackupStage.APPLYING))
    const audio = restored.includesLearnerAudio
      ? [...staged.entries()].map(([path, data]) => ({ path, bytes: data }))
      : []
    await this.repository.restoreUserBackupPayloadReplacingAudio(restored, audio)
    return {
      sessionCount: restored.sessions.length,
      errorItemCount: restored.errorItems.length,
      listeningAttemptCount: restored.listeningAttempts.length,
      commitmentCount: restored.commitments.length,
      audioFileCount,
    }
  }

  /** "bedside-english-<LocalDate.now()>.bsebackup" */
  defaultFileName(): string {
    const d = this.clock()
    return `bedside-english-${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.${UserBackupManager.FILE_EXTENSION}`
  }

  static requirePassword(password: string): void {
    if (password.length < UserBackupManager.MIN_PASSWORD_LENGTH) {
      throw new UserBackupException(
        UserBackupFailure.WEAK_PASSWORD,
        `Backup password must contain at least ${UserBackupManager.MIN_PASSWORD_LENGTH} characters`,
      )
    }
  }

  /** Refuse a restore that plainly cannot fit (about twice the archive plus headroom). */
  private async requireRestoreSpace(documentBytes: number): Promise<void> {
    if (!(documentBytes > 0)) return
    const estimate = this.options.storageEstimate
    if (!estimate) return
    let available: number
    try {
      const e = await estimate()
      if (e.quota == null) return
      available = e.quota - (e.usage ?? 0)
    } catch {
      return
    }
    if (available < documentBytes * 2 + UserBackupManager.FREE_SPACE_HEADROOM_BYTES) {
      throw new UserBackupException(UserBackupFailure.NOT_ENOUGH_SPACE, 'Not enough free space on this device to restore the backup')
    }
  }

  private async learnerAudioFiles(): Promise<BackupAudioFile[]> {
    const root = UserBackupManager.LEARNER_AUDIO_ROOT + '/'
    return (await this.audio.listAll())
      .filter((a) => a.path.startsWith(root))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  }

  /**
   * safeAudioTarget: the live path "learner_audio/<relative>" for an archive entry, rejecting a
   * blank name and anything whose canonical form leaves learner_audio/.
   */
  static safeAudioTarget(relative: string): string {
    if (ktIsBlank(relative)) throw new UserBackupException(UserBackupFailure.DAMAGED, 'Invalid audio path')
    // File(stagedAudio, relative).canonicalFile must stay under stagedAudio = <cache>/backup_restore_<uuid>/audio.
    const root = [STAGING_DIR, 'audio']
    const path = [...root]
    for (const part of relative.split('/')) {
      if (part === '' || part === '.') continue
      if (part === '..') { if (path.length > 0) path.pop(); continue }
      path.push(part)
    }
    const inside = path.length > root.length && path[0] === root[0] && path[1] === root[1]
    if (!inside) throw new UserBackupException(UserBackupFailure.DAMAGED, 'Unsafe audio path')
    return UserBackupManager.LEARNER_AUDIO_ROOT + '/' + path.slice(root.length).join('/')
  }

  /** Strip learner_audio_path / learner_audio_duration_ms from every object in a transcript. */
  static removeAudioReferences(rawTranscript: string): string {
    try {
      const array = new JSONArray(rawTranscript)
      for (let index = 0; index < array.length(); index++) UserBackupManager.removeAudioKeys(array.opt(index))
      return array.toString()
    } catch {
      try {
        const obj = new JSONObject(rawTranscript)
        UserBackupManager.removeAudioKeys(obj)
        return obj.toString()
      } catch {
        return rawTranscript
      }
    }
  }

  private static removeAudioKeys(value: unknown): void {
    if (value instanceof JSONObject) {
      value.remove('learner_audio_path')
      value.remove('learner_audio_duration_ms')
      for (const k of [...value.keys()]) UserBackupManager.removeAudioKeys(value.opt(k))
    } else if (value instanceof JSONArray) {
      for (let index = 0; index < value.length(); index++) UserBackupManager.removeAudioKeys(value.opt(index))
    }
  }
}

export { SerializationException }
