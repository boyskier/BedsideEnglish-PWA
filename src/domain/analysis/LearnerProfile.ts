// Port of analysis/LearnerProfile.kt — distills the learner's saved corrections (error_items)
// into a compact, prompt-ready English profile, reusing MistakeGenomeEngine's weighting.
import type { ErrorItemEntity } from '@/domain/db/Entities'
import { distinctBy, ktIsNotBlank, ktTrim } from '@/lib/kt'
import { MistakeGenomeEngine } from './MistakeGenome'
import { ktTrimEnd } from './ktText'

const MAX_RECURRING_CORRECTIONS = 6

/** Kotlin `List.take(n)`: IllegalArgumentException for a negative count. */
function take<T>(xs: readonly T[], n: number): T[] {
  if (n < 0) {
    const e = new Error(`Requested element count ${n} is less than zero.`)
    e.name = 'IllegalArgumentException'
    throw e
  }
  return xs.slice(0, n)
}

export const LearnerProfile = {
  /**
   * Build the profile block: a short human-readable string for an LLM prompt. With no confirmed
   * correction history yet, returns an "early learner" note instead of inventing weak spots.
   */
  distill(errorItems: readonly ErrorItemEntity[], maxRecurring: number = MAX_RECURRING_CORRECTIONS): string {
    const genome = MistakeGenomeEngine.buildMistakeGenome(errorItems)
    if (genome.totalItems === 0) {
      return 'LEARNER ENGLISH PROFILE: No saved corrections yet — this is an early session. ' +
        "Focus on encouraging fluent output and modeling natural phrasing; don't invent weaknesses."
    }

    let lines = 'LEARNER ENGLISH PROFILE (from their own saved corrections):\n'

    const topCategories = take(genome.topCategories, 4).map((it) => it.label).join(', ')
    if (ktIsNotBlank(topCategories)) {
      lines += '- Recurring error types: ' + topCategories + '\n'
    }

    // Stubborn items first; top up with any other still-active corrections.
    const recurring = take(
      distinctBy([...genome.stubbornItems, ...errorItems.filter((it) => it.state !== 'mastered')], (it) => it.key)
        .filter((it) => ktIsNotBlank(it.original) && ktIsNotBlank(it.corrected)),
      maxRecurring,
    )
    if (recurring.length > 0) {
      lines += '- Corrections that keep recurring:\n'
      for (const item of recurring) {
        lines += '    "' + ktTrim(item.original) + '" → "' + ktTrim(item.corrected) + '"'
        if (item.lapses > 0) lines += `  (relapsed ${item.lapses}×)`
        lines += '\n'
      }
    }

    if (genome.masteredItems > 0) {
      lines += '- Already improving / mastered: ' + genome.masteredItems +
        " corrections — acknowledge progress, don't re-drill these.\n"
    }

    lines += '- This session: prioritize the recurring items above. When the learner repeats one ' +
      'out loud, model the natural phrasing and have them say it again correctly — one fix at a time.'
    return ktTrimEnd(lines)
  },
}
