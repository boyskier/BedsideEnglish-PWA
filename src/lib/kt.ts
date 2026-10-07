// Kotlin/JVM standard-library semantics that differ from JavaScript and are observable in
// the Android behavior oracle. Use these instead of the JS built-ins whenever the Kotlin
// source relies on the JVM behavior (string templates of Doubles, String.format, trim, ...).

import { javaFixed } from './canon'
import { javaDoubleString } from './orgjson'

export { javaDoubleString, javaFixed }

/** Kotlin `"$d"` / `d.toString()` for a value typed Double in Kotlin ("5.0", "1.0E-4"). */
export const ktDouble = (d: number): string => javaDoubleString(d)

/** Kotlin Float.toString() (shortest float32 repr). */
export function ktFloat(f: number): string {
  const x = Math.fround(f)
  if (!Number.isFinite(x) || x === 0) return javaDoubleString(x)
  // Shortest decimal that round-trips through float32.
  for (let p = 1; p <= 9; p++) {
    const s = x.toPrecision(p)
    if (Math.fround(Number(s)) === x) return javaDoubleString(Number(s))
  }
  return javaDoubleString(x)
}

/** Kotlin Char.isWhitespace(): Character.isWhitespace || Character.isSpaceChar. */
export function isKtWhitespace(ch: string): boolean {
  return /[\s   \u001c-\u001f]/.test(ch) && ch !== '﻿'
}

/** Kotlin String.trim() (isWhitespace), which unlike JS trim() keeps U+FEFF. */
export function ktTrim(s: string): string {
  let a = 0
  let b = s.length
  while (a < b && isKtWhitespace(s[a])) a++
  while (b > a && isKtWhitespace(s[b - 1])) b--
  return s.slice(a, b)
}

export const ktIsBlank = (s: string | null | undefined): boolean => s == null || ktTrim(s).length === 0
export const ktIsNotBlank = (s: string | null | undefined): s is string => !ktIsBlank(s)

/** Kotlin String?.orEmpty(). */
export const orEmpty = (s: string | null | undefined): string => s ?? ''

/** Kotlin `ifBlank { fallback }`. */
export const ifBlank = (s: string, fallback: () => string): string => (ktIsBlank(s) ? fallback() : s)

/** Kotlin Double.roundToInt() / Math.round(double): floor(x + 0.5). Throws on NaN like Kotlin. */
export function roundToInt(x: number): number {
  if (Number.isNaN(x)) throw new Error('Cannot round NaN value.')
  const r = Math.floor(x + 0.5)
  return r === 0 ? 0 : r
}

/** Kotlin `coerceIn`. */
export const coerceIn = (x: number, min: number, max: number): number => (x < min ? min : x > max ? max : x)

/** Kotlin Int division (truncates toward zero). */
export const intDiv = (a: number, b: number): number => {
  if (b === 0) throw new Error('/ by zero')
  return Math.trunc(a / b)
}

/** Kotlin Int remainder (sign of dividend). JS % already matches. */
export const intRem = (a: number, b: number): number => a % b

/**
 * java.lang.String.format(Locale.ROOT, fmt, args) for the conversions used in the Android
 * sources: %s %d %f %.Nf %,d %x %X %c %b %% %n with flags [-0+ ,] and width.
 * Floating output rounds HALF_UP on the shortest decimal repr, like the JDK Formatter.
 */
