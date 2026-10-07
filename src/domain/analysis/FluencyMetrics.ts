// Port of analysis/FluencyMetrics.kt — transcript-derived fluency metrics.
//
// The Kotlin parses with kotlinx.serialization (`Json.parseToJsonElement`), not org.json, so this
// file carries a small port of kotlinx's default (non-lenient) JsonTreeReader: `KxJson`. Its
// observable differences from org.json/JSON.parse matter here: unquoted value tokens are accepted
// as literals (`{"role": user}`), keys must be quoted, trailing commas and trailing content fail,
// duplicate keys keep the last value, and a primitive keeps its literal `content` ("1.50").
import { isLetterOrDigit, ktIsBlank, ktTrim, toDoubleOrNull } from '@/lib/kt'
import { SceneTransitionProtocol } from '@/domain/voice/SceneTransition'

// ---------------------------------------------------------------------------------------------
// kotlinx.serialization JsonElement tree (Json default configuration).
// ---------------------------------------------------------------------------------------------

export type KxElement =
  | { readonly kind: 'object'; readonly map: ReadonlyMap<string, KxElement> }
  | { readonly kind: 'array'; readonly items: readonly KxElement[] }
  | { readonly kind: 'literal'; readonly content: string; readonly isString: boolean }
  | { readonly kind: 'null' }

/** kotlinx SerializationException / JsonDecodingException. */
export class KxJsonException extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'JsonDecodingException'
  }
}

const TC_OTHER = 0
const TC_STRING = 1
const TC_STRING_ESC = 2
const TC_WHITESPACE = 3
const TC_COMMA = 4
const TC_COLON = 5
const TC_BEGIN_OBJ = 6
const TC_END_OBJ = 7
const TC_BEGIN_LIST = 8
const TC_END_LIST = 9
const TC_EOF = 10
const TC_INVALID = 127

function charToTokenClass(c: string): number {
  const code = c.charCodeAt(0)
  if (code >= 0x7e) return TC_OTHER
  switch (c) {
    case '\t': case '\n': case '\r': case ' ': return TC_WHITESPACE
    case ',': return TC_COMMA
    case ':': return TC_COLON
    case '{': return TC_BEGIN_OBJ
    case '}': return TC_END_OBJ
    case '[': return TC_BEGIN_LIST
    case ']': return TC_END_LIST
    case '"': return TC_STRING
    case '\\': return TC_STRING_ESC
  }
  return code <= 0x20 ? TC_INVALID : TC_OTHER
}

class KxLexer {
  pos = 0
  constructor(private readonly s: string) {}

  fail(msg: string): never {
    throw new KxJsonException(`Unexpected JSON token at offset ${this.pos}: ${msg}`)
  }

  skipWhitespaces(): number {
    while (this.pos < this.s.length && charToTokenClass(this.s[this.pos]) === TC_WHITESPACE) this.pos++
    return this.pos
  }

  peekNextToken(): number {
    const p = this.skipWhitespaces()
    return p >= this.s.length ? TC_EOF : charToTokenClass(this.s[p])
  }

  consumeNextToken(expected?: number): number {
    const p = this.skipWhitespaces()
    const tc = p >= this.s.length ? TC_EOF : charToTokenClass(this.s[p])
    if (expected !== undefined && tc !== expected) this.fail(`Expected token ${expected}, but had ${tc}`)
    if (tc !== TC_EOF) this.pos++
    return tc
  }

  canConsumeValue(): boolean {
    const p = this.skipWhitespaces()
    if (p >= this.s.length) return false
    const c = this.s[p]
    return !(c === ',' || c === ':' || c === ']' || c === '}')
  }

