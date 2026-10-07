// Port of analysis/Intelligibility.kt — transcript-only communication-clarity heuristics.
// This does not inspect audio or pronunciation.
//
// Regex notes (java.util.regex, JDK 19+): `\b` and `\w` are ASCII-word based, as in JS without
// the `u` flag; IGNORE_CASE is ASCII-only in Java and JS `i` never folds non-ASCII onto the ASCII
// letters these patterns contain, so the patterns carry over verbatim.
import { ktTrim } from '@/lib/kt'
import { type AnyMap, ktToStringOrNull, mapGet } from './SessionMapper'
import { javaMathRound } from './FluencyMetrics'

const ci = (p: string): RegExp => new RegExp(p, 'gi')

const SIGNPOST_PATTERNS = [
  '\\bfirst\\b', '\\bsecond\\b', '\\bnext\\b', '\\bto summarize\\b',
  '\\bin summary\\b', '\\blet me summarize\\b', '\\bwhat I heard\\b',
  '\\bdoes that make sense\\b', '\\bthe plan is\\b',
].map(ci)

const REPAIR_PATTERNS = [
  '\\bcould you repeat\\b', '\\bcan you repeat\\b', '\\bcould you say that again\\b',
  '\\blet me rephrase\\b', '\\bin other words\\b', '\\bto be clear\\b',
  '\\bjust to confirm\\b', '\\bif I understand correctly\\b',
].map(ci)

const CHECK_UNDERSTANDING_PATTERNS = [
  '\\bdoes that make sense\\b', '\\bwhat questions do you have\\b',
  '\\bcould you tell me in your own words\\b', '\\bcan you explain back\\b',
  '\\bjust to check your understanding\\b',
].map(ci)

const HIGH_RISK_JARGON = new Set([
  'syncope', 'myocardial', 'infarction', 'dyspnea', 'oedema', 'edema',
  'hypertension', 'hypotension', 'tachycardia', 'bradycardia', 'biopsy',
  'prognosis', 'benign', 'malignant', 'contraindication', 'comorbidity',
  'exacerbation', 'analgesic', 'antipyretic', 'anticoagulant', 'diuretic',
])

const WORD_REGEX = /\b[\w'-]+\b/g

function userTurns(transcript: readonly AnyMap[]): string[] {
  return transcript.filter((it) => mapGet(it, 'role') === 'user')
    .map((it) => { const t = ktToStringOrNull(mapGet(it, 'text')); return t == null ? '' : ktTrim(t) })
    .filter((it) => it.length > 0)
}

function countPatterns(text: string, patterns: readonly RegExp[]): number {
  return patterns.reduce((sum, re) => sum + [...text.matchAll(re)].length, 0)
}

function wordCount(text: string): number {
  return [...text.matchAll(WORD_REGEX)].length
}

/** Kotlin `String.compareTo` natural order (UTF-16 units). */
const byUtf16 = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

export const Intelligibility = {
  /** Intelligibility.kt:50 computeIntelligibilityMetrics */
  computeIntelligibilityMetrics(transcript: readonly AnyMap[], mode: string | null = null): Map<string, unknown> {
    const turns = userTurns(transcript)
    if (turns.length === 0) return new Map()

    const combined = turns.join(' ')
    const words = [...combined.toLowerCase().matchAll(WORD_REGEX)].map((m) => m[0])
    const wc = words.length
    if (wc === 0) return new Map()

    const turnLengths = turns.map(wordCount)
    const longTurns = turnLengths.filter((it) => it > 45).length
    const veryShortTurns = turnLengths.filter((it) => it <= 3).length

    const signposts = countPatterns(combined, SIGNPOST_PATTERNS)
    const repairs = countPatterns(combined, REPAIR_PATTERNS)
    const checks = countPatterns(combined, CHECK_UNDERSTANDING_PATTERNS)

    const jargonHits = words.filter((it) => HIGH_RISK_JARGON.has(it))
    const jargonDensity = javaMathRound((jargonHits.length / wc) * 1000) / 10.0

    const normalizedMode = mode?.toLowerCase() ?? ''
    const everyday = ['survival', 'everyday', 'lounge'].includes(normalizedMode)
    const explicitlyClinical = ['clinical', 'encounter', 'exam', 'interview', 'teachback'].includes(normalizedMode)
    const clinical = explicitlyClinical || (!everyday && mode == null && jargonHits.length > 0)

    let score = 8.0
    if (longTurns > 0) score -= Math.min(2.0, longTurns * 0.6)
    if (clinical && veryShortTurns >= Math.max(2, Math.trunc(turns.length / 3))) score -= 0.8
    if (clinical && jargonDensity > 4.0) score -= 1.2
    else if (clinical && jargonDensity > 2.0) score -= 0.6
    if (clinical && signposts === 0 && wc >= 80) score -= 0.8
    if (clinical && checks === 0 && wc >= 80) score -= 0.5

    if (repairs > 0) score += Math.min(0.7, repairs * 0.2)
    if (signposts >= 2) score += 0.4

    score = javaMathRound(Math.max(0.0, Math.min(10.0, score)) * 10) / 10.0

    const grade = score >= 8.0 ? 'Strong communication structure'
      : score >= 6.5 ? 'Generally clear structure'
        : 'Clarity support needed'

    const coaching: string[] = []
    if (longTurns > 0) coaching.push('Break long turns into shorter chunks with one idea per sentence.')
    if (clinical && jargonDensity > 2.0) coaching.push('Translate jargon into patient-friendly words before continuing.')
    if (clinical && signposts === 0 && wc >= 80) coaching.push("Use signposts such as 'first', 'next', and 'to summarize'.")
    if (clinical && checks === 0 && wc >= 80) coaching.push('Check understanding after explanations instead of assuming clarity.')
    if (repairs === 0) coaching.push("Use repair phrases when speech is fast or unclear: 'Could you repeat that?'")

    if (coaching.length === 0) {
      coaching.push(!clinical
        ? 'Keep this pattern: fitting response length, clear wording, and natural clarification.'
        : 'Keep this pattern: clear chunks, useful signposting, and safe clarification.')
    }

    const uniqueJargon = [...new Set(jargonHits)].sort(byUtf16).slice(0, 8)

    return new Map<string, unknown>([
      ['score', score],
      ['grade', grade],
      ['word_count', wc],
      ['avg_words_per_turn', javaMathRound((turnLengths.reduce((a, b) => a + b, 0) / turnLengths.length) * 10) / 10.0],
      ['long_turn_count', longTurns],
      ['signpost_count', signposts],
      ['repair_phrase_count', repairs],
      ['check_understanding_count', checks],
      ['jargon_density', jargonDensity],
      ['jargon_examples', uniqueJargon],
      ['coaching', coaching.slice(0, 4)],
      ['principle', 'Transcript-only estimate of wording and structure; pronunciation and acoustic intelligibility are not measured here.'],
    ])
  },
}
