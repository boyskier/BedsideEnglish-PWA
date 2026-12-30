// PWA-ONLY (DRIFT_LOG 2026-12-05): move a learner's local data from the old hosting origin
// (https://bedsideenglish.github.io/app/) to the new one (https://bedsideenglish.com/app/).
//
// Browser storage (IndexedDB, the SecretVault key) is bound to an origin, so the new address starts
// empty. Third-party iframes get partitioned storage, so the new origin cannot read the old one.
// Instead the OLD origin, as a top-level page, opens the NEW origin in a window it owns and hands
// the data over with postMessage:
//
//   old (sender)                                   new (receiver, opened by the sender)
//   window.open(NEW/app/?bse-move=receive&sid=…)   ─┐
//   export an encrypted .bsebackup in memory        │  post READY {sid} to opener (repeats)
//   on READY from NEW + same window + same sid  ◀───┘
//   post PACKAGE {sid, backup, password, secrets} ─▶  check origin OLD + source opener + sid
//                                                     restore (same path as Settings › Restore)
//   show done                                   ◀──  post RESULT {sid, ok, counts}
//
// The backup reuses UserBackupManager (Android-compatible archive, atomic restore). API keys are
// never part of a portable backup, so they travel next to it in the same origin-checked message.
// Pull (the new origin starts, e.g. from its onboarding "bring your history" link) runs the same
// handshake with the roles' windows swapped: NEW window.open's OLD/app/?bse-move=give&sid=…, the
// receiver announces READY to that popup, and the old page (sender) answers its opener.
//
// This file is pure: no DOM, React or IndexedDB.

export const MOVE_PARAM = 'bse-move'
export const MOVE_PROTOCOL_VERSION = 1

/**
 * send = old origin hands over (push: it opens the new origin);
 * receive = new origin, opened by the sender;
 * give = old origin opened BY the new origin (pull: it answers its opener and closes);
 * arrive = new-origin help, which starts a pull or restores a backup file.
 */
export type MoveMode = 'send' | 'receive' | 'give' | 'arrive'
export type MoveLanguage = 'en' | 'ko'

export interface MoveOrigins {
  /** The old origin learners are moving away from. */
  from: string
  /** The new origin learners are moving to. */
  to: string
}

/** Production origins; a local build may override both (two ports) for the browser check. */
export function defaultMoveOrigins(env: Record<string, unknown> = import.meta.env ?? {}): MoveOrigins {
  const from = typeof env.VITE_ORIGIN_MOVE_FROM === 'string' && env.VITE_ORIGIN_MOVE_FROM !== '' ? env.VITE_ORIGIN_MOVE_FROM : 'https://bedsideenglish.github.io'
  const to = typeof env.VITE_ORIGIN_MOVE_TO === 'string' && env.VITE_ORIGIN_MOVE_TO !== '' ? env.VITE_ORIGIN_MOVE_TO : 'https://bedsideenglish.com'
  return { from: stripSlash(from), to: stripSlash(to) }
}

function stripSlash(origin: string): string {
  return origin.replace(/\/+$/, '')
}

export type OriginRole = 'old' | 'new' | 'other'

export function originRole(origin: string, origins: MoveOrigins): OriginRole {
  if (origin === origins.from) return 'old'
  if (origin === origins.to) return 'new'
  return 'other'
}

export interface MoveRequest {
  mode: MoveMode
  sid: string | null
  lang: MoveLanguage
}

/** The move screen requested by the URL, or null for the normal app. */
export function parseMoveRequest(search: string): MoveRequest | null {
  const params = new URLSearchParams(search)
  const mode = params.get(MOVE_PARAM)
  if (mode !== 'send' && mode !== 'receive' && mode !== 'give' && mode !== 'arrive') return null
  const sid = params.get('sid')
  return {
    mode,
    sid: sid != null && /^[A-Za-z0-9_-]{16,64}$/.test(sid) ? sid : null,
    lang: params.get('lang') === 'ko' ? 'ko' : 'en',
  }
}