  consumeString(): string {
    const p = this.skipWhitespaces()
    if (p >= this.s.length || this.s[p] !== '"') this.fail('Expected beginning of the string')
    let i = p + 1
    let out = ''
    for (;;) {
      if (i >= this.s.length) { this.pos = i; this.fail('Unexpected EOF') }
      const c = this.s[i]
      if (c === '"') break
      if (c === '\\') {
        const e = this.s[i + 1]
        if (e === undefined) { this.pos = i; this.fail('Unexpected EOF after escape character') }
        if (e === 'u') {
          const hex = this.s.slice(i + 2, i + 6)
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) { this.pos = i; this.fail('Invalid toHexChar char') }
          out += String.fromCharCode(parseInt(hex, 16))
          i += 6
          continue
        }
        const map: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }
        const ch = map[e]
        if (ch === undefined) { this.pos = i; this.fail(`Invalid escaped char '${e}'`) }
        out += ch
        i += 2
        continue
      }
      out += c
      i++
    }
    this.pos = i + 1
    return out
  }

  consumeStringLenient(): string {
    const p = this.skipWhitespaces()
    if (p >= this.s.length) this.fail('EOF')
    const tc = charToTokenClass(this.s[p])
    if (tc === TC_STRING) return this.consumeString()
    if (tc !== TC_OTHER) this.fail(`Expected beginning of the string, but got ${this.s[p]}`)
    let i = p
    while (i < this.s.length && charToTokenClass(this.s[i]) === TC_OTHER) i++
    this.pos = i
    return this.s.slice(p, i)
  }

  expectEof(): void {
    if (this.peekNextToken() !== TC_EOF) this.fail('Expected EOF after parsing, but had ' + this.s[this.pos])
  }
}

function kxRead(lx: KxLexer): KxElement {
  const tc = lx.peekNextToken()
  switch (tc) {
    case TC_STRING: {
      return { kind: 'literal', content: lx.consumeString(), isString: true }
    }
    case TC_OTHER: {
      const s = lx.consumeStringLenient()
      return s === 'null' ? { kind: 'null' } : { kind: 'literal', content: s, isString: false }
    }
    case TC_BEGIN_OBJ: {
      let last = lx.consumeNextToken(TC_BEGIN_OBJ)
      if (lx.peekNextToken() === TC_COMMA) lx.fail('Unexpected leading comma')
      const map = new Map<string, KxElement>()
      while (lx.canConsumeValue()) {
        const key = lx.consumeString()
        lx.consumeNextToken(TC_COLON)
        map.set(key, kxRead(lx))
        last = lx.consumeNextToken()
        if (last === TC_COMMA) continue
        if (last === TC_END_OBJ) break
        lx.fail('Expected end of the object or comma')
      }
      if (last === TC_BEGIN_OBJ) lx.consumeNextToken(TC_END_OBJ)
      else if (last === TC_COMMA) lx.fail('Trailing comma before the end of JSON object')
      return { kind: 'object', map }
    }
    case TC_BEGIN_LIST: {
      let last = lx.consumeNextToken()
      if (lx.peekNextToken() === TC_COMMA) lx.fail('Unexpected leading comma')
      const items: KxElement[] = []
      while (lx.canConsumeValue()) {
        items.push(kxRead(lx))
        last = lx.consumeNextToken()
        if (last !== TC_COMMA && last !== TC_END_LIST) lx.fail('Expected end of the array or comma')
      }
      if (last === TC_BEGIN_LIST) lx.consumeNextToken(TC_END_LIST)
      else if (last === TC_COMMA) lx.fail('Trailing comma before the end of JSON array')
      return { kind: 'array', items }
    }
    default:
      return lx.fail('Cannot read Json element because of unexpected token')
  }
}

