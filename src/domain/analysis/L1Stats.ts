// Port of analysis/L1Stats.kt — aggregate correction categories across sessions for the
// L1-interference chart. Kotlin Map<String, Any?> inputs accept a JS Map or a plain record.
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { ktTrim } from '@/lib/kt'
import {
  isKtMap, javaMathRound, ktAnyToString, ktDoubleToInt, ktMapEntries, ktMapGet, ktStartsWithIgnoreCase,
  requireNonNegative, type KtAnyMap,
} from './KtStringCompat'

/** L1Stats.CategoryProfile (Kotlin data class with two derived vals). */
export interface CategoryProfile {
  count: number
  opportunities: number
  learnerWords: number
  readonly errorRatePercent: number | null
  readonly per100Words: number
}

export function categoryProfile(count: number, opportunities: number, learnerWords: number): CategoryProfile {
  return {
    count,
    opportunities,
    learnerWords,
    errorRatePercent: opportunities > 0 ? (count * 100.0) / opportunities : null,
    per100Words: learnerWords > 0 ? (count * 100.0) / learnerWords : 0.0,
  }
}

/** L1Stats.CategoryTrend. */
export interface CategoryTrend {
  category: string
  recentPer100: number
  previousPer100: number
  recentCount: number
  readonly delta: number
  readonly improved: boolean
}

export function categoryTrend(category: string, recentPer100: number, previousPer100: number, recentCount: number): CategoryTrend {
  return {
    category,
    recentPer100,
    previousPer100,
    recentCount,
    get delta() { return this.recentPer100 - this.previousPer100 },
    get improved() { return this.recentPer100 < this.previousPer100 },
  }
}

/** Canonical tag -> human label, in the order the analysis prompt enumerates them. */
const CATEGORY_LABELS: ReadonlyMap<string, string> = new Map([
  ['articles', 'Articles (a/the)'],
  ['plurals', 'Plural -s'],
  ['verb_tense', 'Verb tense'],
  ['prepositions', 'Prepositions'],
  ['word_order', 'Word order'],
  ['word_choice', 'Word choice'],
  ['konglish', 'Konglish / literal translation'],
  ['register', 'Register (jargon vs plain)'],
  ['pronunciation', 'Pronunciation-prone wording'],
  ['other', 'Other'],
])

// java.util.regex `\s` is ASCII-only.
const JAVA_WS_RUN = /[ \t\n\x0B\f\r]+/

function normalizeCategory(category: string | null | undefined): string | null {
  const key = (category ?? '')
    .toLowerCase()
    .split(JAVA_WS_RUN)
    .filter((it) => it.length > 0)
    .join('_')
  if (key.length === 0) return null
  return CATEGORY_LABELS.has(key) ? key : 'other'
}

const trimLower = (v: unknown): string | null => {
  const s = ktAnyToString(v)
  return s === null ? null : ktTrim(s).toLowerCase()
}

function isConfirmedError(item: KtAnyMap): boolean {
  const decision = trimLower(ktMapGet(item, 'decision'))
  const feedbackType = trimLower(ktMapGet(item, 'feedback_type')) ?? 'error'
  const evidenceSource = trimLower(ktMapGet(item, 'evidence_source'))
  const rawCategory = (() => {
    const s = ktAnyToString(ktMapGet(item, 'category'))
    return s === null ? '' : ktTrim(s)
  })()
  return decision === 'accepted' &&
    feedbackType === 'error' &&
    evidenceSource !== 'audio' &&
    !ktStartsWithIgnoreCase(rawCategory, 'pronunciation')
}

