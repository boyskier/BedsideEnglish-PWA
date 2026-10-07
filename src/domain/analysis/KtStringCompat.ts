// Kotlin/JVM stdlib helpers used by the F-pronunciation ports (PronunciationEngine, the speaking
// judges, L1 catalogs, stats engines). Not a Kotlin file: a helper owned by group F-pronunciation,
// candidate for promotion to src/lib (see docs/port-notes/F-pronunciation.md).
import { isJsonNull, JSONArray, JSONObject } from '@/lib/orgjson'
import { isKtWhitespace, javaDoubleString, ktLines } from '@/lib/kt'

const ktIsBlankLine = (s: string): boolean => {
  for (let i = 0; i < s.length; i++) if (!isKtWhitespace(s[i])) return false
  return true
}

/**
 * Kotlin `String.trimIndent()` (= `replaceIndent("")`), applied to the runtime string exactly like
 * Kotlin does it: after template interpolation, so interpolated multi-line values take part in the
 * minimal-indent computation.
 */
export function ktTrimIndent(s: string): string {
  const lines = ktLines(s)
  let minCommonIndent: number | null = null
  for (const line of lines) {
    if (ktIsBlankLine(line)) continue
    let w = 0
    while (w < line.length && isKtWhitespace(line[w])) w++
    if (minCommonIndent === null || w < minCommonIndent) minCommonIndent = w
  }
  const cut = minCommonIndent ?? 0
  const lastIndex = lines.length - 1
  const out: string[] = []
  lines.forEach((value, index) => {
    if ((index === 0 || index === lastIndex) && ktIsBlankLine(value)) return
    out.push(value.slice(cut))
  })
  return out.join('\n')
}

/** java.lang.Math.round(double): floor(x + 1/2) computed without the addition's rounding error. */
export function javaMathRound(x: number): number {
  if (Number.isNaN(x)) return 0
  if (!Number.isFinite(x)) return x > 0 ? Number.MAX_SAFE_INTEGER : Number.MIN_SAFE_INTEGER
  const floor = Math.floor(x)
  const r = x - floor >= 0.5 ? floor + 1 : floor
  return r === 0 ? 0 : r
}

/** Kotlin `Double.toInt()`: truncation toward zero, NaN -> 0, saturating at the Int range. */
export function ktDoubleToInt(x: number): number {
  if (Number.isNaN(x)) return 0
  if (x >= 2147483647) return 2147483647
  if (x <= -2147483648) return -2147483648
  const t = Math.trunc(x)
  return t === 0 ? 0 : t
}

/** Kotlin Map<String, Any?> as seen from TS: a JS Map or a plain object record. */
export type KtAnyMap = ReadonlyMap<string, unknown> | Readonly<Record<string, unknown>>

/** `value is Map<*, *>` for values handed over from TS callers (org.json objects are not Maps). */
export function isKtMap(v: unknown): v is KtAnyMap {
  if (v instanceof Map) return true
  return v !== null && typeof v === 'object' && !Array.isArray(v) &&
    !(v instanceof JSONObject) && !(v instanceof JSONArray) && !(v instanceof Set) && !isJsonNull(v)
}

export function ktMapGet(m: KtAnyMap, key: string): unknown {
  if (m instanceof Map) return m.get(key)
  return Object.prototype.hasOwnProperty.call(m, key) ? (m as Record<string, unknown>)[key] : undefined
}

export function ktMapHas(m: KtAnyMap, key: string): boolean {
  if (m instanceof Map) return m.has(key)
  return Object.prototype.hasOwnProperty.call(m, key)
}

export function ktMapEntries(m: KtAnyMap): [string, unknown][] {
  if (m instanceof Map) return [...m.entries()].map(([k, v]) => [String(k), v])
  return Object.entries(m)
}

/**
 * Kotlin `Any?.toString()` for the values that reach the ported code: strings, Kotlin numbers
 * (an integral JS number is treated as Int/Long, a fractional one as Double), booleans, org.json
 * values (JSONObject.NULL -> "null"), lists ("[a, b]") and maps ("{k=v}"). `null`/`undefined`
 * return null so callers can keep Kotlin's `?.toString()` null-propagation.
 */
export function ktAnyToString(v: unknown): string | null {
  if (v === null || v === undefined) return null
  if (isJsonNull(v)) return 'null'
  if (typeof v === 'string') return v
  if (typeof v === 'number') return Number.isInteger(v) && !Object.is(v, -0) ? String(v) : javaDoubleString(v)
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  if (v instanceof JSONObject || v instanceof JSONArray) return v.toString()
  if (Array.isArray(v)) return '[' + v.map((x) => ktAnyToString(x) ?? 'null').join(', ') + ']'
  if (isKtMap(v)) return '{' + ktMapEntries(v).map(([k, x]) => `${k}=${ktAnyToString(x) ?? 'null'}`).join(', ') + '}'
  return String(v)
}

// Character.toUpperCase(char)/toLowerCase(char): one UTF-16 unit in, one out.
const upperChar = (c: string): string => { const u = c.toUpperCase(); return u.length === 1 ? u : c }
const lowerChar = (c: string): string => { const l = c.toLowerCase(); return l.length === 1 ? l : c }

/** Kotlin Char.equals(other, ignoreCase = true). */
export function ktCharEqualsIgnoreCase(a: string, b: string): boolean {
  if (a === b) return true
  const ua = upperChar(a)
  const ub = upperChar(b)
  return ua === ub || lowerChar(ua) === lowerChar(ub)
}

/** Kotlin String.regionMatches(thisOffset, other, otherOffset, length, ignoreCase = true). */
function regionMatchesIgnoreCase(s: string, offset: number, other: string): boolean {
  if (offset < 0 || offset + other.length > s.length) return false
  for (let i = 0; i < other.length; i++) if (!ktCharEqualsIgnoreCase(s[offset + i], other[i])) return false
  return true
}

/** Kotlin `startsWith(prefix, ignoreCase = true)`. */
export const ktStartsWithIgnoreCase = (s: string, prefix: string): boolean => regionMatchesIgnoreCase(s, 0, prefix)

/** Kotlin `String.equals(other, ignoreCase = true)`. */
export const ktEqualsIgnoreCase = (a: string, b: string): boolean => a.length === b.length && regionMatchesIgnoreCase(a, 0, b)

/** Kotlin `take(n)` / `takeLast(n)` argument check. */
export function requireNonNegative(n: number): number {
  if (n < 0) throw new Error(`Requested element count ${n} is less than zero.`)
  return n
}

/** java.lang.Double.compare: NaN is greatest, -0.0 < 0.0 (natural order of Kotlin Double). */
export function javaDoubleCompare(a: number, b: number): number {
  if (a < b) return -1
  if (a > b) return 1
  const an = Number.isNaN(a)
  const bn = Number.isNaN(b)
  if (an || bn) return an === bn ? 0 : an ? 1 : -1
  if (a === 0 && b === 0) {
    const na = Object.is(a, -0)
    const nb = Object.is(b, -0)
    return na === nb ? 0 : na ? -1 : 1
  }
  return 0
}

/** Kotlin `Double.coerceIn(min, max)` (NaN passes through). */
export function ktCoerceInDouble(x: number, min: number, max: number): number {
  if (min > max) throw new Error(`Cannot coerce value to an empty range: maximum ${max} is less than minimum ${min}.`)
  if (x < min) return min
  if (x > max) return max
  return x
}
