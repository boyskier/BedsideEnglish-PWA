// Port of analysis/SayItProgressTracker.kt — lightweight phrase-level memory for Say It.
// Intentionally not SRS cards: Say It teaches fixed chunks; only the compact result of an explicit
// AI check is kept locally.
import { JSONObject } from '@/lib/orgjson'
import { formatLocalDate, ktIsNotBlank, ktTrim, parseLocalDate } from '@/lib/kt'
import { isCancellation } from '@/domain/api/JvmExceptions'
import type { IntelligibilityOutcome } from './IntelligibilityAssessment'

export interface SayItPhraseProgress {
  attempts: number
  comfortablePasses: number
  consecutivePasses: number
  lastOutcome: string
  focusWords: string[]
  nextReviewDate: string
  mastered: boolean
}

/** Factory applying the Kotlin data-class defaults. */
export function sayItPhraseProgress(init: Partial<SayItPhraseProgress> = {}): SayItPhraseProgress {
  return {
    attempts: 0,
    comfortablePasses: 0,
    consecutivePasses: 0,
    lastOutcome: '',
    focusWords: [],
    nextReviewDate: '',
    mastered: false,
    ...init,
  }
}

/**
 * The two fields of `SpeakingJudgment` (analysis/SpeakingAttemptJudge.kt, group F) that
 * [SayItProgressTracker.record] reads. Structural, so a full SpeakingJudgment satisfies it.
 */
export interface SayItJudgment {
  outcome: IntelligibilityOutcome
  focusWords: readonly string[]
}

/** java.time.LocalDate.now().toString() in the device's local zone (the Kotlin default argument). */
export function localDateToday(): string {
  const d = new Date()
  const p = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${p(d.getFullYear(), 4)}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** LocalDate.parse(iso) as an epoch day; throws like LocalDate.parse on unparseable text. */
function epochDayOf(iso: string): number {
  const epochDay = parseLocalDate(iso)
  if (epochDay === null) throw new Error(`Text '${iso}' could not be parsed`)
  return epochDay
}

export const SayItProgressTracker = {
  SETTING_KEY: 'say_it_phrase_progress_v1',

  /** Clear takes in a row that finish a phrase. Public so the UI can show progress toward it. */
  PASS_TO_MASTER: 2,

  phraseId(category: string, phrase: string): string {
    return `${ktTrim(category).toLowerCase()}|${ktTrim(phrase).toLowerCase()}`
  },

  read(json: string): Map<string, SayItPhraseProgress> {
    try {
      const root = new JSONObject(ktIsNotBlank(json) ? json : '{}')
      const out = new Map<string, SayItPhraseProgress>()
      for (const id of root.keys()) {
        const value = root.optJSONObject(id)
        if (value === null) continue
        const words = value.optJSONArray('focusWords')
        const focusWords: string[] = []
        if (words !== null) {
          for (let index = 0; index < words.length(); index++) {
            const w = ktTrim(words.optString(index))
            if (ktIsNotBlank(w)) focusWords.push(w)
          }
        }
        out.set(id, {
          attempts: Math.max(value.optInt('attempts', 0), 0),
          comfortablePasses: Math.max(value.optInt('comfortablePasses', 0), 0),
          consecutivePasses: Math.max(value.optInt('consecutivePasses', 0), 0),
          lastOutcome: value.optString('lastOutcome'),
          focusWords,
          nextReviewDate: value.optString('nextReviewDate'),
          mastered: value.optBoolean('mastered', false),
        })
      }
      return out
    } catch (e) {
      if (isCancellation(e)) throw e
      return new Map()
    }
  },

  write(progress: ReadonlyMap<string, SayItPhraseProgress>): string {
    const root = new JSONObject()
    progress.forEach((item, id) => {
      root.put(id, new JSONObject()
        .put('attempts', item.attempts)
        .put('comfortablePasses', item.comfortablePasses)
        .put('consecutivePasses', item.consecutivePasses)
        .put('lastOutcome', item.lastOutcome)
        .put('focusWords', item.focusWords)
        .put('nextReviewDate', item.nextReviewDate)
        .put('mastered', item.mastered))
    })
    return root.toString()
  },

  /**
   * COULD_NOT_ASSESS is deliberately excluded: microphone/noise failures must not become a learner
   * failure. One comfortable attempt returns in 3 days; two in a row completes it and schedules an
   * optional 14-day confidence check. Failed clarity returns on the next visit.
   * [today] is an ISO LocalDate string ("yyyy-MM-dd").
   */
  record(previous: SayItPhraseProgress | null, judgment: SayItJudgment, today: string = localDateToday()): SayItPhraseProgress | null {
    if (judgment.outcome === 'COULD_NOT_ASSESS') return previous
    const old = previous ?? sayItPhraseProgress()
    const passed = judgment.outcome === 'COMFORTABLE'
    const streak = passed ? old.consecutivePasses + 1 : 0
    const mastered = streak >= SayItProgressTracker.PASS_TO_MASTER
    return {
      attempts: old.attempts + 1,
      comfortablePasses: old.comfortablePasses + (passed ? 1 : 0),
      consecutivePasses: streak,
      lastOutcome: judgment.outcome,
      focusWords: passed ? [] : judgment.focusWords.slice(0, 3),
      nextReviewDate: formatLocalDate(epochDayOf(today) + (mastered ? 14 : passed ? 3 : 0)),
      mastered,
    }
  },

  /** Sort due/weak phrases first without hiding the full phrase catalogue. */
  priority(progress: SayItPhraseProgress | null, today: string = localDateToday()): number {
    if (progress === null || progress.attempts === 0) return 2
    if (!progress.mastered && progress.nextReviewDate <= formatLocalDate(epochDayOf(today))) return 0
    if (!progress.mastered) return 1
    return 3
  },
}
