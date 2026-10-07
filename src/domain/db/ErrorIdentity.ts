// Port of db/ErrorIdentity.kt — SRS fuzzy identity of an error item.
import type { ErrorItemEntity } from './Entities'
import { ktTrim } from '@/lib/kt'

// java.util.regex without UNICODE_CHARACTER_CLASS: \w = [a-zA-Z0-9_], \s = [ \t\n\x0B\f\r].
// JS \w is the same ASCII class; JS \s is wider (NBSP, U+2028, ...), so it is spelled out.
const ZERO_WIDTH_RE = /[\uFEFF\u200B]/g
const APOSTROPHE_RE = /['\u2019]/g
const NON_WORD_RE = /[^\w \t\n\x0B\f\r]/g
const WHITESPACE_RE = /[ \t\n\x0B\f\r]+/

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0.0
  const smaller = a.size <= b.size ? a : b
  const larger = a.size <= b.size ? b : a
  let intersection = 0
  for (const item of smaller) if (larger.has(item)) intersection++
  const union = a.size + b.size - intersection
  return intersection / union
}

function lcsLength(a: string, b: string): number {
  const m = a.length
  const n = b.length
  const dp = new Int32Array(n + 1)
  for (let i = 1; i <= m; i++) {
    let prev = 0
    for (let j = 1; j <= n; j++) {
      const temp = dp[j]
      if (a.charCodeAt(i - 1) === b.charCodeAt(j - 1)) dp[j] = prev + 1
      else dp[j] = Math.max(dp[j], dp[j - 1])
      prev = temp
    }
  }
  return dp[n]
}

/** ErrorIdentity.kt:61 similarityOfNormalized */
function similarityOfNormalized(na: string, nb: string): number {
  if (na.length === 0 || nb.length === 0) return 0.0
  if (na === nb) return 1.0
  const jac = jaccard(new Set(na.split(' ')), new Set(nb.split(' ')))
  const lcs = lcsLength(na, nb)
  const seq = (2.0 * lcs) / (na.length + nb.length)
  return Math.max(jac, seq)
}

const MATCH_THRESHOLD = 0.82

export const ErrorIdentity = {
  MATCH_THRESHOLD,

  /** ErrorIdentity.kt:16 */
  normalize(s: string | null | undefined): string {
    if (s == null) return ''
    const stripped = s.replace(ZERO_WIDTH_RE, '').replace(APOSTROPHE_RE, '')
    // lowercase(Locale.US) == Locale.ROOT lowercasing for everything but Turkic dotted I rules.
    const clean = stripped.toLowerCase().replace(NON_WORD_RE, ' ')
    return clean.split(WHITESPACE_RE).filter((it) => it.length > 0).join(' ')
  },

  /** ErrorIdentity.kt:54 */
  similarity(a: string, b: string): number {
    return similarityOfNormalized(ErrorIdentity.normalize(a), ErrorIdentity.normalize(b))
  },

  /** ErrorIdentity.kt:70 */
  bestMatch(
    corrected: string,
    original: string,
    category: string,
    candidates: readonly Pick<ErrorItemEntity, 'key' | 'category' | 'original' | 'corrected' | 'patternId'>[],
    threshold: number = MATCH_THRESHOLD,
    patternId = '',
  ): string | null {
    const cat = ktTrim(category).toLowerCase()
    const stablePattern = ktTrim(patternId).toLowerCase()
    if (stablePattern.length > 0) {
      const hit = candidates.find((it) => ktTrim(it.patternId).toLowerCase() === stablePattern)
      if (hit) return hit.key
    }
    const normalizedCorrected = ErrorIdentity.normalize(corrected)
    const normalizedOriginal = ErrorIdentity.normalize(original)
    let bestKey: string | null = null
    let bestScore = 0.0
    for (const c of candidates) {
      const cCat = ktTrim(c.category).toLowerCase()
      const categoriesComparable = cat.length > 0 && cCat.length > 0
      // Different educational rules must never collapse merely because their short corrected
      // strings happen to be identical.
      if (categoriesComparable && cat !== cCat) continue

      const scoreCorrected = similarityOfNormalized(normalizedCorrected, ErrorIdentity.normalize(c.corrected))
      const scoreOriginal = similarityOfNormalized(normalizedOriginal, ErrorIdentity.normalize(c.original))
      let score = Math.max(scoreCorrected, scoreOriginal)
      if (categoriesComparable) score += 0.05

      if (score > bestScore) {
        bestScore = score
        bestKey = c.key
      }
    }
    return bestScore >= threshold ? bestKey : null
  },
}
