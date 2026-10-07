// Port of analysis/DebriefEngine.kt (group B2-srs).
//
// Mines the post-encounter Socratic debrief chat for corrections, commitments and insights.
//
// kotlinx.serialization: `sanitizeInsights` decoded the model output with
// `Json { ignoreUnknownKeys = true; isLenient = true }` (kotlinx-serialization-json 1.7.3) into
// the @Serializable DebriefInsights. That decode path is behavior (what LLM text is accepted, what
// silently falls back to an empty DebriefInsights), so it is ported below as [KxLenientLexer] +
// [decodeDebriefInsights]: a line-by-line port of StringJsonLexer/AbstractJsonLexer and the
// StreamingJsonDecoder object/list index logic for exactly the element kinds these classes use
// (String, Int, List<String>, List<@Serializable class>). Every failure is an exception, which
// sanitizeInsights turns into DebriefInsights(), as in Kotlin.
//
// Android seam: extractDebriefInsights called `AnalysisEngine.generateContent`; the network call
// is injected as [DebriefContentGenerator] (the caller passes AnalysisEngine.generateContent).
import { ktIsBlank, ktTrim } from '@/lib/kt'
import { ktReplace, trimIndent } from './ktText'

export interface DebriefCorrection {
  original: string
  corrected: string
  explanation: string
  category: string
}

export interface DebriefCommitment {
  text: string
  focus_area: string
}

export interface DebriefInsights {
  corrections: DebriefCorrection[]
  commitments: DebriefCommitment[]
  key_insights: string[]
  reflection_quality: string
  reflection_summary: string
  extracted_from_turns: number
}

/** DebriefInsights(...) with the Kotlin defaults. */
export function debriefInsights(init: Partial<DebriefInsights> = {}): DebriefInsights {
  return {
    corrections: [],
    commitments: [],
    key_insights: [],
    reflection_quality: '',
    reflection_summary: '',
    extracted_from_turns: 0,
    ...init,
  }
}

/** `AnalysisEngine.generateContent(backend, apiKey, model, prompt)`. */
export type DebriefContentGenerator = (backend: string, apiKey: string, modelId: string, prompt: string) => Promise<string>

// ---------------------------------------------------------------------------------------------
// kotlinx.serialization.json 1.7.3 lexer (StringJsonLexer + AbstractJsonLexer), lenient mode.
// ---------------------------------------------------------------------------------------------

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

const CTC_MAX = 0x7e
const ESC2C_MAX = 0x75

const CHAR_TO_TOKEN: number[] = (() => {
  const t = new Array<number>(CTC_MAX).fill(TC_OTHER)
  for (let i = 0; i <= 0x20; i++) t[i] = TC_INVALID
  t[0x09] = TC_WHITESPACE
  t[0x0a] = TC_WHITESPACE
  t[0x0d] = TC_WHITESPACE
  t[0x20] = TC_WHITESPACE
  t[','.charCodeAt(0)] = TC_COMMA
  t[':'.charCodeAt(0)] = TC_COLON
  t['{'.charCodeAt(0)] = TC_BEGIN_OBJ
  t['}'.charCodeAt(0)] = TC_END_OBJ
  t['['.charCodeAt(0)] = TC_BEGIN_LIST
  t[']'.charCodeAt(0)] = TC_END_LIST
  t['"'.charCodeAt(0)] = TC_STRING
  t['\\'.charCodeAt(0)] = TC_STRING_ESC
  return t
})()

/** CharMappings.ESCAPE_2_CHAR ('\0' marks INVALID). */
const ESCAPE_2_CHAR: string[] = (() => {
  const t = new Array<string>(ESC2C_MAX).fill('\0')
  t['b'.charCodeAt(0)] = '\b'
  t['t'.charCodeAt(0)] = '\t'
  t['n'.charCodeAt(0)] = '\n'
  t['f'.charCodeAt(0)] = '\f'
  t['r'.charCodeAt(0)] = '\r'
  t['/'.charCodeAt(0)] = '/'
  t['"'.charCodeAt(0)] = '"'
  t['\\'.charCodeAt(0)] = '\\'
  return t
})()