export function jFormat(fmt: string, ...args: unknown[]): string {
  let argIndex = 0
  return fmt.replace(/%(\d+\$)?([-#+ 0,(]*)(\d+)?(?:\.(\d+))?([a-zA-Z%])/g, (_m, pos, flags: string, width, prec, conv: string) => {
    if (conv === '%') return pad('%', flags, width)
    if (conv === 'n') return '\n'
    const arg = pos ? args[parseInt(pos, 10) - 1] : args[argIndex++]
    let out: string
    switch (conv) {
      case 's':
      case 'S':
        out = arg === null || arg === undefined ? 'null' : typeof arg === 'number' && !Number.isInteger(arg) ? javaDoubleString(arg) : String(arg)
        if (prec !== undefined) out = out.slice(0, parseInt(prec, 10))
        if (conv === 'S') out = out.toUpperCase()
        break
      case 'd': {
        const n = typeof arg === 'bigint' ? arg : BigInt(Math.trunc(Number(arg)))
        const neg = n < 0n
        let digits = (neg ? -n : n).toString()
        if (flags.includes(',')) digits = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
        out = (neg ? '-' : flags.includes('+') ? '+' : flags.includes(' ') ? ' ' : '') + digits
        if (flags.includes('0') && width) {
          const w = parseInt(width, 10)
          const sign = /^[-+ ]/.test(out) ? out[0] : ''
          const body = sign ? out.slice(1) : out
          out = sign + body.padStart(w - sign.length, '0')
        }
        break
      }
      case 'f': {
        const x = Number(arg)
        const p = prec === undefined ? 6 : parseInt(prec, 10)
        if (!Number.isFinite(x)) { out = Number.isNaN(x) ? 'NaN' : x > 0 ? 'Infinity' : '-Infinity'; break }
        let s = javaFixed(x, p)
        if (s.startsWith('-') && /^-[0.]+$/.test(s) && !Object.is(x, -0) && x > -1e-300) {
          // JDK keeps the sign for negative values that round to zero ("-0.0").
        }
        if (flags.includes(',')) {
          const [i, f] = s.replace('-', '').split('.')
          s = (s.startsWith('-') ? '-' : '') + i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (f !== undefined ? '.' + f : '')
        }
        if (flags.includes('+') && !s.startsWith('-')) s = '+' + s
        out = s
        if (flags.includes('0') && width) {
          const w = parseInt(width, 10)
          const sign = /^[-+]/.test(out) ? out[0] : ''
          out = sign + out.slice(sign.length).padStart(w - sign.length, '0')
        }
        break
      }
      case 'x':
      case 'X': {
        const n = Number(arg)
        out = (n < 0 ? (n >>> 0) : n).toString(16)
        if (conv === 'X') out = out.toUpperCase()
        if (flags.includes('0') && width) out = out.padStart(parseInt(width, 10), '0')
        break
      }
      case 'c':
        out = typeof arg === 'number' ? String.fromCharCode(arg) : String(arg)
        break
      case 'b':
      case 'B':
        out = arg === null || arg === undefined ? 'false' : typeof arg === 'boolean' ? String(arg) : 'true'
        break
      default:
        throw new Error(`jFormat: unsupported conversion %${conv}`)
    }
    return pad(out, flags, width)
  })
}

function pad(s: string, flags: string, width: string | undefined): string {
  if (!width) return s
  const w = parseInt(width, 10)
  if (s.length >= w) return s
  return flags.includes('-') ? s.padEnd(w) : flags.includes('0') ? s : s.padStart(w)
}

/** Kotlin `String.toIntOrNull()` (radix 10, optional sign, int32 range). */
export function toIntOrNull(s: string | null | undefined): number | null {
  if (s == null || !/^[+-]?\d+$/.test(s)) return null
  const n = Number(s)
  return n >= -2147483648 && n <= 2147483647 ? n : null
}

/** Kotlin `String.toLongOrNull()`. */
export function toLongOrNull(s: string | null | undefined): number | null {
  if (s == null || !/^[+-]?\d+$/.test(s)) return null
  return Number(s)
}

/** Kotlin `String.toDoubleOrNull()` (Java Double.parseDouble grammar, no trimming by Kotlin). */
export function toDoubleOrNull(s: string | null | undefined): number | null {
  if (s == null) return null
  // Kotlin's ScreenFloatValueRegEx allows [\x00-\x20]* on both sides, like Double.parseDouble.
  const t = s.replace(/^[\u0000- ]+|[\u0000- ]+$/g, '')
  if (/^[+-]?(NaN|Infinity)$/.test(t)) return Number(t.replace('+', ''))
  if (/^[+-]?0[xX]/.test(t)) return null
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?[fFdD]?$/.test(t)) return null
  return Number(t.replace(/[fFdD]$/, ''))
}

/** Kotlin `String.capitalize()` / `replaceFirstChar { it.uppercase() }` (first UTF-16 unit, Locale.ROOT). */
export const capitalizeFirst = (s: string): string => (s.length === 0 ? s : s[0].toUpperCase() + s.slice(1))

/** Kotlin `lines()` — splits on \r\n, \n, \r. */
export const ktLines = (s: string): string[] => s.split(/\r\n|\n|\r/)

/** Kotlin `List.chunked`. */
export function chunked<T>(xs: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size))
  return out
}

/** Kotlin `sortedBy` / `sortedWith(compareBy)` — stable sort (JS Array.sort is stable too). */
export function sortedBy<T>(xs: readonly T[], ...keys: ((x: T) => unknown)[]): T[] {
  return [...xs].sort((a, b) => {
    for (const k of keys) {
      const c = compareValues(k(a), k(b))
      if (c !== 0) return c
    }
    return 0
  })
}

