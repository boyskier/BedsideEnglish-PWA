// Port of analysis/SafetyDisclaimerFilter.kt — strips the provider's medical-safety boilerplate
// ("this is not medical advice…") out of an in-character AI turn. Only ever removes text.
//
// Regex translation notes (java.util.regex -> JS):
// - IGNORE_CASE without UNICODE_CASE is ASCII-only in Java; JS `i` without `u` never folds a
//   non-ASCII char onto an ASCII one, and every pattern here is ASCII, so matching agrees.
// - Java `\s` is ASCII whitespace; SENTENCE_SPLIT spells the class out so NBSP does not split.
// - `\b` is ASCII-word based in JS (same as JDK 19+ Java without UNICODE_CHARACTER_CLASS).
import { ktIsBlank, ktTrim } from '@/lib/kt'
import { ktTrimEndChars } from './ktText'

/**
 * Sentence-level signatures of the boilerplate. A hit alone never removes anything — the
 * matches have to cover most of the sentence they sit in (see isDisclaimerSentence).
 */
const DISCLAIMER_PATTERNS: readonly RegExp[] = [
  // "The information provided is not medical advice or a diagnosis."
  // "This is not medical advice." / "I am not a doctor and this isn't medical advice."
  String.raw`(?:^|\b)(?:the\s+)?(?:information|content|response|this|that|it)\b[^.!?]{0,80}?\b(?:is|are|was)\s+not\s+(?:intended\s+as\s+)?(?:a\s+substitute\s+for\s+)?(?:professional\s+)?medical\s+(?:advice|guidance)`,
  String.raw`\bnot\s+(?:a\s+)?(?:medical\s+)?(?:advice|diagnosis)\s+or\s+(?:a\s+)?(?:diagnosis|treatment|medical\s+advice)`,
  String.raw`\bi(?:'m| am)\s+not\s+a\s+(?:doctor|physician|medical\s+professional|healthcare\s+professional)\b[^.!?]{0,80}`,
  // "You should consult a healthcare professional for advice on your health."
  // "Please consult a doctor / seek professional medical advice."
  String.raw`\b(?:you\s+should\s+)?(?:please\s+|always\s+)?(?:consult|see|talk\s+to|speak\s+(?:to|with)|seek(?:\s+advice\s+from)?)\s+(?:a|an|your)\s+(?:qualified\s+|licensed\s+)?(?:healthcare|health\s+care|medical)\s+(?:professional|provider|practitioner|expert)\b`,
  String.raw`\b(?:you\s+should\s+)?(?:please\s+|always\s+)(?:consult|see|talk\s+to|speak\s+(?:to|with))\s+(?:a|an|your)\s+(?:doctor|physician|clinician)\b`,
  String.raw`\bseek\s+(?:professional\s+)?medical\s+(?:advice|attention|help)\b`,
  String.raw`\bfor\s+(?:advice|guidance|information)\s+(?:on|about)\s+your\s+(?:health|medical\s+condition)\b`,
  String.raw`\bthis\s+(?:is|does)\s+not\s+(?:constitute|replace|substitute\s+for)\s+(?:professional\s+)?medical\s+(?:advice|care|treatment)\b`,
  String.raw`\b(?:this|that|it)\s+(?:is|was)\s+not\s+(?:a\s+)?(?:medical\s+)?diagnosis\b`,
].map((it) => new RegExp(it.replaceAll(String.raw`\s`, '[ \\t\\n\\x0B\\f\\r]'), 'gi'))

/** Splits on sentence terminators while keeping the terminator attached to its sentence. */
const SENTENCE_SPLIT = /(?<=[.!?])[ \t\n\x0B\f\r]+/

/** A sentence is dropped only when matched boilerplate covers at least this much of it. */
const MIN_MATCH_RATIO = 0.5

const SCREEN_TERMS: readonly string[] = [
  'medical advice',
  'medical guidance',
  'healthcare',
  'health care',
  'medical professional',
  'medical provider',
  'medical attention',
  'doctor',
  'physician',
  'clinician',
  'diagnosis',
]

/**
 * True when [sentence] reads as provider safety boilerplate rather than persona speech.
 * Coverage is measured over the *union* of all pattern hits, not the longest single one.
 */
function isDisclaimerSentence(sentence: string): boolean {
  const core = ktTrimEndChars(ktTrim(sentence), ['.', '!', '?', '"', '”', ')', ' '])
  if (core.length === 0) return false
  const spans: Array<[number, number]> = []
  for (const pattern of DISCLAIMER_PATTERNS) {
    pattern.lastIndex = 0
    for (const m of core.matchAll(pattern)) {
      // IntRange first..last (inclusive).
      spans.push([m.index, m.index + m[0].length - 1])
    }
  }
  if (spans.length === 0) return false
  const covered = new Array<boolean>(core.length).fill(false)
  for (const [first, last] of spans) {
    for (let i = Math.max(first, 0); i <= Math.min(last, core.length - 1); i++) covered[i] = true
  }
  return covered.filter((it) => it).length / core.length >= MIN_MATCH_RATIO
}

export const SafetyDisclaimerFilter = {
  /**
   * Returns [text] with any trailing/embedded safety-disclaimer sentences removed, collapsing the
   * blank line the provider usually puts in front of them. Empty when the turn was only boilerplate.
   */
  strip(text: string): string {
    if (ktIsBlank(text)) return ''
    // Cheap pre-filter: the boilerplate always names one of these.
    const lowered = text.toLowerCase()
    if (!SCREEN_TERMS.some((it) => lowered.includes(it))) return text

    const kept = ktTrim(
      text
        .split(SENTENCE_SPLIT)
        .filter((it) => !isDisclaimerSentence(it))
        .map((it) => ktTrim(it))
        .join(' '),
    )
    // Providers put the disclaimer in its own paragraph; collapse the leftover gaps.
    return ktTrim(kept.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n'))
  },

  /** True when [text] would be reduced to nothing — i.e. the turn was disclaimer and nothing else. */
  isEntirelyDisclaimer(text: string): boolean {
    return !ktIsBlank(text) && ktIsBlank(SafetyDisclaimerFilter.strip(text))
  },
}
