// Encrypted-at-rest storage for credential settings (API keys), the PWA's stand-in for Android's
// Keystore-backed EncryptedSharedPreferences (docs/API_SECURITY.md §1).
//
// - A 256-bit AES-GCM key is generated with `extractable: false` and stored as a CryptoKey object
//   in IndexedDB. Script can *use* it through WebCrypto but can never read its bytes, so the raw
//   key material never exists in JS memory, storage exports, or devtools views.
// - Each secret is stored as {key, iv, ct}; the setting name is the AES-GCM additional data, so a
//   ciphertext cannot be moved to another setting name.
// - A record that no longer decrypts (key store wiped, tampering) is dropped, never surfaced.
// - Secrets never enter the portable backup (Repository.isPortableSettingKey excludes them) and
//   live in their own object store, not the `preferences` store.
import { WebStores, openTransaction, promisifyRequest, transactionDone } from './db'

/** The Android keystore provider (db/Repository.kt) whose role this vault takes; PLATFORM_MAPPING.md §3. */
export const ANDROID_KEYSTORE_PROVIDER = 'AndroidKeyStore'

const WRAPPING_KEY_ID = '\u0000vault-key'
const enc = new TextEncoder()
const dec = new TextDecoder()

interface SecretRecord { key: string; iv: Uint8Array<ArrayBuffer>; ct: ArrayBuffer }
interface KeyRecord { key: string; cryptoKey: CryptoKey }

export class SecretVault {
  private constructor(private readonly db: IDBDatabase, private readonly cryptoKey: CryptoKey, private readonly subtle: SubtleCrypto) {}

  /** null when WebCrypto or the secrets store is unavailable (the caller falls back to memory-only). */
  static async open(db: IDBDatabase, crypto: Crypto | null = globalThis.crypto ?? null): Promise<SecretVault | null> {
    const subtle = crypto?.subtle
    if (!subtle || !db.objectStoreNames.contains(WebStores.SECRETS)) return null
    try {
      const tx = await openTransaction(db, [WebStores.SECRETS], 'readonly')
      const existing = await promisifyRequest(tx.objectStore(WebStores.SECRETS).get(WRAPPING_KEY_ID)) as KeyRecord | undefined
      if (existing?.cryptoKey) return new SecretVault(db, existing.cryptoKey, subtle)
      const cryptoKey = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
      const wtx = await openTransaction(db, [WebStores.SECRETS], 'readwrite')
      const done = transactionDone(wtx)
      // `add` fails if another tab created the key first; then read theirs.
      wtx.objectStore(WebStores.SECRETS).add({ key: WRAPPING_KEY_ID, cryptoKey } satisfies KeyRecord)
      try { await done } catch {
        const rtx = await openTransaction(db, [WebStores.SECRETS], 'readonly')
        const theirs = await promisifyRequest(rtx.objectStore(WebStores.SECRETS).get(WRAPPING_KEY_ID)) as KeyRecord | undefined
        return theirs?.cryptoKey ? new SecretVault(db, theirs.cryptoKey, subtle) : null
      }
      return new SecretVault(db, cryptoKey, subtle)
    } catch {
      return null
    }
  }

  /** Every secret that still decrypts. */
  async loadAll(): Promise<Map<string, string>> {
    const tx = await openTransaction(this.db, [WebStores.SECRETS], 'readonly')
    const rows = await promisifyRequest(tx.objectStore(WebStores.SECRETS).getAll()) as Array<SecretRecord | KeyRecord>
    const out = new Map<string, string>()
    const broken: string[] = []
    for (const row of rows) {
      if (row.key === WRAPPING_KEY_ID || !('ct' in row)) continue
      try {
        const plain = await this.subtle.decrypt({ name: 'AES-GCM', iv: row.iv, additionalData: enc.encode(row.key) }, this.cryptoKey, row.ct)
        out.set(row.key, dec.decode(plain))
      } catch {
        broken.push(row.key)
      }
    }
    if (broken.length > 0) await this.write([], broken)
    return out
  }

  async encrypt(key: string, value: string): Promise<SecretRecord> {
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12))
    const ct = await this.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(key) }, this.cryptoKey, enc.encode(value))
    return { key, iv, ct }
  }

  /** Apply puts and removes in one transaction (encryption happens before it opens). */
  async write(puts: ReadonlyArray<{ key: string; value: string }>, removes: readonly string[], clearAll = false): Promise<void> {
    const records = await Promise.all(puts.map((p) => this.encrypt(p.key, p.value)))
    const tx = await openTransaction(this.db, [WebStores.SECRETS], 'readwrite')
    const done = transactionDone(tx)
    const store = tx.objectStore(WebStores.SECRETS)
    if (clearAll) {
      const keys = await promisifyRequest(store.getAllKeys())
      for (const k of keys) if (k !== WRAPPING_KEY_ID) store.delete(k)
    }
    for (const k of removes) store.delete(k)
    for (const r of records) store.put(r)
    await done
  }
}