/** Kotlin `compareValues`: nulls first, then natural order (UTF-16 order for strings). */
export function compareValues(a: unknown, b: unknown): number {
  if (a === b) return 0
  if (a == null) return -1
  if (b == null) return 1
  if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : a > b ? 1 : 0
  if (typeof a === 'boolean' && typeof b === 'boolean') return a === b ? 0 : a ? 1 : -1
  const sa = String(a)
  const sb = String(b)
  return sa < sb ? -1 : sa > sb ? 1 : 0
}

/** Kotlin `groupBy` preserving first-seen key order (LinkedHashMap). */
export function groupBy<T, K>(xs: readonly T[], key: (x: T) => K): Map<K, T[]> {
  const m = new Map<K, T[]>()
  for (const x of xs) {
    const k = key(x)
    const g = m.get(k)
    if (g) g.push(x)
    else m.set(k, [x])
  }
  return m
}

/** Kotlin `distinctBy` (first occurrence wins). */
export function distinctBy<T, K>(xs: readonly T[], key: (x: T) => K): T[] {
  const seen = new Set<K>()
  const out: T[] = []
  for (const x of xs) {
    const k = key(x)
    if (!seen.has(k)) { seen.add(k); out.push(x) }
  }
  return out
}

/** Kotlin `maxByOrNull` (first maximal element wins). */
export function maxByOrNull<T>(xs: readonly T[], sel: (x: T) => number): T | null {
  let best: T | null = null
  let bestV = -Infinity
  let first = true
  for (const x of xs) {
    const v = sel(x)
    if (first || v > bestV) { best = x; bestV = v; first = false }
  }
  return best
}

/** Kotlin `minByOrNull` (first minimal element wins). */
export function minByOrNull<T>(xs: readonly T[], sel: (x: T) => number): T | null {
  let best: T | null = null
  let bestV = Infinity
  let first = true
  for (const x of xs) {
    const v = sel(x)
    if (first || v < bestV) { best = x; bestV = v; first = false }
  }
  return best
}

/** Kotlin `Iterable<Double>.average()` — NaN for empty. */
export const average = (xs: readonly number[]): number => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length)

/** Kotlin `take`/`takeLast` guard (negative -> error). */
export const takeLast = <T>(xs: readonly T[], n: number): T[] => (n <= 0 ? [] : xs.slice(Math.max(0, xs.length - n)))

/** Java `Character.isLetterOrDigit` approximation over Unicode categories. */
export const isLetterOrDigit = (ch: string): boolean => /[\p{L}\p{Nd}]/u.test(ch)
export const isLetter = (ch: string): boolean => /\p{L}/u.test(ch)
export const isDigit = (ch: string): boolean => /\p{Nd}/u.test(ch)
export const isUpperCase = (ch: string): boolean => /\p{Lu}/u.test(ch)
export const isLowerCase = (ch: string): boolean => /\p{Ll}/u.test(ch)

/** java.time.LocalDateTime ISO_LOCAL_DATE_TIME parse -> epoch millis in UTC-agnostic "local" space, or null. */
export function parseLocalDateTime(s: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?$/.exec(s)
  if (!m) return null
  const [y, mo, d, h, mi, se, frac] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? '0', m[7] ?? '0']
  const ms = Date.UTC(+y, +mo - 1, +d, +h, +mi, +se, Math.floor(Number('0.' + frac) * 1000))
  const check = new Date(ms)
  if (check.getUTCFullYear() !== +y || check.getUTCMonth() !== +mo - 1 || check.getUTCDate() !== +d || +h > 23 || +mi > 59 || +se > 59) return null
  return ms
}

/** java.time.LocalDateTime.toString() for a "local" epoch-millis value (see parseLocalDateTime). */
export function formatLocalDateTime(ms: number): string {
  const d = new Date(ms)
  const p = (n: number, w = 2) => String(n).padStart(w, '0')
  const base = `${p(d.getUTCFullYear(), 4)}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`
  const sec = d.getUTCSeconds()
  const milli = d.getUTCMilliseconds()
  if (sec === 0 && milli === 0) return base
  return base + ':' + p(sec) + (milli ? '.' + p(milli, 3) : '')
}

/** java.time.LocalDate parse ("yyyy-MM-dd") -> epoch day, or null. */
export function parseLocalDate(s: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (!m) return null
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3])
  const d = new Date(ms)
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null
  return Math.round(ms / 86400000)
}

/** Epoch day -> "yyyy-MM-dd". */
export function formatLocalDate(epochDay: number): string {
  const d = new Date(epochDay * 86400000)
  return `${String(d.getUTCFullYear()).padStart(4, '0')}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
}
