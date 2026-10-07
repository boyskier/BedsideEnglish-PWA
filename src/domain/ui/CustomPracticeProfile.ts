// Port of `CustomPracticeProfile` (ui/MainViewModel.kt:7189) and its kotlinx.serialization codec as
// MainViewModel.getSavedCustomProfiles / saveCustomProfile use it: default `Json` configuration, so
// properties still at their default value are NOT encoded (encodeDefaults = false), and decoding is
// strict — an unknown key, a missing name/persona, a non-string value or malformed JSON fails the
// whole list, which the ViewModel turns into an empty list.

export const CUSTOM_PRACTICE_PROFILES_KEY = 'custom_practice_profiles'

export interface CustomPracticeProfile {
  name: string
  persona: string
  evalTemplate: string
  analysisDomain: string
  customCriteria: string
}

const DEFAULTS = { evalTemplate: 'diagnostic_clinical_english', analysisDomain: 'clinical', customCriteria: '' } as const
const FIELDS = ['name', 'persona', 'evalTemplate', 'analysisDomain', 'customCriteria'] as const

export function customPracticeProfile(init: Pick<CustomPracticeProfile, 'name' | 'persona'> & Partial<CustomPracticeProfile>): CustomPracticeProfile {
  return { ...DEFAULTS, ...init }
}

/** `Json.decodeFromString<List<CustomPracticeProfile>>(raw)`; throws on anything kotlinx rejects. */
export function decodeCustomPracticeProfilesStrict(raw: string): CustomPracticeProfile[] {
  const parsed: unknown = JSON.parse(raw)
  if (!Array.isArray(parsed)) throw new Error('Expected a JSON array of CustomPracticeProfile')
  return parsed.map((item) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new Error('Expected a CustomPracticeProfile object')
    const obj = item as Record<string, unknown>
    for (const key of Object.keys(obj)) {
      if (!(FIELDS as readonly string[]).includes(key)) throw new Error(`Encountered an unknown key '${key}'`)
    }
    const read = (key: (typeof FIELDS)[number], fallback?: string): string => {
      if (!(key in obj)) {
        if (fallback === undefined) throw new Error(`Field '${key}' is required`)
        return fallback
      }
      const v = obj[key]
      if (typeof v !== 'string') throw new Error(`Expected a string for '${key}'`)
      return v
    }
    return {
      name: read('name'),
      persona: read('persona'),
      evalTemplate: read('evalTemplate', DEFAULTS.evalTemplate),
      analysisDomain: read('analysisDomain', DEFAULTS.analysisDomain),
      customCriteria: read('customCriteria', DEFAULTS.customCriteria),
    }
  })
}

/** MainViewModel.kt:2046 — any failure reads as "no saved profiles". */
export function decodeCustomPracticeProfiles(raw: string): CustomPracticeProfile[] {
  try {
    return decodeCustomPracticeProfilesStrict(raw)
  } catch {
    return []
  }
}

/** `Json.encodeToString(list)`: declaration order, default-valued properties omitted. */
export function encodeCustomPracticeProfiles(profiles: readonly CustomPracticeProfile[]): string {
  return JSON.stringify(profiles.map((p) => {
    const out: Record<string, string> = { name: p.name, persona: p.persona }
    if (p.evalTemplate !== DEFAULTS.evalTemplate) out.evalTemplate = p.evalTemplate
    if (p.analysisDomain !== DEFAULTS.analysisDomain) out.analysisDomain = p.analysisDomain
    if (p.customCriteria !== DEFAULTS.customCriteria) out.customCriteria = p.customCriteria
    return out
  }))
}
