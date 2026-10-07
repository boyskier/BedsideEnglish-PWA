// Port of analysis/ListeningDrillEngine.kt — exact-detail listening recall scoring, repair-strategy
// detection, adaptive drill selection and progress summary.
//
// Kotlin `Map<String, Any>` inputs are `AnyMap` (JS Map or plain object, see SessionMapper.ts);
// Kotlin `List` is a JS array. Semantics that JS cannot express directly:
//  - `x as? Double` vs `x as? Number`: JS has one number type, so any JS number is accepted
//    where Kotlin wanted a `Double` (the Room entity and the Listening screen store these as
//    Double; an Int-typed value in a hand-built Kotlin map would have been rejected there).
//  - `x.toString()` of an integral number prints like a Kotlin Int ("7"), not a Double ("7.0").
//  - `chooseAdaptiveDrill` used `Date()` and `kotlin.random.Random`; both are injectable here
//    (defaults: `Date.now()` and `Math.random()`), in the same call order as the Kotlin.
import type { ListeningAttemptEntity } from '@/domain/db/Entities'
import { NOISE_PROFILES as AUDIO_NOISE_PROFILES } from '@/domain/voice/AudioEffects'
import { type AnyMap, isAnyMap, ktAnyToString, mapGet, mapHas } from './SessionMapper'
import { JSONArray, JSONObject, isJsonNull } from '@/lib/orgjson'
import { isDigit, isLetter, ktIsBlank, toIntOrNull } from '@/lib/kt'

// ── JSONObject bridges (ListeningDrillEngine.kt:18-33) ──────────────────────────────────────

/** ListeningDrillEngine.kt:18 — `JSONObject.toDeepMap()`: nested Map/List, JSON null -> "". */
export function jsonObjectToDeepMap(obj: JSONObject): Map<string, unknown> {
  const map = new Map<string, unknown>()
  for (const key of obj.keys()) map.set(key, deepJsonValue(obj.opt(key)))
  return map
}

/** ListeningDrillEngine.kt:26 — `JSONArray.toDeepList()` (uses `get`, which throws on JSON null slots). */
export function jsonArrayToDeepList(arr: JSONArray): unknown[] {
  const out: unknown[] = []
  for (let i = 0; i < arr.length(); i++) out.push(deepJsonValue(arr.get(i)))
  return out
}

/** ListeningDrillEngine.kt:28 */
function deepJsonValue(value: unknown): unknown {
  if (value instanceof JSONObject) return jsonObjectToDeepMap(value)
  if (value instanceof JSONArray) return jsonArrayToDeepList(value)
  if (value === null || value === undefined || isJsonNull(value)) return ''
  return value
}

/** ListeningDrillEngine.kt:38 — `ListeningAttemptEntity.toAnalysisMap()`. */
export function listeningAttemptToAnalysisMap(a: ListeningAttemptEntity): Map<string, unknown> {
  return new Map<string, unknown>([
    ['drill_id', a.drillId],
    ['created_at', a.createdAt],
    ['category', a.category],
    ['difficulty', a.difficulty],
    ['skill_tags', a.skillTags],
    ['details_correct', a.detailsCorrect],
    ['details_total', a.detailsTotal],
    ['unaided_details_correct', a.unaidedDetailsCorrect],
    ['unaided_details_total', a.unaidedDetailsTotal],
    ['unaided_accuracy', a.unaidedAccuracy],
    ['assisted_details_correct', a.assistedDetailsCorrect],
    ['assisted_details_total', a.assistedDetailsTotal],
    ['assisted_accuracy', a.assistedAccuracy],
    ['first_pass_correct', a.firstPassCorrect],
    ['replay_count', a.replayCount],
    ['clean_replay_count', a.cleanReplayCount],
    ['reveal_count', a.revealCount],
    ['repair_count', a.repairCount],
    ['interval_days', a.intervalDays],
    ['next_due_at', a.nextDueAt],
  ])
}

// ── Kotlin collection helpers ────────────────────────────────────────────────────────────────

type Span = readonly [first: number, second: number]

/** java.util.List.subList (ArrayList): throws on out-of-range or from > to. */
function subList<T>(xs: readonly T[], from: number, to: number): T[] {
  if (from < 0) throw new RangeError(`fromIndex = ${from}`)
  if (to > xs.length) throw new RangeError(`toIndex = ${to}`)
  if (from > to) throw new RangeError(`fromIndex(${from}) > toIndex(${to})`)
  return xs.slice(from, to)
}

