// Port of ui/SessionCompletionOwnership.kt — pure race guards shared by the session finisher
// and its host screen.
//
// Kotlin generations are `Long`. The PWA passes JS numbers at runtime; `bigint` is accepted so
// the full Long range (Long.MIN_VALUE / MAX_VALUE, which a double cannot tell apart from its
// neighbours) compares exactly, as the port-contract golden cases require.

export const SessionCompletionOwnership = {
  /** SessionCompletionOwnership.kt:5 */
  stillOwnsUi(finishingGeneration: number | bigint, currentGeneration: number | bigint): boolean {
    return finishingGeneration === currentGeneration
  },

  /** SessionCompletionOwnership.kt:8 */
  shouldPresentFeedback(hasEvaluation: boolean, hasActiveSession: boolean): boolean {
    return hasEvaluation && !hasActiveSession
  },
}
