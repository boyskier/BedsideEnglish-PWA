// Port of analysis/FollowUpEvaluation.kt (Android HEAD fbb2da4e; unchanged since a39adacf).
// Keeps Patient Follow-up navigation and final evaluation on one authored task list.
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { coerceIn, ktIsBlank, ktTrim, toDoubleOrNull } from '@/lib/kt'
import { JRegex } from './JRegex'

function isFollowUp(mode: string, caseJson: string): boolean {
  if (mode === 'follow_up') return true
  try {
    return new JSONObject(caseJson).optString('encounter_type') === 'follow_up'
  } catch {
    return false
  }
}

/**
 * Rebuild model checklist output in the exact order and wording used during the live visit.
 * Unknown model rows are discarded and omitted canonical rows become explicit failures.
 */
function canonicalChecklist(caseJson: string, modelResults: JSONArray | null): JSONArray {
  let objectives: string[]
  try {
    const array = new JSONObject(caseJson).optJSONArray('learning_objectives')
    objectives = []
    if (array != null) {
      for (let index = 0; index < array.length(); index++) {
        const s = ktTrim(array.optString(index))
        if (s.length > 0) objectives.push(s)
      }
    }
  } catch {
    objectives = []
  }

  // Legacy/imported follow-up sessions may not have authored objectives.
  if (objectives.length === 0) return normalizedLegacyChecklist(modelResults)

  const returnedByName = new Map<string, JSONObject>()
  if (modelResults != null) {
    for (let index = 0; index < modelResults.length(); index++) {
      const item = modelResults.optJSONObject(index)
      if (item == null) continue
      const name = ktTrim(item.optString('item'))
      const key = checklistKey(name)
      if (key.length > 0 && !returnedByName.has(key)) returnedByName.set(key, item)
    }
  }

  const out = new JSONArray()
  for (const objective of objectives) {
    const returned = returnedByName.get(checklistKey(objective)) ?? null
    const passed = returned != null
      ? (returned.has('passed') ? returned.optBoolean('passed') : returned.optBoolean('elicited'))
      : false
    let evidence: unknown = JSONObject.NULL
    if (returned != null) {
      const ev = returned.opt('evidence')
      if (ev != null && ev !== JSONObject.NULL) evidence = ev
    }
    out.put(
      new JSONObject()
        .put('item', objective)
        .put('required', true)
        .put('passed', passed)
        .put('status', passed ? 'passed' : 'failed')
        .put('evidence', evidence),
    )
  }
  return out
}

/** Required applicable tasks are the denominator; optional tasks are never allowed to dilute it. */
function completeness(checklist: JSONArray | null): number | null {
  const applicable: JSONObject[] = []
  const required: JSONObject[] = []
  if (checklist == null) return null
  for (let index = 0; index < checklist.length(); index++) {
    const item = checklist.optJSONObject(index)
    if (item == null) continue
    if (item.optString('status') === 'not_applicable') continue
    applicable.push(item)
    if (item.optBoolean('required', false)) required.push(item)
  }
  const denominator = required.length === 0 ? applicable : required
  if (denominator.length === 0) return null
  return denominator.filter((it) => it.optBoolean('passed', false)).length / denominator.length
}

/** Only used for historical sessions without a checklist; never permits an invalid percentage. */
function boundedLegacyCompleteness(raw: unknown): number | null {
  let number: number | null
  if (typeof raw === 'number') number = raw
  else if (typeof raw === 'bigint') number = Number(raw)
  else if (typeof raw === 'string') number = toDoubleOrNull(raw)
  else number = null
  if (number == null || !Number.isFinite(number)) return null
  return coerceIn(number > 1.0 ? number / 100.0 : number, 0.0, 1.0)
}

function normalizedLegacyChecklist(modelResults: JSONArray | null): JSONArray {
  const result = new JSONArray()
  if (modelResults == null) return result
  for (let index = 0; index < modelResults.length(); index++) {
    const original = modelResults.optJSONObject(index)
    if (original == null) continue
    const name = ktTrim(original.optString('item'))
    if (name.length === 0) continue
    let status = original.optString('status')
    if (ktIsBlank(status)) {
      status = original.optBoolean('passed', original.optBoolean('elicited')) ? 'passed' : 'failed'
    }
    const passed = status !== 'not_applicable' &&
      original.optBoolean('passed', original.optBoolean('elicited'))
    result.put(
      new JSONObject(original.toString())
        .put('item', name)
        .put('required', status !== 'not_applicable' && original.optBoolean('required', true))
        .put('passed', passed)
        .put('status', status),
    )
  }
  return result
}

const WS = new JRegex('\\s+')

/** Tolerate casing and whitespace drift without fuzzy-matching a different clinical task. */
function checklistKey(value: string): string {
  return WS.replace(ktTrim(value).toLowerCase(), ' ')
}

export const FollowUpEvaluation = {
  isFollowUp,
  canonicalChecklist,
  completeness,
  boundedLegacyCompleteness,
}