const listEquals = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i])

/** `(x as? Number)?.toInt()` — Double.toInt(): truncates, NaN -> 0, saturates. */
function numberToIntOrNull(v: unknown): number | null {
  if (typeof v !== 'number') return null
  if (Number.isNaN(v)) return 0
  if (v >= 2147483647) return 2147483647
  if (v <= -2147483648) return -2147483648
  return Math.trunc(v)
}

/** `drill["details"] as? List<Map<String, Any>> ?: emptyList()` (elements are cast on use). */
function detailsOf(drill: AnyMap): AnyMap[] {
  const v = mapGet(drill, 'details')
  if (!Array.isArray(v)) return []
  return v.map((it) => {
    if (!isAnyMap(it)) throw new TypeError('java.lang.ClassCastException: detail is not a java.util.Map')
    return it
  })
}

/** `x as? List<Any> ?: emptyList()` */
function listOf(v: unknown): unknown[] {
  return Array.isArray(v) ? v : []
}

/** Kotlin `==` between two `Any?` values held in maps. */
function anyEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a === null || a === undefined) return b === null || b === undefined
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => anyEquals(x, b[i]))
  return false
}

// ── Engine ───────────────────────────────────────────────────────────────────────────────────

const NEGATION_WORDS = new Set(['not', 'no', 'never', 'without', 'neither', 'wrong', 'incorrect'])
const UNCERTAINTY_WORDS = new Set(['maybe', 'perhaps', 'possibly', 'probably', 'either', 'unsure', 'uncertain', 'guess', 'guessing'])
const CONTRAST_BOUNDARIES = new Set(['but', 'rather', 'instead', 'actually', 'correction'])
const CLAUSE_BOUNDARY = '<clause>'

const NUMBER_WORDS = new Set([
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight',
  'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen',
  'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty', 'thirty',
  'forty', 'fifty', 'hundred', 'thousand',
])

const REPAIR_PATTERNS: ReadonlyMap<string, readonly string[]> = new Map([
  ['repeat', ['say that again', 'repeat', 'what was that', 'sorry']],
  ['slow', ['slow down', 'more slowly', 'too fast']],
  ['chunk', ['one at a time', 'break that down', 'chunk']],
  ['confirm', ['did you say', 'was that', 'let me confirm', "so that's"]],
])

const chars = (s: string): string[] => s.split('')

/** ListeningDrillEngine.kt:70 */
function normalizeHeardText(text: string | null | undefined): string {
  let t = (text ?? '').toLowerCase().replaceAll('’', "'")
  t = t.replaceAll("n't", ' not')
  t = t.replace(/[^a-z0-9]+/g, ' ')
  return t.split(/[ \t\n\x0B\f\r]+/).filter((it) => !ktIsBlank(it)).join(' ')
}

/** ListeningDrillEngine.kt:77 */
function tokenizeHeardText(text: string | null | undefined): string[] {
  let raw = (text ?? '').toLowerCase().replaceAll('’', "'").replaceAll("n't", ' not')
  raw = raw.replace(/(?<=[0-9])[.,](?=[0-9])/g, ' ')
  const chunks = raw.split(/[.;,!?]+|\n+/)
  const words: string[] = []
  for (const chunk of chunks) {
    const normalized = normalizeHeardText(chunk)
    if (ktIsBlank(normalized)) continue
    if (words.length > 0) words.push(CLAUSE_BOUNDARY)
    words.push(...normalized.split(' '))
  }
  return words
}

/** ListeningDrillEngine.kt:93 */
function phraseOccurrences(words: readonly string[], phrase: string): Span[] {
  const target = phrase.split(' ').filter((it) => !ktIsBlank(it))
  if (target.length === 0 || target.length > words.length) return []
  const occurrences: Span[] = []
  for (let start = 0; start <= words.length - target.length; start++) {
    let match = true
    for (let i = 0; i < target.length; i++) {
      if (words[start + i] !== target[i]) {
        match = false
        break
      }
    }
    if (match) occurrences.push([start, start + target.length])
  }
  return occurrences
}

/** ListeningDrillEngine.kt:112 */
function lastBoundary(words: readonly string[], start: number): number {
  for (let index = start - 1; index >= 0; index--) {
    if (words[index] === CLAUSE_BOUNDARY || CONTRAST_BOUNDARIES.has(words[index])) return index
  }
  return -1
}

