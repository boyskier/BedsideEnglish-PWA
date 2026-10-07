// Port of analysis/MistakeGenome.kt — MistakeGenomeEngine (snapshot + recurrence trend).
import type { ErrorItemEntity } from '@/domain/db/Entities'
import { ktTrim } from '@/lib/kt'
import { L1Stats } from './L1Stats'
import { PronunciationEvidencePolicy } from './PronunciationEvidencePolicy'
import { javaDoubleCompare, javaMathRound, ktStartsWithIgnoreCase, requireNonNegative } from './KtStringCompat'

export interface CategoryPattern {
  category: string
  label: string
  weight: number
  percentage: number
  count: number
}

export interface MistakeGenome {
  totalItems: number
  activeItems: number
  masteredItems: number
  topCategories: CategoryPattern[]
  stubbornItems: ErrorItemEntity[]
  headline: string
  advice: string
}

/** One category's recurrence in the recent window versus the one before it. */
export interface CategoryRecurrence {
  category: string
  label: string
  recentCount: number
  priorCount: number
  recentSharePercent: number
  priorSharePercent: number
  /** recent share minus prior share, in percentage *points*. Negative = shrinking share. */
  shareDeltaPoints: number
  countDelta: number
  readonly improved: boolean
}

export function categoryRecurrence(init: Omit<CategoryRecurrence, 'improved'>): CategoryRecurrence {
  return { ...init, get improved() { return this.shareDeltaPoints < 0.0 } }
}

export interface MistakeGenomeTrend {
  windowDays: number
  recentTotal: number
  priorTotal: number
  totalDelta: number
  hasPriorWindow: boolean
  categories: CategoryRecurrence[]
  readonly hasData: boolean
}

export function mistakeGenomeTrend(init: Omit<MistakeGenomeTrend, 'hasData'>): MistakeGenomeTrend {
  return { ...init, get hasData() { return this.recentTotal > 0 || this.priorTotal > 0 } }
}

// Faithful port: the genome uses the *same* label map as the L1 chart.
const CATEGORY_LABELS = L1Stats.CATEGORY_LABELS

function buildMistakeGenome(errorItems: readonly ErrorItemEntity[], maxCategories = 5): MistakeGenome {
  const confirmedItems = errorItems.filter((it) => it.state !== PronunciationEvidencePolicy.OBSERVED_STATE)
  const active = confirmedItems.filter((it) => it.state !== 'mastered')
  const mastered = confirmedItems.filter((it) => it.state === 'mastered')

  const counts = new Map<string, number>()
  const weighted = new Map<string, number>()
  const stubborn: ErrorItemEntity[] = []

  for (const item of confirmedItems) {
    const key = normalizeCategory(item.category)
    const seen = item.seenCount
    const lapses = item.lapses

    counts.set(key, (counts.get(key) ?? 0) + 1)
    weighted.set(key, (weighted.get(key) ?? 0) + Math.max(1, seen) + lapses * 2)

    if (item.state !== 'mastered' && (lapses >= 2 || seen >= 3)) {
      stubborn.push(item)
    }
  }

  let totalWeight = 0
  for (const v of weighted.values()) totalWeight += v
  const sortedWeighted = [...weighted.entries()].sort((a, b) => b[1] - a[1]).slice(0, requireNonNegative(maxCategories))

  const top: CategoryPattern[] = sortedWeighted.map(([key, value]) => {
    const pct = totalWeight > 0 ? javaMathRound((value / totalWeight) * 1000) / 10.0 : 0.0
    return {
      category: key,
      label: CATEGORY_LABELS.get(key) ?? key,
      weight: value,
      percentage: pct,
      count: counts.get(key) ?? 0,
    }
  })

  let headline: string
  let advice: string
  if (confirmedItems.length === 0) {
    headline = 'No mistake pattern yet'
    advice = 'Complete two or three sessions so the app can detect recurring patterns.'
  } else if (top.length > 0) {
    headline = `Dominant pattern: ${top[0].label}`
    advice = adviceFor(top[0].category)
  } else {
    headline = 'Mistakes are mostly under control'
    advice = 'Keep rotating short speaking missions so mastered errors stay automatic.'
  }

  const sortedStubborn = [...stubborn]
    .sort((a, b) => (b.lapses - a.lapses) || (b.seenCount - a.seenCount))
    .slice(0, 5)

  return {
    totalItems: confirmedItems.length,
    activeItems: active.length,
    masteredItems: mastered.length,
    topCategories: top,
    stubbornItems: sortedStubborn,
    headline,
    advice,
  }
}

