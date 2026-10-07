// org.json port (the JVM `org.json:json:20240303` artifact the Android golden vectors were
// produced with). Kotlin sources use JSONObject/JSONArray everywhere — for LLM response
// parsing, content JSON, DB columns — and their lenient parsing and opt*() coercions are
// observable behavior. Porting a Kotlin function line-by-line onto this class keeps those
// semantics without re-deriving them per call site.
//
// Key order: Android's runtime org.json keeps insertion order; the JVM artifact that
// generated the golden vectors uses java.util.HashMap order. `JsonKeyOrder.mode` selects
// which one keys()/toString() use. Runtime default is 'insertion'; the golden harness
// switches to 'java-hashmap' so serialized output matches the oracle byte for byte.

export const JsonKeyOrder: { mode: 'insertion' | 'java-hashmap' } = { mode: 'insertion' }

export class JSONException extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'JSONException'
  }
}

/** org.json JSONObject.NULL. `equals(null)` is true, like the Java sentinel. */
class JsonNull {
  equals(o: unknown): boolean { return o === null || o === undefined || o === this }
  toString(): string { return 'null' }
}
const NULL = new JsonNull()

/** Java String.hashCode over UTF-16 units, int32. */
export function javaStringHash(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0
  return h
}

function tableSizeFor(cap: number): number {
  let n = 1
  while (n < cap) n <<= 1
  return Math.max(1, n)
}

/** Iteration order of a java.util.HashMap after inserting `keys` in order (no removals). */
export function javaHashMapOrder(keys: string[], initialCapacity?: number): string[] {
  let cap = 0
  let threshold = initialCapacity === undefined ? 0 : tableSizeFor(initialCapacity)
  let size = 0
  for (let i = 0; i < keys.length; i++) {
    if (cap === 0) {
      if (threshold > 0) cap = threshold
      else cap = 16
      threshold = Math.floor(cap * 0.75)
    }
    size++
    if (size > threshold) { cap *= 2; threshold = Math.floor(cap * 0.75) }
  }
  if (cap === 0) return []
  const idx = (k: string) => { const h = javaStringHash(k); return (h ^ (h >>> 16)) & (cap - 1) }
  return keys.map((k, i) => ({ k, i, b: idx(k) })).sort((a, b) => a.b - b.b || a.i - b.i).map((e) => e.k)
}

type JsonValue = unknown

function isDecimalNotation(v: string): boolean {
  return v.includes('.') || v.includes('e') || v.includes('E') || v === '-0'
}

/** JSONObject.stringToNumber. Returns [number, raw] or throws. */
function stringToNumber(val: string): number {
  const initial = val.charAt(0)
  if ((initial >= '0' && initial <= '9') || initial === '-') {
    if (isDecimalNotation(val)) {
      if (!/^-?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(val)) throw new JSONException(`val [${val}] is not a valid number.`)
      const d = Number(val)
      if (initial === '-' && d === 0) return -0
      return d
    }
    // integer. Leading zeros are rejected ("00", "-01").
    const at1 = val.charAt(1)
    if (initial === '0' && val.length > 1 && at1 >= '0' && at1 <= '9') throw new JSONException(`val [${val}] is not a valid number.`)
    if (initial === '-' && val.length > 2 && at1 === '0') {
      const at2 = val.charAt(2)
      if (at2 >= '0' && at2 <= '9') throw new JSONException(`val [${val}] is not a valid number.`)
    }
    if (!/^-?\d+$/.test(val)) throw new JSONException(`val [${val}] is not a valid number.`)
    return Number(val)
  }
  throw new JSONException(`val [${val}] is not a valid number.`)
}

/** JSONObject.stringToValue: unquoted token -> Boolean/NULL/number/string. */
function stringToValue(s: string): JsonValue {
  if (s === '') return s
  const lower = s.toLowerCase()
  if (lower === 'true') return true
  if (lower === 'false') return false
  if (lower === 'null') return NULL
  const initial = s.charAt(0)
  if ((initial >= '0' && initial <= '9') || initial === '-') {
    try { return stringToNumber(s) } catch { /* fall through */ }
  }
  return s
}

