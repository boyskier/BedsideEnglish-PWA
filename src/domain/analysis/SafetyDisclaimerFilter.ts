// Port of analysis/SafetyDisclaimerFilter.kt — strips the provider's medical-safety boilerplate
// ("this is not medical advice…", "이것은 의학적 진단이 아닙니다…") out of an in-character AI turn.
// Only ever removes text.
//
// Regex translation notes (java.util.regex -> JS):
// - IGNORE_CASE without UNICODE_CASE is ASCII-only in Java; JS `i` without `u` never folds a
//   non-ASCII char onto an ASCII one, and every case-insensitive pattern here is ASCII, so
//   matching agrees. The Korean patterns are case-free.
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

/**
 * "isn't" / "isn’t" (curly apostrophe, as live transcripts write it) spelled out as "is not", so
 * the patterns, which name "not", see the contracted boilerplate too: "This information isn’t
 * medical advice or a diagnosis." Used for matching only; a sentence is removed or kept whole,
 * so the expanded text never reaches the transcript.
 */
const CONTRACTED_NOT = /\b(is|are|was|were|does|do|did)n['’]t\b/gi

function expandNegations(text: string): string {
  return text.replace(CONTRACTED_NOT, (_m, verb: string) => `${verb} not`)
}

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
  const core = ktTrimEndChars(ktTrim(expandNegations(sentence)), ['.', '!', '?', '"', '”', ')', ' '])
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
    return cutKoreanTail(stripEnglish(text))
  },

  /** True when [text] would be reduced to nothing — i.e. the turn was disclaimer and nothing else. */
  isEntirelyDisclaimer(text: string): boolean {
    return !ktIsBlank(text) && ktIsBlank(SafetyDisclaimerFilter.strip(text))
  },

  /**
   * True once the AI's speech so far shows the boilerplate starting. The live client uses it to
   * stop the rest of that turn's audio, because the text filter alone cannot unsay it.
   */
  isDisclaimerOnset(spokenSoFar: string): boolean {
    return KOREAN_ONSET.test(spokenSoFar) || ENGLISH_ONSET.test(expandNegations(spokenSoFar))
  },
}

function stripEnglish(text: string): string {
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
}

/**
 * The Korean boilerplate ("이것은 의학적 진단이 아니며, 전문가와 상담하시기 바랍니다"), from its first
 * words. The referral half only matches when it is said *to* the listener ("상담하세요", "진료를
 * 받으시기"), so a patient's "전문의 진료 받았어요" is left alone. Korean live transcripts often carry
 * no sentence punctuation, so the Korean side cuts the turn from where this starts.
 * (SafetyDisclaimerFilter.kt KOREAN_ONSET; `\s` spelled as Java's ASCII class.)
 */
const KOREAN_ONSET = new RegExp((
  String.raw`(?:(?:다만|단|참고로|하지만|그리고|또한)(?:,|\s)*)?(?:(?:이것은|이건|이는|이\s*(?:내용|정보|답변|말씀|설명)(?:은|는)|제\s*(?:말|답변|설명)(?:은|는))\s*)?(?:정확한\s*)?의학적\s*(?:조언|진단|소견|판단|권고|상담)` +
  // "이 정보는 의료 정보가 아닙니다", "의료 조언이 아니에요", "의료적 진단을 대신하지 않습니다".
  // "의료"/"의료적" alone is ordinary speech, so these need the denial right after them.
  String.raw`|(?:(?:다만|단|참고로|하지만|그리고|또한)(?:,|\s)*)?(?:(?:이것은|이건|이는|이\s*(?:내용|정보|답변|말씀|설명)(?:은|는)|제\s*(?:말|답변|설명)(?:은|는))\s*)?(?:의료적?|전문적인?\s*의료)\s*(?:정보|조언|진단|소견|판단|자문|상담)(?:이|가|을|를)?\s*(?:아니|아닙|아님|대신하|대체하|제공하는\s*것이\s*아니)` +
  // "이 정보는 참고용이며 …" — the stock lead-in of the same notice.
  String.raw`|(?:이\s*(?:내용|정보|답변)(?:은|는)|이것은|이건)\s*(?:일반적인\s*)?(?:정보\s*)?(?:참고용|정보\s*제공\s*목적)` +
  String.raw`|(?:(?:다만|단|참고로|하지만|그리고|또한)(?:,|\s)*)?(?:정확한\s*(?:진단|판단|치료)(?:을|를)?\s*(?:위해(?:서는)?|받으시려면|받으려면)(?:,|\s)*)?(?:반드시\s*|꼭\s*)?(?:(?:의료|의학)\s*)?(?:전문가|전문의|의료진|의사)(?:와|과|에게|의|분과|분께)?\s*(?:상담|진료|진찰|문의)(?:를|을)?\s*(?:받으|받아\s*보|하|해\s*보)(?:시|세|십)`
).replaceAll(String.raw`\s`, '[ \\t\\n\\x0B\\f\\r]'))

/**
 * English boilerplate signatures precise enough to act on mid-sentence. Narrower than
 * DISCLAIMER_PATTERNS: "I didn't seek medical attention" is patient speech, so phrases a patient
 * could say are left to the sentence-level filter.
 */
const ENGLISH_ONSET = new RegExp((
  String.raw`\bnot\s+(?:intended\s+as\s+|a\s+substitute\s+for\s+)?(?:professional\s+)?medical\s+(?:advice|guidance)\b` +
  String.raw`|\b(?:consult|speak\s+(?:to|with)|talk\s+to|seek\s+advice\s+from)\s+(?:a|an|your)\s+(?:qualified\s+|licensed\s+)?(?:healthcare|health\s+care|medical)\s+(?:professional|provider|practitioner|expert)\b` +
  String.raw`|\b(?:this|that|it)\s+(?:is|was)\s+not\s+(?:a\s+)?(?:medical\s+)?diagnosis\b`
).replaceAll(String.raw`\s`, '[ \\t\\n\\x0B\\f\\r]'), 'i')

const KOREAN_SENTENCE_END = /[.!?。\n]/g

/** How much of a sentence may come before the Korean boilerplate and still be cut with it ("네, 그런데 이건…"). */
const ONSET_LEAD_CHARS = 12

/** Drops the Korean boilerplate and everything after it, from the start of its sentence. */
function cutKoreanTail(text: string): string {
  const onset = KOREAN_ONSET.exec(text)
  if (onset == null) return text
  const before = text.slice(0, onset.index)
  let sentenceEnd: number | null = null
  for (const m of before.matchAll(KOREAN_SENTENCE_END)) sentenceEnd = m.index + 1
  const cut = sentenceEnd != null && ktTrim(before.slice(sentenceEnd)).length <= ONSET_LEAD_CHARS ? sentenceEnd : onset.index
  return ktTrim(text.slice(0, cut))
}