const charToTokenClass = (c: string): number => {
  const code = c.charCodeAt(0)
  return code < CTC_MAX ? CHAR_TO_TOKEN[code] : TC_OTHER
}

const escapeToChar = (c: number): string => (c < ESC2C_MAX ? ESCAPE_2_CHAR[c] : '\0')

const isWs = (c: string): boolean => c === ' ' || c === '\n' || c === '\r' || c === '\t'

/** kotlinx JsonDecodingException (a SerializationException / IllegalArgumentException). */
class JsonDecodingException extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'JsonDecodingException'
  }
}

const LONG_MAX = 9223372036854775807n
const LONG_MIN = -9223372036854775808n
const asLong = (x: bigint): bigint => BigInt.asIntN(64, x)

class KxLenientLexer {
  currentPosition = 0
  private escapedString = ''

  constructor(private readonly source: string) {}

  private prefetchOrEof(position: number): number {
    return position < this.source.length ? position : -1
  }

  fail(message: string): never {
    throw new JsonDecodingException(message)
  }

  private failToken(expectedToken: number): never {
    this.fail(`Expected token ${expectedToken}`)
  }

  consumeNextToken(): number {
    const source = this.source
    let cpos = this.currentPosition
    while (cpos !== -1 && cpos < source.length) {
      const c = source[cpos++]
      if (isWs(c)) continue
      this.currentPosition = cpos
      return charToTokenClass(c)
    }
    this.currentPosition = source.length
    return TC_EOF
  }

  /** StringJsonLexer.consumeNextToken(expected: Char) */
  consumeNextTokenChar(expected: string): void {
    if (this.currentPosition === -1) this.failToken(charToTokenClass(expected))
    const source = this.source
    let cpos = this.currentPosition
    while (cpos < source.length) {
      const c = source[cpos++]
      if (isWs(c)) continue
      this.currentPosition = cpos
      if (c === expected) return
      this.failToken(charToTokenClass(expected))
    }
    this.currentPosition = -1 // for correct EOF reporting
    this.failToken(charToTokenClass(expected))
  }

  canConsumeValue(): boolean {
    let current = this.currentPosition
    if (current === -1) return false
    const source = this.source
    while (current < source.length) {
      const c = source[current]
      if (isWs(c)) {
        ++current
        continue
      }
      this.currentPosition = current
      return c !== '}' && c !== ']' && c !== ':' && c !== ','
    }
    this.currentPosition = current
    return false
  }

  skipWhitespaces(): number {
    let current = this.currentPosition
    if (current === -1) return current
    const source = this.source
    while (current < source.length) {
      if (isWs(source[current])) ++current
      else break
    }
    this.currentPosition = current
    return current
  }

  tryConsumeComma(): boolean {
    const current = this.skipWhitespaces()
    if (current >= this.source.length || current === -1) return false
    if (this.source[current] === ',') {
      ++this.currentPosition
      return true
    }
    return false
  }

  expectEof(): void {
    const nextToken = this.consumeNextToken()
    if (nextToken !== TC_EOF) this.fail('Expected EOF after parsing')
  }

  peekNextToken(): number {
    const source = this.source
    let cpos = this.currentPosition
    for (;;) {
      cpos = this.prefetchOrEof(cpos)
      if (cpos === -1) break
      const ch = source[cpos]
      if (ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t') {
        ++cpos
        continue
      }
      this.currentPosition = cpos
      return charToTokenClass(ch)
    }
    this.currentPosition = cpos
    return TC_EOF
  }

  /** StringJsonLexer.consumeKeyString */
  consumeKeyString(): string {
    this.consumeNextTokenChar('"')
    const current = this.currentPosition
    const closingQuote = this.source.indexOf('"', current)
    if (closingQuote === -1) {
      this.consumeStringLenient()
      this.failToken(TC_STRING)
    }
    for (let i = current; i < closingQuote; i++) {
      if (this.source[i] === '\\') {
        return this.consumeStringSlow(this.currentPosition, i)
      }
    }
    this.currentPosition = closingQuote + 1
    return this.source.substring(current, closingQuote)
  }