/** `<origin><base>?bse-move=<mode>…` — base is the app path ("/app/"). */
export function moveUrl(origin: string, base: string, mode: MoveMode, lang: MoveLanguage, sid?: string): string {
  const params = new URLSearchParams({ [MOVE_PARAM]: mode, lang })
  if (sid) params.set('sid', sid)
  return `${origin}${base}?${params.toString()}`
}

/** Korean-only CPX learners get Korean copy; the English experiences stay English. */
export function moveLanguageForExperience(storedExperience: string): MoveLanguage {
  return storedExperience.trim().toLowerCase() === 'korean_cpx' ? 'ko' : 'en'
}

/** URL-safe random token (session id / one-time archive password). */
export function randomToken(bytes = 24, random: (n: number) => Uint8Array = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n))): string {
  let s = ''
  for (const b of random(bytes)) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// ── Messages ────────────────────────────────────────────────────────────────

export interface ReadyMessage { type: 'bse-move/ready'; v: number; sid: string }
export interface PackageMessage {
  type: 'bse-move/package'; v: number; sid: string
  /** Encrypted .bsebackup archive (transferred, not copied). */
  backup: ArrayBuffer
  /** One-time password for [backup]; only ever sent to the new origin. */
  password: string
  /** Credential settings (API keys) that a portable backup never contains. */
  secrets: [string, string][]
  sessions: number
  audioFiles: number
}
export interface ResultMessage {
  type: 'bse-move/result'; v: number; sid: string
  ok: boolean
  sessions: number
  audioFiles: number
  /** Failure kind only (never data): 'declined' | 'restore_failed' | 'bad_package'. */
  reason?: string
}

/** Pull mode: the old origin has nothing to move (no sessions, no API keys); nothing is restored. */
export interface EmptyMessage { type: 'bse-move/empty'; v: number; sid: string }

export function emptyMessage(sid: string): EmptyMessage {
  return { type: 'bse-move/empty', v: MOVE_PROTOCOL_VERSION, sid }
}

export function asEmptyMessage(data: unknown, sid: string): EmptyMessage | null {
  if (!isRecord(data) || data.type !== 'bse-move/empty' || data.v !== MOVE_PROTOCOL_VERSION || data.sid !== sid) return null
  return data as unknown as EmptyMessage
}

export function readyMessage(sid: string): ReadyMessage {
  return { type: 'bse-move/ready', v: MOVE_PROTOCOL_VERSION, sid }
}

export function resultMessage(sid: string, ok: boolean, counts: { sessions: number; audioFiles: number }, reason?: string): ResultMessage {
  return { type: 'bse-move/result', v: MOVE_PROTOCOL_VERSION, sid, ok, sessions: counts.sessions, audioFiles: counts.audioFiles, ...(reason ? { reason } : {}) }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null
}

function isCount(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0
}

export function asReadyMessage(data: unknown, sid: string): ReadyMessage | null {
  if (!isRecord(data) || data.type !== 'bse-move/ready' || data.v !== MOVE_PROTOCOL_VERSION || data.sid !== sid) return null
  return data as unknown as ReadyMessage
}

export function asPackageMessage(data: unknown, sid: string): PackageMessage | null {
  if (!isRecord(data) || data.type !== 'bse-move/package' || data.v !== MOVE_PROTOCOL_VERSION || data.sid !== sid) return null
  if (!(data.backup instanceof ArrayBuffer) || typeof data.password !== 'string' || data.password.length < 8) return null
  if (!isCount(data.sessions) || !isCount(data.audioFiles) || !Array.isArray(data.secrets)) return null
  for (const entry of data.secrets) {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || typeof entry[1] !== 'string') return null
  }
  return data as unknown as PackageMessage
}

export function asResultMessage(data: unknown, sid: string): ResultMessage | null {
  if (!isRecord(data) || data.type !== 'bse-move/result' || data.v !== MOVE_PROTOCOL_VERSION || data.sid !== sid) return null
  if (typeof data.ok !== 'boolean' || !isCount(data.sessions) || !isCount(data.audioFiles)) return null
  return data as unknown as ResultMessage
}

/** How long the sender waits for the new window to say READY before offering the file fallback. */
export const READY_TIMEOUT_MS = 20_000
/** How often the receiver repeats READY until the package arrives. */
export const READY_INTERVAL_MS = 400
