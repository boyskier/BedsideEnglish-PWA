// Port of analysis/IntelligibilityAssessment.kt — IntelligibilityOutcome, CriticalMeaningDifference,
// IntelligibilityAssessment and IntelligibilityComparator (deterministic reference comparison run
// after a blind transcript was produced).
import { JRegex } from '@/domain/analysis/JRegex'
import { isUpperCase, ktIsBlank, ktIsNotBlank, ktTrim, toIntOrNull } from '@/lib/kt'

/**
 * Deliberately categorical: an AI listener cannot justify a clinically precise 0-10 pronunciation
 * score. Values are the Kotlin enum `name`s (what `outcome.name` persists); `wireName` is the
 * lowercase wire form.
 */
export type IntelligibilityOutcome = 'COMFORTABLE' | 'EFFORTFUL' | 'CRITICAL_MISMATCH' | 'COULD_NOT_ASSESS'

const OUTCOME_WIRE: Record<IntelligibilityOutcome, string> = {
  COMFORTABLE: 'comfortable',
  EFFORTFUL: 'effortful',
  CRITICAL_MISMATCH: 'critical_mismatch',
  COULD_NOT_ASSESS: 'could_not_assess',
}

export const IntelligibilityOutcome = {
  COMFORTABLE: 'COMFORTABLE',
  EFFORTFUL: 'EFFORTFUL',
  CRITICAL_MISMATCH: 'CRITICAL_MISMATCH',
  COULD_NOT_ASSESS: 'COULD_NOT_ASSESS',
  /** Kotlin `entries`, declaration order (ordinal). */
  entries: ['COMFORTABLE', 'EFFORTFUL', 'CRITICAL_MISMATCH', 'COULD_NOT_ASSESS'] as readonly IntelligibilityOutcome[],
  /** Kotlin `outcome.wireName`. */
  wireName(outcome: IntelligibilityOutcome): string {
    return OUTCOME_WIRE[outcome]
  },
  /** Kotlin `outcome.ordinal`. */
  ordinal(outcome: IntelligibilityOutcome): number {
    return IntelligibilityOutcome.entries.indexOf(outcome)
  },
  /** Kotlin `IntelligibilityOutcome.fromWireName` — unknown/null -> COULD_NOT_ASSESS. */
  fromWireName(value: string | null | undefined): IntelligibilityOutcome {
    return IntelligibilityOutcome.entries.find((it) => OUTCOME_WIRE[it] === value) ?? 'COULD_NOT_ASSESS'
  },
  /** Kotlin `IntelligibilityOutcome.valueOf(name)` — throws on an unknown name. */
  valueOf(name: string): IntelligibilityOutcome {
    const hit = IntelligibilityOutcome.entries.find((it) => it === name)
    if (hit === undefined) throw new Error(`No enum constant IntelligibilityOutcome.${name}`)
    return hit
  },
} as const

export interface CriticalMeaningDifference {
  type: string
  expected: string
  heard: string | null
}

export function criticalMeaningDifference(type: string, expected: string, heard: string | null): CriticalMeaningDifference {
  return { type, expected, heard }
}

export interface IntelligibilityAssessment {
  outcome: IntelligibilityOutcome
  wordMatchRate: number
  criticalDifferences: CriticalMeaningDifference[]
  /** Kotlin computed property `comfortablyUnderstood` (outcome == COMFORTABLE), fixed at construction. */
  readonly comfortablyUnderstood: boolean
}

export function intelligibilityAssessment(init: {
  outcome: IntelligibilityOutcome
  wordMatchRate: number
  criticalDifferences: CriticalMeaningDifference[]
}): IntelligibilityAssessment {
  return { ...init, comfortablyUnderstood: init.outcome === 'COMFORTABLE' }
}

interface CriticalItem {
  type: string
  canonical: string
  display: string
}