  consumeString(): string {
    return this.consumeKeyString()
  }

  /** AbstractJsonLexer.consumeString(source, startPosition, current) */
  private consumeStringSlow(startPosition: number, current: number): string {
    const source = this.source
    let currentPosition = current
    let lastPosition = startPosition
    let char = source[currentPosition]
    let usedAppend = false
    while (char !== '"') {
      if (char === '\\') {
        usedAppend = true
        currentPosition = this.prefetchOrEof(this.appendEscape(lastPosition, currentPosition))
        if (currentPosition === -1) this.fail('Unexpected EOF')
        lastPosition = currentPosition
      } else if (++currentPosition >= source.length) {
        usedAppend = true
        this.appendRange(lastPosition, currentPosition)
        currentPosition = this.prefetchOrEof(currentPosition)
        if (currentPosition === -1) this.fail('Unexpected EOF')
        lastPosition = currentPosition
      }
      char = source[currentPosition]
    }
    const string = !usedAppend ? source.substring(lastPosition, currentPosition) : this.decodedString(lastPosition, currentPosition)
    this.currentPosition = currentPosition + 1
    return string
  }

  private appendEscape(lastPosition: number, current: number): number {
    this.appendRange(lastPosition, current)
    return this.appendEsc(current + 1)
  }

  private decodedString(lastPosition: number, currentPosition: number): string {
    this.appendRange(lastPosition, currentPosition)
    const result = this.escapedString
    this.escapedString = ''
    return result
  }

  private appendRange(fromIndex: number, toIndex: number): void {
    this.escapedString += this.source.substring(fromIndex, toIndex)
  }

  private appendEsc(startPosition: number): number {
    let currentPosition = this.prefetchOrEof(startPosition)
    if (currentPosition === -1) this.fail('Expected escape sequence to continue, got EOF')
    const currentChar = this.source[currentPosition++]
    if (currentChar === 'u') return this.appendHex(currentPosition)
    const c = escapeToChar(currentChar.charCodeAt(0))
    if (c === '\0') this.fail(`Invalid escaped char '${currentChar}'`)
    this.escapedString += c
    return currentPosition
  }

  private appendHex(startPos: number): number {
    if (startPos + 4 >= this.source.length) {
      this.currentPosition = startPos
      if (this.currentPosition + 4 >= this.source.length) this.fail('Unexpected EOF during unicode escape')
      return this.appendHex(this.currentPosition)
    }
    const code = (this.fromHexChar(startPos) << 12) + (this.fromHexChar(startPos + 1) << 8) +
      (this.fromHexChar(startPos + 2) << 4) + this.fromHexChar(startPos + 3)
    this.escapedString += String.fromCharCode(code)
    return startPos + 4
  }

  private fromHexChar(position: number): number {
    const character = this.source[position]
    if (character >= '0' && character <= '9') return character.charCodeAt(0) - 48
    if (character >= 'a' && character <= 'f') return character.charCodeAt(0) - 97 + 10
    if (character >= 'A' && character <= 'F') return character.charCodeAt(0) - 65 + 10
    this.fail(`Invalid toHexChar char '${character}' in unicode escape`)
  }

  consumeStringLenientNotNull(): string {
    const result = this.consumeStringLenient()
    // 'null' _without_ quotation marks fails for a non-nullable read.
    if (result === 'null' && this.source[this.currentPosition - 1] !== '"') {
      this.fail("Unexpected 'null' value instead of string literal")
    }
    return result
  }

