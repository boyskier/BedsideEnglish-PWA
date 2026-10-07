// Port of ui/I18n.kt — locale-code normalization, locale JSON parsing and translation lookup.
//
// Android-only parts and how they map:
//  - `LocalTranslate` (a Compose CompositionLocal) is UI plumbing and lives with the screens.
//  - `I18n.init(context)` / `ensureLanguage(context, ...)` read `assets/i18n/locales/<code>.json`.
//    The PWA injects a `LocaleTextLoader` (fetch of `/content/i18n/locales/<code>.json`), so the
//    domain object stays free of fetch/DOM. Loading is async in a browser, so `init` returns a
//    Promise; the Kotlin one is synchronous but called once before the first frame.
//
// `parseLocaleEntries` used kotlinx.serialization's `Json.parseToJsonElement`, whose acceptance
// rules differ from JSON.parse (unquoted literal values are accepted, raw control characters
// inside strings are accepted, duplicate keys keep the first position with the last value,
// integer-like keys keep insertion order). Those differences decide whether a damaged locale file
// takes the whole-object path or the line-regex recovery path, so the tree reader below mirrors
// kotlinx's JsonTreeReader + StringJsonLexer (default, non-lenient `Json`) instead of JSON.parse.
import { ktIsBlank, ktTrim } from '@/lib/kt'

const supportedLanguageCodes = new Set([
  'en', 'ko', 'es', 'zh', 'ar', 'hi', 'pt', 'tl', 'fr', 'ja', 'de', 'id', 'vi', 'ru', 'bn', 'it', 'th', 'tr',
])

/** Kotlin `substringBefore(delimiter)`: the whole string when the delimiter is absent. */
function substringBefore(s: string, delimiter: string): string {
  const i = s.indexOf(delimiter)
  return i < 0 ? s : s.slice(0, i)
}

/** I18n.kt:17 — accept both persisted ISO codes and the legacy English display names. */
export function normalizeLanguageCode(language: string): string {
  const normalized = substringBefore(ktTrim(language).toLowerCase().replaceAll('_', '-'), '-')
  if (supportedLanguageCodes.has(normalized)) return normalized

  switch (normalized) {
    case 'english': return 'en'
    case 'korean': return 'ko'
    case 'spanish': return 'es'
    case 'chinese': return 'zh'
    case 'arabic': return 'ar'
    case 'hindi': return 'hi'
    case 'portuguese': return 'pt'
    case 'tagalog': case 'filipino': return 'tl'
    case 'french': return 'fr'
    case 'japanese': return 'ja'
    case 'german': case 'deutsch': return 'de'
    case 'indonesian': case 'bahasa': return 'id'
    case 'vietnamese': return 'vi'
    case 'russian': return 'ru'
    case 'bengali': return 'bn'
    case 'italian': return 'it'
    case 'thai': return 'th'
    case 'turkish': return 'tr'
    default: return 'en'
  }
}

// ── kotlinx.serialization JSON tree reader (Json.Default) ────────────────────────────────────

/** kotlinx JsonElement subset: primitives keep their raw content and whether they were quoted. */
type KxElement =
  | { kind: 'object'; entries: Map<string, KxElement> }
  | { kind: 'array'; items: KxElement[] }
  | { kind: 'primitive'; content: string; isString: boolean }
  | { kind: 'null' }

class KxJsonDecodingException extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'JsonDecodingException'
  }
}

// Token classes (kotlinx.serialization.json.internal.AbstractJsonLexer).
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