export class JSONTokener {
  private index = 0
  private eof = false
  private usePrevious = false
  private previous = '\0'
  /** Literal text of the last unquoted number returned by nextSimpleValue. */
  lastNumberRaw: string | undefined
  constructor(private readonly s: string) {}

  back(): void {
    if (this.usePrevious || this.index <= 0) throw new JSONException('Stepping back two steps is not supported')
    this.index--
    this.usePrevious = true
    this.eof = false
  }

  end(): boolean { return this.eof && !this.usePrevious }

  more(): boolean { return this.usePrevious || this.index < this.s.length }

  next(): string {
    let c: string
    if (this.usePrevious) {
      this.usePrevious = false
      c = this.previous
    } else if (this.index < this.s.length) {
      c = this.s.charAt(this.index)
    } else {
      this.eof = true
      return '\0'
    }
    this.index++
    this.previous = c
    return c
  }

  nextClean(): string {
    for (;;) {
      const c = this.next()
      if (c === '\0' || c > ' ') return c
    }
  }

  nextString(quote: string): string {
    let sb = ''
    for (;;) {
      let c = this.next()
      switch (c) {
        case '\0':
        case '\n':
        case '\r':
          throw new JSONException('Unterminated string')
        case '\\':
          c = this.next()
          switch (c) {
            case 'b': sb += '\b'; break
            case 't': sb += '\t'; break
            case 'n': sb += '\n'; break
            case 'f': sb += '\f'; break
            case 'r': sb += '\r'; break
            case 'u': {
              let hex = ''
              for (let i = 0; i < 4; i++) {
                const h = this.next()
                if (this.end()) throw new JSONException('Substring bounds error')
                hex += h
              }
              if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new JSONException('Illegal escape.')
              sb += String.fromCharCode(parseInt(hex, 16))
              break
            }
            case '"': case "'": case '\\': case '/':
              sb += c
              break
            default:
              throw new JSONException('Illegal escape.')
          }
          break
        default:
          if (c === quote) return sb
          sb += c
      }
    }
  }

  nextValue(): JsonValue {
    const c = this.nextClean()
    switch (c) {
      case '{':
        this.back()
        return JSONObject.fromTokener(this)
      case '[':
        this.back()
        return JSONArray.fromTokener(this)
    }
    return this.nextSimpleValue(c)
  }

  nextSimpleValue(first: string): JsonValue {
    let c = first
    if (c === '"' || c === "'") return this.nextString(c)
    let sb = ''
    while (c >= ' ' && ',:]}/\\"[{;=#'.indexOf(c) < 0) {
      sb += c
      c = this.next()
    }
    if (!this.eof) this.back()
    const str = sb.trim()
    if (str === '') throw new JSONException('Missing value')
    const v = stringToValue(str)
    this.lastNumberRaw = typeof v === 'number' ? str : undefined
    return v
  }
}

function wrap(o: unknown): JsonValue {
  if (o === null || o === undefined) return NULL
  if (o instanceof JSONObject || o instanceof JSONArray || o === NULL) return o
  if (typeof o === 'string' || typeof o === 'number' || typeof o === 'boolean') return o
  if (Array.isArray(o) || o instanceof Set) return new JSONArray([...o])
  if (o instanceof Map) return new JSONObject(o)
  if (typeof o === 'object') return new JSONObject(o as Record<string, unknown>)
  return String(o)
}

function testValidity(o: unknown): void {
  if (typeof o === 'number' && !Number.isFinite(o)) throw new JSONException('JSON does not allow non-finite numbers.')
}

/** Java Double.toString digits for a JS number that Kotlin held as Double. */
export function javaDoubleString(d: number): string {
  if (Number.isNaN(d)) return 'NaN'
  if (d === Infinity) return 'Infinity'
  if (d === -Infinity) return '-Infinity'
  if (d === 0) return Object.is(d, -0) ? '-0.0' : '0.0'
  const abs = Math.abs(d)
  const sign = d < 0 ? '-' : ''
  if (abs >= 1e-3 && abs < 1e7) {
    const s = String(abs)
    if (s.includes('e')) return sign + abs.toFixed(20).replace(/0+$/, '')
    return sign + (s.includes('.') ? s : s + '.0')
  }
  // Computerized scientific notation: d.dddE[-]n
  const [mant, exp] = abs.toExponential().split('e')
  const m = mant.includes('.') ? mant : mant + '.0'
  return `${sign}${m}E${parseInt(exp, 10)}`
}