/** The genome's category bucketing, shared by the snapshot and the trend. */
function normalizeCategory(rawCategory: string): string {
  const trimmed = ktTrim(rawCategory)
  let key = trimmed.length === 0 ? 'other' : trimmed
  if (ktStartsWithIgnoreCase(key, 'pronunciation')) {
    key = 'pronunciation'
  }
  if (!CATEGORY_LABELS.has(key)) {
    key = 'other'
  }
  return key
}

// ---- java.text.SimpleDateFormat(pattern, Locale.US) with isLenient = false ----------------------

type SdfToken = { field: 'y' | 'M' | 'd' | 'H' | 'm' | 's' } | { literal: string }

// `lastSeen` is written in two shapes (bare local "yyyy-MM-dd'T'HH:mm:ss" and UTC with a trailing
// Z). The Z pattern must be tried first: SimpleDateFormat.parse matches a prefix and ignores the rest.
const TIMESTAMP_PATTERNS: readonly (readonly [SdfToken[], boolean])[] = [
  [sdf('yyyy-MM-dd\'T\'HH:mm:ss\'Z\''), true],
  [sdf('yyyy-MM-dd\'T\'HH:mm:ss'), false],
  [sdf('yyyy-MM-dd HH:mm:ss'), false],
  [sdf('yyyy-MM-dd'), false],
]

/** Compiles the four fixed patterns above (letters y M d H m s, quoted and plain literals). */
function sdf(pattern: string): SdfToken[] {
  const out: SdfToken[] = []
  let i = 0
  while (i < pattern.length) {
    const c = pattern[i]
    if (c === '\'') {
      const end = pattern.indexOf('\'', i + 1)
      out.push({ literal: pattern.slice(i + 1, end) })
      i = end + 1
    } else if ('yMdHms'.includes(c)) {
      let j = i
      while (j < pattern.length && pattern[j] === c) j++
      out.push({ field: c as 'y' | 'M' | 'd' | 'H' | 'm' | 's' })
      i = j
    } else {
      out.push({ literal: c })
      i++
    }
  }
  return out
}

/**
 * SimpleDateFormat.parse(String): each numeric field skips leading spaces/tabs, then reads an
 * optionally '-'-signed run of decimal digits (DecimalFormat, integer only, no grouping); literals
 * must match exactly; trailing text is ignored. Non-lenient Calendar validation then rejects
 * out-of-range fields (month 1-12, day within the month, hour 0-23, minute/second 0-59, year >= 1).
 */
function sdfParse(text: string, tokens: readonly SdfToken[], utc: boolean): number | null {
  let pos = 0
  const v: Record<string, number> = { y: 1970, M: 1, d: 1, H: 0, m: 0, s: 0 }
  for (const t of tokens) {
    if ('literal' in t) {
      if (!text.startsWith(t.literal, pos)) return null
      pos += t.literal.length
      continue
    }
    while (pos < text.length && (text[pos] === ' ' || text[pos] === '\t')) pos++
    const m = /^-?[0-9]+/.exec(text.slice(pos))
    if (!m) return null
    v[t.field] = Number(m[0])
    pos += m[0].length
  }
  const { y, M, d, H, m: mi, s } = v
  if (y < 1 || M < 1 || M > 12 || H > 23 || H < 0 || mi < 0 || mi > 59 || s < 0 || s > 59 || d < 1) return null
  const dim = new Date(Date.UTC(2000, M, 0)).getUTCDate() // days in month M of a leap year
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
  if (d > (M === 2 && !leap ? 28 : dim)) return null
  if (utc) {
    const dt = new Date(0)
    dt.setUTCFullYear(y, M - 1, d)
    dt.setUTCHours(H, mi, s, 0)
    return dt.getTime()
  }
  const dt = new Date(0)
  dt.setFullYear(y, M - 1, d)
  dt.setHours(H, mi, s, 0)
  return dt.getTime()
}

/** Epoch millis for a stored SRS timestamp, or null when it is blank or unparseable. */
function parseTimestampMillis(raw: string): number | null {
  const text = ktTrim(raw)
  if (text.length === 0) return null
  for (const [pattern, isUtc] of TIMESTAMP_PATTERNS) {
    const parsed = sdfParse(text, pattern, isUtc)
    if (parsed !== null) return parsed
  }
  return null
}

