// Port of analysis/CorrectionPatternId.kt (group B2-srs).
//
// Stable rule identity for longitudinal tracking. Surface-string similarity remains a fallback
// for legacy data, but new corrections are grouped by the rule that must transfer to new speech.
//
// Regex notes (java.util.regex -> JS): `\s` is ASCII-only in Java, so it is spelled out as
// [ \t\n\x0B\f\r]; the other classes are ASCII ranges and mean the same in both engines.
import { ktTrim } from '@/lib/kt'
import { L1Stats } from './L1Stats'

/** `^[a-z][a-z0-9_]*(\.[a-z0-9_]+){1,3}$` used with Regex.matches (whole input). */
const SAFE_ID = /^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+){1,3}$/
const JAVA_WS_RUN = /[ \t\n\x0B\f\r]+/g
const NON_TOKEN_RUN = /[^a-z0-9']+/g
const NON_SURFACE_RUN = /[^a-z0-9_]+/g

const articles = new Set(['a', 'an', 'the'])
const prepositions = new Set([
  'in', 'on', 'at', 'to', 'of', 'for', 'with', 'from', 'by', 'about', 'since',
  'during', 'after', 'before', 'into', 'over', 'under', 'between',
])
const auxiliaries = new Set(['do', 'does', 'did', 'have', 'has', 'had'])

/** Kotlin `substringBefore(char)` (missing -> whole string). */
function substringBefore(s: string, delimiter: string): string {
  const i = s.indexOf(delimiter)
  return i === -1 ? s : s.slice(0, i)
}

/** Kotlin `MutableList.remove(element)`: removes the first occurrence only. */
function removeFirst(list: string[], element: string): void {
  const i = list.indexOf(element)
  if (i >= 0) list.splice(i, 1)
}

/** CorrectionPatternId.kt:77 tokens */
function tokens(value: string): string[] {
  return ktTrim(value.toLowerCase().replace(NON_TOKEN_RUN, ' '))
    .split(JAVA_WS_RUN)
    .filter((it) => ktTrim(it).length > 0)
}

export const CorrectionPatternId = {
  /** CorrectionPatternId.kt:17 */
  sanitize(raw: string | null | undefined, category: string): string | null {
    const value = ktTrim(raw ?? '').toLowerCase().replaceAll('-', '_').replace(JAVA_WS_RUN, '_')
    if (!SAFE_ID.test(value)) return null
    const canonical = L1Stats.normalizeCategory(category)
    if (canonical == null) return null
    return substringBefore(value, '.') === canonical ? value : null
  },

  /** CorrectionPatternId.kt:26 */
  derive(raw: string | null | undefined, category: string, original: string, corrected: string): string {
    const sanitized = CorrectionPatternId.sanitize(raw, category)
    if (sanitized != null) return sanitized
    const canonical = L1Stats.normalizeCategory(category) ?? 'other'
    const before = tokens(original)
    const after = tokens(corrected)
    const added = [...after]
    before.forEach((it) => removeFirst(added, it))
    const removed = [...before]
    after.forEach((it) => removeFirst(removed, it))

    switch (canonical) {
      case 'articles':
        if (added.some((it) => it === 'a' || it === 'an') && !removed.some((it) => articles.has(it))) {
          return 'articles.missing_indefinite'
        }
        if (added.includes('the') && !removed.some((it) => articles.has(it))) {
          return 'articles.missing_definite'
        }
        if (removed.some((it) => articles.has(it)) && !added.some((it) => articles.has(it))) {
          return 'articles.unnecessary'
        }
        return 'articles.choice'
      case 'plurals':
        if (removed.some((singular) => added.some((it) => it === `${singular}s` || it === `${singular}es`))) {
          return 'plurals.missing_plural'
        }
        return 'plurals.countability'
      case 'verb_tense':
        if (added.some((it) => auxiliaries.has(it))) return 'verb_tense.missing_auxiliary'
        return 'verb_tense.tense_aspect'
      case 'prepositions': {
        const replacement = added.find((it) => prepositions.has(it)) ?? null
        const removedPrep = removed.find((it) => prepositions.has(it)) ?? null
        if (replacement != null && removedPrep != null) {
          return `prepositions.${removedPrep}_to_${replacement}`
        }
        return 'prepositions.selection'
      }
      case 'word_order':
        return 'word_order.question_or_clause'
      case 'word_choice':
        return 'word_choice.collocation'
      case 'konglish':
        return 'konglish.contextual_lexeme'
      case 'register':
        return 'register.pragmatic_softening'
      default: {
        const joined = after.slice(0, 4).join('_').replace(NON_SURFACE_RUN, '')
        const surface = ktTrim(joined).length === 0 ? 'unclassified' : joined
        return `other.surface_${surface}`
      }
    }
  },
}
