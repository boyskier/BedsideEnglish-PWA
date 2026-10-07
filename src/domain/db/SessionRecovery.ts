// Port of db/SessionRecovery.kt (SessionEndReason + SessionRecovery).
import type { SessionEntity } from './Entities'
import { ktIsBlank, ktTrim, parseLocalDateTime } from '@/lib/kt'

/** Why a session row stopped being a live conversation. See SessionRecovery.kt for the rationale. */
export const SessionEndReason = {
  /** Set at draft insert; the process died with the conversation open. */
  IN_PROGRESS: 'in_progress',
  /** Analysis ran and produced feedback. */
  COMPLETED: 'completed',
  /** The learner asked for analysis; the provider call threw. */
  ANALYSIS_FAILED: 'analysis_failed',
  /** The learner chose "Discard without analyzing" (or backed out of a lab). */
  DISCARDED: 'discarded',
  /** The learner chose "Skip analysis, keep the transcript". */
  KEPT_UNANALYZED: 'kept_unanalyzed',
  /** The only two reasons that may raise an unprompted recovery card on Home. */
  RECOVERABLE: new Set<string>(['in_progress', 'analysis_failed']),
} as const

export const SessionRecovery = {
  /** Learner turns below which a session is an abandoned start, not an interrupted attempt. */
  MIN_LEARNER_TURNS: 4,
  /** Duration.ofHours(24) in milliseconds. */
  MAX_AGE_MS: 24 * 60 * 60 * 1000,

  /** LocalDateTime.parse(createdAt.trim(), ISO_LOCAL_DATE_TIME) as local epoch millis, or null. */
  parseCreatedAt(createdAt: string): number | null {
    return parseLocalDateTime(ktTrim(createdAt))
  },

  /** Age of [session] at [now] (local epoch millis), or null if unreadable. May be negative. */
  ageOf(session: Pick<SessionEntity, 'createdAt'>, nowMs: number): number | null {
    const created = SessionRecovery.parseCreatedAt(session.createdAt)
    return created === null ? null : nowMs - created
  },

  isRecoverable(session: SessionEntity, nowMs: number): boolean {
    if (session.deletedAt != null) return false
    if (!ktIsBlank(session.summaryFeedback)) return false
    if (!SessionEndReason.RECOVERABLE.has(session.endReason)) return false
    if (session.learnerTurnCount < SessionRecovery.MIN_LEARNER_TURNS) return false
    const age = SessionRecovery.ageOf(session, nowMs)
    if (age === null) return false
    // Negative age (clock moved backwards) is treated as fresh.
    return age <= SessionRecovery.MAX_AGE_MS
  },

  /** Newest recoverable session, skipping dismissed ids. [sessions] is newest-first. */
  firstRecoverable(sessions: readonly SessionEntity[], dismissedIds: ReadonlySet<number>, nowMs: number): SessionEntity | null {
    return sessions.find((s) => !dismissedIds.has(s.id) && SessionRecovery.isRecoverable(s, nowMs)) ?? null
  },
}