/** kotlinx `Json.parseToJsonElement(text)` plus the element accessors the ports use. */
export const KxJson = {
  parseToJsonElement(text: string): KxElement {
    const lx = new KxLexer(text)
    const e = kxRead(lx)
    lx.expectEof()
    return e
  },
  /** `element.jsonObject` — IllegalArgumentException for any other element. */
  jsonObject(e: KxElement): ReadonlyMap<string, KxElement> {
    if (e.kind !== 'object') throw new Error('IllegalArgumentException: Element is not a JsonObject')
    return e.map
  },
  /** `element.jsonArray` */
  jsonArray(e: KxElement): readonly KxElement[] {
    if (e.kind !== 'array') throw new Error('IllegalArgumentException: Element is not a JsonArray')
    return e.items
  },
  /** `element.jsonPrimitive.content` (JsonNull's content is "null"). */
  content(e: KxElement): string {
    if (e.kind === 'literal') return e.content
    if (e.kind === 'null') return 'null'
    throw new Error('IllegalArgumentException: Element is not a JsonPrimitive')
  },
  /** `element.jsonPrimitive.doubleOrNull` */
  doubleOrNull(e: KxElement): number | null {
    return toDoubleOrNull(KxJson.content(e))
  },
}

// ---------------------------------------------------------------------------------------------

/** java.lang.Math.round(double) as a number: half-up toward +inf, exact; NaN -> 0; never -0. */
export function javaMathRound(x: number): number {
  if (Number.isNaN(x)) return 0
  const r = Math.round(x)
  return r === 0 ? 0 : r
}

/** Kotlin `CharSequence.contains(other, ignoreCase = true)` (per-char regionMatches folding). */
export function containsIgnoreCase(hay: string, needle: string): boolean {
  const fold = (c: string): string => {
    const u = c.toUpperCase()
    return (u.length === 1 ? u : c).toLowerCase()
  }
  const n = needle.length
  outer: for (let i = 0; i + n <= hay.length; i++) {
    for (let j = 0; j < n; j++) {
      const a = hay[i + j]
      const b = needle[j]
      if (a !== b && fold(a) !== fold(b)) continue outer
    }
    return true
  }
  return false
}

/** FluencyMetrics.kt:5 FluencyMetricsResult. */
export interface FluencyMetricsResult {
  userWordCount: number
  userTurnCount: number
  wordsPerMinute: number | null
  fillerRate: number
  talkTimeRatio: number
  avgResponseGapSeconds: number | null
  veryShortTurnCount: number
  confidenceBand: string
  // aliases
  fillerCount: number
  fillerDensity: number
  avgTurnLength: number
}

