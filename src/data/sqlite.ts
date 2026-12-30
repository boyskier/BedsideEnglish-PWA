// SQLite semantics the Room queries in AppDao.kt rely on, reproduced for the IndexedDB port.
//
// Every AppDao query is translated to "scan in the order SQLite would visit rows, filter, stable
// sort, limit". These helpers carry the SQLite-specific parts of that translation:
//  - TEXT comparison uses the BINARY collation (memcmp over UTF-8), i.e. Unicode code point order,
//    which differs from JS/Kotlin UTF-16 code unit order only for supplementary vs U+E000..U+FFFF.
//  - LOWER() and LIKE are ASCII-only case folds in stock SQLite (no ICU extension).
//  - LIMIT n with n < 0 means "no limit"; LIMIT 0 returns nothing.
//  - ORDER BY ties keep the scan order (the temp B-tree sorter is stable w.r.t. input order).
// Tie orders were checked with EXPLAIN QUERY PLAN on SQLite 3.45.1 against the Room v8 schema and
// indices (see docs/legacy/port-notes/J-data.md, "SQL translation").

/** SQLite BINARY collation: compare by Unicode code point (UTF-8 byte order). */
export function sqliteBinaryCompare(a: string, b: string): number {
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) {
    const ca = a.charCodeAt(i)
    const cb = b.charCodeAt(i)
    if (ca === cb) continue
    // Surrogates (0xD800-0xDFFF) encode code points >= 0x10000, which sort after every BMP char
    // in UTF-8; in UTF-16 they would sort before U+E000..U+FFFF. Remap so unit order == code
    // point order (the classic UTF-16 "code point order" fix-up).
    const ka = ca >= 0xe000 ? ca - 0x800 : ca >= 0xd800 ? ca + 0x2000 : ca
    const kb = cb >= 0xe000 ? cb - 0x800 : cb >= 0xd800 ? cb + 0x2000 : cb
    return ka < kb ? -1 : 1
  }
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1
}

/** SQLite LOWER() without ICU: folds only ASCII A-Z. */
export function sqliteLower(s: string): string {
  return s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32))
}

/**
 * `value LIKE 'prefix%'` for an ASCII, wildcard-free prefix: SQLite LIKE is case-insensitive for
 * ASCII letters only, and '%' matches any (possibly empty) suffix.
 */
export function sqliteLikePrefix(value: string, asciiPrefix: string): boolean {
  if (value.length < asciiPrefix.length) return false
  return sqliteLower(value.slice(0, asciiPrefix.length)) === sqliteLower(asciiPrefix)
}

/** `LIMIT n`: negative means unbounded in SQLite; 0 returns no rows. */
export function sqliteLimit<T>(rows: T[], limit: number): T[] {
  if (limit < 0) return rows
  return rows.slice(0, limit)
}

export type SortKey<T> = { get: (row: T) => string | number | boolean | null; desc?: boolean }

/**
 * SQLite ORDER BY over [rows] already in scan order. NULLs sort first ascending / last descending
 * (NULL is the smallest value); strings use BINARY; numbers numerically. Stable, so rows that tie
 * on every key keep their scan order.
 */
export function sqliteOrderBy<T>(rows: readonly T[], ...keys: SortKey<T>[]): T[] {
  const indexed = rows.map((row, i) => ({ row, i }))
  indexed.sort((x, y) => {
    for (const k of keys) {
      const c = compareSqlValues(k.get(x.row), k.get(y.row))
      if (c !== 0) return k.desc ? -c : c
    }
    return x.i - y.i
  })
  return indexed.map((e) => e.row)
}

/** SQLite cross-type ordering: NULL < numeric < TEXT. */
export function compareSqlValues(a: string | number | boolean | null | undefined, b: string | number | boolean | null | undefined): number {
  const rank = (v: unknown) => (v == null ? 0 : typeof v === 'string' ? 2 : 1)
  const ra = rank(a)
  const rb = rank(b)
  if (ra !== rb) return ra - rb
  if (ra === 0) return 0
  if (ra === 2) return sqliteBinaryCompare(a as string, b as string)
  const na = typeof a === 'boolean' ? (a ? 1 : 0) : (a as number)
  const nb = typeof b === 'boolean' ? (b ? 1 : 0) : (b as number)
  return na < nb ? -1 : na > nb ? 1 : 0
}

/** `a < b` / `a <= b` / `a >= b` for two non-NULL TEXT values under BINARY collation. */
export const textLt = (a: string, b: string): boolean => sqliteBinaryCompare(a, b) < 0
export const textLe = (a: string, b: string): boolean => sqliteBinaryCompare(a, b) <= 0
export const textGe = (a: string, b: string): boolean => sqliteBinaryCompare(a, b) >= 0

/** SQLite 2-argument scalar MAX(a, b) for integers. */
export const sqliteMax2 = (a: number, b: number): number => (a >= b ? a : b)

/** SQLite AVG over the non-NULL values; NULL when there are none. */
export function sqliteAvg(values: readonly (number | null)[]): number | null {
  let sum = 0
  let count = 0
  for (const v of values) {
    if (v == null) continue
    sum += v
    count++
  }
  return count === 0 ? null : sum / count
}

/** SQLite SUM over REAL values (plain left-to-right accumulation in scan order); NULL if no rows. */
export function sqliteSum(values: readonly number[]): number | null {
  if (values.length === 0) return null
  let sum = 0
  for (const v of values) sum += v
  return sum
}
