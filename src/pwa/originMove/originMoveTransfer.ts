// PWA-ONLY origin move: the data half and the two handshake controllers (see originMoveProtocol.ts).
// No React. Windows, timers and storage are injected so the handshake is testable without a browser.
import { UserBackupManager } from '@/domain/export/UserBackupManager'
import type { Repository } from '@/data/Repository'
import {
  READY_INTERVAL_MS, READY_TIMEOUT_MS, MOVE_PROTOCOL_VERSION, asEmptyMessage, asPackageMessage, asReadyMessage, asResultMessage,
  emptyMessage, moveUrl, randomToken, readyMessage, resultMessage,
  type MoveLanguage, type MoveOrigins, type PackageMessage,
} from './originMoveProtocol'

export interface MoveCounts { sessions: number; audioFiles: number }

/** What a move needs from local storage. */
export interface MoveDataPort {
  exportBackup(password: string): Promise<MoveCounts & { bytes: Uint8Array }>
  restoreBackup(bytes: Uint8Array, password: string): Promise<MoveCounts>
  readSecrets(): [string, string][]
  writeSecrets(entries: readonly (readonly [string, string])[]): Promise<void>
  savedSessionCount(): Promise<number>
}

export function repositoryMoveDataPort(repo: Repository, options: {
  storageEstimate?: () => Promise<{ quota?: number; usage?: number }>
} = {}): MoveDataPort {
  const manager = () => new UserBackupManager(repo, repo.learnerAudioFiles, {
    appVersion: '0.1.0-pwa',
    storageEstimate: options.storageEstimate,
  })
  return {
    async exportBackup(password) {
      // Learner clips go along: the move is the learner's whole history, not a slimmed copy.
      const { bytes, summary } = await manager().exportToBytes(password, true)
      return { bytes, sessions: summary.sessionCount, audioFiles: summary.audioFileCount }
    },
    async restoreBackup(bytes, password) {
      const summary = await manager().restoreFrom(bytes, password)
      return { sessions: summary.sessionCount, audioFiles: summary.audioFileCount }
    },
    readSecrets: () => repo.secretSettingsForOriginMove(),
    writeSecrets: (entries) => repo.importSecretSettingsFromOriginMove(entries),
    savedSessionCount: () => repo.savedSessionCountForOriginMove(),
  }
}

/** Build the package the old origin hands over (one-time password, never reused). */
export async function buildMovePackage(port: MoveDataPort, sid: string, random?: (n: number) => Uint8Array): Promise<PackageMessage> {
  const password = randomToken(24, random)
  const exported = await port.exportBackup(password)
  // A standalone ArrayBuffer of exactly the archive, so it can be transferred.
  const backup = exported.bytes.slice().buffer as ArrayBuffer
  return {
    type: 'bse-move/package', v: MOVE_PROTOCOL_VERSION, sid, backup, password,
    secrets: port.readSecrets(), sessions: exported.sessions, audioFiles: exported.audioFiles,
  }
}

/** True when this origin has no saved sessions and no API keys. */
export async function hasNothingToMove(port: MoveDataPort): Promise<boolean> {
  return (await port.savedSessionCount()) === 0 && port.readSecrets().length === 0
}

/** Apply a received package: history first (atomic restore), then API keys. */
export async function applyMovePackage(port: MoveDataPort, pkg: PackageMessage): Promise<MoveCounts> {
  const counts = await port.restoreBackup(new Uint8Array(pkg.backup), pkg.password)
  if (pkg.secrets.length > 0) await port.writeSecrets(pkg.secrets)
  return counts
}

// ── Window plumbing ─────────────────────────────────────────────────────────