  /** Allows consuming an unquoted string. */
  consumeStringLenient(): string {
    let current = this.skipWhitespaces()
    if (current >= this.source.length || current === -1) this.fail('EOF')
    const token = charToTokenClass(this.source[current])
    if (token === TC_STRING) return this.consumeString()
    if (token !== TC_OTHER) this.fail(`Expected beginning of the string, but got ${this.source[current]}`)
    let usedAppend = false
    while (charToTokenClass(this.source[current]) === TC_OTHER) {
      ++current
      if (current >= this.source.length) {
        usedAppend = true
        this.appendRange(this.currentPosition, current)
        const eof = this.prefetchOrEof(current)
        if (eof === -1) {
          // to handle plain lenient strings, such as top-level
          this.currentPosition = current
          return this.decodedString(0, 0)
        }
        current = eof
      }
    }
    const result = !usedAppend ? this.source.substring(this.currentPosition, current) : this.decodedString(this.currentPosition, current)
    this.currentPosition = current
    return result
  }

  skipElement(allowLenientStrings: boolean): void {
    const tokenStack: number[] = []
    let lastToken = this.peekNextToken()
    if (lastToken !== TC_BEGIN_LIST && lastToken !== TC_BEGIN_OBJ) {
      this.consumeStringLenient()
      return
    }
    for (;;) {
      lastToken = this.peekNextToken()
      if (lastToken === TC_STRING) {
        if (allowLenientStrings) this.consumeStringLenient()
        else this.consumeKeyString()
        continue
      }
      switch (lastToken) {
        case TC_BEGIN_LIST:
        case TC_BEGIN_OBJ:
          tokenStack.push(lastToken)
          break
        case TC_END_LIST:
          if (tokenStack[tokenStack.length - 1] !== TC_BEGIN_LIST) this.fail('found ] instead of }')
          tokenStack.pop()
          break
        case TC_END_OBJ:
          if (tokenStack[tokenStack.length - 1] !== TC_BEGIN_OBJ) this.fail('found } instead of ]')
          tokenStack.pop()
          break
        case TC_EOF:
          this.fail('Unexpected end of input due to malformed JSON during ignoring unknown keys')
      }
      this.consumeNextToken()
      if (tokenStack.length === 0) return
    }
  }

  /** AbstractJsonLexer.consumeNumericLiteral (Long arithmetic kept in 64-bit BigInt). */
  consumeNumericLiteral(): bigint {
    const source = this.source
    let current = this.skipWhitespaces()
    current = this.prefetchOrEof(current)
    if (current >= source.length || current === -1) this.fail('EOF')
    let hasQuotation = false
    if (source[current] === '"') {
      if (++current === source.length) this.fail('EOF')
      hasQuotation = true
    }
    let accumulator = 0n
    let exponentAccumulator = 0n
    let isNegative = false
    let isExponentPositive = false
    let hasExponent = false
    const start = current
    while (current !== source.length) {
      const ch = source[current]
      if ((ch === 'e' || ch === 'E') && !hasExponent) {
        if (current === start) this.fail(`Unexpected symbol ${ch} in numeric literal`)
        isExponentPositive = true
        hasExponent = true
        ++current
        continue
      }
      if (ch === '-' && hasExponent) {
        if (current === start) this.fail("Unexpected symbol '-' in numeric literal")
        isExponentPositive = false
        ++current
        continue
      }
      if (ch === '+' && hasExponent) {
        if (current === start) this.fail("Unexpected symbol '+' in numeric literal")
        isExponentPositive = true
        ++current
        continue
      }
      if (ch === '-') {
        if (current !== start) this.fail("Unexpected symbol '-' in numeric literal")
        isNegative = true
        ++current
        continue
      }
      const token = charToTokenClass(ch)
      if (token !== TC_OTHER) break
      ++current
      const digit = ch.charCodeAt(0) - 48
      if (digit < 0 || digit > 9) this.fail(`Unexpected symbol '${ch}' in numeric literal`)
      if (hasExponent) {
        exponentAccumulator = asLong(exponentAccumulator * 10n + BigInt(digit))
        continue
      }
      accumulator = asLong(accumulator * 10n - BigInt(digit))
      if (accumulator > 0n) this.fail('Numeric value overflow')
    }
    const hasChars = current !== start
    if (start === current || (isNegative && start === current - 1)) {
      this.fail('Expected numeric literal')
    }
    if (hasQuotation) {
      if (!hasChars) this.fail('EOF')
      if (source[current] !== '"') this.fail('Expected closing quotation mark')
      ++current
    }
    this.currentPosition = current

    if (hasExponent) {
      const e = Number(exponentAccumulator)
      const doubleAccumulator = Number(accumulator) * (isExponentPositive ? Math.pow(10.0, e) : Math.pow(10.0, -e))
      if (doubleAccumulator > 9223372036854775807 || doubleAccumulator < -9223372036854775808) this.fail('Numeric value overflow')
      if (Math.floor(doubleAccumulator) !== doubleAccumulator) this.fail(`Can't convert ${doubleAccumulator} to Long`)
      // Double.toLong(): truncation, saturating at the Long range.
      accumulator = doubleAccumulator >= 9223372036854775807 ? LONG_MAX
        : doubleAccumulator <= -9223372036854775808 ? LONG_MIN
          : BigInt(Math.trunc(doubleAccumulator))
    }

    if (isNegative) return accumulator
    if (accumulator !== LONG_MIN) return -accumulator
    this.fail('Numeric value overflow')
  }
}