/** JSONObject.numberToString for a value parsed/stored as number. */
function numberToString(n: number, raw?: string): string {
  testValidity(n)
  let s = raw ?? (Number.isInteger(n) && Math.abs(n) < 2 ** 63 && !Object.is(n, -0) ? String(n) : javaDoubleString(n))
  if (s.indexOf('.') > 0 && s.indexOf('e') < 0 && s.indexOf('E') < 0) {
    s = s.replace(/0+$/, '')
    if (s.endsWith('.')) s = s.slice(0, -1)
  }
  return s
}

const NUMBER_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/

function quote(s: string): string {
  if (s.length === 0) return '""'
  let b = '\0'
  let out = '"'
  for (let i = 0; i < s.length; i++) {
    const c = s.charAt(i)
    const prev = b
    b = c
    switch (c) {
      case '\\': case '"': out += '\\' + c; break
      case '/':
        if (prev === '<') out += '\\'
        out += c
        break
      case '\b': out += '\\b'; break
      case '\t': out += '\\t'; break
      case '\n': out += '\\n'; break
      case '\f': out += '\\f'; break
      case '\r': out += '\\r'; break
      default:
        if (c < ' ' || (c >= '\u0080' && c < ' ') || (c >= ' ' && c < '℀')) {
          out += '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')
        } else out += c
    }
  }
  return out + '"'
}

function valueToString(v: JsonValue, raw: string | undefined, indentFactor: number, indent: number): string {
  if (v === null || v === undefined || v === NULL) return 'null'
  if (v instanceof JSONObject) return v.toString(indentFactor, indent)
  if (v instanceof JSONArray) return v.toString(indentFactor, indent)
  if (typeof v === 'number') {
    const s = numberToString(v, raw)
    return NUMBER_PATTERN.test(s) ? s : quote(s)
  }
  if (typeof v === 'boolean') return String(v)
  return quote(String(v))
}

/** Java `Object.toString()` of a stored value (used by optString/getString coercions). */
function javaToString(v: JsonValue, raw?: string): string {
  if (v instanceof JSONObject || v instanceof JSONArray) return v.toString()
  if (v === NULL) return 'null'
  if (typeof v === 'number') {
    if (raw !== undefined) return raw
    return Number.isInteger(v) && !Object.is(v, -0) ? String(v) : javaDoubleString(v)
  }
  return String(v)
}

function toNumber(v: JsonValue, raw?: string): number | null {
  if (typeof v === 'number') return v
  if (typeof v === 'string' || raw !== undefined) {
    try { return stringToNumber(String(v)) } catch { return null }
  }
  return null
}

/** Number.intValue(): truncation toward zero, int32 wrap for longs. */
function intValue(n: number): number {
  if (!Number.isFinite(n)) return Number.isNaN(n) ? 0 : n > 0 ? 2147483647 : -2147483648
  return Math.trunc(n) | 0
}

export class JSONObject {
  static readonly NULL = NULL
  private readonly map = new Map<string, JsonValue>()
  /** Original literal text of numbers parsed from source (BigDecimal/Integer toString). */
  private readonly raw = new Map<string, string>()
  /** Insertion history for java.util.HashMap order simulation. */
  private readonly initialCapacity?: number

  constructor(source?: string | Record<string, unknown> | Map<string, unknown> | JSONObject) {
    if (source === undefined) return
    if (typeof source === 'string') {
      const parsed = JSONObject.fromTokener(new JSONTokener(source))
      for (const [k, v] of parsed.map) this.map.set(k, v)
      for (const [k, v] of parsed.raw) this.raw.set(k, v)
      return
    }
    if (source instanceof JSONObject) {
      for (const [k, v] of source.map) this.map.set(k, v)
      for (const [k, v] of source.raw) this.raw.set(k, v)
      return
    }
    const entries = source instanceof Map ? [...source.entries()] : Object.entries(source)
    this.initialCapacity = entries.length
    for (const [k, v] of entries) {
      if (v === null || v === undefined) continue
      testValidity(v)
      this.map.set(String(k), wrap(v))
    }
  }

