// Kotlin `Regex` (java.util.regex, JDK 21) on top of JS RegExp, for the analysis ports.
//
// Not a Kotlin file: a helper owned by group A-coverage (InterviewRules, CoverageSignals,
// CoverageEngine, OpenBookEngine, InvestigationResults, ...). Candidate for promotion to src/lib.
//
// The pattern text is translated token by token so the Java meaning is preserved where the two
// engines differ for the constructs the Android sources use:
//  - `\s` / `\S`: Java is ASCII-only ([ \t\n\x0B\f\r]); JS includes NBSP, U+2028, BOM, ...
//  - `.`: Java excludes CR, LF, NEL (U+0085), LS and PS (U+2028/U+2029); JS does not exclude NEL.
//  - `$` (no MULTILINE): Java also matches before a final line terminator; JS only at the end.
//  - `\b` / `\w` / `\d`: JDK 19+ makes `\b` ASCII-word based, like JS without the `u` flag,
//    so they are passed through unchanged.
//  - IGNORE_CASE: Java's default is ASCII-only case folding. JS `i` without `u` never folds a
//    non-ASCII character onto an ASCII one, and the Android patterns contain no non-ASCII letters,
//    so the observable behavior is identical.
// Anything this translator does not understand throws instead of silently changing meaning.

const JAVA_SPACE_CHARS = ' \\t\\n\\x0B\\f\\r'
const JAVA_DOT = '[^\\n\\r\\u0085\\u2028\\u2029]'
const JAVA_DOLLAR = '(?=(?:\\r\\n|(?<!\\r)\\n|[\\r\\u0085\\u2028\\u2029])?$)'

/** Translate java.util.regex pattern text to an equivalent JS RegExp source (non-unicode mode). */
export function javaRegexSource(src: string): string {
  let out = ''
  let inClass = false
  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (c === '\\') {
      const n = src[i + 1]
      if (n === undefined) throw new Error(`JRegex: trailing backslash in ${src}`)
      if (n === 's') out += inClass ? JAVA_SPACE_CHARS : `[${JAVA_SPACE_CHARS}]`
      else if (n === 'S') {
        if (inClass) throw new Error(`JRegex: \\S inside a class is unsupported: ${src}`)
        out += `[^${JAVA_SPACE_CHARS}]`
      } else if (n === 'Q') {
        const end = src.indexOf('\\E', i + 2)
        const lit = end < 0 ? src.slice(i + 2) : src.slice(i + 2, end)
        out += jsEscape(lit)
        i = end < 0 ? src.length : end + 2
        continue
      } else if ('hHvVRXzZAGpPkK'.includes(n)) {
        throw new Error(`JRegex: unsupported escape \\${n} in ${src}`)
      } else out += c + n
      i += 2
      continue
    }
    if (inClass) {
      if (c === '[') throw new Error(`JRegex: nested/union classes are unsupported: ${src}`)
      if (c === '&' && src[i + 1] === '&') throw new Error(`JRegex: class intersection is unsupported: ${src}`)
      if (c === ']') inClass = false
      out += c
      i++
      continue
    }
    if (c === '[') {
      inClass = true
      out += c
      i++
      if (src[i] === '^') { out += '^'; i++ }
      if (src[i] === ']') throw new Error(`JRegex: leading ']' in a class is unsupported: ${src}`)
      continue
    }
    if (c === '(' && src[i + 1] === '?') {
      const n = src[i + 2]
      // (?: (?= (?! (?<= (?<! are shared syntax; inline flags / atomic groups are not.
      if (!(n === ':' || n === '=' || n === '!' || (n === '<' && (src[i + 3] === '=' || src[i + 3] === '!')))) {
        throw new Error(`JRegex: unsupported group construct in ${src}`)
      }
    }
    if ((c === '+' || c === '?') && i > 0 && /[*+?}]/.test(src[i - 1]) && src[i - 2] !== '\\') {
      // A lazy `?` after a quantifier is shared syntax; a possessive `+` is Java-only.
      if (c === '+') throw new Error(`JRegex: possessive quantifiers are unsupported: ${src}`)
    }
    if (c === '.') out += JAVA_DOT
    else if (c === '$') out += JAVA_DOLLAR
    else out += c
    i++
  }
  if (inClass) throw new Error(`JRegex: unterminated class in ${src}`)
  return out
}

function jsEscape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')
}