// ---------------------------------------------------------------------------------------------
// StreamingJsonDecoder (explicitNulls = true, coerceInputValues = false, ignoreUnknownKeys = true,
// isLenient = true, allowTrailingComma = false) for the DebriefInsights class graph.
// ---------------------------------------------------------------------------------------------

const DECODE_DONE = -1

/** StreamingJsonDecoder.beginStructure: consume the opening token, reject a leading comma. */
function beginStructure(lexer: KxLenientLexer, begin: '{' | '['): void {
  lexer.consumeNextTokenChar(begin)
  if (lexer.peekNextToken() === TC_COMMA) lexer.fail('Unexpected leading comma')
}

/** StreamingJsonDecoder.endStructure (elementsCount > 0 for every descriptor here). */
function endStructure(lexer: KxLenientLexer, end: '}' | ']'): void {
  if (lexer.tryConsumeComma()) lexer.fail('Trailing comma before the end of JSON object')
  lexer.consumeNextTokenChar(end)
}

/** StreamingJsonDecoder.decodeObjectIndex with exact-name element lookup. */
function decodeObjectIndex(lexer: KxLenientLexer, elementNames: readonly string[]): number {
  let hasComma = lexer.tryConsumeComma()
  while (lexer.canConsumeValue()) {
    hasComma = false
    const key = lexer.consumeStringLenientNotNull() // decodeStringKey() in lenient mode
    lexer.consumeNextTokenChar(':')
    const index = elementNames.indexOf(key)
    if (index !== -1) return index
    // Unknown key with ignoreUnknownKeys: skip the value (lenient strings allowed).
    lexer.skipElement(true)
    hasComma = lexer.tryConsumeComma()
  }
  if (hasComma) lexer.fail('Trailing comma before the end of JSON object')
  return DECODE_DONE
}

/** CollectionLikeSerializer.merge over a LIST-mode StreamingJsonDecoder. */
function decodeList<T>(lexer: KxLenientLexer, element: (lexer: KxLenientLexer) => T): T[] {
  beginStructure(lexer, '[')
  const out: T[] = []
  let currentIndex = -1
  for (;;) {
    // decodeListIndex
    const hasComma = lexer.tryConsumeComma()
    if (lexer.canConsumeValue()) {
      if (currentIndex !== -1 && !hasComma) lexer.fail('Expected end of the array or comma')
      ++currentIndex
    } else {
      if (hasComma) lexer.fail('Trailing comma before the end of JSON array')
      break
    }
    out.push(element(lexer))
  }
  endStructure(lexer, ']')
  return out
}

/** decodeString in lenient mode. */
const decodeString = (lexer: KxLenientLexer): string => lexer.consumeStringLenientNotNull()

/** decodeInt: a Long literal that must fit an Int. */
function decodeInt(lexer: KxLenientLexer): number {
  const value = lexer.consumeNumericLiteral()
  if (value !== BigInt(BigInt.asIntN(32, value))) lexer.fail(`Failed to parse int for input '${value}'`)
  return Number(value)
}