const numberValues = new Map<string, number>([
  ['zero', 0], ['one', 1], ['two', 2], ['three', 3], ['four', 4],
  ['five', 5], ['six', 6], ['seven', 7], ['eight', 8], ['nine', 9],
  ['ten', 10], ['eleven', 11], ['twelve', 12], ['thirteen', 13],
  ['fourteen', 14], ['fifteen', 15], ['sixteen', 16], ['seventeen', 17],
  ['eighteen', 18], ['nineteen', 19], ['twenty', 20], ['thirty', 30],
  ['forty', 40], ['fifty', 50], ['sixty', 60], ['seventy', 70],
  ['eighty', 80], ['ninety', 90],
])
const numberConnectors = new Set(['hundred', 'thousand', 'and', 'point'])
const units = new Set([
  'mg', 'milligram', 'milligrams', 'mcg', 'microgram', 'micrograms',
  'g', 'gram', 'grams', 'ml', 'milliliter', 'milliliters', 'millilitre',
  'millilitres', 'unit', 'units', 'tablet', 'tablets', 'capsule', 'capsules',
  'puff', 'puffs', 'drop', 'drops', 'dose', 'doses', 'percent',
])
const negations = new Set([
  'no', 'not', 'never', 'without', 'cannot', "can't", 'cant', "don't", 'dont',
  "doesn't", 'doesnt', "didn't", 'didnt', "isn't", 'isnt', "aren't", 'arent',
  "wasn't", 'wasnt', "weren't", 'werent', "won't", 'wont', "wouldn't",
  'wouldnt', "shouldn't", 'shouldnt', "couldn't", 'couldnt',
])
const lateralities = new Set(['left', 'right', 'bilateral', 'both'])
const timesAndFrequencies = new Set([
  'morning', 'afternoon', 'evening', 'night', 'midnight', 'noon',
  'today', 'tomorrow', 'yesterday', 'daily', 'weekly', 'monthly',
  'hourly', 'once', 'twice', 'before', 'after',
])
const medicationSuffixes = [
  'cillin', 'cycline', 'mycin', 'pril', 'sartan', 'olol', 'statin', 'prazole',
  'azole', 'caine', 'dipine', 'gliptin', 'gliflozin', 'mab', 'zumab', 'ximab',
  'vir', 'zepam', 'oxetine', 'codone', 'terol', 'tropium', 'formin',
]
const commonCapitalizedWords = new Set([
  'i', 'the', 'a', 'an', 'please', 'take', 'my', 'your', 'we', 'you',
  'it', 'this', 'that', 'yes', 'no', 'doctor', 'nurse',
])

const TOKEN_SPLIT_RE = new JRegex("[^a-z0-9'.]+")
const WHITESPACE_RE = new JRegex('\\s+')
const DECIMAL_NUMBER_RE = new JRegex('\\d+(?:\\.\\d+)?')
const INTEGER_RE = new JRegex('\\d+')
const ORIGINAL_TOKEN_RE = new JRegex("[A-Za-z0-9'.]+")
const UNUSABLE_TRANSCRIPT_TOKENS = new Set(['unclear', 'inaudible', 'unknown'])

/** Kotlin data-class `distinct()` over value-equal records. */
function distinctRecords<T>(xs: readonly T[], key: (x: T) => string): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const x of xs) {
    const k = key(x)
    if (!seen.has(k)) { seen.add(k); out.push(x) }
  }
  return out
}

const itemKey = (i: CriticalItem) => JSON.stringify([i.type, i.canonical, i.display])
const diffKey = (d: CriticalMeaningDifference) => JSON.stringify([d.type, d.expected, d.heard])

function normalizedTokens(value: string): string[] {
  return WHITESPACE_RE.split(ktTrim(TOKEN_SPLIT_RE.replace(value.toLowerCase(), ' ')))
    .filter((it) => ktIsNotBlank(it))
}

function isNumberToken(t: string): boolean {
  return DECIMAL_NUMBER_RE.matches(t) || numberValues.has(t)
}

function comparisonTokens(value: string): string[] {
  const raw = normalizedTokens(value)
  const result: string[] = []
  let index = 0
  while (index < raw.length) {
    const token = raw[index]
    if (isNumberToken(token)) {
      const numberParts: string[] = []
      while (index < raw.length && (isNumberToken(raw[index]) || numberConnectors.has(raw[index]))) {
        numberParts.push(raw[index])
        index++
      }
      result.push(`#${canonicalNumber(numberParts)}`)
    } else {
      result.push(token)
      index++
    }
  }
  return result
}

