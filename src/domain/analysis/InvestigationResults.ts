// Port of analysis/InvestigationResults.kt (Android HEAD fbb2da4e; unchanged since a39adacf).
// Optional case-data bridge for pre-encounter results and deterministic result-release events.
// Never asks an AI to invent a value; invalid or incomplete authored rows are omitted.
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { distinctBy, ifBlank, ktIsNotBlank, ktTrim } from '@/lib/kt'
import { JRegex, regexEscape } from './JRegex'

/** One authored, learner-visible result. */
export interface ClinicalResult {
  readonly id: string
  readonly test: string
  readonly value: string
  readonly unit: string
  readonly referenceRange: string
  readonly flag: string
  readonly specimen: string
  readonly collectedAt: string
  readonly note: string
}

export function clinicalResult(init: Partial<ClinicalResult> & { id: string; test: string; value: string }): ClinicalResult {
  return {
    id: init.id,
    test: init.test,
    value: init.value,
    unit: init.unit ?? '',
    referenceRange: init.referenceRange ?? '',
    flag: init.flag ?? '',
    specimen: init.specimen ?? '',
    collectedAt: init.collectedAt ?? '',
    note: init.note ?? '',
  }
}

/** A result bundle that becomes available after the learner orders one of [orderTerms]. */
export interface InvestigationEvent {
  readonly id: string
  readonly title: string
  readonly orderTerms: readonly string[]
  readonly results: readonly ClinicalResult[]
  readonly availabilityMessage: string
}

const ACTION = 'order|obtain|check|run|send|draw|request|perform|repeat|arrange'
const PLANNED_ACTION = `${ACTION}|get|do|take`

const ifEmpty = <T>(xs: T[], fallback: () => T[]): T[] => (xs.length === 0 ? fallback() : xs)

function parseAvailableResults(caseJson: string): ClinicalResult[] {
  try {
    const root = new JSONObject(ifBlank(caseJson, () => '{}'))
    return parseResultArray(root.optJSONArray('available_results'), 'available')
  } catch {
    return []
  }
}

function parseEvents(caseJson: string): InvestigationEvent[] {
  try {
    const root = new JSONObject(ifBlank(caseJson, () => '{}'))
    const array = root.optJSONArray('investigation_events')
    if (array == null) return []
    const out: InvestigationEvent[] = []
    for (let index = 0; index < array.length(); index++) {
      const item = array.optJSONObject(index)
      if (item == null) continue
      const id = ktTrim(item.optString('id'))
      const title = ktTrim(item.optString('title'))
      const terms = [...new Set(
        ifEmpty(ifEmpty(stringList(item.optJSONArray('order_terms')), () => stringList(item.optJSONArray('aliases'))), () => [title])
          .map(normalizeTerm)
          .filter((it) => it.length >= 2),
      )]
      const results = parseResultArray(item.optJSONArray('results'), id.length === 0 ? `event_${index}` : id)
      if (id.length === 0 || title.length === 0 || terms.length === 0 || results.length === 0) continue
      out.push({
        id,
        title,
        orderTerms: terms,
        results,
        availabilityMessage: ktTrim(item.optString('availability_message')),
      })
    }
    return distinctBy(out, (it) => it.id)
  } catch {
    return []
  }
}

/** Return every newly ordered event in authoring order. No network or model call is involved. */
function detectOrders(
  learnerTurn: string,
  events: readonly InvestigationEvent[],
  alreadyTriggeredIds: ReadonlySet<string> = new Set(),
): InvestigationEvent[] {
  const text = normalizeText(learnerTurn)
  if (text.length === 0) return []
  return events.filter((event) =>
    !alreadyTriggeredIds.has(event.id) && event.orderTerms.some((term) =>
      orderedTermRegex(term).some((it) => it.containsMatchIn(text))))
}

function valueWithUnit(result: ClinicalResult): string {
  return [result.value, result.unit].filter((it) => ktIsNotBlank(it)).join(' ')
}

function parseResultArray(array: JSONArray | null, parentId: string): ClinicalResult[] {
  if (array == null) return []
  const out: ClinicalResult[] = []
  for (let index = 0; index < array.length(); index++) {
    const item = array.optJSONObject(index)
    if (item == null) continue
    const test = ktTrim(item.optString('test'))
    const value = ktTrim(item.optString('value'))
    if (test.length === 0 || value.length === 0) continue
    const rawId = ktTrim(item.optString('id'))
    out.push(clinicalResult({
      id: rawId.length === 0 ? `${parentId}_${index}` : rawId,
      test,
      value,
      unit: ktTrim(item.optString('unit')),
      referenceRange: ktTrim(item.optString('reference_range')),
      flag: ktTrim(item.optString('flag')).toLowerCase(),
      specimen: ktTrim(item.optString('specimen')),
      collectedAt: ktTrim(item.optString('collected_at')),
      note: ktTrim(item.optString('note')),
    }))
  }
  return distinctBy(out, (it) => it.id)
}

function stringList(array: JSONArray | null): string[] {
  if (array == null) return []
  const out: string[] = []
  for (let index = 0; index < array.length(); index++) {
    const s = ktTrim(array.optString(index))
    if (s.length > 0) out.push(s)
  }
  return out
}

const NOT_ORDER_CHARS = new JRegex("[^a-z0-9+./' -]+")
const WS = new JRegex('\\s+')

function normalizeText(value: string): string {
  let v = value.toLowerCase().split('’').join("'")
  v = NOT_ORDER_CHARS.replace(v, ' ')
  v = WS.replace(v, ' ')
  return ktTrim(v)
}

function normalizeTerm(value: string): string {
  return normalizeText(value)
}

/** High-precision spoken-order shapes (see Kotlin doc: broad verbs only inside a first-person plan). */
function orderedTermRegex(term: string): JRegex[] {
  const target = regexEscape(term)
  const gap = "(?:\\s+[a-z0-9+./'-]+[,.]?){0,8}\\s+"
  const options = { ignoreCase: true }
  return [
    new JRegex(
      "\\b(?:i(?:'d| would) like to|i(?:'ll| will)|we(?:'ll| will)|" +
        "let's|lets|let us|i (?:need|want) to|we (?:need|want) to|" +
        `i think we should|we should|we must)\\s+(?:${PLANNED_ACTION})\\b${gap}` +
        `(?<![a-z0-9])${target}(?![a-z0-9])`,
      options,
    ),
    new JRegex(
      `(?:^|[.!?]\\s+|\\bplease\\s+)\\s*(?:${ACTION})\\b${gap}` +
        `(?<![a-z0-9])${target}(?![a-z0-9])`,
      options,
    ),
    new JRegex(
      `\\b(?:can|could|would) (?:we|you)\\s+(?:please\\s+)?(?:${PLANNED_ACTION})\\b${gap}` +
        `(?<![a-z0-9])${target}(?![a-z0-9])`,
      options,
    ),
    new JRegex(
      `(?<![a-z0-9])${target}(?![a-z0-9])(?:\\s+\\w+[,.]?){0,3}\\s+` +
        '(?:please|now|stat|as soon as possible)\\b',
      options,
    ),
  ]
}

export const InvestigationResults = {
  parseAvailableResults,
  parseEvents,
  detectOrders,
  valueWithUnit,
}
