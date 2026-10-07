// Port of ui/EncounterCaseTags.kt — learner-owned labels for bundled Patient Encounter cases,
// stored in one portable preference string.
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { ktIsBlank } from '@/lib/kt'

/** EncounterCaseTags.kt:7 — enum with `storageValue`; `ordinal` is the declaration index. */
export const EncounterCaseTag = {
  FAVORITE: { name: 'FAVORITE', ordinal: 0, storageValue: 'favorite' },
  TODO: { name: 'TODO', ordinal: 1, storageValue: 'todo' },
  DIFFICULT: { name: 'DIFFICULT', ordinal: 2, storageValue: 'difficult' },
} as const
export type EncounterCaseTag = (typeof EncounterCaseTag)[keyof typeof EncounterCaseTag]

/** `EncounterCaseTag.entries` */
export const EncounterCaseTagEntries: readonly EncounterCaseTag[] = [
  EncounterCaseTag.FAVORITE, EncounterCaseTag.TODO, EncounterCaseTag.DIFFICULT,
]

/** EncounterCaseTags.kt:13 — `EncounterCaseTag.fromStorage(value)` */
export function encounterCaseTagFromStorage(value: string): EncounterCaseTag | null {
  return EncounterCaseTagEntries.find((it) => it.storageValue === value) ?? null
}

export type EncounterCaseTagsByCase = ReadonlyMap<string, ReadonlySet<EncounterCaseTag>>

/** EncounterCaseTags.kt:23 */
export const EncounterCaseTagStore = {
  SETTING_KEY: 'encounter_case_tags',

  /** EncounterCaseTags.kt:26 — unknown or malformed entries are ignored. */
  decode(raw: string): Map<string, Set<EncounterCaseTag>> {
    let root: JSONObject
    try {
      root = new JSONObject(raw)
    } catch {
      return new Map()
    }
    const out = new Map<string, Set<EncounterCaseTag>>()
    for (const caseId of root.keys()) {
      if (ktIsBlank(caseId)) continue
      const values = root.optJSONArray(caseId)
      if (values === null) continue
      const tags = new Set<EncounterCaseTag>()
      for (let index = 0; index < values.length(); index++) {
        const tag = encounterCaseTagFromStorage(values.optString(index))
        if (tag !== null) tags.add(tag)
      }
      if (tags.size > 0) out.set(caseId, tags)
    }
    return out
  },

  /** EncounterCaseTags.kt:46 — cases sorted by id (String natural order), tags by ordinal. */
  encode(tagsByCase: EncounterCaseTagsByCase): string {
    const root = new JSONObject()
    const sortedIds = [...tagsByCase.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    for (const caseId of sortedIds) {
      const tags = tagsByCase.get(caseId)!
      if (!ktIsBlank(caseId) && tags.size > 0) {
        root.put(
          caseId,
          new JSONArray([...tags].sort((a, b) => a.ordinal - b.ordinal).map((it) => it.storageValue)),
        )
      }
    }
    return root.toString()
  },

  /** EncounterCaseTags.kt:59 */
  toggle(tagsByCase: EncounterCaseTagsByCase, caseId: string, tag: EncounterCaseTag): EncounterCaseTagsByCase {
    if (ktIsBlank(caseId)) return tagsByCase
    const nextTags = new Set(tagsByCase.get(caseId) ?? [])
    if (nextTags.has(tag)) nextTags.delete(tag)
    else nextTags.add(tag)
    const next = new Map<string, ReadonlySet<EncounterCaseTag>>(tagsByCase)
    if (nextTags.size === 0) next.delete(caseId)
    else next.set(caseId, new Set(nextTags))
    return new Map(next)
  },
}
