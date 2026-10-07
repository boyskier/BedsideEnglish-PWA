// Port of analysis/PronunciationProgressTracker.kt — bounded local outcome log for weekly progress.
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { ifBlank } from '@/lib/kt'
import { PronunciationEvidencePolicy } from './PronunciationEvidencePolicy'
import { ktDoubleToInt } from './KtStringCompat'

/** Bounded, local-only outcome log used for weekly pronunciation progress calculations. */
export interface PronunciationProgressSummary {
  attempts: number
  passed: number
  focusPattern: string | null
  readonly passRatePercent: number
}

export function pronunciationProgressSummary(attempts: number, passed: number, focusPattern: string | null): PronunciationProgressSummary {
  return {
    attempts,
    passed,
    focusPattern,
    get passRatePercent() { return this.attempts === 0 ? 0 : ktDoubleToInt((this.passed * 100.0) / this.attempts) },
  }
}

const MAX_EVENTS = 200

function parseOrEmpty(existingJson: string): JSONArray {
  try {
    return new JSONArray(ifBlank(existingJson, () => '[]'))
  } catch {
    return new JSONArray()
  }
}

function append(existingJson: string, timestamp: string, category: string, target: string, passed: boolean): string {
  const old = parseOrEmpty(existingJson)
  const all: JSONObject[] = []
  for (let i = 0; i < old.length(); i++) {
    const o = old.optJSONObject(i)
    if (o !== null) all.push(o)
  }
  all.push(new JSONObject()
    .put('timestamp', timestamp)
    .put('pattern', PronunciationEvidencePolicy.pattern(category))
    .put('target', target.slice(0, 120))
    .put('passed', passed))
  // takeLast(MAX_EVENTS)
  return new JSONArray(all.slice(Math.max(0, all.length - MAX_EVENTS))).toString()
}

function summarize(existingJson: string, sinceTimestamp: string): PronunciationProgressSummary {
  const events = parseOrEmpty(existingJson)
  let attempts = 0
  let passed = 0
  const failedByPattern = new Map<string, number>()
  for (let i = 0; i < events.length(); i++) {
    const event = events.optJSONObject(i)
    if (event === null) continue
    // String.compareTo: UTF-16 code unit order, same as JS relational operators on strings.
    if (event.optString('timestamp') < sinceTimestamp) continue
    attempts += 1
    if (event.optBoolean('passed')) {
      passed += 1
    } else {
      const pattern = ifBlank(event.optString('pattern'), () => 'other')
      failedByPattern.set(pattern, (failedByPattern.get(pattern) ?? 0) + 1)
    }
  }
  // maxWithOrNull(compareBy(value).thenBy(key)): the first maximal entry wins, and a later entry
  // replaces it only when it compares strictly greater.
  let focus: [string, number] | null = null
  for (const entry of failedByPattern) {
    if (focus === null) { focus = entry; continue }
    const byValue = entry[1] - focus[1]
    const cmp = byValue !== 0 ? byValue : (entry[0] < focus[0] ? -1 : entry[0] > focus[0] ? 1 : 0)
    if (cmp > 0) focus = entry
  }
  return pronunciationProgressSummary(attempts, passed, focus === null ? null : focus[0])
}

export const PronunciationProgressTracker = {
  MAX_EVENTS,
  append,
  summarize,
}