/**
 * Recurrence of each mistake category over the last [windowDays] days versus the [windowDays]
 * before that, ordered by recent volume then by how much the share grew.
 */
function buildRecurrenceTrend(
  errorItems: readonly ErrorItemEntity[],
  nowMillis: number = Date.now(),
  windowDays = 7,
  maxCategories = 5,
): MistakeGenomeTrend {
  const safeWindowDays = Math.max(windowDays, 1)
  const windowMillis = safeWindowDays * 24 * 60 * 60 * 1000
  const recentStart = nowMillis - windowMillis
  const priorStart = recentStart - windowMillis

  const recentCounts = new Map<string, number>()
  const priorCounts = new Map<string, number>()

  for (const item of errorItems.filter((it) => it.state !== PronunciationEvidencePolicy.OBSERVED_STATE)) {
    const seenAt = parseTimestampMillis(item.lastSeen)
    if (seenAt === null) continue
    const key = normalizeCategory(item.category)
    if (seenAt >= recentStart) recentCounts.set(key, (recentCounts.get(key) ?? 0) + 1)
    else if (seenAt >= priorStart) priorCounts.set(key, (priorCounts.get(key) ?? 0) + 1)
  }

  let recentTotal = 0
  for (const v of recentCounts.values()) recentTotal += v
  let priorTotal = 0
  for (const v of priorCounts.values()) priorTotal += v

  // (recentCounts.keys + priorCounts.keys): a LinkedHashSet union in first-seen order.
  const keys = new Set<string>([...recentCounts.keys(), ...priorCounts.keys()])
  const categories = [...keys].map((key) => {
    const recent = recentCounts.get(key) ?? 0
    const prior = priorCounts.get(key) ?? 0
    const recentShare = sharePercent(recent, recentTotal)
    const priorShare = sharePercent(prior, priorTotal)
    return categoryRecurrence({
      category: key,
      label: CATEGORY_LABELS.get(key) ?? key,
      recentCount: recent,
      priorCount: prior,
      recentSharePercent: recentShare,
      priorSharePercent: priorShare,
      // Rounded shares are subtracted (rather than subtracting then rounding) so the
      // delta always reconciles with the two percentages shown beside it.
      shareDeltaPoints: javaMathRound((recentShare - priorShare) * 10.0) / 10.0,
      countDelta: recent - prior,
    })
  })
    .sort((a, b) =>
      (b.recentCount - a.recentCount) ||
      compareDoubleDesc(a.shareDeltaPoints, b.shareDeltaPoints) ||
      (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))
    .slice(0, requireNonNegative(maxCategories))

  return mistakeGenomeTrend({
    windowDays: safeWindowDays,
    recentTotal,
    priorTotal,
    totalDelta: recentTotal - priorTotal,
    hasPriorWindow: priorTotal > 0,
    categories,
  })
}

/** thenByDescending on a Double: java.lang.Double.compare order, reversed. */
function compareDoubleDesc(a: number, b: number): number {
  return javaDoubleCompare(b, a)
}

/** Genome-style one-decimal percentage, matching buildMistakeGenome's rounding. */
function sharePercent(part: number, total: number): number {
  return total > 0 ? javaMathRound((part / total) * 1000) / 10.0 : 0.0
}

const ADVICES: ReadonlyMap<string, string> = new Map([
  ['articles', 'Drill noun frames out loud: a symptom, the pain, my medication.'],
  ['plurals', 'Read medication lists and symptom lists aloud, exaggerating final -s.'],
  ['verb_tense', 'Practice timelines: started, has been going on, is getting worse.'],
  ['prepositions', 'Drill common clinical chunks: on metformin, allergic to, pain in.'],
  ['word_order', 'Use simple clinical sentence frames before adding detail.'],
  ['word_choice', 'Build a personal phrase bank from corrected sentences.'],
  ['konglish', 'Replace direct translations with standard US clinical phrases.'],
  ['register', 'Practice saying the same idea for a patient, nurse, and attending.'],
  ['pronunciation', 'Prioritize stress, numbers, and medication names over accent.'],
  ['other', 'Review your saved corrections and group them into phrase families.'],
])

function adviceFor(category: string): string {
  return ADVICES.get(category) ?? (ADVICES.get('other') as string)
}

export const MistakeGenomeEngine = {
  CATEGORY_LABELS,
  buildMistakeGenome,
  normalizeCategory,
  parseTimestampMillis,
  buildRecurrenceTrend,
}
