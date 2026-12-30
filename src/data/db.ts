// IndexedDB schema for the PWA — the replacement for db/AppDatabase.kt (Room v8, 7 tables).
//
// Store names are the Room table names and records carry the Room column names (= Entities.ts
// field names = backup JSON keys), so AppDao translations and the .bsebackup codec never rename a
// field. The web schema version is independent of Room's version 8 (docs/DATA_DESIGN.md): WEB
// version 1 already holds the Room v8 entity schema, so AppDatabase's MIGRATION_1_3 .. MIGRATION_7_8
// have no IndexedDB counterpart. Their data effects (defaults for columns added in v4/v5/v7,
// endReason backfill) apply to rows imported from backups through the entity factories.
//
// Key semantics mirrored from SQLite:
//  - Room `@PrimaryKey(autoGenerate = true)` tables are AUTOINCREMENT tables: IndexedDB's
//    autoIncrement key generator likewise never reuses an id and advances past explicit ids.
//  - error_items and settings have TEXT primary keys, so SQLite scans them in hidden-rowid
//    (insertion) order and INSERT OR REPLACE moves a row to the end. Those stores keep that order
//    in a hidden `__rowid` field (index ROWID_INDEX) that AppDao strips before returning rows.

export const WEB_DB_NAME = 'bedside_english'

/** Room table names (store names). */
export const Tables = {
  SESSIONS: 'sessions',
  API_USAGE_EVENTS: 'api_usage_events',
  ERROR_ITEMS: 'error_items',
  LISTENING_ATTEMPTS: 'listening_attempts',
  DEBRIEF_COMMITMENTS: 'debrief_commitments',
  APP_LOGS: 'app_logs',
  SETTINGS: 'settings',
} as const
export type Table = (typeof Tables)[keyof typeof Tables]

/** Web-only stores. */
export const WebStores = {
  /** SharedPreferences replacement (Repository.getSetting/setSetting): {key, type, value}. */
  PREFERENCES: 'preferences',
  /** Learner audio clips keyed by their filesDir-relative path ("learner_audio/session_7/turn_000.m4a"). */
  LEARNER_AUDIO: 'learner_audio',
  /** Schema/content bookkeeping ({key, value}). */
  METADATA: 'metadata',
  /** Encrypted credential settings + the non-extractable AES-GCM CryptoKey (SecretVault.ts). */
  SECRETS: 'secrets',
} as const
export type WebStore = (typeof WebStores)[keyof typeof WebStores]

export const ROOM_TABLES: readonly Table[] = Object.values(Tables)
export const ALL_STORES: readonly string[] = [...ROOM_TABLES, ...Object.values(WebStores)]

export const ROWID_FIELD = '__rowid'
export const ROWID_INDEX = '__rowid'

/** One upgrade step: runs inside the versionchange transaction when moving to `version`. */
export interface WebDbUpgrade {
  version: number
  description: string
  apply(db: IDBDatabase, tx: IDBTransaction): void
}

/**
 * Version 1: the Room v8 schema (7 tables with the Room index column sets where IndexedDB can
 * express them) plus the web stores. IndexedDB leaves a record out of an index whose key path
 * value is null, so nullable Room index columns (deletedAt) are not indexed; AppDao scans instead.
 */
