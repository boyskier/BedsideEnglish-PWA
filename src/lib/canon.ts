// Mirror of GoldenJson.canon (app/src/test/.../golden/GoldenJson.kt) — byte-identical
// canonical serialization used by every golden vector's `output_canon`.
// Test-harness code only: runtime features never compare against golden output.

/** Marker for "the call threw" (type-agnostic). */
export const RAISES = '{"__raises__":true}'

/**
 * Wraps a JS number that Kotlin held as a Double where the distinction matters
 * outside canon (canon itself collapses integral doubles to ints, same as Kotlin).
 */
export type CanonValue = unknown

/** Java `String.format(Locale.ROOT, "%.6f", d)` semantics on the shortest decimal repr, HALF_UP. */
export function javaFixed(d: number, digits: number): string {
  if (!Number.isFinite(d)) throw new Error(`non-finite number: ${d}`)
  const neg = d < 0 || Object.is(d, -0)
  const { intPart, fracPart } = decimalDigits(Math.abs(d))
  // Round HALF_UP at `digits` fraction digits on the shortest-repr decimal expansion.
  let frac = fracPart.padEnd(digits + 1, '0')
  let int = intPart
  const roundUp = frac.charCodeAt(digits) - 48 >= 5
  frac = frac.slice(0, digits)
  if (roundUp) {
    const all = (int + frac).split('').map(Number)
    let i = all.length - 1
    while (i >= 0) {
      if (all[i] === 9) { all[i] = 0; i-- } else { all[i]++; break }
    }
    const joined = (i < 0 ? '1' : '') + all.join('')
    int = joined.slice(0, joined.length - digits) || '0'
    frac = joined.slice(joined.length - digits)
  }
  const body = digits > 0 ? `${int}.${frac}` : int
  const isZero = /^[0.]*$/.test(body)
  return (neg && !isZero ? '-' : neg && isZero ? '-' : '') + body
}

/** Shortest round-trip decimal digits (same digits as Java 19+ Double.toString). */
function decimalDigits(x: number): { intPart: string; fracPart: string } {
  const s = x.toString()
  const m = /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(s)
  if (!m) throw new Error(`unexpected number repr ${s}`)
  let digits = m[1] + (m[2] ?? '')
  let point = m[1].length + (m[3] ? parseInt(m[3], 10) : 0)
  if (point <= 0) { digits = '0'.repeat(1 - point) + digits; point = 1 }
  if (point > digits.length) digits = digits.padEnd(point, '0')
  const intPart = digits.slice(0, point).replace(/^0+(?=\d)/, '')
  return { intPart, fracPart: digits.slice(point) }
}

function num(x: number): string {
  if (!Number.isFinite(x)) throw new Error(`non-finite number in golden output: ${x}`)
  if (x === Math.floor(x)) {
    // d.toLong().toString(); -0.0 -> "0"
    return x === 0 ? '0' : BigInt(x).toString()
  }
  let s = javaFixed(x, 6)
  s = s.replace(/0+$/, '').replace(/\.$/, '')
  return s
}

function quote(s: string): string {
  let out = '"'
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    const code = s.charCodeAt(i)
    switch (ch) {
      case '"': out += '\\"'; break
      case '\\': out += '\\\\'; break
      case '\n': out += '\\n'; break
      case '\r': out += '\\r'; break
      case '\t': out += '\\t'; break
      case '\b': out += '\\b'; break
      case '\f': out += '\\f'; break
      default:
        out += code < 0x20 ? '\\u' + code.toString(16).padStart(4, '0') : ch
    }
  }
  return out + '"'
}

/**
 * Canonical, language-neutral serialization. Keep identical to GoldenJson.canon.
 * - `Map` and plain objects serialize in iteration order (use `Map` when keys can be
 *   integer-like: JS objects reorder "1","2" keys, Kotlin LinkedHashMap does not).
 * - `Set` serializes sorted by canon string (Kotlin `is Set<*>` branch).
 * - Arrays / iterables serialize in order.
 */
export function canon(v: unknown): string {
  if (v === null || v === undefined) return 'null'
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  if (typeof v === 'number') return num(v)
  if (typeof v === 'bigint') return v.toString()
  if (typeof v === 'string') return quote(v)
  if (v instanceof Set) return '[' + [...v].map(canon).sort(javaStringCompare).join(',') + ']'
  if (v instanceof Map) return '{' + [...v.entries()].map(([k, x]) => quote(String(k)) + ':' + canon(x)).join(',') + '}'
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']'
  if (typeof v === 'object') {
    const toCanon = (v as { toCanon?: () => unknown }).toCanon
    if (typeof toCanon === 'function') return canon(toCanon.call(v))
    if (Symbol.iterator in (v as object)) return '[' + [...(v as Iterable<unknown>)].map(canon).join(',') + ']'
    return '{' + Object.entries(v as Record<string, unknown>).map(([k, x]) => quote(k) + ':' + canon(x)).join(',') + '}'
  }
  throw new Error(`canon() cannot serialize ${typeof v}: ${String(v)}`)
}

/** Kotlin/Java String.compareTo: UTF-16 code unit order (same as JS default sort). */
export function javaStringCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

type Obj = Record<string, unknown>
const get = (m: unknown, k: string): unknown => (m instanceof Map ? m.get(k) : (m as Obj)?.[k])

/** Mirror of GoldenRunner.project — applied to the raw port result. */
export function project(name: string, result: unknown): unknown {
  switch (name) {
    case '':
      return result
    case 'ids':
      return (result as unknown[]).map((it) => (it !== null && typeof it === 'object' && !Array.isArray(it) ? get(it, 'id') : it))
    case 'guided_summary': {
      const steps = (get(result, 'steps') as unknown[]).map((s) => new Map<string, unknown>([
        ['key', get(s, 'key')], ['completed', get(s, 'completed')], ['status', get(s, 'status')],
      ]))
      const next = get(result, 'next_step')
      return new Map<string, unknown>([
        ['completed', get(result, 'completed')],
        ['total', get(result, 'total')],
        ['percentage', get(result, 'percentage')],
        ['steps', steps],
        ['next_step', next == null ? null : get(next, 'key')],
      ])
    }
    case 'mistake_genome': {
      const r = new Map<string, unknown>(result instanceof Map ? result : Object.entries(result as Obj))
      r.set('stubborn_items', (r.get('stubborn_items') as unknown[]).map((it) =>
        it !== null && typeof it === 'object' && !Array.isArray(it) ? get(it, 'key') : it))
      return r
    }
    default:
      throw new Error(`unknown projection: ${name}`)
  }
}