/** ListeningDrillEngine.kt:121 */
function occurrenceRejectionReason(
  words: readonly string[], start: number, end: number, target: readonly string[], competingSurfaces: ReadonlySet<string> | null = null,
): string | null {
  const boundary = lastBoundary(words, start)
  const prefixStart = Math.max(boundary + 1, start - 7)
  const prefix = subList(words, Math.max(0, prefixStart), Math.max(0, start))

  let nextBoundary = words.length
  for (let i = end; i < words.length; i++) {
    if (words[i] === CLAUSE_BOUNDARY || CONTRAST_BOUNDARIES.has(words[i])) {
      nextBoundary = i
      break
    }
  }
  const suffixEnd = Math.min(nextBoundary, end + 4)
  const suffix = subList(words, Math.min(words.length, end), Math.min(words.length, suffixEnd))

  const targetStartsNegative = target.length > 0 && NEGATION_WORDS.has(target[0])
  const negativePositions: number[] = []
  for (let i = 0; i < prefix.length; i++) {
    if (NEGATION_WORDS.has(prefix[i])) negativePositions.push(i)
  }

  const untilReleasesNegation = negativePositions.length > 0 && prefix.includes('until') &&
    prefix.indexOf('until') > negativePositions[negativePositions.length - 1]

  if (!targetStartsNegative && negativePositions.length > 0 && !untilReleasesNegation) return 'negated'

  if (suffix.length >= 2) {
    const s2 = [suffix[0], suffix[1]]
    if (listEquals(s2, ['is', 'wrong']) || listEquals(s2, ['was', 'wrong']) ||
      listEquals(s2, ['is', 'incorrect']) || listEquals(s2, ['was', 'incorrect']) ||
      listEquals(s2, ['is', 'not']) || listEquals(s2, ['was', 'not'])) {
      return 'negated'
    }
  }

  if (end < words.length && words[end] === CLAUSE_BOUNDARY) {
    let correctionEnd = words.length
    for (let i = end + 1; i < words.length; i++) {
      if (words[i] === CLAUSE_BOUNDARY) {
        correctionEnd = i
        break
      }
    }
    const correction = subList(words, Math.min(words.length, end + 1), Math.min(words.length, correctionEnd))

    let replacementEnd = words.length
    for (let i = correctionEnd + 1; i < words.length; i++) {
      if (words[i] === CLAUSE_BOUNDARY) {
        replacementEnd = i
        break
      }
    }
    const replacement = subList(words, Math.min(words.length, correctionEnd + 1), Math.min(words.length, replacementEnd))

    const exactMarker = listEquals(correction, ['no']) || listEquals(correction, ['sorry']) ||
      listEquals(correction, ['actually', 'no']) || listEquals(correction, ['sorry', 'no'])

    const replacementStartsLikeDetail = replacement.slice(0, 2).some((token) => chars(token).some(isDigit))
    const replacementIsCompetingRelation = competingSurfaces !== null
      ? [...competingSurfaces].some((surface) => phraseOccurrences(replacement, surface).length > 0)
      : false

    if (exactMarker && (replacementStartsLikeDetail || replacementIsCompetingRelation)) return 'self_corrected'
  }

  if (prefix.some((it) => UNCERTAINTY_WORDS.has(it))) return 'uncertain'
  if (prefix.includes('not') && prefix.includes('sure')) return 'uncertain'
  if (suffix.slice(0, 2).some((it) => UNCERTAINTY_WORDS.has(it))) return 'uncertain'

  const nearbyStart = Math.max(boundary + 1, start - 2)
  const nearbyEnd = Math.min(nextBoundary, end + 3)
  const nearby = subList(words, Math.max(0, nearbyStart), Math.min(words.length, nearbyEnd))
  if (nearby.includes('or') || nearby.includes('either')) return 'alternative_list'

  return null
}

/** ListeningDrillEngine.kt:208 */
function valueShape(tokens: readonly string[]): string {
  const t = tokens.filter((it) => !ktIsBlank(it))
  if (t.length === 0) return 'empty'
  if (t.some((token) => chars(token).some(isLetter) && chars(token).some(isDigit))) return 'code'
  if (t.length >= 2 && t[0].length === 1 && isLetter(t[0][0]) && (chars(t[1]).every(isDigit) || NUMBER_WORDS.has(t[1]))) return 'code'
  if (t.every((token) => chars(token).every(isDigit) || NUMBER_WORDS.has(token))) return 'number'
  return 'word'
}