export interface MessageTarget {
  postMessage(message: unknown, targetOrigin: string, transfer?: Transferable[]): void
}
export interface PopupWindow extends MessageTarget {
  readonly closed: boolean
  close(): void
}
export interface MoveMessageEvent { data: unknown; origin: string; source: unknown }
export interface MoveHost {
  open(url: string): PopupWindow | null
  addMessageListener(listener: (e: MoveMessageEvent) => void): () => void
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
  setInterval(fn: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
}

export function browserMoveHost(win: Window = window): MoveHost {
  return {
    // No "noopener": the receiver must be able to answer through window.opener.
    open: (url) => win.open(url, '_blank') as PopupWindow | null,
    addMessageListener(listener) {
      const handler = (e: MessageEvent) => listener({ data: e.data, origin: e.origin, source: e.source })
      win.addEventListener('message', handler)
      return () => win.removeEventListener('message', handler)
    },
    setTimeout: (fn, ms) => win.setTimeout(fn, ms),
    clearTimeout: (h) => win.clearTimeout(h as number),
    setInterval: (fn, ms) => win.setInterval(fn, ms),
    clearInterval: (h) => win.clearInterval(h as number),
  }
}

// ── Sender (old origin) ─────────────────────────────────────────────────────

export type SenderState =
  | { kind: 'idle' }
  /** The browser refused to open the new window. */
  | { kind: 'popup_blocked' }
  /** New window open; preparing data / waiting for it to load. */
  | { kind: 'connecting' }
  /** No READY within READY_TIMEOUT_MS (still listening; a late READY continues the move). */
  | { kind: 'no_connection' }
  /** Package delivered; the new window is restoring (or asking before replacing its data). */
  | { kind: 'delivered'; counts: MoveCounts }
  | { kind: 'done'; counts: MoveCounts }
  | { kind: 'failed'; reason: string }
  /** The new window was closed before it reported back. */
  | { kind: 'closed' }
  /** Pull mode: nothing stored here to move; the new window was told so. */
  | { kind: 'empty' }

export class MoveSender {
  private state: SenderState = { kind: 'idle' }
  private cleanups: (() => void)[] = []

  constructor(private readonly deps: {
    host: MoveHost
    origins: MoveOrigins
    base: string
    lang: MoveLanguage
    port: MoveDataPort
    onState: (s: SenderState) => void
    random?: (n: number) => Uint8Array
    /**
     * Pull mode: the new-origin window that opened this page (window.opener) and the session id
     * it chose. The sender then answers that window instead of opening one, so no tap is needed.
     */
    peer?: { window: PopupWindow; sid: string }
  }) {}

  get current(): SenderState { return this.state }

  private set(s: SenderState): void {
    this.state = s
    this.deps.onState(s)
  }

  /** Call from the tap itself: browsers only allow window.open inside a user gesture (push mode). */
  start(): void {
    this.dispose()
    const { host, origins, base, lang, port, peer } = this.deps
    const sid = peer?.sid ?? randomToken(18, this.deps.random)
    const popup = peer?.window ?? host.open(moveUrl(origins.to, base, 'receive', lang, sid))
    if (popup == null) { this.set({ kind: 'popup_blocked' }); return }
    this.set({ kind: 'connecting' })

    let delivered = false
    let finished = false
    // Pull mode only: an empty old origin answers "nothing here" instead of a backup, so a restore
    // never replaces what the learner already set up at the new address with defaults.
    const packaging: Promise<PackageMessage | null> = (peer ? hasNothingToMove(port) : Promise.resolve(false))
      .then((empty) => (empty ? null : buildMovePackage(port, sid, this.deps.random)))
    packaging.catch(() => {
      if (finished) return
      finished = true
      // Never close the learner's new-origin tab in pull mode: it is their app, not our popup.
      if (!peer) { try { popup.close() } catch { /* already gone */ } }
      this.set({ kind: 'failed', reason: 'export_failed' })
    })

    this.cleanups.push(host.addMessageListener((e) => {
      if (e.origin !== origins.to || e.source !== popup || finished) return
      if (asReadyMessage(e.data, sid) && !delivered) {
        delivered = true
        void packaging.then((pkg) => {
          if (finished) return
          if (pkg == null) {
            finished = true
            popup.postMessage(emptyMessage(sid), origins.to)
            this.set({ kind: 'empty' })
            return
          }
          const counts = { sessions: pkg.sessions, audioFiles: pkg.audioFiles }
          popup.postMessage(pkg, origins.to, [pkg.backup])
          this.set({ kind: 'delivered', counts })
        }, () => { /* reported by packaging.catch */ })
        return
      }
      const result = asResultMessage(e.data, sid)
      if (result) {
        finished = true
        this.set(result.ok
          ? { kind: 'done', counts: { sessions: result.sessions, audioFiles: result.audioFiles } }
          : { kind: 'failed', reason: result.reason ?? 'restore_failed' })
      }
    }))

    const timeout = host.setTimeout(() => {
      if (!delivered && !finished) this.set({ kind: 'no_connection' })
    }, READY_TIMEOUT_MS)
    this.cleanups.push(() => host.clearTimeout(timeout))

    const poll = host.setInterval(() => {
      if (popup.closed && !finished) {
        finished = true
        this.set({ kind: 'closed' })
      }
    }, 1000)
    this.cleanups.push(() => host.clearInterval(poll))
  }