const V1: WebDbUpgrade = {
  version: 1,
  description: 'Room v8 entity schema + preferences/learner_audio/metadata',
  apply(db) {
    const sessions = db.createObjectStore(Tables.SESSIONS, { keyPath: 'id', autoIncrement: true })
    sessions.createIndex('createdAt', 'createdAt')
    sessions.createIndex('mode', 'mode')
    sessions.createIndex('analysisDomain', 'analysisDomain')
    sessions.createIndex('caseId', 'caseId')
    sessions.createIndex('endReason', 'endReason')

    const usage = db.createObjectStore(Tables.API_USAGE_EVENTS, { keyPath: 'id', autoIncrement: true })
    usage.createIndex('createdAt', 'createdAt')
    usage.createIndex('provider_operation', ['provider', 'operation'])

    const errors = db.createObjectStore(Tables.ERROR_ITEMS, { keyPath: 'key' })
    errors.createIndex(ROWID_INDEX, ROWID_FIELD, { unique: true })
    errors.createIndex('state', 'state')
    errors.createIndex('domain_dueAt', ['domain', 'dueAt'])
    errors.createIndex('patternId', 'patternId')

    const listening = db.createObjectStore(Tables.LISTENING_ATTEMPTS, { keyPath: 'id', autoIncrement: true })
    // Room: Index(name = "idx_listening_attempts_due", value = ["drillId", "nextDueAt"])
    listening.createIndex('idx_listening_attempts_due', ['drillId', 'nextDueAt'])
    listening.createIndex('createdAt', 'createdAt')

    const commitments = db.createObjectStore(Tables.DEBRIEF_COMMITMENTS, { keyPath: 'id', autoIncrement: true })
    commitments.createIndex('status', 'status')
    commitments.createIndex('sessionId', 'sessionId')
    commitments.createIndex('createdAt', 'createdAt')

    const logs = db.createObjectStore(Tables.APP_LOGS, { keyPath: 'id', autoIncrement: true })
    logs.createIndex('timestamp', 'timestamp')
    logs.createIndex('level', 'level')

    const settings = db.createObjectStore(Tables.SETTINGS, { keyPath: 'key' })
    settings.createIndex(ROWID_INDEX, ROWID_FIELD, { unique: true })
    settings.createIndex('updatedAt', 'updatedAt')

    db.createObjectStore(WebStores.PREFERENCES, { keyPath: 'key' })
    const audio = db.createObjectStore(WebStores.LEARNER_AUDIO, { keyPath: 'path' })
    audio.createIndex('sessionId', 'sessionId')
    db.createObjectStore(WebStores.METADATA, { keyPath: 'key' })
  },
}

/** Version 2: encrypted-at-rest API keys (docs/API_SECURITY.md §1). */
const V2: WebDbUpgrade = {
  version: 2,
  description: 'secrets store for SecretVault',
  apply(db) {
    db.createObjectStore(WebStores.SECRETS, { keyPath: 'key' })
  },
}

/** Ordered upgrade path. Append new steps; never edit a shipped one. */
export const WEB_DB_UPGRADES: readonly WebDbUpgrade[] = [V1, V2]
export const WEB_DB_VERSION = WEB_DB_UPGRADES[WEB_DB_UPGRADES.length - 1].version

/** Runs every step with oldVersion < step.version <= newVersion, in order. */
export function runUpgrades(db: IDBDatabase, tx: IDBTransaction, oldVersion: number, newVersion: number, upgrades: readonly WebDbUpgrade[]): void {
  for (const step of upgrades) {
    if (step.version > oldVersion && step.version <= newVersion) step.apply(db, tx)
  }
}

export class DatabaseBlockedError extends Error {
  constructor() {
    super('The database upgrade is blocked by another open tab of this app')
    this.name = 'DatabaseBlockedError'
  }
}

export interface OpenOptions {
  name?: string
  upgrades?: readonly WebDbUpgrade[]
  factory?: IDBFactory
  /** Called when another tab needs a newer schema; the connection is already closed. */
  onVersionChange?: () => void
}

/**
 * Open (creating or upgrading) the app database. Another tab holding an older connection makes the
 * open "blocked"; that rejects with DatabaseBlockedError so the UI can ask the learner to close the
 * other tab and retry (docs/DATA_DESIGN.md §3). Our own connection closes itself on versionchange.
 */
export function openAppDatabase(options: OpenOptions = {}): Promise<IDBDatabase> {
  const upgrades = options.upgrades ?? WEB_DB_UPGRADES
  const version = upgrades[upgrades.length - 1].version
  const factory = options.factory ?? globalThis.indexedDB
  if (!factory) return Promise.reject(new Error('IndexedDB is not available in this browser'))
  return new Promise((resolve, reject) => {
    const request = factory.open(options.name ?? WEB_DB_NAME, version)
    let settled = false
    request.onupgradeneeded = (event) => {
      const db = request.result
      const tx = request.transaction!
      runUpgrades(db, tx, event.oldVersion, event.newVersion ?? version, upgrades)
    }
    request.onblocked = () => {
      if (settled) return
      settled = true
      reject(new DatabaseBlockedError())
      // If the other tab closes later the open still completes; release that connection.
      request.onsuccess = () => request.result.close()
    }
    request.onerror = () => {
      if (settled) return
      settled = true
      reject(request.error)
    }
    request.onsuccess = () => {
      if (settled) return
      settled = true
      const db = request.result
      // A connection the app closes itself (another tab upgrading, tests) must stay closed.
      const close = db.close.bind(db)
      const connection: Connection = { current: db, closedByApp: false, reopening: null, options }
      db.close = () => { connection.closedByApp = true; if (connection.current !== db) connection.current.close(); close() }
      connections.set(db, connection)
      db.onversionchange = () => {
        db.close()
        options.onVersionChange?.()
      }
      resolve(db)
    }
  })
}