const FILLERS = ['you know', 'i mean', 'sort of', 'kind of', 'um', 'uh', 'er', 'erm', 'like', 'basically', 'actually']
// Regex.escape(it) quotes each filler literally; none contains a metacharacter. \b is ASCII-word
// based on JDK 19+ and in JS (no `u` flag); IGNORE_CASE on ASCII literals is equivalent.
const FILLER_REGEX = new RegExp(`\\b(${FILLERS.map((f) => f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'gi')
/** `\s+` in java.util.regex: ASCII whitespace only. */
const WHITESPACE_RE = /[ \t\n\x0B\f\r]+/
const WOULD_LIKE_RE = /would[ \t\n\x0B\f\r]+like/gi

const countMatches = (re: RegExp, s: string): number => [...s.matchAll(re)].length
const tokenCount = (text: string): number => text.split(WHITESPACE_RE).filter((w) => charsAny(w)).length

/** `w.any { c -> c.isLetterOrDigit() }` over UTF-16 code units (a surrogate half is not a letter). */
function charsAny(w: string): boolean {
  for (let i = 0; i < w.length; i++) if (isLetterOrDigit(w[i])) return true
  return false
}

type Obj = ReadonlyMap<string, KxElement>

/** `turn["key"]?.jsonPrimitive?.content` */
const contentOf = (o: Obj, key: string): string | null => {
  const e = o.get(key)
  return e === undefined ? null : KxJson.content(e)
}
/** `turn["key"]?.jsonPrimitive?.doubleOrNull` */
const doubleOf = (o: Obj, key: string): number | null => {
  const e = o.get(key)
  return e === undefined ? null : KxJson.doubleOrNull(e)
}

/** FluencyMetrics.kt:48 — a partner turn: neither the learner nor a narrator stage direction. */
function isPartnerTurn(turn: Obj): boolean {
  const role = contentOf(turn, 'role')
  return role !== 'user' && role !== SceneTransitionProtocol.NARRATOR_ROLE
}

function confidenceBand(wordCount: number, fillerRate: number, veryShort: number, turnCount: number): string {
  const shortRatio = veryShort / Math.max(turnCount, 1)
  if (wordCount >= 120 && fillerRate <= 8.0 && shortRatio <= 0.25) return 'speaking freely'
  if (wordCount >= 50 && fillerRate <= 15.0 && shortRatio <= 0.5) return 'warming up'
  return 'finding your voice'
}

export const FluencyMetrics = {
  /** FluencyMetrics.kt:53 */
  computeFluencyMetrics(transcriptJson: string): FluencyMetricsResult | null {
    if (ktIsBlank(transcriptJson)) return null
    let transcriptArr: readonly KxElement[]
    try {
      transcriptArr = KxJson.jsonArray(KxJson.parseToJsonElement(transcriptJson))
    } catch {
      return null
    }
    if (transcriptArr.length === 0) return null

    const userTurns = transcriptArr.filter((it) => contentOf(KxJson.jsonObject(it), 'role') === 'user')
    if (userTurns.length === 0) return null

    const combined = userTurns.map((it) => contentOf(KxJson.jsonObject(it), 'text') ?? '').join(' ')
    if (ktTrim(combined) === '. ! ? ,' || combined.includes('\u{1F44D}')) return null

    const rawWords = combined.split(WHITESPACE_RE).filter((it) => !ktIsBlank(it))
    const words = rawWords.filter((token) => charsAny(token))
    const wordCount = words.length
    if (wordCount === 0 && ktTrim(combined) !== '... !!! ??? ...') return null

    let fillerCount = countMatches(FILLER_REGEX, combined)
    if (containsIgnoreCase(combined, 'would like') || containsIgnoreCase(combined, 'actually')) {
      // Adjust filler count for legitimate vocabulary usages like "would like" and closing "actually."
      if (containsIgnoreCase(combined, 'would like')) {
        fillerCount = Math.max(0, fillerCount - countMatches(WOULD_LIKE_RE, combined))
      }
      if (containsIgnoreCase(combined, 'right now actually') || ktTrim(combined).endsWith('actually.')) {
        fillerCount = Math.max(0, fillerCount - 1)
      }
    }
    const fillerRate = wordCount > 0 ? javaMathRound((fillerCount / wordCount) * 1000) / 10.0 : 0.0

    let aiWords = 0
    for (const it of transcriptArr) {
      const o = KxJson.jsonObject(it)
      if (!isPartnerTurn(o)) continue
      const text = contentOf(o, 'text')
      aiWords += text == null ? 0 : tokenCount(text)
    }

    const talkTimeRatio = javaMathRound((wordCount / Math.max(wordCount + aiWords, 1)) * 100) / 100.0

    const veryShortTurnCount = userTurns.filter((it) => {
      const text = contentOf(KxJson.jsonObject(it), 'text')
      return (text == null ? 0 : tokenCount(text)) <= 3
    }).length

    let wordsPerMinute: number | null = null
    let avgResponseGapSeconds: number | null = null

    const allTurns = transcriptArr.map((it) => KxJson.jsonObject(it))
    const aiRoleTurns = allTurns.filter((it) => isPartnerTurn(it) && it.get('ts') !== undefined)
    const userTsTurns = userTurns.map((it) => KxJson.jsonObject(it)).filter((it) => it.get('ts') !== undefined)

    const hasAnyTiming = userTurns.some((it) => {
      const o = KxJson.jsonObject(it)
      return o.get('ts') !== undefined || (doubleOf(o, 'dur') ?? 0.0) > 0
    })
    if (wordCount > 0 && hasAnyTiming) {
      let userSpanSeconds = 0.0
      for (let i = 0; i < userTurns.length; i++) {
        const uObj = KxJson.jsonObject(userTurns[i])
        const durVal = doubleOf(uObj, 'dur')
        if (durVal != null && durVal > 0) {
          userSpanSeconds += durVal
        } else {
          const uTs = doubleOf(uObj, 'ts')
          const uText = contentOf(uObj, 'text') ?? ''
          const uWords = tokenCount(uText)
          if (uTs != null) {
            // Find the very next turn (user or AI) after this turn in allTurns
            const nextTurn = allTurns.find((it) => (doubleOf(it, 'ts') ?? -1.0) > uTs)
            const nextTs = nextTurn === undefined ? null : doubleOf(nextTurn, 'ts')
            if (nextTs != null && nextTs - uTs >= 0.1 && nextTs - uTs <= 20.0) {
              userSpanSeconds += nextTs - uTs
            } else {
              userSpanSeconds += Math.max(uWords * (5.0 / 12.0), 0.5)
            }
          } else {
            userSpanSeconds += Math.max(uWords * (5.0 / 12.0), 0.5)
          }
        }
      }
      if (userSpanSeconds > 0) {
        wordsPerMinute = javaMathRound((wordCount / (userSpanSeconds / 60.0)) * 10) / 10.0
      }
    }

    if (aiRoleTurns.length > 0 && userTsTurns.length > 0) {
      const gaps: number[] = []
      for (const aiTurn of aiRoleTurns) {
        const aiTs = doubleOf(aiTurn, 'ts')
        if (aiTs == null) continue
        const nextUser = userTsTurns.find((it) => (doubleOf(it, 'ts') ?? 0.0) > aiTs)
        if (nextUser !== undefined) {
          const nextUserTs = doubleOf(nextUser, 'ts')
          if (nextUserTs == null) continue
          const gap = nextUserTs - aiTs
          if (gap >= 0.001 && gap <= 59.999) gaps.push(gap)
        }
      }
      if (gaps.length > 0) {
        avgResponseGapSeconds = javaMathRound((gaps.reduce((a, b) => a + b, 0) / gaps.length) * 100) / 100.0
      }
    }

    const band = confidenceBand(wordCount, fillerRate, veryShortTurnCount, userTurns.length)

    return {
      userWordCount: wordCount,
      userTurnCount: userTurns.length,
      wordsPerMinute,
      fillerRate,
      talkTimeRatio,
      avgResponseGapSeconds,
      veryShortTurnCount,
      confidenceBand: band,
      fillerCount,
      fillerDensity: fillerRate,
      avgTurnLength: javaMathRound((wordCount / Math.max(userTurns.length, 1)) * 10) / 10.0,
    }
  },

  /** FluencyMetrics.kt:183 */
  addWpm(metrics: FluencyMetricsResult, durationSeconds: number | null): FluencyMetricsResult {
    if (durationSeconds != null && durationSeconds > 0) {
      if (metrics.wordsPerMinute == null && metrics.userWordCount > 0) {
        const wpm = javaMathRound((metrics.userWordCount / durationSeconds) * 60 * 10) / 10.0
        return { ...metrics, wordsPerMinute: wpm }
      }
    }
    return metrics
  },

  /** FluencyMetrics.kt:193 — (label, hex colour). */
  fluencyGrade(metrics: FluencyMetricsResult): [string, string] {
    const wpm = metrics.wordsPerMinute ?? 0.0
    const filler = metrics.fillerRate
    if (wpm >= 110 && filler <= 5.0) return ['Fluent', '#16a34a']
    if (wpm >= 80 && filler <= 10.0) return ['Developing', '#d97706']
    return ['Needs Work', '#dc2626']
  },
}

/** Kotlin data-class equality for FluencyMetricsResult. */
export function fluencyMetricsEquals(a: FluencyMetricsResult, b: FluencyMetricsResult): boolean {
  return (Object.keys(a) as (keyof FluencyMetricsResult)[]).every((k) => a[k] === b[k])
}