function extractCriticalItems(text: string): CriticalItem[] {
  const originalTokens = ORIGINAL_TOKEN_RE.findAll(text).map((it) => it.value)
  const tokens = originalTokens.map((it) => it.toLowerCase())
  const items: CriticalItem[] = []
  let index = 0
  while (index < tokens.length) {
    const token = tokens[index]
    if (isNumberToken(token)) {
      const start = index
      const numberParts: string[] = []
      while (index < tokens.length && (isNumberToken(tokens[index]) || numberConnectors.has(tokens[index]))) {
        numberParts.push(tokens[index])
        index++
      }
      const next = index < tokens.length ? tokens[index] : null
      const unit = next !== null && units.has(next) ? next : null
      if (unit !== null) index++
      const display = originalTokens.slice(start, index).join(' ')
      const canonical = canonicalNumber(numberParts)
      items.push({ type: 'dose_or_number', canonical: `${canonical}|${canonicalUnit(unit)}`, display })
      continue
    }
    if (negations.has(token)) {
      items.push({ type: 'negation', canonical: 'negative', display: originalTokens[index] })
    } else if (lateralities.has(token)) {
      items.push({ type: 'laterality', canonical: token, display: originalTokens[index] })
    } else if (timesAndFrequencies.has(token)) {
      items.push({ type: 'time', canonical: token, display: originalTokens[index] })
    } else if (units.has(token)) {
      items.push({ type: 'dose_unit', canonical: canonicalUnit(token), display: originalTokens[index] })
    } else if (isLikelyMedication(token)) {
      items.push({ type: 'medication_or_name', canonical: token, display: originalTokens[index] })
    } else if (
      index > 0 &&
      originalTokens[index].length > 0 && isUpperCase(originalTokens[index][0]) &&
      token.length >= 3 &&
      !commonCapitalizedWords.has(token)
    ) {
      items.push({ type: 'medication_or_name', canonical: token, display: originalTokens[index] })
    }
    index++
  }
  return distinctRecords(items, itemKey)
}

/** Kotlin Int arithmetic (wraps at 32 bits). */
const i32 = (x: number): number => x | 0

function canonicalNumber(parts: string[]): string {
  if (parts.length === 1 && DECIMAL_NUMBER_RE.matches(parts[0])) return parts[0]
  if (parts.includes('point')) return parts.join(' ')
  let total = 0
  let current = 0
  for (const part of parts.filter((it) => it !== 'and')) {
    if (INTEGER_RE.matches(part)) current = i32(current + (toIntOrNull(part) ?? 0))
    else if (numberValues.has(part)) current = i32(current + numberValues.get(part)!)
    else if (part === 'hundred') current = Math.imul(Math.max(1, current), 100)
    else if (part === 'thousand') {
      total = i32(total + Math.imul(Math.max(1, current), 1_000))
      current = 0
    }
  }
  return String(i32(total + current))
}

function canonicalUnit(unit: string | null): string {
  switch (unit) {
    case null: return ''
    case 'milligram': case 'milligrams': return 'mg'
    case 'microgram': case 'micrograms': return 'mcg'
    case 'gram': case 'grams': return 'g'
    case 'milliliter': case 'milliliters': case 'millilitre': case 'millilitres': return 'ml'
    case 'unit': case 'units': return 'unit'
    case 'tablet': case 'tablets': return 'tablet'
    case 'capsule': case 'capsules': return 'capsule'
    case 'puff': case 'puffs': return 'puff'
    case 'drop': case 'drops': return 'drop'
    case 'dose': case 'doses': return 'dose'
    default: return unit
  }
}

function isLikelyMedication(token: string): boolean {
  return token.length >= 6 && medicationSuffixes.some((s) => token.endsWith(s))
}

function criticalItemsMatch(left: CriticalItem, right: CriticalItem): boolean {
  return left.canonical === right.canonical ||
    (left.type === 'medication_or_name' && nearlySameWord(left.canonical, right.canonical))
}

function nearlySameWord(left: string, right: string): boolean {
  if (left === right) return true
  if (left.length < 5 || right.length < 5) return false
  const maxLength = Math.max(left.length, right.length)
  return levenshtein(left, right) <= Math.max(1, Math.trunc(maxLength / 5))
}

function levenshtein(left: string, right: string): number {
  let previous = Array.from({ length: right.length + 1 }, (_, i) => i)
  for (let leftIndex = 0; leftIndex < left.length; leftIndex++) {
    const leftChar = left[leftIndex]
    const current = new Array<number>(right.length + 1).fill(0)
    current[0] = leftIndex + 1
    for (let rightIndex = 0; rightIndex < right.length; rightIndex++) {
      current[rightIndex + 1] = Math.min(
        current[rightIndex] + 1,
        previous[rightIndex + 1] + 1,
        previous[rightIndex] + (leftChar === right[rightIndex] ? 0 : 1),
      )
    }
    previous = current
  }
  return previous[right.length]
}

