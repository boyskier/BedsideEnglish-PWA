// Byte/charset helpers with JVM/Android semantics, for the ported provider services.
//
// Not a Kotlin file: a helper owned by group G-api. Kotlin's `String.toByteArray()` (UTF-8, an
// unpaired surrogate becomes '?'), `bufferedReader().readText()` (UTF-8, malformed input becomes
// U+FFFD), `android.util.Base64` / `java.util.Base64` and `java.net.URLEncoder` are observable in
// request bodies and headers, so they are reproduced here instead of relying on DOM APIs.

import { IllegalArgumentException } from './JvmExceptions'

/** Kotlin `String.toByteArray(Charsets.UTF_8)`: an unpaired surrogate encodes as '?' (0x3F), like the JDK. */
export function utf8Encode(s: string): Uint8Array {
  const out: number[] = []
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = i + 1 < s.length ? s.charCodeAt(i + 1) : -1
      if (d >= 0xdc00 && d <= 0xdfff) {
        const cp = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00)
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f))
        i++
        continue
      }
      out.push(0x3f)
      continue
    }
    if (c >= 0xdc00 && c <= 0xdfff) { out.push(0x3f); continue }
    if (c < 0x80) out.push(c)
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f))
    else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f))
  }
  return Uint8Array.from(out)
}

/** Kotlin `bufferedReader().readText()` over UTF-8 bytes (malformed sequences become U+FFFD). */
export function utf8Decode(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false, ignoreBOM: true }).decode(bytes)
}

/** Concatenate byte arrays (ByteArrayOutputStream). */
export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(total)
  let off = 0
  for (const p of parts) { out.set(p, off); off += p.length }
  return out
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** `android.util.Base64.encodeToString(bytes, NO_WRAP)` == `java.util.Base64.getEncoder().encodeToString(bytes)`. */
export function base64Encode(bytes: Uint8Array): string {
  let out = ''
  let i = 0
  for (; i + 2 < bytes.length; i += 3) {
    const v = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]
    out += B64[(v >> 18) & 63] + B64[(v >> 12) & 63] + B64[(v >> 6) & 63] + B64[v & 63]
  }
  const rest = bytes.length - i
  if (rest === 1) {
    const v = bytes[i] << 16
    out += B64[(v >> 18) & 63] + B64[(v >> 12) & 63] + '=='
  } else if (rest === 2) {
    const v = (bytes[i] << 16) | (bytes[i + 1] << 8)
    out += B64[(v >> 18) & 63] + B64[(v >> 12) & 63] + B64[(v >> 6) & 63] + '='
  }
  return out
}

const SKIP = -1
const EQUALS = -2
const DECODE: Int8Array = (() => {
  const t = new Int8Array(256).fill(SKIP)
  for (let i = 0; i < B64.length; i++) t[B64.charCodeAt(i)] = i
  t['='.charCodeAt(0)] = EQUALS
  return t
})()

/**
 * `android.util.Base64.decode(str, Base64.DEFAULT)`: the Android decoder's state machine. Every
 * character outside the alphabet (whitespace included) is skipped; a malformed padding layout
 * throws IllegalArgumentException("bad base-64"), exactly as Android does. The string is taken as
 * its low byte per char (Android decodes `str.getBytes()`; non-ASCII input is invalid anyway).
 */
export function androidBase64Decode(str: string): Uint8Array {
  const input = utf8Encode(str)
  const out: number[] = []
  let state = 0
  let value = 0
  for (let p = 0; p < input.length; p++) {
    const d = DECODE[input[p]]
    switch (state) {
      case 0:
        if (d >= 0) { value = d; state++ } else if (d !== SKIP) throw new IllegalArgumentException('bad base-64')
        break
      case 1:
        if (d >= 0) { value = (value << 6) | d; state++ } else if (d !== SKIP) throw new IllegalArgumentException('bad base-64')
        break
      case 2:
        if (d >= 0) { value = (value << 6) | d; state++ } else if (d === EQUALS) { out.push((value >> 4) & 0xff); state = 4 } else if (d !== SKIP) throw new IllegalArgumentException('bad base-64')
        break
      case 3:
        if (d >= 0) {
          value = (value << 6) | d
          out.push((value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff)
          state = 0
        } else if (d === EQUALS) {
          out.push((value >> 10) & 0xff, (value >> 2) & 0xff)
          state = 5
        } else if (d !== SKIP) throw new IllegalArgumentException('bad base-64')
        break
      case 4:
        if (d === EQUALS) state++
        else if (d !== SKIP) throw new IllegalArgumentException('bad base-64')
        break
      case 5:
        if (d !== SKIP) throw new IllegalArgumentException('bad base-64')
        break
    }
  }
  switch (state) {
    case 1: throw new IllegalArgumentException('bad base-64')
    case 2: out.push((value >> 4) & 0xff); break
    case 3: out.push((value >> 10) & 0xff, (value >> 2) & 0xff); break
    case 4: throw new IllegalArgumentException('bad base-64')
  }
  return Uint8Array.from(out)
}

/** `java.util.Base64.getDecoder().decode(str)` (strict RFC 4648 basic decoder). */
export function javaBase64Decode(str: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(str)) throw new IllegalArgumentException('Illegal base64 character')
  const stripped = str.replace(/=+$/, '')
  const padded = str.length - stripped.length
  if (stripped.length % 4 === 1 || (padded > 0 && (stripped.length + padded) % 4 !== 0)) {
    throw new IllegalArgumentException('Last unit does not have enough valid bits')
  }
  return androidBase64Decode(str)
}

/** `java.net.URLEncoder.encode(s, "UTF-8")` (application/x-www-form-urlencoded). */
export function urlEncode(s: string): string {
  let out = ''
  for (const b of utf8Encode(s)) {
    const c = String.fromCharCode(b)
    if ((b >= 0x61 && b <= 0x7a) || (b >= 0x41 && b <= 0x5a) || (b >= 0x30 && b <= 0x39) || c === '.' || c === '-' || c === '*' || c === '_') out += c
    else if (c === ' ') out += '+'
    else out += '%' + b.toString(16).toUpperCase().padStart(2, '0')
  }
  return out
}
