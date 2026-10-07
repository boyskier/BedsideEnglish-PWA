// Small JVM/Android runtime shims used by the voice ports (group H-voice). Not a Kotlin file:
// these reproduce the platform behavior the Kotlin voice code calls into so the ports can stay
// line-by-line — android.util.Base64, java.util.Random, SHA-256 (MessageDigest), Kotlin's
// Random/shuffled contract, Char.equals(ignoreCase) and the signed PCM16 decode idiom.
// Domain-only: no DOM, no Node imports.

/** `((high shl 8) or low).toShort().toInt()` for the little-endian PCM16 sample at byte [index]. */
export function pcm16At(pcm: Uint8Array, index: number): number {
  return ((((pcm[index + 1] << 8) | pcm[index]) << 16) >> 16)
}

/** Kotlin `Int.toShort()` (wraps to 16 bits, signed). */
export const toShort = (v: number): number => ((v << 16) >> 16)

/** Kotlin/JVM `Float.toInt()` / `Double.toInt()`: truncates, NaN -> 0, saturates at the Int range. */
export function jvmToInt(x: number): number {
  if (Number.isNaN(x)) return 0
  if (x >= 2147483647) return 2147483647
  if (x <= -2147483648) return -2147483648
  return Math.trunc(x) | 0
}

/** Java `Math.floorMod(int, int)`. */
export function floorMod(a: number, b: number): number {
  const r = a % b
  return r !== 0 && (r < 0) !== (b < 0) ? r + b : r
}

/** `ByteArray.contentEquals`. */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/** `ByteArray + ByteArray`. */
export function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length)
  out.set(a, 0)
  out.set(b, a.length)
  return out
}

// ── Base64 (android.util.Base64 NO_WRAP encode / DEFAULT decode, java.util.Base64 encoder) ──────

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
// android.util.Base64.Decoder.DECODE: alphabet -> 0..63, '=' -> EQUALS (-2), every other byte
// -> SKIP (-1). Android's decoder silently skips *any* non-alphabet byte, not just whitespace.
const SKIP = -1
const EQUALS = -2
const B64_DECODE = (() => {
  const t = new Int16Array(256).fill(SKIP)
  for (let i = 0; i < B64.length; i++) t[B64.charCodeAt(i)] = i
  t['='.charCodeAt(0)] = EQUALS
  return t
})()

/** `Base64.encodeToString(bytes, Base64.NO_WRAP)` == `java.util.Base64.getEncoder().encodeToString`. */
export function base64Encode(bytes: Uint8Array): string {
  let out = ''
  let i = 0
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63]
  }
  const rem = bytes.length - i
  if (rem === 1) {
    const n = bytes[i] << 16
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + '=='
  } else if (rem === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8)
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + '='
  }
  return out
}

/**
 * `android.util.Base64.decode(str, Base64.DEFAULT)`, following Base64.Decoder.process/finish:
 * non-alphabet bytes are skipped, padding is optional, and a misplaced '=' or a dangling single
 * sextet throws IllegalArgumentException("bad base-64"). The string is read as its UTF-8 bytes
 * (`String.getBytes()`); every non-ASCII byte is >= 0x80 and therefore SKIP.
 */
export function base64Decode(text: string): Uint8Array {
  const out: number[] = []
  let state = 0
  let value = 0
  const bad = (): never => { const e = new Error('bad base-64'); e.name = 'IllegalArgumentException'; throw e }
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    const d = code < 128 ? B64_DECODE[code] : SKIP
    switch (state) {
      case 0:
      case 1:
        if (d >= 0) { value = (value << 6) | d; state++ }
        else if (d !== SKIP) bad()
        break
      case 2:
        if (d >= 0) { value = (value << 6) | d; state = 3 }
        else if (d === EQUALS) { out.push((value >> 4) & 0xff); state = 4 }
        else if (d !== SKIP) bad()
        break
      case 3:
        if (d >= 0) {
          value = (value << 6) | d
          out.push((value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff)
          value = 0
          state = 0
        } else if (d === EQUALS) { out.push((value >> 10) & 0xff, (value >> 2) & 0xff); state = 5 }
        else if (d !== SKIP) bad()
        break
      case 4:
        if (d === EQUALS) state = 5
        else if (d !== SKIP) bad()
        break
      case 5:
        if (d !== SKIP) bad()
        break
    }
  }
  // Decoder.finish(): state 1 (one dangling sextet) and 4 (a lone '=' after two) are errors.
  if (state === 1 || state === 4) bad()
  if (state === 2) out.push((value >> 4) & 0xff)
  else if (state === 3) out.push((value >> 10) & 0xff, (value >> 2) & 0xff)
  return Uint8Array.from(out)
}