/** ListeningDrillEngine.kt:217 */
function slashListsCompetingValue(drill: AnyMap, _detail: AnyMap, answer: string, candidate: string): boolean {
  if (!answer.includes('/')) return false
  const parts = answer.split('/')
  const targetTokens = normalizeHeardText(candidate).split(' ')
  const targetShape = valueShape(targetTokens)

  const acceptedByKey = new Map<string, Set<string>>()
  for (const item of detailsOf(drill)) {
    const keyV = mapGet(item, 'key')
    const key = keyV == null ? '' : ktAnyToString(keyV)
    const answersList = listOf(mapGet(item, 'answers'))
    acceptedByKey.set(key, new Set(answersList.map((it) => normalizeHeardText(ktAnyToString(it))).filter((it) => !ktIsBlank(it))))
  }

  const belongsToKnownDetail = (tokens: readonly string[]): boolean => {
    for (const acceptedValues of acceptedByKey.values()) {
      for (const accepted of acceptedValues) {
        if (phraseOccurrences(tokens, accepted).length > 0) return true
      }
    }
    return false
  }

  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]
    const partTokens = tokenizeHeardText(part)
    if (phraseOccurrences(partTokens, targetTokens.join(' ')).length === 0) continue

    const neighbours: string[][] = []
    if (index > 0) {
      const left = tokenizeHeardText(parts[index - 1])
      neighbours.push(left.slice(Math.max(0, left.length - 2)))
    }
    if (index + 1 < parts.length) {
      const right = tokenizeHeardText(parts[index + 1])
      const firstClause = right.includes(CLAUSE_BOUNDARY) ? subList(right, 0, right.indexOf(CLAUSE_BOUNDARY)) : right
      neighbours.push(firstClause.slice(0, 2))
    }

    for (const tokens of neighbours) {
      if (tokens.length === 0 || belongsToKnownDetail(tokens)) continue
      if (valueShape(tokens) === targetShape) return true
    }
  }
  return false
}

/** ListeningDrillEngine.kt:263 */
function spanDistance(first: Span, second: Span): number {
  if (first[1] <= second[0]) return second[0] - first[1]
  if (second[1] <= first[0]) return first[0] - second[1]
  return 0
}

const POST_LINK_WORDS = new Set(['for', 'belongs', 'goes', 'means'])

/** ListeningDrillEngine.kt:269 */
function relationMatches(drill: AnyMap, detail: AnyMap, words: readonly string[], occurrence: Span): boolean {
  const groupV = mapGet(detail, 'relation_group')
  const group = typeof groupV === 'string' ? groupV : null
  const ownCues = listOf(mapGet(detail, 'relation_cues'))
  if (group === null || ownCues.length === 0) return true

  const grouped = detailsOf(drill).filter((it) => mapGet(it, 'relation_group') === group)

  const distances: [readonly [number, number, number], string][] = []

  for (const item of grouped) {
    const cues = listOf(mapGet(item, 'relation_cues'))
    for (const rawCue of cues) {
      const cue = normalizeHeardText(ktAnyToString(rawCue))
      for (const cueSpan of phraseOccurrences(words, cue)) {
        const betweenStart = Math.min(occurrence[1], cueSpan[1])
        const betweenEnd = Math.max(occurrence[0], cueSpan[0])
        const bridge = subList(words, Math.max(0, betweenStart), Math.min(words.length, betweenEnd))
        const followsValue = cueSpan[0] >= occurrence[1] ? 1 : 0
        const crossesClause = bridge.includes(CLAUSE_BOUNDARY)
        const valuePrefix = subList(words, Math.max(0, occurrence[0] - 2), Math.max(0, occurrence[0]))

        if (crossesClause && !(followsValue === 1 && valuePrefix.includes('for'))) continue

        const rawDistance = spanDistance(occurrence, cueSpan)
        const explicitPostLink = followsValue === 1 && bridge.some((it) => POST_LINK_WORDS.has(it))
        let adjustedDistance = rawDistance
        if (explicitPostLink) adjustedDistance -= 1
        else if (followsValue === 1) adjustedDistance += 1

        distances.push([[adjustedDistance, rawDistance, followsValue], ktAnyToString(mapGet(item, 'key'))])
      }
    }
  }

  if (distances.length === 0) return false
  let nearest = distances[0][0][0]
  for (const d of distances) if (d[0][0] < nearest) nearest = d[0][0]
  const maxRaw = mapGet(detail, 'relation_max_distance')
  const maxDistance = Math.max(1, (maxRaw == null ? null : toIntOrNull(ktAnyToString(maxRaw))) ?? 7)
  const nearestKeys = new Set(distances.filter((it) => it[0][0] === nearest).map((it) => it[1]))
  const ownKey = ktAnyToString(mapGet(detail, 'key'))
  return nearest <= maxDistance && nearestKeys.size === 1 && nearestKeys.has(ownKey)
}