  static fromTokener(x: JSONTokener): JSONObject {
    const o = new JSONObject()
    if (x.nextClean() !== '{') throw new JSONException("A JSONObject text must begin with '{'")
    for (;;) {
      const c = x.nextClean()
      let key: string
      switch (c) {
        case '\0': throw new JSONException("A JSONObject text must end with '}'")
        case '}': return o
        default: key = javaToString(x.nextSimpleValue(c))
      }
      if (x.nextClean() !== ':') throw new JSONException("Expected a ':' after a key")
      if (o.opt(key) != null) throw new JSONException(`Duplicate key "${key}"`)
      x.lastNumberRaw = undefined
      const value = x.nextValue()
      if (value !== undefined && value !== null) {
        o.map.set(key, value)
        if (typeof value === 'number' && x.lastNumberRaw !== undefined) o.raw.set(key, x.lastNumberRaw)
      }
      switch (x.nextClean()) {
        case ';':
        case ',':
          if (x.nextClean() === '}') return o
          if (x.end()) throw new JSONException("A JSONObject text must end with '}'")
          x.back()
          break
        case '}':
          return o
        default:
          throw new JSONException("Expected a ',' or '}'")
      }
    }
  }

  /** Plain JS value (objects/arrays/primitives; NULL -> null) for code that wants native data. */
  toJs(): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    for (const k of this.keys()) out[k] = toJs(this.map.get(k))
    return out
  }

  length(): number { return this.map.size }
  has(key: string): boolean { return this.map.has(key) }
  isNull(key: string): boolean { return NULL.equals(this.opt(key)) }

  keys(): string[] {
    const ks = [...this.map.keys()]
    return JsonKeyOrder.mode === 'java-hashmap' ? javaHashMapOrder(ks, this.initialCapacity) : ks
  }
  keySet(): string[] { return this.keys() }
  names(): JSONArray | null { return this.map.size === 0 ? null : new JSONArray(this.keys()) }

  opt(key: string | null | undefined): JsonValue {
    return key == null ? null : this.map.has(key) ? this.map.get(key) : null
  }

  get(key: string): JsonValue {
    const v = this.opt(key)
    if (v == null) throw new JSONException(`JSONObject[${quote(key)}] not found.`)
    return v
  }

  put(key: string, value: unknown): this {
    if (key == null) throw new JSONException('Null key.')
    if (value === null || value === undefined) {
      this.remove(key)
      return this
    }
    testValidity(value)
    this.raw.delete(key)
    const wrapped = (Array.isArray(value) || value instanceof Map || value instanceof Set ||
      (typeof value === 'object' && !(value instanceof JSONObject) && !(value instanceof JSONArray) && value !== NULL))
      ? wrap(value) : value
    this.map.set(key, wrapped)
    return this
  }

  putOpt(key: string | null, value: unknown): this {
    if (key != null && value != null) this.put(key, value)
    return this
  }

  remove(key: string): JsonValue {
    const v = this.map.get(key)
    this.map.delete(key)
    this.raw.delete(key)
    return v === undefined ? null : v
  }

  getString(key: string): string {
    const v = this.get(key)
    if (typeof v === 'string') return v
    throw new JSONException(`JSONObject[${quote(key)}] is not a string (class ${typeName(v)} : ${javaToString(v)}).`)
  }

  optString(key: string, defaultValue = ''): string {
    const v = this.opt(key)
    return NULL.equals(v) ? defaultValue : javaToString(v, this.raw.get(key))
  }

  getBoolean(key: string): boolean {
    const v = this.get(key)
    if (v === false || (typeof v === 'string' && v.toLowerCase() === 'false')) return false
    if (v === true || (typeof v === 'string' && v.toLowerCase() === 'true')) return true
    throw new JSONException(`JSONObject[${quote(key)}] is not a Boolean.`)
  }

  optBoolean(key: string, defaultValue = false): boolean {
    const v = this.opt(key)
    if (NULL.equals(v)) return defaultValue
    if (typeof v === 'boolean') return v
    try { return this.getBoolean(key) } catch { return defaultValue }
  }

  getInt(key: string): number {
    const v = this.get(key)
    if (typeof v === 'number') return intValue(v)
    const s = javaToString(v)
    if (/^[+-]?\d+$/.test(s)) {
      const n = Number(s)
      if (n >= -2147483648 && n <= 2147483647) return n
    }
    throw new JSONException(`JSONObject[${quote(key)}] is not a int (class ${typeName(v)} : ${s}).`)
  }

  getLong(key: string): number {
    const v = this.get(key)
    if (typeof v === 'number') return Math.trunc(v)
    const s = javaToString(v)
    if (/^[+-]?\d+$/.test(s)) return Number(s)
    throw new JSONException(`JSONObject[${quote(key)}] is not a long.`)
  }

  getDouble(key: string): number {
    const v = this.get(key)
    if (typeof v === 'number') return v
    const s = javaToString(v).trim()
    const d = javaParseDouble(s)
    if (d === null) throw new JSONException(`JSONObject[${quote(key)}] is not a double.`)
    return d
  }

  optNumber(key: string, defaultValue: number | null = null): number | null {
    const v = this.opt(key)
    if (NULL.equals(v)) return defaultValue
    const n = toNumber(v, this.raw.get(key))
    return n === null ? defaultValue : n
  }

  optInt(key: string, defaultValue = 0): number {
    const n = this.optNumber(key, null)
    return n === null ? defaultValue : intValue(n)
  }

  optLong(key: string, defaultValue = 0): number {
    const n = this.optNumber(key, null)
    return n === null ? defaultValue : Math.trunc(n)
  }

  optDouble(key: string, defaultValue = NaN): number {
    const n = this.optNumber(key, null)
    return n === null ? defaultValue : n
  }

  getJSONObject(key: string): JSONObject {
    const v = this.get(key)
    if (v instanceof JSONObject) return v
    throw new JSONException(`JSONObject[${quote(key)}] is not a JSONObject (class ${typeName(v)} : ${javaToString(v)}).`)
  }

  optJSONObject(key: string, defaultValue: JSONObject | null = null): JSONObject | null {
    const v = this.opt(key)
    return v instanceof JSONObject ? v : defaultValue
  }

  getJSONArray(key: string): JSONArray {
    const v = this.get(key)
    if (v instanceof JSONArray) return v
    throw new JSONException(`JSONObject[${quote(key)}] is not a JSONArray (class ${typeName(v)} : ${javaToString(v)}).`)
  }

  optJSONArray(key: string, defaultValue: JSONArray | null = null): JSONArray | null {
    const v = this.opt(key)
    return v instanceof JSONArray ? v : defaultValue
  }

  toString(indentFactor = 0, indent = 0): string {
    const keys = this.keys()
    if (keys.length === 0) return '{}'
    if (indentFactor <= 0) {
      return '{' + keys.map((k) => quote(k) + ':' + valueToString(this.map.get(k), this.raw.get(k), 0, 0)).join(',') + '}'
    }
    const newIndent = indent + indentFactor
    const pad = ' '.repeat(newIndent)
    if (keys.length === 1) {
      const k = keys[0]
      return '{' + quote(k) + ': ' + valueToString(this.map.get(k), this.raw.get(k), indentFactor, indent) + '}'
    }
    return '{\n' + keys.map((k) => pad + quote(k) + ': ' + valueToString(this.map.get(k), this.raw.get(k), indentFactor, newIndent)).join(',\n') +
      '\n' + ' '.repeat(indent) + '}'
  }

  static quote(s: string | null): string { return s == null ? '""' : quote(s) }
  static wrap(o: unknown): JsonValue { return wrap(o) }
}

