// Port of ui/PracticeExperience.kt. Controls which practice entry points are visible. It is
// deliberately a presentation choice, not an account type: switching never deletes or filters the
// learner's history or SRS data. Enum constants are their Kotlin `name`; `storageValue(e)` is the
// persisted setting value (`practice_experience`); companion members sit on the same object.
import { ktTrim } from '@/lib/kt'

export type PracticeExperience = 'ALL_FEATURES' | 'EVERYDAY_ENGLISH' | 'KOREAN_CPX'

const STORAGE_VALUES: Readonly<Record<PracticeExperience, string>> = {
  ALL_FEATURES: 'all_features',
  EVERYDAY_ENGLISH: 'everyday_english',
  KOREAN_CPX: 'korean_cpx',
}

const ENTRIES: readonly PracticeExperience[] = ['ALL_FEATURES', 'EVERYDAY_ENGLISH', 'KOREAN_CPX']

export const PracticeExperience = {
  ALL_FEATURES: 'ALL_FEATURES' as PracticeExperience,
  EVERYDAY_ENGLISH: 'EVERYDAY_ENGLISH' as PracticeExperience,
  /**
   * 한국 의사국시 CPX (한국어): the Korean-language track. Home becomes the CPX station picker
   * and History its own score history; the English tools are hidden, not removed.
   */
  KOREAN_CPX: 'KOREAN_CPX' as PracticeExperience,

  /** `PracticeExperience.entries` in declaration (ordinal) order. */
  entries: ENTRIES,

  /** `experience.storageValue` */
  storageValue(e: PracticeExperience): string {
    return STORAGE_VALUES[e]
  },

  // companion object
  SETTING_KEY: 'practice_experience',

  /** `entries.firstOrNull { it.storageValue == value?.trim()?.lowercase() }` */
  fromStorage(value: string | null | undefined): PracticeExperience | null {
    const v = value == null ? null : ktTrim(value).toLowerCase()
    return ENTRIES.find((it) => STORAGE_VALUES[it] === v) ?? null
  },
}