/** UTF-8 bytes of a string (`String.toByteArray(Charsets.UTF_8)`; lone surrogates -> '?'). */
export function utf8Bytes(s: string): Uint8Array {
  const out: number[] = []
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1)
      if (d >= 0xdc00 && d <= 0xdfff) {
        c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00)
        i++
        out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
        continue
      }
    }
    if (c >= 0xd800 && c <= 0xdfff) { out.push(0x3f); continue }
    if (c < 0x80) out.push(c)
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63))
    else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
  }
  return Uint8Array.from(out)
}

// ── SHA-256 (java.security.MessageDigest "SHA-256") ─────────────────────────────────────────────

const K256 = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

export function sha256(message: Uint8Array): Uint8Array {
  const bitLen = message.length * 8
  const padded = new Uint8Array(((message.length + 9 + 63) >> 6) << 6)
  padded.set(message)
  padded[message.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000))
  view.setUint32(padded.length - 4, bitLen >>> 0)
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19])
  const w = new Uint32Array(64)
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n))
  for (let off = 0; off < padded.length; off += 64) {
    for (let t = 0; t < 16; t++) w[t] = view.getUint32(off + t * 4)
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3)
      const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10)
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0
    }
    let [a, b, c, d, e, f, g, hh] = h
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (hh + S1 + ch + K256[t] + w[t]) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0
  }
  const out = new Uint8Array(32)
  const ov = new DataView(out.buffer)
  for (let i = 0; i < 8; i++) ov.setUint32(i * 4, h[i])
  return out
}

// ── java.util.Random (48-bit LCG + Marsaglia polar nextGaussian) ────────────────────────────────

const MULT = 0x5DEECE66Dn
const ADD = 0xBn
const MASK48 = (1n << 48n) - 1n

export class JavaUtilRandom {
  private seed: bigint
  private nextNextGaussian = 0
  private haveNextNextGaussian = false

  /** `java.util.Random(seed)` with a Long seed (BigInt, wrapped to 64 bits). */
  constructor(seed: bigint) {
    this.seed = (BigInt.asIntN(64, seed) ^ MULT) & MASK48
  }

  protected next(bits: number): number {
    this.seed = (this.seed * MULT + ADD) & MASK48
    return Number(BigInt.asIntN(32, this.seed >> BigInt(48 - bits)))
  }

  nextDouble(): number {
    return (this.next(26) * 134217728 + this.next(27)) * 2 ** -53
  }

  nextGaussian(): number {
    if (this.haveNextNextGaussian) {
      this.haveNextNextGaussian = false
      return this.nextNextGaussian
    }
    let v1: number
    let v2: number
    let s: number
    do {
      v1 = 2 * this.nextDouble() - 1
      v2 = 2 * this.nextDouble() - 1
      s = v1 * v1 + v2 * v2
    } while (s >= 1 || s === 0)
    const multiplier = Math.sqrt(-2 * Math.log(s) / s)
    this.nextNextGaussian = v2 * multiplier
    this.haveNextNextGaussian = true
    return v1 * multiplier
  }
}

// ── kotlin.random.Random (the parts the voice/scene code draws from) ─────────────────────────────

/** The `kotlin.random.Random` surface these ports use: `nextInt(until)` in `[0, until)`. */
export interface KtRandom {
  nextInt(until: number): number
}

/**
 * Runtime stand-in for `Random.Default`. Kotlin's default source is not reproducible anyway
 * (seeded from the platform), so any uniform `[0, until)` source is behavior-equivalent.
 * Tests inject a scripted [KtRandom] instead.
 */
export const defaultKtRandom: KtRandom = {
  nextInt(until: number): number {
    if (until <= 0) throw new Error(`bound must be positive: ${until}`)
    return Math.floor(Math.random() * until)
  },
}

/** Kotlin `Iterable<T>.shuffled(random)`: `toMutableList().apply { shuffle(random) }`. */
export function ktShuffled<T>(items: readonly T[], random: KtRandom): T[] {
  const list = [...items]
  // kotlin.collections.shuffle(random): for (i in lastIndex downTo 1) swap(i, random.nextInt(i + 1))
  for (let i = list.length - 1; i >= 1; i--) {
    const j = random.nextInt(i + 1)
    const tmp = list[i]
    list[i] = list[j]
    list[j] = tmp
  }
  return list
}