/** Generated serializer for a class whose properties are all required Strings. */
function decodeStringClass<K extends string>(lexer: KxLenientLexer, names: readonly K[]): Record<K, string> {
  beginStructure(lexer, '{')
  const values = new Map<K, string>()
  for (;;) {
    const index = decodeObjectIndex(lexer, names)
    if (index === DECODE_DONE) break
    values.set(names[index], decodeString(lexer))
  }
  endStructure(lexer, '}')
  const missing = names.filter((n) => !values.has(n))
  if (missing.length > 0) throw new JsonDecodingException(`MissingFieldException: Fields ${JSON.stringify(missing)} are required`)
  return Object.fromEntries(values) as Record<K, string>
}

const CORRECTION_FIELDS = ['original', 'corrected', 'explanation', 'category'] as const
const COMMITMENT_FIELDS = ['text', 'focus_area'] as const
const INSIGHTS_FIELDS = [
  'corrections', 'commitments', 'key_insights', 'reflection_quality', 'reflection_summary', 'extracted_from_turns',
] as const

const decodeCorrection = (lexer: KxLenientLexer): DebriefCorrection => decodeStringClass(lexer, CORRECTION_FIELDS)
const decodeCommitment = (lexer: KxLenientLexer): DebriefCommitment => decodeStringClass(lexer, COMMITMENT_FIELDS)

/** `Json { ignoreUnknownKeys = true; isLenient = true }.decodeFromString(DebriefInsights.serializer(), text)`. */
function decodeDebriefInsights(text: string): DebriefInsights {
  const lexer = new KxLenientLexer(text)
  const result = debriefInsights()
  beginStructure(lexer, '{')
  for (;;) {
    const index = decodeObjectIndex(lexer, INSIGHTS_FIELDS)
    if (index === DECODE_DONE) break
    switch (INSIGHTS_FIELDS[index]) {
      case 'corrections': result.corrections = decodeList(lexer, decodeCorrection); break
      case 'commitments': result.commitments = decodeList(lexer, decodeCommitment); break
      case 'key_insights': result.key_insights = decodeList(lexer, decodeString); break
      case 'reflection_quality': result.reflection_quality = decodeString(lexer); break
      case 'reflection_summary': result.reflection_summary = decodeString(lexer); break
      case 'extracted_from_turns': result.extracted_from_turns = decodeInt(lexer); break
    }
  }
  endStructure(lexer, '}')
  lexer.expectEof()
  return result
}

// ---------------------------------------------------------------------------------------------

const EXTRACTION_PROMPT = trimIndent(`
You are a medical education data analyst. Below is a Socratic debrief conversation between an AI attending-physician tutor and a medical student (an international medical graduate improving their spoken English), which took place right after a simulated clinical encounter.

Mine the STUDENT's messages for durable learning signal.

=== DEBRIEF CONVERSATION ===
{chat_text}

=== FEEDBACK THE STUDENT RECEIVED BEFORE THE DEBRIEF (context only) ===
{analysis_summary}

Return ONLY valid JSON with exactly this schema:
{
  "corrections": [
    {
      "original": "<exact flawed English the STUDENT wrote/said in the debrief>",
      "corrected": "<natural professional English version>",
      "explanation": "<one sentence: why the corrected form is better>",
      "category": "<grammar|vocabulary|natural-phrasing|register>"
    }
  ],
  "commitments": [
    {
      "text": "<one concrete, observable behavior the student agreed or resolved to do differently in a future encounter, phrased as an imperative, e.g. 'Ask about the patient's own ideas and concerns before presenting the plan'>",
      "focus_area": "<communication|clinical_reasoning|language|empathy|structure>"
    }
  ],
  "key_insights": ["<up to 3 short takeaways the student reached during the debrief>"],
  "reflection_quality": "<low|medium|high — how specifically and honestly the student reflected>",
  "reflection_summary": "<1-2 sentences summarizing what the student realized>"
}

Rules:
- corrections: only REAL English-language mistakes present in the student's debrief messages (max 5, most impactful first). Never invent one; return [] if their English was clean. Ignore casual chat register — the debrief is informal, so only flag wording a US colleague would actually find wrong or confusing.
- commitments: only include intentions the STUDENT expressed or explicitly agreed to (max 3). A tutor suggestion the student ignored is NOT a commitment. Each must be checkable from a future transcript.
- Write commitments in English regardless of the language the student used.
- If the conversation contains no usable signal, return the schema with empty lists.
    `)