export class JSONArray implements Iterable<JsonValue> {
  private readonly list: JsonValue[] = []
  private readonly raw = new Map<number, string>()

  constructor(source?: string | unknown[] | Iterable<unknown> | JSONArray) {
    if (source === undefined) return
    if (typeof source === 'string') {
      const parsed = JSONArray.fromTokener(new JSONTokener(source))
      this.list.push(...parsed.list)
      for (const [k, v] of parsed.raw) this.raw.set(k, v)
      return
    }
    if (source instanceof JSONArray) {
      this.list.push(...source.list)
      for (const [k, v] of source.raw) this.raw.set(k, v)
      return
    }
    for (const v of source) this.list.push(wrap(v))
  }

  static fromTokener(x: JSONTokener): JSONArray {
    const a = new JSONArray()
    if (x.nextClean() !== '[') throw new JSONException("A JSONArray text must start with '['")
    let nextChar = x.nextClean()
    if (nextChar === '\0') throw new JSONException("Expected a ',' or ']'")
    if (nextChar !== ']') {
      x.back()
      for (;;) {
        if (x.nextClean() === ',') {
          x.back()
          a.list.push(NULL)
        } else {
          x.back()
          x.lastNumberRaw = undefined
          const v = x.nextValue()
          if (typeof v === 'number' && x.lastNumberRaw !== undefined) a.raw.set(a.list.length, x.lastNumberRaw)
          a.list.push(v)
        }
        switch (x.nextClean()) {
          case '\0':
            throw new JSONException("Expected a ',' or ']'")
          case ',':
            nextChar = x.nextClean()
            if (nextChar === '\0') throw new JSONException("Expected a ',' or ']'")
            if (nextChar === ']') return a
            x.back()
            break
          case ']':
            return a
          default:
            throw new JSONException("Expected a ',' or ']'")
        }
      }
    }
    return a
  }