/** Kotlin `Collection<T>.random(random)`. */
export function ktRandomElement<T>(items: readonly T[], random: KtRandom = defaultKtRandom): T {
  if (items.length === 0) throw new Error('Collection is empty.')
  return items[random.nextInt(items.length)]
}

// ── Kotlin case-insensitive String ops (Char.equals(ignoreCase = true)) ─────────────────────────

function upperChar(c: string): string {
  const u = c.toUpperCase()
  return u.length === 1 ? u : c
}
function lowerChar(c: string): string {
  const l = c.toLowerCase()
  return l.length === 1 ? l : c
}

/** Kotlin `Char.equals(other, ignoreCase = true)`. */
export function charEqualsIgnoreCase(a: string, b: string): boolean {
  if (a === b) return true
  const ua = upperChar(a)
  const ub = upperChar(b)
  return ua === ub || lowerChar(ua) === lowerChar(ub)
}

/** Kotlin `String.regionMatches(thisOffset, other, otherOffset, length, ignoreCase = true)`. */
export function regionMatchesIgnoreCase(s: string, offset: number, other: string, otherOffset: number, length: number): boolean {
  if (otherOffset < 0 || offset < 0 || offset > s.length - length || otherOffset > other.length - length) return false
  for (let i = 0; i < length; i++) {
    if (!charEqualsIgnoreCase(s[offset + i], other[otherOffset + i])) return false
  }
  return true
}

/** Kotlin `String.startsWith(prefix, ignoreCase = true)`. */
export const startsWithIgnoreCase = (s: string, prefix: string): boolean =>
  regionMatchesIgnoreCase(s, 0, prefix, 0, prefix.length)

/** Kotlin `CharSequence.contains(other, ignoreCase = true)`. */
export function containsIgnoreCase(s: string, other: string): boolean {
  for (let i = 0; i <= s.length - other.length; i++) {
    if (regionMatchesIgnoreCase(s, i, other, 0, other.length)) return true
  }
  return false
}

/** Kotlin `String.equals(other, ignoreCase = true)`. */
export const equalsIgnoreCase = (a: string, b: string): boolean =>
  a.length === b.length && regionMatchesIgnoreCase(a, 0, b, 0, a.length)

/** Kotlin `String.substringBefore(delimiter)` (whole string when absent). */
export function substringBefore(s: string, delimiter: string): string {
  const i = s.indexOf(delimiter)
  return i < 0 ? s : s.slice(0, i)
}

/** okio `ByteString.utf8()`: UTF-8 decode, malformed sequences -> U+FFFD. */
export function utf8Decode(bytes: Uint8Array): string {
  let out = ''
  let i = 0
  while (i < bytes.length) {
    const b0 = bytes[i]
    if (b0 < 0x80) { out += String.fromCharCode(b0); i++; continue }
    let need = 0
    let cp = 0
    let min = 0
    if (b0 >= 0xc2 && b0 <= 0xdf) { need = 1; cp = b0 & 0x1f; min = 0x80 }
    else if (b0 >= 0xe0 && b0 <= 0xef) { need = 2; cp = b0 & 0x0f; min = 0x800 }
    else if (b0 >= 0xf0 && b0 <= 0xf4) { need = 3; cp = b0 & 0x07; min = 0x10000 }
    else { out += '�'; i++; continue }
    let j = 1
    for (; j <= need; j++) {
      const b = bytes[i + j]
      if (b === undefined || (b & 0xc0) !== 0x80) break
      cp = (cp << 6) | (b & 0x3f)
    }
    if (j <= need || cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
      out += '�'
      i += Math.max(1, j)
      continue
    }
    out += String.fromCodePoint(cp)
    i += need + 1
  }
  return out
}

/** `URLEncoder.encode(s, "UTF-8")` (application/x-www-form-urlencoded). */
export function javaUrlEncode(s: string): string {
  let out = ''
  for (const b of utf8Bytes(s)) {
    const c = String.fromCharCode(b)
    if (/[A-Za-z0-9.\-*_]/.test(c)) out += c
    else if (c === ' ') out += '+'
    else out += '%' + b.toString(16).toUpperCase().padStart(2, '0')
  }
  return out
}
