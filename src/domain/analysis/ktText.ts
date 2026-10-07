// Kotlin stdlib text semantics used by the prompt builders (group C-prompts helper).
// Candidates for src/lib/kt.ts — kept here because shared lib files are coordinator-owned.
//
// - trimIndent: kotlin.text.trimIndent (runs AFTER template interpolation, so an interpolated
//   multi-line value with a smaller indent changes the common indent — that is observable).
// - ktReplace: String.replace(old, new) — literal, all occurrences, no `$` replacement patterns.
// - ktToString: Any?.toString() for the Kotlin-shaped values (Map/List/JSON/number) the prompt
//   builders interpolate.

import { JSONArray, JSONObject, isJsonNull, javaDoubleString } from '@/lib/orgjson'
import { isKtWhitespace, ktTrim } from '@/lib/kt'
import { type AnyMap, isAnyMap, mapEntries } from './SessionMapper'

/**
 * Kotlin `Map<String, Any?>` as passed between ported domain functions: a JS Map (insertion
 * order == LinkedHashMap) or a plain object — the shared convention from SessionMapper.ts.
 */
export type KMap = AnyMap

/** Kotlin `String.lines()` (splits on \r\n, \n, \r). */
function lines(s: string): string[] {
  return s.split(/\r\n|\n|\r/)
}

function indentWidth(s: string): number {
  for (let i = 0; i < s.length; i++) if (!isKtWhitespace(s[i])) return i
  return s.length
}

const isBlank = (s: string): boolean => ktTrim(s).length === 0

/** kotlin.text.trimIndent() == replaceIndent(""). */
export function trimIndent(s: string): string {
  const ls = lines(s)
  let min: number | null = null
  for (const l of ls) {
    if (isBlank(l)) continue
    const w = indentWidth(l)
    if (min === null || w < min) min = w
  }
  const cut = min ?? 0
  const lastIndex = ls.length - 1
  const out: string[] = []
  ls.forEach((value, index) => {
    if ((index === 0 || index === lastIndex) && isBlank(value)) return
    out.push(value.slice(cut))
  })
  return out.join('\n')
}

/** Kotlin `String.replace(oldValue, newValue)` (ignoreCase = false): literal, every occurrence. */
export function ktReplace(s: string, oldValue: string, newValue: string): string {
  return s.replaceAll(oldValue, () => newValue)
}

/** Kotlin `String.trimEnd()` (Char.isWhitespace). */
export function ktTrimEnd(s: string): string {
  let b = s.length
  while (b > 0 && isKtWhitespace(s[b - 1])) b--
  return s.slice(0, b)
}

/** Kotlin `String.trimEnd(vararg chars)`. */
export function ktTrimEndChars(s: string, chars: readonly string[]): string {
  let b = s.length
  while (b > 0 && chars.includes(s[b - 1])) b--
  return s.slice(0, b)
}

/** Kotlin `String.equals(other, ignoreCase = true)` (per-char upper, then lower). */
export function ktEqualsIgnoreCase(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i]
    const y = b[i]
    if (x === y) continue
    const ux = x.toUpperCase()
    const uy = y.toUpperCase()
    if (ux === uy) continue
    if (ux.toLowerCase() === uy.toLowerCase()) continue
    return false
  }
  return true
}

/**
 * Kotlin `toString()` of a number held in an `Any` slot. JS cannot tell `58` (Int) from `58.0`
 * (Double); integral values print as Int, the rest as Java Double.toString.
 */
export function ktNumberString(n: number): string {
  if (Number.isInteger(n) && !Object.is(n, -0) && Math.abs(n) < 2 ** 63) return BigInt(n).toString()
  return javaDoubleString(n)
}

/** Kotlin `Any?.toString()` for the Kotlin-shaped values that flow through the prompt builders. */
export function ktToString(v: unknown): string {
  if (v === null || v === undefined) return 'null'
  if (typeof v === 'string') return v
  if (typeof v === 'number') return ktNumberString(v)
  if (typeof v === 'boolean' || typeof v === 'bigint') return String(v)
  if (v instanceof JSONObject || v instanceof JSONArray) return v.toString()
  if (isJsonNull(v)) return 'null'
  if (Array.isArray(v) || v instanceof Set) return '[' + [...v].map(ktToString).join(', ') + ']'
  if (isAnyMap(v)) return '{' + mapEntries(v).map(([k, x]) => `${k}=${ktToString(x)}`).join(', ') + '}'
  return String(v)
}

/** Kotlin `(v as? String) ?: ""`. */
export const strOf = (v: unknown): string => (typeof v === 'string' ? v : '')

/** Kotlin `is Map<*, *>` for the values held in a [KMap] (JS Map or plain object; never a JSONObject). */
export const isKMap = (v: unknown): v is KMap => isAnyMap(v)

/** Kotlin `is List<*>`/`is Collection<*>` for the values held in a [KMap]. */
export const isKList = (v: unknown): v is readonly unknown[] => Array.isArray(v)