/**
 * Reference comparison happens only after the first AI call has produced a transcript without
 * seeing the target. Deterministic slot checks prevent a high overall word-match rate from hiding
 * safety-critical changes such as "fifteen" -> "fifty" or "left" -> "right".
 */
export const IntelligibilityComparator = {
  /** Kotlin `internal fun tokenMatchRate`. */
  tokenMatchRate(expected: string, heard: string): number {
    const expectedTokens = comparisonTokens(expected)
    const heardPool = comparisonTokens(heard)
    if (expectedTokens.length === 0) return 0.0
    let matches = 0
    for (const token of expectedTokens) {
      const exact = heardPool.indexOf(token)
      const fuzzy = exact < 0 && token.length >= 6
        ? heardPool.findIndex((candidate) => nearlySameWord(token, candidate))
        : -1
      const index = exact >= 0 ? exact : fuzzy
      if (index >= 0) {
        matches++
        heardPool.splice(index, 1)
      }
    }
    return matches / expectedTokens.length
  },

  /**
   * When [strict] is true the COMFORTABLE bar is raised (comprehensibility 5, word match >= 0.92,
   * no uncertain words). The default keeps the everyday "comfortably understood" bar.
   */
  assess(
    expected: string,
    heard: string,
    uncertainWords: readonly string[],
    comprehensibility: number,
    confidence: number,
    criticalItemsClear = true,
    strict = false,
    openEnded = false,
  ): IntelligibilityAssessment {
    const wordMatch = IntelligibilityComparator.tokenMatchRate(expected, heard)
    const criticalDifferences = IntelligibilityComparator.compareCriticalMeaning(expected, heard, openEnded)
    const unusableTranscript = ktIsBlank(heard) ||
      normalizedTokens(heard).every((it) => UNUSABLE_TRANSCRIPT_TOKENS.has(it))
    const comfortable = strict
      ? comprehensibility >= 5 && wordMatch >= 0.92 && criticalItemsClear && uncertainWords.length === 0
      : comprehensibility >= 4 && wordMatch >= 0.80 && criticalItemsClear && uncertainWords.length <= 1
    let outcome: IntelligibilityOutcome
    if (unusableTranscript || confidence < 0.55 || comprehensibility <= 1) outcome = 'COULD_NOT_ASSESS'
    else if (criticalDifferences.length > 0) outcome = 'CRITICAL_MISMATCH'
    else if (comfortable) outcome = 'COMFORTABLE'
    else outcome = 'EFFORTFUL'
    return intelligibilityAssessment({
      outcome,
      wordMatchRate: wordMatch,
      criticalDifferences: outcome === 'COULD_NOT_ASSESS' ? [] : criticalDifferences.slice(0, 6),
    })
  },

  /**
   * [openEnded] marks a target that only fixes part of the utterance (a cloze phrase, see
   * PhraseBlanks): the frame is still checked, but invented content is not an "added" item.
   */
  compareCriticalMeaning(expected: string, heard: string, openEnded = false): CriticalMeaningDifference[] {
    const expectedItems = extractCriticalItems(expected)
    const heardItems = extractCriticalItems(heard)
    const usedHeard = new Set<number>()
    const differences: CriticalMeaningDifference[] = []

    for (const expectedItem of expectedItems) {
      let exact: number | null = null
      for (let index = 0; index < heardItems.length; index++) {
        if (!usedHeard.has(index) && heardItems[index].type === expectedItem.type &&
          criticalItemsMatch(expectedItem, heardItems[index])) { exact = index; break }
      }
      if (exact !== null) {
        usedHeard.add(exact)
      } else {
        let replacement: number | null = null
        for (let index = 0; index < heardItems.length; index++) {
          if (!usedHeard.has(index) && heardItems[index].type === expectedItem.type) { replacement = index; break }
        }
        if (replacement !== null) usedHeard.add(replacement)
        differences.push({
          type: expectedItem.type,
          expected: expectedItem.display,
          heard: replacement === null ? null : heardItems[replacement].display,
        })
      }
    }

    // An added negation, number, side, or time can reverse meaning just as much as an omission.
    heardItems.forEach((heardItem, index) => {
      if (!openEnded && !usedHeard.has(index)) {
        differences.push({ type: heardItem.type, expected: '(none)', heard: heardItem.display })
      }
    })
    return distinctRecords(differences, diffKey)
  },
}