// --- Reconnecting -------------------------------------------------------------------------------
// PWA-ONLY (DRIFT_LOG 2026-12-26). iOS can drop the page's IndexedDB connection while the page stays
// open; every later `db.transaction()` then throws InvalidStateError until a reload. Room has no such
// state. Callers keep the connection they were given; openTransaction() swaps in a new one behind it.

interface Connection { current: IDBDatabase; closedByApp: boolean; reopening: Promise<void> | null; options: OpenOptions }
const connections = new WeakMap<IDBDatabase, Connection>()

function reopen(connection: Connection, version: number): Promise<void> {
  connection.reopening ??= new Promise<void>((resolve, reject) => {
    const factory = connection.options.factory ?? globalThis.indexedDB
    const request = factory.open(connection.options.name ?? WEB_DB_NAME, version)
    // The data is gone (site data cleared): do not go on silently with an empty database.
    request.onupgradeneeded = () => { request.transaction?.abort() }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      if (connection.closedByApp) { db.close(); reject(new DOMException('The database was closed', 'InvalidStateError')); return }
      db.onversionchange = () => {
        connection.closedByApp = true
        db.close()
        connection.options.onVersionChange?.()
      }
      connection.current = db
      resolve()
    }
  }).finally(() => { connection.reopening = null })
  return connection.reopening
}

/**
 * `db.transaction(...)`, reconnecting once when the browser has dropped the connection. A healthy
 * connection opens the transaction before this returns, so call order is unchanged. Nothing has run on a transaction that could not be opened, so
 * the retry cannot repeat a write.
 */
export async function openTransaction(db: IDBDatabase, stores: readonly string[], mode: IDBTransactionMode): Promise<IDBTransaction> {
  const connection = connections.get(db)
  if (!connection) return db.transaction([...stores], mode)
  try {
    return connection.current.transaction([...stores], mode)
  } catch (e) {
    if (connection.closedByApp || (e as { name?: unknown } | null)?.name !== 'InvalidStateError') throw e
    try { await reopen(connection, db.version) } catch { throw e }
    return connection.current.transaction([...stores], mode)
  }
}

export function deleteAppDatabase(name = WEB_DB_NAME, factory: IDBFactory = globalThis.indexedDB): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = factory.deleteDatabase(name)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new DatabaseBlockedError())
  })
}

// --- Promise helpers --------------------------------------------------------------------------
// Awaiting a request promise resumes in a microtask of the request's success event, so the
// transaction is still active afterwards; never await anything but IDB requests inside one.

export function promisifyRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

/** Resolves when [tx] commits; rejects with its error (or an AbortError) otherwise. */
export function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new DOMException('Transaction failed', 'AbortError'))
    tx.onabort = () => reject(tx.error ?? new DOMException('Transaction aborted', 'AbortError'))
  })
}

// --- Invalidation (Room InvalidationTracker) ----------------------------------------------------

export type Unsubscribe = () => void

/** Notifies observers after a transaction that wrote a table commits (Room's InvalidationTracker). */
export class InvalidationTracker {
  private readonly observers = new Set<{ tables: ReadonlySet<string>; onInvalidated: () => void }>()

  addObserver(tables: readonly string[], onInvalidated: () => void): Unsubscribe {
    const entry = { tables: new Set(tables), onInvalidated }
    this.observers.add(entry)
    return () => { this.observers.delete(entry) }
  }

  notify(tables: Iterable<string>): void {
    const changed = new Set(tables)
    if (changed.size === 0) return
    for (const o of [...this.observers]) {
      for (const t of changed) {
        if (o.tables.has(t)) { o.onInvalidated(); break }
      }
    }
  }
}