  [Symbol.iterator](): Iterator<JsonValue> { return this.list[Symbol.iterator]() }

  toJs(): unknown[] { return this.list.map(toJs) }

  length(): number { return this.list.length }
  isNull(i: number): boolean { return NULL.equals(this.opt(i)) }
  opt(i: number): JsonValue { return i < 0 || i >= this.list.length ? null : this.list[i] }

  get(i: number): JsonValue {
    const v = this.opt(i)
    if (v == null) throw new JSONException(`JSONArray[${i}] not found.`)
    return v
  }

  put(value: unknown): this
  put(index: number, value: unknown): this
  put(a: unknown, b?: unknown): this {
    if (arguments.length === 2) {
      const i = a as number
      if (i < 0) throw new JSONException(`JSONArray[${i}] not found.`)
      while (this.list.length < i) this.list.push(NULL)
      this.list[i] = wrap(b)
      this.raw.delete(i)
      return this
    }
    testValidity(a)
    this.list.push(wrap(a))
    return this
  }

  remove(i: number): JsonValue {
    if (i < 0 || i >= this.list.length) return null
    const [v] = this.list.splice(i, 1)
    const shifted = new Map<number, string>()
    for (const [k, r] of this.raw) if (k < i) shifted.set(k, r); else if (k > i) shifted.set(k - 1, r)
    this.raw.clear()
    for (const [k, r] of shifted) this.raw.set(k, r)
    return v
  }

  getString(i: number): string {
    const v = this.get(i)
    if (typeof v === 'string') return v
    throw new JSONException(`JSONArray[${i}] is not a String.`)
  }

  optString(i: number, defaultValue = ''): string {
    const v = this.opt(i)
    return NULL.equals(v) ? defaultValue : javaToString(v, this.raw.get(i))
  }

  optInt(i: number, defaultValue = 0): number {
    const v = this.opt(i)
    if (NULL.equals(v)) return defaultValue
    const n = toNumber(v, this.raw.get(i))
    return n === null ? defaultValue : intValue(n)
  }

  getInt(i: number): number {
    const v = this.get(i)
    if (typeof v === 'number') return intValue(v)
    const s = javaToString(v)
    if (/^[+-]?\d+$/.test(s)) return Number(s)
    throw new JSONException(`JSONArray[${i}] is not a int.`)
  }