/** ListeningDrillEngine.kt:311 */
function scoreOneDetail(drill: AnyMap, detail: AnyMap, answer: string, structured: boolean): [string | null, string | null] {
  const words = tokenizeHeardText(answer)
  let rejection: string | null = null
  const relationGroupV = mapGet(detail, 'relation_group')
  const relationGroup = typeof relationGroupV === 'string' ? relationGroupV : null

  const competingSurfaces = new Set<string>()
  const detailsList = detailsOf(drill)
  if (relationGroup !== null) {
    for (const other of detailsList) {
      if (mapGet(other, 'relation_group') === relationGroup && !anyEquals(mapGet(other, 'key'), mapGet(detail, 'key'))) {
        for (const a of listOf(mapGet(other, 'answers'))) competingSurfaces.add(normalizeHeardText(ktAnyToString(a)))
      }
    }
  }

  const answersList = listOf(mapGet(detail, 'answers'))
  const variants = answersList.map((it) => ktAnyToString(it))
    .map((v) => ({ v, n: normalizeHeardText(v).split(' ').length }))
    .sort((a, b) => b.n - a.n)
    .map((it) => it.v)

  for (const variant of variants) {
    const surfaces = new Set<string>([normalizeHeardText(variant)])
    if (structured) {
      const keyV = mapGet(detail, 'key')
      const labelV = mapGet(detail, 'label')
      const prefixes = new Set<string>([
        normalizeHeardText(keyV == null ? '' : ktAnyToString(keyV)),
        normalizeHeardText(labelV == null ? '' : ktAnyToString(labelV)),
      ])
      for (const cue of listOf(mapGet(detail, 'relation_cues'))) prefixes.add(normalizeHeardText(ktAnyToString(cue)))

      const candidateWords = normalizeHeardText(variant).split(' ')
      for (const prefix of prefixes) {
        const prefixWords = prefix.split(' ').filter((it) => !ktIsBlank(it))
        if (prefixWords.length > 0 && listEquals(candidateWords.slice(0, prefixWords.length), prefixWords)) {
          const remainder = candidateWords.slice(prefixWords.length).join(' ')
          if (!ktIsBlank(remainder)) surfaces.add(remainder)
        }
      }
    }

    for (const candidate of surfaces) {
      const target = candidate.split(' ').filter((it) => !ktIsBlank(it))
      for (const occurrence of phraseOccurrences(words, candidate)) {
        if (slashListsCompetingValue(drill, detail, answer, candidate)) {
          rejection = rejection ?? 'alternative_list'
          continue
        }
        const reason = occurrenceRejectionReason(words, occurrence[0], occurrence[1], target, competingSurfaces)
        if (reason !== null) {
          rejection = rejection ?? reason
          continue
        }
        if (!structured && !relationMatches(drill, detail, words, occurrence)) {
          rejection = rejection ?? 'relation_mismatch'
          continue
        }
        return [variant, null]
      }
    }
  }
  return [null, rejection ?? 'not_found']
}

/** ListeningDrillEngine.kt:439 — "yyyy-MM-dd'T'HH:mm:ss" (lenient SimpleDateFormat, device-local time). */
function parseDue(value: unknown, parseLocal: LocalDateTimeParser): number | null {
  if (value === null || value === undefined) return null
  const str = ktAnyToString(value)
  if (str.length === 0) return null
  try {
    return parseLocal(str)
  } catch {
    return null
  }
}

/**
 * Parses `yyyy-MM-dd'T'HH:mm:ss` the way `SimpleDateFormat(..., Locale.US).parse(str)` does:
 * leading spaces/tabs before each number are skipped, numbers may have any digit count and a
 * sign, trailing text is ignored, and out-of-range fields roll over (lenient calendar), all in the
 * device's local time zone. Returns epoch millis or null when the text does not match.
 */
export type LocalDateTimeParser = (text: string) => number | null

