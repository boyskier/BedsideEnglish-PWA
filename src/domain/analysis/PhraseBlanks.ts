// Port of analysis/PhraseBlanks.kt — cloze blanks (`___` runs) in the shared phrase content.
// A blank is a slot the learner fills with their own words, so it must never reach TTS verbatim
// and never reach the intelligibility comparator as an expected word.
//
// Regexes go through JRegex (java.util.regex semantics): Java `\s` is ASCII-only, so a
// non-breaking space inside a segment survives the whitespace collapse (golden
// segments_nbsp_inside_segment_survives), while Kotlin `trim()` still strips it at the ends.
import { JRegex } from '@/domain/analysis/JRegex'
import { isLetterOrDigit, ktIsBlank, ktTrim } from '@/lib/kt'

/** Two or more underscores. A single `_` inside a word (`_note`) is not a learner slot. */
const BLANK_RUN = new JRegex('_{2,}')

/** Punctuation left dangling once the blank in front of it is gone (", a", "-year-old", "."). */
const ORPHANED_PUNCTUATION = new JRegex('^[\\s,.;:!?/\\\\-]+')

const WHITESPACE = new JRegex('\\s+')

/** Kotlin `CharSequence.any(Char::isLetterOrDigit)` — per UTF-16 unit, like Java's char overload. */
function anyLetterOrDigit(s: string): boolean {
  for (let i = 0; i < s.length; i++) if (isLetterOrDigit(s[i])) return true
  return false
}

export const PhraseBlanks = {
  /** Silence spoken in place of a blank, long enough to read as "your turn" without dead air. */
  BLANK_PAUSE_MS: 550,

  hasBlank(text: string): boolean {
    return BLANK_RUN.containsMatchIn(text)
  },

  /**
   * The speakable pieces of [text], in order, with blanks (and the punctuation they stranded)
   * removed. A phrase with no blank yields the single trimmed phrase.
   */
  segments(text: string): string[] {
    if (ktIsBlank(text)) return []
    if (!PhraseBlanks.hasBlank(text)) return [ktTrim(text)]
    return BLANK_RUN.split(text)
      // Only a part that *follows* a blank can start with punctuation the blank owned.
      .map((part, index) => (index === 0 ? part : ORPHANED_PUNCTUATION.replace(part, ' ')))
      .map((it) => ktTrim(WHITESPACE.replace(it, ' ')))
      .filter((part) => anyLetterOrDigit(part))
  },

  /** One-utterance fallback for a speech engine that cannot insert a pause. */
  speechText(text: string): string {
    return PhraseBlanks.segments(text).join(', ')
  },

  /** The fixed frame to grade against — the words the learner is actually expected to produce. */
  comparisonTarget(text: string): string {
    return PhraseBlanks.segments(text).join(' ')
  },

  /** [text] with each blank spelled out for an LLM prompt. */
  describedForPrompt(text: string): string {
    // Kotlin Regex.replace(String) treats `$`/`\` in the replacement specially; this literal has neither.
    return BLANK_RUN.replace(text, "[the learner's own words]")
  },
}