/** Count learner-confirmed error items per category, most frequent first (stable on ties). */
function countCategories(items: readonly KtAnyMap[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const c of items) {
    if (!isConfirmedError(c)) continue
    const raw = ktMapGet(c, 'category')
    const key = normalizeCategory(typeof raw === 'string' ? raw : null)
    if (key === null) continue
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return new Map([...counts.entries()].sort((a, b) => b[1] - a[1]))
}

function parseCorrections(raw: unknown): KtAnyMap[] | null {
  let arr: JSONArray
  if (raw instanceof JSONArray) {
    arr = raw
  } else if (typeof raw === 'string') {
    if (ktTrim(raw).length === 0) return null
    try {
      arr = new JSONArray(raw)
    } catch {
      return null
    }
  } else if (Array.isArray(raw)) {
    const out: KtAnyMap[] = []
    for (const item of raw) {
      if (!isKtMap(item)) continue
      const m = new Map<string, unknown>()
      for (const [k, v] of ktMapEntries(item)) m.set(String(k), v)
      out.push(m)
    }
    return out
  } else {
    return null
  }
  const out: KtAnyMap[] = []
  for (let i = 0; i < arr.length(); i++) {
    const obj = arr.optJSONObject(i)
    if (obj === null) continue
    const map = new Map<string, unknown>()
    for (const key of obj.keys()) map.set(key, obj.opt(key))
    out.push(map)
  }
  return out
}

/** Count tagged corrections across [sessions], most frequent first. */
function aggregateCategories(sessions: readonly KtAnyMap[]): Map<string, number> {
  const all: KtAnyMap[] = []
  for (const sess of sessions) {
    const parsed = parseCorrections(ktMapGet(sess, 'corrections'))
    if (parsed === null) continue
    all.push(...parsed)
  }
  return countCategories(all)
}

/** Raw counts plus the opportunity and per-100-words denominators. */
function aggregateProfiles(sessions: readonly KtAnyMap[]): Map<string, CategoryProfile> {
  const counts = aggregateCategories(sessions)
  const opportunities = new Map<string, number>()
  let learnerWords = 0
  for (const session of sessions) {
    const words = ktMapGet(session, 'user_word_count')
    learnerWords += typeof words === 'number' ? Math.max(ktDoubleToInt(words), 0) : 0
    const rawEval = ktAnyToString(ktMapGet(session, 'raw_eval_json')) ?? ''
    if (ktTrim(rawEval).length === 0) continue
    try {
      const root = new JSONObject(rawEval)
      const obj = root.optJSONObject('error_opportunities')
      if (obj === null) continue
      for (const key of obj.keys()) {
        const canonical = normalizeCategory(key)
        if (canonical === null) continue
        const value = Math.max(obj.optInt(key, 0), 0)
        opportunities.set(canonical, (opportunities.get(canonical) ?? 0) + value)
      }
    } catch {
      // Legacy or malformed evaluation JSON simply has no opportunity denominator.
    }
  }
  const out = new Map<string, CategoryProfile>()
  for (const [category, count] of counts) {
    const rawOpportunities = opportunities.get(category) ?? 0
    const trustworthyOpportunities =
      rawOpportunities >= count && (learnerWords === 0 || rawOpportunities <= learnerWords * 2) ? rawOpportunities : 0
    out.set(category, categoryProfile(count, trustworthyOpportunities, learnerWords))
  }
  return out
}

function categoryErrorRateTrend(
  recentSessions: readonly KtAnyMap[],
  previousSessions: readonly KtAnyMap[],
  minRecentCount = 2,
  maxCategories = 4,
): CategoryTrend[] {
  const recent = aggregateProfiles(recentSessions)
  const previous = aggregateProfiles(previousSessions)
  return [...recent.entries()]
    .filter(([category, profile]) => category !== 'other' && profile.count >= minRecentCount && previous.has(category))
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, requireNonNegative(maxCategories))
    .map(([category, profile]) => categoryTrend(
      category,
      javaMathRound(profile.per100Words * 10) / 10.0,
      javaMathRound((previous.get(category)?.per100Words ?? 0.0) * 10) / 10.0,
      profile.count,
    ))
}

export const L1Stats = {
  CATEGORY_LABELS,
  normalizeCategory,
  isConfirmedError,
  countCategories,
  aggregateCategories,
  aggregateProfiles,
  categoryErrorRateTrend,
}