export const simpleDateFormatLocalParse: LocalDateTimeParser = (text) => {
  const m = /^[ \t]*([+-]?\d+)-[ \t]*([+-]?\d+)-[ \t]*([+-]?\d+)T[ \t]*([+-]?\d+):[ \t]*([+-]?\d+):[ \t]*([+-]?\d+)/.exec(text)
  if (!m) return null
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map((x) => parseInt(x, 10))
  const date = new Date(0)
  date.setFullYear(y, mo - 1, d)
  date.setHours(h, mi, s, 0)
  const t = date.getTime()
  return Number.isNaN(t) ? null : t
}

type Evidence = readonly [correct: number, total: number, accuracy: number]

/** ListeningDrillEngine.kt:450 */
function unaidedEvidence(attempt: AnyMap): Evidence | null {
  if (mapHas(attempt, 'unaided_accuracy')) {
    const value = mapGet(attempt, 'unaided_accuracy')
    if (typeof value !== 'number') return null
    const total = numberToIntOrNull(mapGet(attempt, 'unaided_details_total')) ?? numberToIntOrNull(mapGet(attempt, 'details_total')) ?? 0
    const correct = numberToIntOrNull(mapGet(attempt, 'unaided_details_correct')) ?? 0
    return [correct, total, value]
  }

  const assistedKeys = ['replay_count', 'clean_replay_count', 'reveal_count', 'repair_count']
  const assisted = assistedKeys.some((it) => (numberToIntOrNull(mapGet(attempt, it)) ?? 0) > 0)
  if (assisted) return null

  const total = numberToIntOrNull(mapGet(attempt, 'details_total')) ?? 0
  const correct = Math.max(0, Math.min(total, numberToIntOrNull(mapGet(attempt, 'details_correct')) ?? 0))
  return [correct, total, total > 0 ? correct / total : 0.0]
}

/** ListeningDrillEngine.kt:467 */
function assistedEvidence(attempt: AnyMap): Evidence | null {
  if (mapHas(attempt, 'assisted_accuracy')) {
    const value = mapGet(attempt, 'assisted_accuracy')
    if (typeof value !== 'number') return null
    const total = numberToIntOrNull(mapGet(attempt, 'assisted_details_total')) ?? numberToIntOrNull(mapGet(attempt, 'details_total')) ?? 0
    const correct = numberToIntOrNull(mapGet(attempt, 'assisted_details_correct')) ?? 0
    return [correct, total, value]
  }

  if (unaidedEvidence(attempt) !== null) return null

  const total = numberToIntOrNull(mapGet(attempt, 'details_total')) ?? 0
  const correct = Math.max(0, Math.min(total, numberToIntOrNull(mapGet(attempt, 'details_correct')) ?? 0))
  return [correct, total, total > 0 ? correct / total : 0.0]
}

/** `skill_tags` as either a JSON-array string or a list (ListeningDrillEngine.kt:501-512, 580-591). */
function skillTagsOf(tagsRaw: unknown): string[] {
  if (typeof tagsRaw === 'string') {
    if (ktIsBlank(tagsRaw)) return []
    try {
      const arr = new JSONArray(tagsRaw)
      const out: string[] = []
      for (let i = 0; i < arr.length(); i++) out.push(arr.getString(i))
      return out
    } catch {
      return []
    }
  }
  if (Array.isArray(tagsRaw)) return tagsRaw.map((it) => ktAnyToString(it))
  return []
}

/** Randomness used by [ListeningDrillEngine.chooseAdaptiveDrill] (kotlin.random.Random.Default). */
export interface DrillRandom {
  /** Random.nextDouble(): [0, 1). */
  nextDouble(): number
  /** Random.nextInt(until): [0, until). */
  nextInt(until: number): number
}

export const defaultDrillRandom: DrillRandom = {
  nextDouble: () => Math.random(),
  nextInt: (until) => Math.floor(Math.random() * until),
}

export interface ChooseAdaptiveDrillEnv {
  /** `Date()` — epoch millis. */
  nowMs?: number
  random?: DrillRandom
  parseLocal?: LocalDateTimeParser
}

const sumOf = (xs: readonly number[]): number => {
  let s = 0
  for (const x of xs) s += x
  return s
}

