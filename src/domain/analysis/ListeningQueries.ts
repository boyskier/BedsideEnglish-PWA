// Port of analysis/ListeningQueries.kt — spaced-repetition scheduling for Listening Lab drill
// attempts. Pure computation; the DB read (previous interval) and write stay in Repository.
//
// Not ported upstream either: listening_queries.py's explicit unaided/assisted override branch.

export interface ComputedAttempt {
  detailsCorrect: number
  detailsTotal: number
  assistance: boolean
  unaidedAccuracy: number | null
  unaidedCorrect: number | null
  unaidedTotal: number | null
  assistedAccuracy: number | null
  assistedCorrect: number | null
  assistedTotal: number | null
  answerPhase: string
  firstPass: boolean
  intervalDays: number
}

export const ListeningQueries = {
  INTERVAL_LADDER: [1, 3, 7, 14, 30] as readonly number[],

  /** ListeningQueries.kt:16 */
  nextIntervalDays(previousIntervalDays: number | null, unaidedAccuracy: number | null, firstPass: boolean): number {
    const previous = previousIntervalDays ?? 1
    if (unaidedAccuracy == null) return 1
    if (unaidedAccuracy < 0.75) return 1
    if (unaidedAccuracy < 1.0 || !firstPass) return Math.min(3, previous)
    for (const interval of ListeningQueries.INTERVAL_LADDER) {
      if (interval > previous) return interval
    }
    return ListeningQueries.INTERVAL_LADDER[ListeningQueries.INTERVAL_LADDER.length - 1]
  },

  /** ListeningQueries.kt:42 (named arguments with the Kotlin defaults). */
  computeAttempt(args: {
    detailsCorrect: number
    detailsTotal: number
    replayCount?: number
    cleanReplayCount?: number
    revealCount?: number
    repairCount?: number
    firstPassCorrectClaim?: boolean
    previousIntervalDays?: number | null
  }): ComputedAttempt {
    const replayCount = args.replayCount ?? 0
    const cleanReplayCount = args.cleanReplayCount ?? 0
    const revealCount = args.revealCount ?? 0
    const repairCount = args.repairCount ?? 0
    const firstPassCorrectClaim = args.firstPassCorrectClaim ?? true
    const previousIntervalDays = args.previousIntervalDays ?? null

    const total = Math.max(0, args.detailsTotal)
    const correct = Math.max(0, Math.min(total, args.detailsCorrect))
    const accuracy = total > 0 ? correct / total : 0.0
    const assistance = replayCount > 0 || cleanReplayCount > 0 || revealCount > 0 || repairCount > 0

    let unaidedAccuracy: number | null
    let unaidedCorrect: number | null
    let unaidedTotal: number | null
    let assistedAccuracy: number | null
    let assistedCorrect: number | null
    let assistedTotal: number | null
    if (assistance) {
      unaidedAccuracy = null
      unaidedCorrect = null
      unaidedTotal = null
      assistedAccuracy = accuracy
      assistedCorrect = correct
      assistedTotal = total
    } else {
      unaidedAccuracy = accuracy
      unaidedCorrect = correct
      unaidedTotal = total
      assistedAccuracy = null
      assistedCorrect = null
      assistedTotal = null
    }
    const answerPhase = unaidedAccuracy != null ? 'unaided' : 'assisted'
    const firstPass = firstPassCorrectClaim && unaidedAccuracy === 1.0 && !assistance
    const intervalDays = ListeningQueries.nextIntervalDays(previousIntervalDays, unaidedAccuracy, firstPass)
    return {
      detailsCorrect: correct,
      detailsTotal: total,
      assistance,
      unaidedAccuracy,
      unaidedCorrect,
      unaidedTotal,
      assistedAccuracy,
      assistedCorrect,
      assistedTotal,
      answerPhase,
      firstPass,
      intervalDays,
    }
  },
}