const CODE_FENCE_OPEN = /```[a-zA-Z]*\n?/g

export const DebriefEngine = {
  MIN_LEARNER_TURNS: 2,
  MIN_LEARNER_CHARS: 60,

  /** DebriefEngine.kt:74 */
  formatChat(messages: readonly (readonly [string, string])[]): string {
    return messages
      .filter((it) => !ktIsBlank(it[1]))
      .map(([role, text]) => (role === 'user' ? `STUDENT: ${ktTrim(text)}` : `TUTOR: ${ktTrim(text)}`))
      .join('\n')
  },

  /** DebriefEngine.kt:80 — (turns, chars) of real learner engagement, excluding the kickoff. */
  learnerEngagement(messages: readonly (readonly [string, string])[], kickoffMessage = ''): [number, number] {
    let turns = 0
    let chars = 0
    for (const [role, text] of messages) {
      if (role !== 'user') continue
      const trimmed = ktTrim(text)
      if (trimmed.length === 0 || (!ktIsBlank(kickoffMessage) && trimmed === ktTrim(kickoffMessage))) continue
      turns = (turns + 1) | 0
      chars = (chars + trimmed.length) | 0
    }
    return [turns, chars]
  },

  /** DebriefEngine.kt:93 */
  worthExtracting(messages: readonly (readonly [string, string])[], kickoffMessage = ''): boolean {
    const [turns, chars] = DebriefEngine.learnerEngagement(messages, kickoffMessage)
    return turns >= DebriefEngine.MIN_LEARNER_TURNS && chars >= DebriefEngine.MIN_LEARNER_CHARS
  },

  /** DebriefEngine.kt:98 */
  buildExtractionPrompt(messages: readonly (readonly [string, string])[], analysisSummaryJson: string | null): string {
    let chatText = DebriefEngine.formatChat(messages)
    if (chatText.length > 12000) {
      chatText = '…(earlier turns truncated)…\n' + chatText.slice(chatText.length - 12000)
    }
    const summary = analysisSummaryJson ?? '(not available)'
    return ktReplace(ktReplace(EXTRACTION_PROMPT, '{chat_text}', chatText.length === 0 ? '(empty)' : chatText), '{analysis_summary}', summary)
  },

  /** DebriefEngine.kt:110 — strip code fences, cut to the outer braces, lenient-decode. */
  sanitizeInsights(rawJson: string): DebriefInsights {
    let cleanJson = ktTrim(rawJson.replace(CODE_FENCE_OPEN, '').replaceAll('```', ''))
    const firstBrace = cleanJson.indexOf('{')
    const lastBrace = cleanJson.lastIndexOf('}')
    if (firstBrace >= 0 && lastBrace >= firstBrace) {
      cleanJson = cleanJson.substring(firstBrace, lastBrace + 1)
    }
    try {
      return decodeDebriefInsights(cleanJson)
    } catch (e) {
      if (typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'AbortError') throw e
      return debriefInsights()
    }
  },

  /** DebriefEngine.kt:124 */
  async extractDebriefInsights(
    backend: string,
    apiKey: string,
    modelId: string,
    messages: readonly (readonly [string, string])[],
    analysisSummaryJson: string | null,
    generateContent: DebriefContentGenerator,
  ): Promise<DebriefInsights> {
    const prompt = DebriefEngine.buildExtractionPrompt(messages, analysisSummaryJson)
    const rawJson = await generateContent(backend, apiKey, modelId, prompt)
    return DebriefEngine.sanitizeInsights(rawJson)
  },
}