export const ListeningDrillEngine = {
  /** ListeningDrillEngine.kt:63 — `AudioEffects.NOISE_PROFILES`. */
  NOISE_PROFILES: AUDIO_NOISE_PROFILES,

  /** ListeningDrillEngine.kt:70 */
  normalizeHeardText,

  /** ListeningDrillEngine.kt:377 */
  scoreDetailRecall(drill: AnyMap, answer: unknown): Map<string, unknown> {
    const structured = isAnyMap(answer)
    const results: Map<string, unknown>[] = []

    for (const detail of detailsOf(drill)) {
      const keyV = mapGet(detail, 'key')
      const key = keyV == null ? '' : ktAnyToString(keyV)
      let detailAnswer: string
      if (structured) {
        const v = mapGet(answer as AnyMap, key)
        detailAnswer = v == null ? '' : ktAnyToString(v)
      } else {
        detailAnswer = ktAnyToString(answer)
      }

      let scoreAsStructured = structured
      if (structured && ktIsBlank(detailAnswer)) {
        const fv = mapGet(answer as AnyMap, '__free_text__')
        const fallback = fv == null ? '' : ktAnyToString(fv)
        if (!ktIsBlank(fallback)) {
          detailAnswer = fallback
          scoreAsStructured = false
        }
      }

      const [matched, reason] = scoreOneDetail(drill, detail, detailAnswer, scoreAsStructured)
      results.push(new Map<string, unknown>([
        ['key', mapGet(detail, 'key')],
        ['label', mapGet(detail, 'label') ?? mapGet(detail, 'key')],
        ['correct', matched !== null],
        ['matched', matched],
        ['reason', matched !== null ? null : reason],
        ['accepted_answers', listOf(mapGet(detail, 'answers'))],
      ]))
    }

    const correct = results.filter((it) => it.get('correct') === true).length
    const total = results.length

    return new Map<string, unknown>([
      ['details_correct', correct],
      ['details_total', total],
      ['accuracy', total > 0 ? correct / total : 0.0],
      ['detail_results', results],
    ])
  },

  /** ListeningDrillEngine.kt:428 */
  detectRepairStrategies(text: string): string[] {
    const normalized = normalizeHeardText(text)
    const out: string[] = []
    for (const [key, patterns] of REPAIR_PATTERNS) {
      if (patterns.some((p) => normalized.includes(normalizeHeardText(p)))) out.push(key)
    }
    return out
  },

  /** ListeningDrillEngine.kt:482 */
  chooseAdaptiveDrill(
    drills: readonly AnyMap[],
    attempts: readonly AnyMap[] = [],
    maxDifficulty: number | null = null,
    env: ChooseAdaptiveDrillEnv = {},
  ): AnyMap | null {
    if (drills.length === 0) return null
    const random = env.random ?? defaultDrillRandom
    const parseLocal = env.parseLocal ?? simpleDateFormatLocalParse

    const now = env.nowMs ?? Date.now()
    const byId = new Map<string, AnyMap[]>()
    const tagScores = new Map<string, number[]>()
    let evidenceAttempts = 0

    for (const attempt of attempts) {
      const idV = mapGet(attempt, 'drill_id')
      const id = idV == null ? '' : ktAnyToString(idV)
      let bucket = byId.get(id)
      if (!bucket) { bucket = []; byId.set(id, bucket) }
      bucket.push(attempt)

      const evidence = unaidedEvidence(attempt)
      if (evidence === null) continue
      evidenceAttempts++

      for (const tag of skillTagsOf(mapGet(attempt, 'skill_tags'))) {
        let scores = tagScores.get(tag)
        if (!scores) { scores = []; tagScores.set(tag, scores) }
        scores.push(evidence[2])
      }
    }

    const overall = [...tagScores.values()].flat()
    const meanAccuracy = overall.length > 0 ? sumOf(overall) / overall.length : 0.0

    let inferredCap = 1
    if (evidenceAttempts >= 3 && meanAccuracy >= 0.65) inferredCap = 2
    if (evidenceAttempts >= 8 && meanAccuracy >= 0.78) inferredCap = 3
    if (evidenceAttempts >= 15 && meanAccuracy >= 0.88) inferredCap = 4

    const difficultyCap = maxDifficulty ?? inferredCap
    const filtered = drills.filter((it) => {
      const d = mapGet(it, 'difficulty')
      return ((d == null ? null : toIntOrNull(ktAnyToString(d))) ?? 1) <= difficultyCap
    })
    const eligible = filtered.length > 0 ? filtered : drills

    const ranked: [number, AnyMap][] = []

    for (const drill of eligible) {
      const idV = mapGet(drill, 'id')
      const id = idV == null ? '' : ktAnyToString(idV)
      const previous = byId.get(id) ?? []
      let due = false
      if (previous.length > 0) {
        // maxByOrNull: the first attempt with the greatest parsed created_at (0 when unparseable).
        let latest = previous[0]
        let latestTime = parseDue(mapGet(latest, 'created_at'), parseLocal) ?? 0
        for (let i = 1; i < previous.length; i++) {
          const t = parseDue(mapGet(previous[i], 'created_at'), parseLocal) ?? 0
          if (t > latestTime) { latest = previous[i]; latestTime = t }
        }
        const nextDue = parseDue(mapGet(latest, 'next_due_at'), parseLocal) ?? now
        due = nextDue <= now
      }

      const practicePenalty = previous.length * 2.5
      let weakBonus = 0.0
      const rTagsV = mapGet(drill, 'receptive_tags')
      const rTags = Array.isArray(rTagsV) ? rTagsV : []
      for (const tag of rTags) {
        const scores = tagScores.get(ktAnyToString(tag)) ?? []
        const mastery = scores.length > 0 ? sumOf(scores) / scores.length : 0.35
        weakBonus += (1.0 - mastery) * 2.0
      }

      const dueBonus = due && previous.length > 0 ? 8.0 : 0.0
      const noveltyBonus = previous.length === 0 ? 5.0 : 0.0
      const jitter = random.nextDouble() * 0.5

      ranked.push([dueBonus + noveltyBonus + weakBonus - practicePenalty + jitter, drill])
    }

    let best = 0.0
    if (ranked.length > 0) {
      best = ranked[0][0]
      for (const r of ranked) if (r[0] > best) best = r[0]
    }
    const pool = ranked.filter((it) => it[0] >= best - 0.25).map((it) => it[1])
    return pool.length > 0 ? pool[random.nextInt(pool.length)] : null
  },

  /** ListeningDrillEngine.kt:563 */
  progressSummary(attempts: readonly AnyMap[]): Map<string, unknown> {
    const unaided = attempts.map(unaidedEvidence).filter((it): it is Evidence => it !== null)
    const assisted = attempts.map(assistedEvidence).filter((it): it is Evidence => it !== null)

    const totalDetails = sumOf(unaided.map((it) => it[1]))
    const correctDetails = sumOf(unaided.map((it) => it[0]))
    const assistedTotal = sumOf(assisted.map((it) => it[1]))
    const assistedCorrect = sumOf(assisted.map((it) => it[0]))

    const firstPass = attempts.filter((it) =>
      unaidedEvidence(it) !== null && (numberToIntOrNull(mapGet(it, 'first_pass_correct')) ?? 0) !== 0,
    ).length
    const repairs = sumOf(attempts.map((it) => numberToIntOrNull(mapGet(it, 'repair_count')) ?? 0))

    const tagValues = new Map<string, number[]>()
    for (const attempt of attempts) {
      const evidence = unaidedEvidence(attempt)
      if (evidence === null) continue
      for (const tag of skillTagsOf(mapGet(attempt, 'skill_tags'))) {
        let values = tagValues.get(tag)
        if (!values) { values = []; tagValues.set(tag, values) }
        values.push(evidence[2])
      }
    }

    const mastery = new Map<string, number>()
    for (const [tag, values] of tagValues) mastery.set(tag, sumOf(values) / values.length)
    let weakest: string | null = null
    let weakestValue = Infinity
    for (const [tag, value] of mastery) {
      if (weakest === null || value < weakestValue) { weakest = tag; weakestValue = value }
    }

    return new Map<string, unknown>([
      ['attempts', attempts.length],
      ['unaided_attempts', unaided.length],
      ['assisted_attempts', assisted.length],
      ['details_correct', correctDetails],
      ['details_total', totalDetails],
      ['detail_accuracy', totalDetails > 0 ? correctDetails / totalDetails : 0.0],
      ['unaided_accuracy', totalDetails > 0 ? correctDetails / totalDetails : 0.0],
      ['assisted_details_correct', assistedCorrect],
      ['assisted_details_total', assistedTotal],
      ['assisted_accuracy', assistedTotal > 0 ? assistedCorrect / assistedTotal : 0.0],
      ['first_pass_successes', firstPass],
      ['repair_count', repairs],
      ['weakest_tag', weakest],
      ['tag_mastery', mastery],
    ])
  },
}