/** CharMappings.charToTokenClass: 0x00..0x20 invalid except the four JSON whitespace chars; >= '~' other. */
function charToTokenClass(c: string): number {
  const code = c.charCodeAt(0)
  if (code >= 0x7e) return TC_OTHER
  switch (c) {
    case ' ': case '\t': case '\n': case '\r': return TC_WHITESPACE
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

/** CharMappings.escapeToChar */
function escapeToChar(c: string): string | null {
  switch (c) {
    case '"': return '"'
    case '\\': return '\\'
    case '/': return '/'
    case 'b': return '\b'
    case 'f': return '\f'
    case 'n': return '\n'
    case 'r': return '\r'
    case 't': return '\t'
    default: return null
  }
}

class KxLexer {
  pos = 0
  constructor(private readonly src: string) {}

  fail(message: string): never {
    throw new KxJsonDecodingException(`${message} at path: $ (offset ${this.pos})`)
  }

  private isWs(c: string): boolean {
    return c === ' ' || c === '\n' || c === '\r' || c === '\t'
  }

  skipWhitespaces(): number {
    let cur = this.pos
    while (cur < this.src.length && this.isWs(this.src[cur])) cur++
    this.pos = cur
    return cur
  }

  peekNextToken(): number {
    const cur = this.skipWhitespaces()
    if (cur >= this.src.length) return TC_EOF
    return charToTokenClass(this.src[cur])
  }

  consumeNextToken(): number {
    let cpos = this.pos
    while (cpos < this.src.length) {
      const tc = charToTokenClass(this.src[cpos++])
      if (tc === TC_WHITESPACE) continue
      this.pos = cpos
      return tc
    }
    this.pos = this.src.length
    return TC_EOF
  }

  consumeExpected(expected: number, description: string): void {
    const tc = this.consumeNextToken()
    if (tc !== expected) this.fail(`Expected ${description}`)
  }

  canConsumeValue(): boolean {
    const cur = this.skipWhitespaces()
    if (cur >= this.src.length) return false
    const c = this.src[cur]
    return !(c === '}' || c === ']' || c === ':' || c === ',')
  }

  /** consumeString(): a quoted string with kotlinx escapes; raw control characters are kept. */
  consumeString(): string {
    const cur = this.skipWhitespaces()
    if (cur >= this.src.length) this.fail('Expected quotation mark \'"\', but had \'EOF\' instead')
    if (this.src[cur] !== '"') this.fail(`Expected quotation mark '"', but had '${this.src[cur]}' instead`)
    let i = cur + 1
    let out = ''
    for (;;) {
      if (i >= this.src.length) { this.pos = i; this.fail('Unexpected EOF') }
      const ch = this.src[i]
      if (ch === '"') break
      if (ch === '\\') {
        i++
        if (i >= this.src.length) { this.pos = i; this.fail('Unexpected EOF after escape character') }
        const e = this.src[i++]
        if (e === 'u') {
          // appendHex: needs 4 hex digits AND at least one more character after them.
          if (i + 4 >= this.src.length) { this.pos = i; this.fail('Unexpected EOF during unicode escape') }
          let code = 0
          for (let k = 0; k < 4; k++) {
            const h = this.src[i + k]
            const d = /[0-9a-fA-F]/.test(h) ? parseInt(h, 16) : -1
            if (d < 0) { this.pos = i + k; this.fail(`Invalid toHexChar char '${h}' in unicode escape`) }
            code = code * 16 + d
          }
          out += String.fromCharCode(code)
          i += 4
        } else {
          const mapped = escapeToChar(e)
          if (mapped === null) { this.pos = i; this.fail(`Invalid escaped char '${e}'`) }
          out += mapped
        }
        continue
      }
      out += ch
      i++
    }
    this.pos = i + 1
    return out
  }

  /** consumeStringLenient(): an unquoted run of TC_OTHER characters (or a quoted string). */
  consumeStringLenient(): string {
    const cur = this.skipWhitespaces()
    if (cur >= this.src.length) this.fail('EOF')
    const tc = charToTokenClass(this.src[cur])
    if (tc === TC_STRING) return this.consumeString()
    if (tc !== TC_OTHER) this.fail(`Expected beginning of the string, but got ${this.src[cur]}`)
    let i = cur
    while (i < this.src.length && charToTokenClass(this.src[i]) === TC_OTHER) i++
    this.pos = i
    return this.src.slice(cur, i)
  }
}

class KxTreeReader {
  constructor(private readonly lexer: KxLexer) {}

  read(): KxElement {
    const token = this.lexer.peekNextToken()
    switch (token) {
      case TC_STRING: return this.readValue(true)
      case TC_OTHER: return this.readValue(false)
      case TC_BEGIN_OBJ: return this.readObject()
      case TC_BEGIN_LIST: return this.readArray()
      default: return this.lexer.fail(`Cannot read Json element because of unexpected token ${token}`)
    }
  }

  private readValue(isString: boolean): KxElement {
    const s = isString ? this.lexer.consumeString() : this.lexer.consumeStringLenient()
    if (!isString && s === 'null') return { kind: 'null' }
    return { kind: 'primitive', content: s, isString }
  }

  private readObject(): KxElement {
    this.lexer.consumeExpected(TC_BEGIN_OBJ, "'{'")
    if (this.lexer.peekNextToken() === TC_COMMA) this.lexer.fail('Unexpected leading comma')
    const result = new Map<string, KxElement>()
    let lastToken = TC_BEGIN_OBJ
    while (this.lexer.canConsumeValue()) {
      const key = this.lexer.consumeString()
      this.lexer.consumeExpected(TC_COLON, "':'")
      const element = this.read()
      result.set(key, element)
      lastToken = this.lexer.consumeNextToken()
      if (lastToken !== TC_COMMA && lastToken !== TC_END_OBJ) this.lexer.fail('Expected end of the object or comma')
      if (lastToken === TC_END_OBJ) break
    }
    if (lastToken === TC_BEGIN_OBJ) this.lexer.consumeExpected(TC_END_OBJ, "'}'")
    else if (lastToken === TC_COMMA) this.lexer.fail('Trailing comma before the end of JSON object')
    return { kind: 'object', entries: result }
  }

  private readArray(): KxElement {
    this.lexer.consumeExpected(TC_BEGIN_LIST, "'['")
    if (this.lexer.peekNextToken() === TC_COMMA) this.lexer.fail('Unexpected leading comma')
    const items: KxElement[] = []
    let lastToken = TC_BEGIN_LIST
    while (this.lexer.canConsumeValue()) {
      items.push(this.read())
      lastToken = this.lexer.consumeNextToken()
      if (lastToken !== TC_COMMA) {
        if (lastToken !== TC_END_LIST) this.lexer.fail('Expected end of the array or comma')
        break
      }
    }
    if (lastToken === TC_BEGIN_LIST) this.lexer.consumeExpected(TC_END_LIST, "']'")
    else if (lastToken === TC_COMMA) this.lexer.fail('Trailing comma before the end of JSON array')
    return { kind: 'array', items }
  }
}

/** kotlinx `Json.parseToJsonElement(string)` (default configuration). Throws on invalid input. */
function parseToJsonElement(s: string): KxElement {
  const lexer = new KxLexer(s)
  const element = new KxTreeReader(lexer).read()
  if (lexer.consumeNextToken() !== TC_EOF) lexer.fail('Expected EOF after parsing')
  return element
}

// Java-regex translation of I18n.kt:58, `(?m)^\s*"([^"]+)"\s*:\s*"((?:\\.|[^"\\])*)"\s*,?\s*$`:
//  - `\s` is ASCII-only in java.util.regex.
//  - `.` excludes \n \r \u0085 \u2028 \u2029.
//  - MULTILINE `^` matches at input start or after a line terminator (not between \r and \n,
//    never at the very end of input); MULTILINE `$` matches before any terminator (not between
//    \r and \n) or at the end of input.
const JS_ = '[ \\t\\n\\x0B\\f\\r]'
const JAVA_DOT = '[^\\n\\r\\u0085\\u2028\\u2029]'
const JAVA_ML_CARET = '(?:(?<![\\s\\S])|(?<=[\\n\\u0085\\u2028\\u2029])|(?<=\\r)(?!\\n))(?=[\\s\\S])'
const JAVA_ML_DOLLAR = '(?:(?=[\\r\\u0085\\u2028\\u2029])|(?=\\n)(?<!\\r)|(?![\\s\\S]))'
const LOCALE_LINE_ENTRY = new RegExp(
  `${JAVA_ML_CARET}${JS_}*"([^"]+)"${JS_}*:${JS_}*"((?:\\\\${JAVA_DOT}|[^"\\\\])*)"${JS_}*,?${JS_}*${JAVA_ML_DOLLAR}`,
  'g',
)

/**
 * I18n.kt:48 — parse only usable translation entries. Locale metadata and non-string/blank values
 * are not translations; omitting them lets the English dictionary provide the intended fallback.
 */
export function parseLocaleEntries(jsonString: string): Map<string, string> {
  let root: Map<string, KxElement> | null
  try {
    const el = parseToJsonElement(jsonString)
    root = el.kind === 'object' ? el.entries : null
  } catch {
    root = null
  }
  if (root === null) {
    // Some legacy locale assets contain a malformed unrelated entry. Preserve the valid,
    // line-based translations instead of dropping the entire language.
    const out = new Map<string, string>()
    for (const match of jsonString.matchAll(LOCALE_LINE_ENTRY)) {
      const key = match[1]
      if (key === '_meta') continue
      const rawValue = match[2]
      let value: string
      try {
        const el = parseToJsonElement(`"${rawValue}"`)
        if (el.kind !== 'primitive') throw new TypeError('not a JsonPrimitive')
        value = el.content
      } catch {
        value = rawValue
      }
      if (!ktIsBlank(value)) out.set(key, value)
    }
    return out
  }
  const out = new Map<string, string>()
  for (const [key, value] of root) {
    if (key === '_meta') continue
    if (value.kind !== 'primitive') continue
    if (!value.isString) continue
    const text = value.content
    if (!ktIsBlank(text)) out.set(key, text)
  }
  return out
}

export type TranslationDictionaries = ReadonlyMap<string, ReadonlyMap<string, string>>

/** I18n.kt:84 */
export function resolveTranslation(key: string, language: string, dictionaries: TranslationDictionaries): string {
  return lookupTranslation(key, normalizeLanguageCode(language), dictionaries)
}

/** I18n.kt:91 — [resolveTranslation] for a caller that already holds the normalized code. */
export function lookupTranslation(key: string, languageCode: string, dictionaries: TranslationDictionaries): string {
  return dictionaries.get(languageCode)?.get(key) ?? dictionaries.get('en')?.get(key) ?? key
}

/**
 * Reads the text of `i18n/locales/<code>.json` (Android: AssetManager; PWA: the shipped
 * `/content/i18n/locales/<code>.json`). A rejection/throw is treated like a missing asset.
 */
export type LocaleTextLoader = (assetPath: string) => Promise<string>

/** I18n.kt:111 — the last (language string -> resolved code) pair, cached as one object. */
interface ResolvedLanguage {
  readonly language: string
  readonly code: string
}

/**
 * I18n.kt:99. Holds one immutable dictionaries snapshot that is replaced wholesale, so a reader
 * never observes a half-filled map (the JS event loop gives the same guarantee the Kotlin gets
 * from @Volatile + copy-on-write).
 */
export class I18nStore {
  private dictionaries: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map()
  private isInitialized = false
  private resolvedLanguage: ResolvedLanguage | null = null

  /** I18n.kt:121 — load only the English fallback dictionary at start-up. */
  async init(loader: LocaleTextLoader): Promise<void> {
    if (this.isInitialized) return
    const en = await this.loadDictionary(loader, 'en')
    // Kotlin's init is @Synchronized; a second concurrent call must not publish twice.
    if (this.isInitialized) return
    this.dictionaries = new Map([['en', en]])
    this.isInitialized = true
  }

  /** I18n.kt:133 — load one onboarding locale on demand and publish it atomically. */
  async ensureLanguage(loader: LocaleTextLoader, language: string): Promise<void> {
    const code = normalizeLanguageCode(language)
    if (code === 'en' || this.dictionaries.has(code)) return
    const loaded = await this.loadDictionary(loader, code)
    if (loaded.size === 0) return
    if (!this.dictionaries.has(code)) this.dictionaries = new Map([...this.dictionaries, [code, loaded]])
  }

  /** I18n.kt:143 */
  private async loadDictionary(loader: LocaleTextLoader, code: string): Promise<Map<string, string>> {
    try {
      const jsonString = await loader(`i18n/locales/${code}.json`)
      return parseLocaleEntries(jsonString)
    } catch {
      return new Map()
    }
  }

  /** I18n.kt:154 */
  t(key: string, lang: string): string {
    return lookupTranslation(key, this.languageCode(lang), this.dictionaries)
  }

  /** I18n.kt:157 */
  private languageCode(lang: string): string {
    const cached = this.resolvedLanguage
    if (cached !== null && cached.language === lang) return cached.code
    const code = normalizeLanguageCode(lang)
    this.resolvedLanguage = { language: lang, code }
    return code
  }
}

/** The process-wide `object I18n`. */
export const I18n = new I18nStore()
