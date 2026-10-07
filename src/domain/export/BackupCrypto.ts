// Port of export/BackupCrypto.kt onto Web Crypto — byte-compatible with Android `.bsebackup`.
//
// Envelope (44-byte header, all of it used as GCM AAD):
//   "BSEBACK1" | int32 BE container version (1) | int32 BE PBKDF2 iterations | salt[16] | iv[12]
// followed by AES-256-GCM(ciphertext || 128-bit tag) of the ZIP. Key = PBKDF2-HMAC-SHA256(password
// as UTF-8, salt, iterations, 256 bits).
//
// Streams → buffers: the Kotlin API streams through CipherOutputStream/CipherInputStream, but a JCE
// GCM decryptor releases no plaintext before the tag verifies, so a wrong password surfaces on the
// first read inside `readPlaintext`. Web Crypto is one-shot and verifies before returning, which
// is the same observable order: `readPlaintext` only ever sees authenticated bytes, a tag failure
// is WRONG_PASSWORD, and a failure thrown by `readPlaintext` itself is never relabelled.
import { UserBackupException, UserBackupFailure } from './UserBackupModels'

const MAGIC = new Uint8Array([0x42, 0x53, 0x45, 0x42, 0x41, 0x43, 0x4b, 0x31]) // BSEBACK1
const CONTAINER_VERSION = 1
const PBKDF2_ITERATIONS = 310_000
const SALT_BYTES = 16
const IV_BYTES = 12
const KEY_BITS = 256
const GCM_TAG_BITS = 128
export const HEADER_BYTES = MAGIC.length + 4 + 4 + SALT_BYTES + IV_BYTES // 44

export interface BackupCryptoRuntime {
  subtle: SubtleCrypto
  getRandomValues<T extends ArrayBufferView>(array: T): T
}

function defaultRuntime(): BackupCryptoRuntime {
  const c = globalThis.crypto
  if (!c?.subtle) throw new Error('Web Crypto is not available in this context')
  return { subtle: c.subtle, getRandomValues: (a) => c.getRandomValues(a as never) }
}

/**
 * The bytes PBEKeySpec(password) feeds PBKDF2WithHmacSHA256 on the JVM: the chars encoded as
 * UTF-8, with an unpaired surrogate replaced by '?' (StandardCharsets.UTF_8.encode). TextEncoder
 * would write U+FFFD there instead.
 */
export function javaUtf8PasswordBytes(password: string): Uint8Array {
  const out: number[] = []
  for (let i = 0; i < password.length; i++) {
    const c = password.charCodeAt(i)
    if (c < 0x80) out.push(c)
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f))
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < password.length &&
      password.charCodeAt(i + 1) >= 0xdc00 && password.charCodeAt(i + 1) <= 0xdfff) {
      const cp = 0x10000 + ((c - 0xd800) << 10) + (password.charCodeAt(i + 1) - 0xdc00)
      i++
      out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f))
    } else if (c >= 0xd800 && c <= 0xdfff) out.push(0x3f)
    else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f))
  }
  return new Uint8Array(out)
}

function headerBytes(iterations: number, salt: Uint8Array, iv: Uint8Array): Uint8Array {
  const out = new Uint8Array(HEADER_BYTES)
  const view = new DataView(out.buffer)
  out.set(MAGIC, 0)
  view.setInt32(8, CONTAINER_VERSION)
  view.setInt32(12, iterations)
  out.set(salt, 16)
  out.set(iv, 32)
  return out
}

async function deriveKey(rt: BackupCryptoRuntime, password: string, salt: Uint8Array, iterations: number, usage: KeyUsage): Promise<CryptoKey> {
  const material = await rt.subtle.importKey('raw', javaUtf8PasswordBytes(password) as BufferSource, 'PBKDF2', false, ['deriveKey'])
  return rt.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations },
    material,
    { name: 'AES-GCM', length: KEY_BITS },
    false,
    [usage],
  )
}

const notABackup = (cause?: unknown) =>
  new UserBackupException(UserBackupFailure.NOT_A_BACKUP, 'This is not a Bedside English backup file', cause)

