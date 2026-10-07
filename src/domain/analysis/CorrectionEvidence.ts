// Port of analysis/CorrectionEvidence.kt (group B2-srs).
//
// Deterministic evidence gate between generative feedback and the learner's persistent profile.
//
// Regex notes (java.util.regex -> JS): Java `\s` is ASCII-only, so it is spelled out as
// [ \t\n\x0B\f\r]; `[^a-z0-9']+` is an ASCII class with the same meaning in both engines (a
// supplementary character is one code point in Java and two units in JS, but both units fall in
// the negated class, so the run is replaced by the same single space).
import { ktTrim } from '@/lib/kt'
import { L1Stats } from './L1Stats'

const NON_EVIDENCE_RUN = /[^a-z0-9']+/g
const JAVA_WS_RUN = /[ \t\n\x0B\f\r]+/g
const JAVA_WS_OR_HYPHEN_RUN = /[ \t\n\x0B\f\r-]+/g

const textCategories = new Set([
  'articles', 'plurals', 'verb_tense', 'prepositions', 'word_order',
  'word_choice', 'konglish', 'register', 'other',
])

const learnerRoles = new Set(['doctor', 'user', 'learner'])

/** Kotlin `List<String> == List<String>`. */
function listEquals(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/** CorrectionEvidence.kt:58 — single-row Levenshtein distance over tokens. */
function tokenEditDistance(a: readonly string[], b: readonly string[]): number {
  const previous: number[] = Array.from({ length: b.length + 1 }, (_, it) => it)
  for (let i = 0; i < a.length; i++) {
    let diagonal = previous[0]
    previous[0] = i + 1
    for (let j = 0; j < b.length; j++) {
      const above = previous[j + 1]
      previous[j + 1] = Math.min(previous[j + 1] + 1, previous[j] + 1, diagonal + (a[i] === b[j] ? 0 : 1))
      diagonal = above
    }
  }
  return previous[b.length]
}

export const CorrectionEvidence = {
  MIN_TEXT_CONFIDENCE: 0.70,

  /** CorrectionEvidence.kt:14 */
  normalizeForEvidence(value: string): string {
    return ktTrim(value.toLowerCase().replace(NON_EVIDENCE_RUN, ' ')).replace(JAVA_WS_RUN, ' ')
  },

  /** CorrectionEvidence.kt:20 */
  isLearnerRole(role: string): boolean {
    return learnerRoles.has(ktTrim(role).toLowerCase())
  },

  /** CorrectionEvidence.kt:23 */
  sanitizeTextCategory(raw: string | null | undefined): string | null {
    const rawKey = raw == null ? '' : ktTrim(raw).toLowerCase().replace(JAVA_WS_OR_HYPHEN_RUN, '_')
    if (rawKey.startsWith('pronunciation')) return null
    let aliased: string
    switch (rawKey) {
      case 'article': aliased = 'articles'; break
      case 'plural': aliased = 'plurals'; break
      case 'verbtense':
      case 'tense': aliased = 'verb_tense'; break
      case 'preposition': aliased = 'prepositions'; break
      case 'wordorder': aliased = 'word_order'; break
      case 'wordchoice':
      case 'vocabulary': aliased = 'word_choice'; break
      default: aliased = rawKey
    }
    const normalized = L1Stats.normalizeCategory(aliased)
    if (normalized == null) return null
    return textCategories.has(normalized) ? normalized : null
  },

  /** CorrectionEvidence.kt:41 */
  sanitizeFeedbackType(raw: string | null | undefined): string {
    return raw != null && ktTrim(raw).toLowerCase() === 'style' ? 'style' : 'error'
  },

  /**
   * CorrectionEvidence.kt:48 — GEC feedback must teach one reusable edit. Broad rewrites are
   * useful style coaching but are not reliable evidence of one learner error.
   */
  isAtomicMinimalEdit(original: string, corrected: string): boolean {
    const before = CorrectionEvidence.normalizeForEvidence(original).split(' ').filter((it) => ktTrim(it).length > 0)
    const after = CorrectionEvidence.normalizeForEvidence(corrected).split(' ').filter((it) => ktTrim(it).length > 0)
    if (before.length === 0 || after.length === 0 || listEquals(before, after)) return false
    if (Math.abs(before.length - after.length) > 5) return false
    const edits = tokenEditDistance(before, after)
    const allowed = Math.max(4, Math.ceil(Math.max(before.length, after.length) * 0.5))
    return edits <= allowed
  },

  /**
   * CorrectionEvidence.kt:81 — the learner turn that contains [original] verbatim after
   * punctuation/whitespace normalization. A supplied turn index is authoritative; a missing index
   * is recovered only when exactly one learner turn contains the text.
   */
  groundedTurnIndex(
    requestedTurnIndex: number | null | undefined,
    original: string,
    transcript: readonly (readonly [string, string])[],
  ): number | null {
    const needle = CorrectionEvidence.normalizeForEvidence(original)
    if (ktTrim(needle).length === 0) return null

    const containsAt = (index: number): boolean => {
      // Kotlin getOrNull: out-of-range (including negative) -> null.
      const turn = index >= 0 && index < transcript.length ? transcript[index] : null
      if (turn == null) return false
      if (!CorrectionEvidence.isLearnerRole(turn[0])) return false
      const haystack = CorrectionEvidence.normalizeForEvidence(turn[1])
      return ` ${haystack} `.includes(` ${needle} `)
    }

    if (requestedTurnIndex != null) {
      return containsAt(requestedTurnIndex) ? requestedTurnIndex : null
    }
    const matches: number[] = []
    for (let i = 0; i < transcript.length; i++) if (containsAt(i)) matches.push(i)
    return matches.length === 1 ? matches[0] : null
  },
}
