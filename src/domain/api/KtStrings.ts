// Kotlin String/Char case-insensitive comparisons (`equals`/`startsWith`/`contains` with
// ignoreCase = true), which compare char by char via Char.uppercaseChar()/lowercaseChar()
// rather than lower-casing the whole string (that can change the length, e.g. 'İ').
//
// Not a Kotlin file: a helper owned by group G-api (candidate for promotion to src/lib/kt.ts).

import { isKtWhitespace } from '@/lib/kt'

/** Character.toUpperCase(char): a one-char mapping (JS full mappings like 'ß' -> "SS" do not apply). */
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

/** Kotlin `String.equals(other, ignoreCase = true)`. */
export function equalsIgnoreCase(a: string | null | undefined, b: string | null | undefined): boolean {
  if (a == null || b == null) return a == b
  return a.length === b.length && regionMatchesIgnoreCase(a, 0, b, 0, a.length)
}

/** Kotlin `String.startsWith(prefix, ignoreCase = true)`. */
export function startsWithIgnoreCase(s: string, prefix: string): boolean {
  return regionMatchesIgnoreCase(s, 0, prefix, 0, prefix.length)
}

/** Kotlin `String.contains(other, ignoreCase = true)`. */
export function containsIgnoreCase(s: string, other: string): boolean {
  for (let i = 0; i <= s.length - other.length; i++) {
    if (regionMatchesIgnoreCase(s, i, other, 0, other.length)) return true
  }
  return false
}

/** Kotlin `String.trimStart()` (Char.isWhitespace). */
export function ktTrimStart(s: string): string {
  let a = 0
  while (a < s.length && isKtWhitespace(s[a])) a++
  return s.slice(a)
}

/** Kotlin `String.removePrefix(prefix)`. */
export const removePrefix = (s: string, prefix: string): string => (s.startsWith(prefix) ? s.slice(prefix.length) : s)

/** Kotlin `Iterable<T>.distinct()` (first occurrence wins). */
export function distinct<T>(xs: Iterable<T>): T[] {
  return [...new Set(xs)]
}