  dispose(): void {
    for (const c of this.cleanups.splice(0)) c()
  }
}

// ── Receiver (new origin) ───────────────────────────────────────────────────

export type ReceiverState =
  /** Opened without the old app (no opener / no session id): show the restore help instead. */
  | { kind: 'no_opener' }
  | { kind: 'waiting' }
  /** This origin already has history; the learner decides before anything is replaced. */
  | { kind: 'confirm_replace'; existingSessions: number; incoming: MoveCounts }
  | { kind: 'applying' }
  | { kind: 'done'; counts: MoveCounts }
  | { kind: 'declined' }
  | { kind: 'failed'; reason: string }
  /** The old app never sent data. */
  | { kind: 'timeout' }
  /** The old address had nothing to move (pull mode). Nothing was changed here. */
  | { kind: 'empty' }

/** How long the receiver waits for the package (export of many clips can take a while). */
export const PACKAGE_TIMEOUT_MS = 120_000

export class MoveReceiver {
  private state: ReceiverState = { kind: 'waiting' }
  private cleanups: (() => void)[] = []
  private pending: PackageMessage | null = null

  constructor(private readonly deps: {
    host: MoveHost
    /** The old-origin window: window.opener (push) or the popup this page opened (pull). */
    opener: MessageTarget | null
    origins: MoveOrigins
    sid: string | null
    port: MoveDataPort
    onState: (s: ReceiverState) => void
  }) {}

  get current(): ReceiverState { return this.state }

  private set(s: ReceiverState): void {
    this.state = s
    this.deps.onState(s)
  }

  start(): void {
    this.dispose()
    const { host, opener, origins, sid } = this.deps
    if (opener == null || sid == null) { this.set({ kind: 'no_opener' }); return }
    this.set({ kind: 'waiting' })
    const announce = () => { try { opener.postMessage(readyMessage(sid), origins.from) } catch { /* opener navigated away */ } }
    announce()
    const ticker = host.setInterval(announce, READY_INTERVAL_MS)
    const stopTicker = () => host.clearInterval(ticker)
    this.cleanups.push(stopTicker)
    const timeout = host.setTimeout(() => {
      if (this.state.kind === 'waiting') { stopTicker(); this.set({ kind: 'timeout' }) }
    }, PACKAGE_TIMEOUT_MS)
    this.cleanups.push(() => host.clearTimeout(timeout))

    this.cleanups.push(host.addMessageListener((e) => {
      if (e.origin !== origins.from || e.source !== opener || this.state.kind !== 'waiting') return
      if (asEmptyMessage(e.data, sid)) { stopTicker(); this.set({ kind: 'empty' }); return }
      const pkg = asPackageMessage(e.data, sid)
      if (!pkg) return
      stopTicker()
      void this.received(pkg)
    }))
  }

  private async received(pkg: PackageMessage): Promise<void> {
    let existing = 0
    try { existing = await this.deps.port.savedSessionCount() } catch { existing = 0 }
    if (existing > 0) {
      this.pending = pkg
      this.set({ kind: 'confirm_replace', existingSessions: existing, incoming: { sessions: pkg.sessions, audioFiles: pkg.audioFiles } })
      return
    }
    await this.apply(pkg)
  }

  /** The learner chose to replace this origin's history with the old one. */
  confirmReplace(): void {
    const pkg = this.pending
    if (this.state.kind !== 'confirm_replace' || pkg == null) return
    this.pending = null
    void this.apply(pkg)
  }

  /** The learner kept this origin's history. */
  declineReplace(): void {
    if (this.state.kind !== 'confirm_replace') return
    this.pending = null
    this.reply(false, { sessions: 0, audioFiles: 0 }, 'declined')
    this.set({ kind: 'declined' })
  }

  private async apply(pkg: PackageMessage): Promise<void> {
    this.set({ kind: 'applying' })
    try {
      const counts = await applyMovePackage(this.deps.port, pkg)
      this.reply(true, counts)
      this.set({ kind: 'done', counts })
    } catch {
      this.reply(false, { sessions: 0, audioFiles: 0 }, 'restore_failed')
      this.set({ kind: 'failed', reason: 'restore_failed' })
    }
  }

  private reply(ok: boolean, counts: MoveCounts, reason?: string): void {
    const { opener, origins, sid } = this.deps
    if (opener == null || sid == null) return
    try { opener.postMessage(resultMessage(sid, ok, counts, reason), origins.from) } catch { /* old tab closed */ }
  }

  dispose(): void {
    for (const c of this.cleanups.splice(0)) c()
  }
}