  optLong(i: number, defaultValue = 0): number {
    const v = this.opt(i)
    if (NULL.equals(v)) return defaultValue
    const n = toNumber(v, this.raw.get(i))
    return n === null ? defaultValue : Math.trunc(n)
  }

  optDouble(i: number, defaultValue = NaN): number {
    const v = this.opt(i)
    if (NULL.equals(v)) return defaultValue
    const n = toNumber(v, this.raw.get(i))
    return n === null ? defaultValue : n
  }

  getDouble(i: number): number {
    const v = this.get(i)
    if (typeof v === 'number') return v
    const d = javaParseDouble(javaToString(v).trim())
    if (d === null) throw new JSONException(`JSONArray[${i}] is not a double.`)
    return d
  }

  optBoolean(i: number, defaultValue = false): boolean {
    const v = this.opt(i)
    if (NULL.equals(v)) return defaultValue
    if (typeof v === 'boolean') return v
    if (typeof v === 'string') {
      if (v.toLowerCase() === 'true') return true
      if (v.toLowerCase() === 'false') return false
    }
    return defaultValue
  }

  getBoolean(i: number): boolean {
    const v = this.get(i)
    if (v === false || (typeof v === 'string' && v.toLowerCase() === 'false')) return false
    if (v === true || (typeof v === 'string' && v.toLowerCase() === 'true')) return true
    throw new JSONException(`JSONArray[${i}] is not a boolean.`)
  }

  getJSONObject(i: number): JSONObject {
    const v = this.get(i)
    if (v instanceof JSONObject) return v
    throw new JSONException(`JSONArray[${i}] is not a JSONObject.`)
  }

  optJSONObject(i: number, defaultValue: JSONObject | null = null): JSONObject | null {
    const v = this.opt(i)
    return v instanceof JSONObject ? v : defaultValue
  }

  getJSONArray(i: number): JSONArray {
    const v = this.get(i)
    if (v instanceof JSONArray) return v
    throw new JSONException(`JSONArray[${i}] is not a JSONArray.`)
  }

  optJSONArray(i: number, defaultValue: JSONArray | null = null): JSONArray | null {
    const v = this.opt(i)
    return v instanceof JSONArray ? v : defaultValue
  }

  join(separator: string): string {
    return this.list.map((v, i) => valueToString(v, this.raw.get(i), 0, 0)).join(separator)
  }

  toString(indentFactor = 0, indent = 0): string {
    if (this.list.length === 0) return '[]'
    if (indentFactor <= 0) return '[' + this.join(',') + ']'
    if (this.list.length === 1) return '[' + valueToString(this.list[0], this.raw.get(0), indentFactor, indent) + ']'
    const newIndent = indent + indentFactor
    const pad = ' '.repeat(newIndent)
    return '[\n' + this.list.map((v, i) => pad + valueToString(v, this.raw.get(i), indentFactor, newIndent)).join(',\n') +
      '\n' + ' '.repeat(indent) + ']'
  }
}

function typeName(v: JsonValue): string {
  if (typeof v === 'string') return 'java.lang.String'
  if (typeof v === 'number') return Number.isInteger(v) ? 'java.lang.Integer' : 'java.math.BigDecimal'
  if (typeof v === 'boolean') return 'java.lang.Boolean'
  if (v instanceof JSONObject) return 'org.json.JSONObject'
  if (v instanceof JSONArray) return 'org.json.JSONArray'
  return 'org.json.JSONObject$Null'
}

/** java.lang.Double.parseDouble (trimmed input; returns null where Java throws). */
export function javaParseDouble(s: string): number | null {
  const t = s.trim()
  if (/^[+-]?(NaN|Infinity)$/.test(t)) return Number(t.replace('+', ''))
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?[fFdD]?$/.test(t)) return null
  return Number(t.replace(/[fFdD]$/, ''))
}

function toJs(v: JsonValue): unknown {
  if (v === NULL || v === undefined) return null
  if (v instanceof JSONObject) return v.toJs()
  if (v instanceof JSONArray) return v.toJs()
  return v
}

export function isJsonNull(v: unknown): boolean { return v === NULL }