export const BackupCrypto = {
  HEADER_BYTES,

  /**
   * BackupCrypto.encrypt: header + AES-GCM(plaintext). The Kotlin writer callback becomes the
   * already-built [plaintext]. A password under 8 UTF-16 units fails before anything is produced.
   */
  async encrypt(password: string, plaintext: Uint8Array, runtime: BackupCryptoRuntime = defaultRuntime()): Promise<Uint8Array> {
    if (password.length < 8) {
      throw new UserBackupException(UserBackupFailure.WEAK_PASSWORD, 'Backup password must contain at least 8 characters')
    }
    const salt = runtime.getRandomValues(new Uint8Array(SALT_BYTES))
    const iv = runtime.getRandomValues(new Uint8Array(IV_BYTES))
    const header = headerBytes(PBKDF2_ITERATIONS, salt, iv)
    const key = await deriveKey(runtime, password, salt, PBKDF2_ITERATIONS, 'encrypt')
    const ciphertext = new Uint8Array(await runtime.subtle.encrypt(
      { name: 'AES-GCM', iv: iv as BufferSource, additionalData: header as BufferSource, tagLength: GCM_TAG_BITS },
      key,
      plaintext as BufferSource,
    ))
    const out = new Uint8Array(HEADER_BYTES + ciphertext.length)
    out.set(header, 0)
    out.set(ciphertext, HEADER_BYTES)
    return out
  },

  /**
   * BackupCrypto.decrypt: validate the header in the Kotlin order, authenticate, then hand the
   * plaintext to [readPlaintext]. Header failures: < 8 bytes or wrong magic or a short version /
   * iteration field = NOT_A_BACKUP; version > 1 = NEWER_VERSION, other versions = NOT_A_BACKUP;
   * iterations outside 100,000..1,000,000 or a short salt/iv = DAMAGED.
   */
  async decrypt<R>(source: Uint8Array, password: string, readPlaintext: (plaintext: Uint8Array) => R | Promise<R>, runtime: BackupCryptoRuntime = defaultRuntime()): Promise<R> {
    if (source.length < MAGIC.length) throw notABackup()
    for (let i = 0; i < MAGIC.length; i++) if (source[i] !== MAGIC[i]) throw notABackup()
    const view = new DataView(source.buffer, source.byteOffset, source.byteLength)
    if (source.length < 12) throw notABackup()
    const version = view.getInt32(8)
    if (version > CONTAINER_VERSION) {
      throw new UserBackupException(UserBackupFailure.NEWER_VERSION, `Unsupported encrypted backup version ${version}`)
    }
    if (version !== CONTAINER_VERSION) {
      throw new UserBackupException(UserBackupFailure.NOT_A_BACKUP, `Unsupported encrypted backup version ${version}`)
    }
    if (source.length < 16) throw notABackup()
    const iterations = view.getInt32(12)
    if (iterations < 100_000 || iterations > 1_000_000) {
      throw new UserBackupException(UserBackupFailure.DAMAGED, 'Invalid backup key parameters')
    }
    if (source.length < HEADER_BYTES) {
      throw new UserBackupException(UserBackupFailure.DAMAGED, 'Backup file is incomplete')
    }
    const salt = source.slice(16, 32)
    const iv = source.slice(32, 44)
    const header = headerBytes(iterations, salt, iv)
    const key = await deriveKey(runtime, password, salt, iterations, 'decrypt')
    const wrongPassword = (cause: unknown) =>
      new UserBackupException(UserBackupFailure.WRONG_PASSWORD, 'The backup password is wrong, or the file was modified', cause)
    let plaintext: Uint8Array
    try {
      plaintext = new Uint8Array(await runtime.subtle.decrypt(
        { name: 'AES-GCM', iv: iv as BufferSource, additionalData: header as BufferSource, tagLength: GCM_TAG_BITS },
        key,
        source.subarray(HEADER_BYTES) as BufferSource,
      ))
    } catch (error) {
      if (UserBackupException.failureOf(error) === UserBackupFailure.WRONG_PASSWORD) throw wrongPassword(error)
      throw error
    }
    try {
      return await readPlaintext(plaintext)
    } catch (error) {
      // Same rule as the Kotlin catch: only a tag failure is relabelled; a consumer failure keeps its identity.
      if (UserBackupException.failureOf(error) === UserBackupFailure.WRONG_PASSWORD) throw wrongPassword(error)
      throw error
    }
  },
}