/** Kotlin `Regex.escape(literal)` (Pattern.quote): a pattern matching `literal` verbatim. */
export function regexEscape(literal: string): string {
  return '\\Q' + literal.split('\\E').join('\\E\\\\E\\Q') + '\\E'
}

export interface JMatch {
  value: string
  /** Kotlin `range.first`. */
  start: number
  /** Kotlin `range.last` (inclusive). */
  last: number
  groupValues: string[]
}

export class JRegex {
  readonly pattern: string
  private readonly source: string
  private readonly flags: string
  private readonly once: RegExp
  private readonly whole: RegExp

  constructor(pattern: string, options: { ignoreCase?: boolean } = {}) {
    this.pattern = pattern
    this.source = javaRegexSource(pattern)
    this.flags = options.ignoreCase ? 'i' : ''
    this.once = new RegExp(this.source, this.flags)
    this.whole = new RegExp(`^(?:${this.source})$`, this.flags)
  }

  private global(): RegExp {
    return new RegExp(this.source, this.flags + 'g')
  }

  /** Kotlin `containsMatchIn` (Matcher.find). */
  containsMatchIn(input: string): boolean {
    return this.once.test(input)
  }

  /** Kotlin `matches` (Matcher.matches: the whole input). */
  matches(input: string): boolean {
    return this.whole.test(input)
  }

  /** Kotlin `find(input, startIndex)`. */
  find(input: string, startIndex = 0): JMatch | null {
    const g = this.global()
    g.lastIndex = startIndex
    const m = g.exec(input)
    return m ? toMatch(m) : null
  }

  /** Kotlin `findAll`. Empty matches advance by one char, as Kotlin/Java do. */
  findAll(input: string): JMatch[] {
    const out: JMatch[] = []
    const g = this.global()
    for (;;) {
      const m = g.exec(input)
      if (!m) break
      out.push(toMatch(m))
      if (m[0].length === 0) g.lastIndex++
    }
    return out
  }

  /**
   * Kotlin `replace(input, replacement)`. A string replacement uses Java Matcher semantics
   * (`$n` group references, `\` escapes); a function replacement is inserted literally.
   */
  replace(input: string, replacement: string | ((m: JMatch) => string)): string {
    const fn = typeof replacement === 'function' ? replacement : (m: JMatch) => javaReplacement(replacement, m)
    return input.replace(this.global(), (...args: unknown[]) => {
      const groups: string[] = []
      let k = 0
      for (; k < args.length && typeof args[k] !== 'number'; k++) groups.push(args[k] === undefined ? '' : (args[k] as string))
      const index = args[k] as number
      return fn({ value: groups[0], start: index, last: index + groups[0].length - 1, groupValues: groups })
    })
  }

  /** Kotlin `CharSequence.split(regex)` with limit 0: keeps trailing empty strings. */
  split(input: string): string[] {
    const out: string[] = []
    let from = 0
    for (const m of this.findAll(input)) {
      if (m.value.length === 0 && (m.start === 0 || m.start === input.length)) continue
      out.push(input.slice(from, m.start))
      from = m.last + 1
    }
    out.push(input.slice(from))
    return out
  }
}

function toMatch(m: RegExpExecArray): JMatch {
  return {
    value: m[0],
    start: m.index,
    last: m.index + m[0].length - 1,
    groupValues: Array.from(m, (g) => (g === undefined ? '' : g)),
  }
}

function javaReplacement(rep: string, m: JMatch): string {
  let out = ''
  for (let i = 0; i < rep.length; i++) {
    const c = rep[i]
    if (c === '\\') {
      i++
      if (i >= rep.length) throw new Error('character to be escaped is missing')
      out += rep[i]
    } else if (c === '$') {
      i++
      if (i >= rep.length) throw new Error('Illegal group reference: group index is missing')
      if (!/[0-9]/.test(rep[i])) throw new Error('Illegal group reference')
      let ref = rep.charCodeAt(i) - 48
      while (i + 1 < rep.length && /[0-9]/.test(rep[i + 1])) {
        const next = ref * 10 + (rep.charCodeAt(i + 1) - 48)
        if (next >= m.groupValues.length) break
        ref = next
        i++
      }
      if (ref >= m.groupValues.length) throw new Error(`No group ${ref}`)
      out += m.groupValues[ref]
    } else out += c
  }
  return out
}
