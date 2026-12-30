// SharedPreferences replacement behind Repository.getSetting/setSetting (Repository.kt:471-479).
//
// Android keeps settings in EncryptedSharedPreferences: an in-memory map that `apply()` updates
// synchronously and persists in the background. This class keeps the same shape so the ported
// synchronous `getSetting` stays synchronous: `Preferences.open()` loads the IndexedDB
// `preferences` store once, reads are served from memory, and every commit is written through in
// order (`flush()` awaits the queue).
//
// Values keep their SharedPreferences type (String/Boolean/Int/Long/Float) because a restored
// typed backup preference must come back typed (UserBackupPayload.preferenceTypes). Longs are
// bigint so 9223372036854775807 survives.
//
// PWA-only policy (docs/API_SECURITY.md §1): keys matched by `isVolatileKey` (the credential
// markers of Repository.isPortableSettingKey) are never written to the plain `preferences`
// store. With a SecretVault they are persisted AES-GCM-encrypted under a non-extractable
// WebCrypto key (Android: Keystore-backed EncryptedSharedPreferences); without one (no
// WebCrypto) they stay in this page's memory only.
import { WebStores, openTransaction, promisifyRequest, transactionDone } from './db'
import type { SecretVault } from './SecretVault'

export type PrefValue =
  | { type: 'string'; value: string }
  | { type: 'boolean'; value: boolean }
  | { type: 'int'; value: number }
  | { type: 'long'; value: bigint }
  | { type: 'float'; value: number }

interface PrefRecord { key: string; type: PrefValue['type']; value: PrefValue['value'] }

const REMOVE = Symbol('remove')

export interface PreferencesEditor {
  putString(key: string, value: string): PreferencesEditor
  putBoolean(key: string, value: boolean): PreferencesEditor
  putInt(key: string, value: number): PreferencesEditor
  putLong(key: string, value: bigint): PreferencesEditor
  putFloat(key: string, value: number): PreferencesEditor
  remove(key: string): PreferencesEditor
  clear(): PreferencesEditor
  /** Commit to memory now, persist in the background (SharedPreferences.Editor.apply). */
  apply(): void
  /** Commit to memory now and resolve once persisted (SharedPreferences.Editor.commit). */
  commit(): Promise<boolean>
}

export type PreferenceListener = (key: string | null) => void

export class Preferences {
  private readonly values: Map<string, PrefValue>
  private writeQueue: Promise<void> = Promise.resolve()
  private readonly listeners = new Set<PreferenceListener>()

  private constructor(
    private readonly db: IDBDatabase | null,
    initial: Map<string, PrefValue>,
    private readonly isVolatileKey: (key: string) => boolean,
    private readonly vault: SecretVault | null = null,
  ) {
    this.values = initial
  }

  /** Load the persisted preferences. `db = null` gives a memory-only instance (tests / no IDB). */
  static async open(db: IDBDatabase | null, isVolatileKey: (key: string) => boolean = () => false, vault: SecretVault | null = null): Promise<Preferences> {
    const initial = new Map<string, PrefValue>()
    if (db) {
      const tx = await openTransaction(db, [WebStores.PREFERENCES], 'readonly')
      const rows = await promisifyRequest(tx.objectStore(WebStores.PREFERENCES).getAll()) as PrefRecord[]
      for (const r of rows) {
        if (isVolatileKey(r.key)) continue
        initial.set(r.key, { type: r.type, value: r.value } as PrefValue)
      }
    }
    if (vault) {
      try {
        for (const [key, value] of await vault.loadAll()) if (isVolatileKey(key)) initial.set(key, { type: 'string', value })
      } catch (e) { console.error(e) }
    }
    return new Preferences(db, initial, isVolatileKey, vault)
  }

  /**
   * SharedPreferences.getString. EncryptedSharedPreferences returns [defaultValue] when the stored
   * value is not a String (it does not throw ClassCastException like the plain implementation).
   */
  getString(key: string, defaultValue: string): string
  getString(key: string, defaultValue: string | null): string | null
  getString(key: string, defaultValue: string | null): string | null {
    const v = this.values.get(key)
    return v !== undefined && v.type === 'string' ? v.value : defaultValue
  }

  contains(key: string): boolean { return this.values.has(key) }

  /** SharedPreferences.getAll(): a snapshot of every typed value. */
  getAll(): Map<string, PrefValue> { return new Map(this.values) }

  get(key: string): PrefValue | undefined { return this.values.get(key) }

  /** OnSharedPreferenceChangeListener: called with the changed key (null after clear()). */
  addListener(listener: PreferenceListener): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  edit(): PreferencesEditor {
    const modified = new Map<string, PrefValue | typeof REMOVE>()
    let clear = false
    const editor: PreferencesEditor = {
      putString: (k, v) => { modified.set(k, { type: 'string', value: v }); return editor },
      putBoolean: (k, v) => { modified.set(k, { type: 'boolean', value: v }); return editor },
      putInt: (k, v) => { modified.set(k, { type: 'int', value: v | 0 }); return editor },
      putLong: (k, v) => { modified.set(k, { type: 'long', value: BigInt.asIntN(64, v) }); return editor },
      putFloat: (k, v) => { modified.set(k, { type: 'float', value: Math.fround(v) }); return editor },
      remove: (k) => { modified.set(k, REMOVE); return editor },
      clear: () => { clear = true; return editor },
      apply: () => { void this.commitEdit(modified, clear).catch((e) => console.error(e)) },
      commit: async () => { await this.commitEdit(modified, clear); return true },
    }
    return editor
  }

  /** Resolves when every write issued so far has been persisted. */
  flush(): Promise<void> { return this.writeQueue }

  /** SharedPreferencesImpl.commitToMemory ordering: clear first, then each key's last edit. */
  private commitEdit(modified: Map<string, PrefValue | typeof REMOVE>, clear: boolean): Promise<void> {
    const changed: string[] = []
    if (clear && this.values.size > 0) this.values.clear()
    const puts: PrefRecord[] = []
    const removes: string[] = []
    for (const [key, v] of modified) {
      if (v === REMOVE) {
        if (!this.values.has(key)) continue
        this.values.delete(key)
        removes.push(key)
      } else {
        const old = this.values.get(key)
        if (old !== undefined && old.type === v.type && old.value === v.value) continue
        this.values.set(key, v)
        puts.push({ key, type: v.type, value: v.value })
      }
      changed.push(key)
    }
    if (clear) for (const l of [...this.listeners]) l(null)
    for (const key of changed) for (const l of [...this.listeners]) l(key)
    const db = this.db
    if (!db) return this.writeQueue
    const persistPuts = puts.filter((p) => !this.isVolatileKey(p.key))
    const persistRemoves = removes.filter((k) => !this.isVolatileKey(k))
    const vault = this.vault
    // Only String credentials are vaulted; a non-string secret value stays memory-only.
    const secretPuts = vault ? puts.filter((p) => this.isVolatileKey(p.key) && p.type === 'string').map((p) => ({ key: p.key, value: p.value as string })) : []
    const secretRemoves = vault ? [
      ...removes.filter((k) => this.isVolatileKey(k)),
      ...puts.filter((p) => this.isVolatileKey(p.key) && p.type !== 'string').map((p) => p.key),
    ] : []
    const touchesVault = vault != null && (clear || secretPuts.length > 0 || secretRemoves.length > 0)
    if (!clear && persistPuts.length === 0 && persistRemoves.length === 0 && !touchesVault) return this.writeQueue
    this.writeQueue = this.writeQueue.catch(() => {}).then(async () => {
      if (touchesVault) await vault!.write(secretPuts, secretRemoves, clear)
      if (!clear && persistPuts.length === 0 && persistRemoves.length === 0) return
      const tx = await openTransaction(db, [WebStores.PREFERENCES], 'readwrite')
      const done = transactionDone(tx)
      const store = tx.objectStore(WebStores.PREFERENCES)
      if (clear) store.clear()
      for (const k of persistRemoves) store.delete(k)
      for (const p of persistPuts) store.put(p)
      await done
    })
    return this.writeQueue
  }
}
