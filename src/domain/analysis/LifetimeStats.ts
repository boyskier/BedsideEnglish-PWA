// Port of analysis/LifetimeStats.kt — all-time practice totals (sessions, minutes, streak).
// Kotlin reads LocalDate.now() internally; here `today` (an epoch day) is an injectable parameter
// that defaults to the system clock's local date, so the behavior is unchanged for callers.
import type { SessionEntity } from '@/domain/db/Entities'
import { parseLocalDate } from '@/lib/kt'
import { javaMathRound } from './KtStringCompat'

export interface LifetimeStats {
  sessions: number
  minutes: number
  streak: number
  mastered: number
}

export function lifetimeStats(sessions: number, minutes: number, streak: number, mastered: number): LifetimeStats {
  return { sessions, minutes, streak, mastered }
}

/** LocalDate.now() in the system default time zone, as an epoch day. */
export function localTodayEpochDay(nowMs: number = Date.now()): number {
  const d = new Date(nowMs)
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000)
}

function analyzedNonDeleted(sessions: readonly SessionEntity[]): SessionEntity[] {
  return sessions.filter((it) => it.rawClaudeResponse != null && it.rawClaudeResponse.length > 0 && it.deletedAt == null)
}

/** LocalDate.parse(createdAt.take(10)) as an epoch day, or null on DateTimeParseException. */
function localDateOf(createdAt: string): number | null {
  return parseLocalDate(createdAt.slice(0, 10))
}

/** Count consecutive calendar days (local time) with at least one completed session. */
function computeStreak(sessions: readonly SessionEntity[], today: number = localTodayEpochDay()): number {
  const dates = new Set<number>()
  for (const s of analyzedNonDeleted(sessions)) {
    const d = localDateOf(s.createdAt)
    if (d !== null) dates.add(d)
  }
  if (dates.size === 0) return 0

  let check = dates.has(today) ? today : today - 1
  let streak = 0
  while (dates.has(check)) {
    streak++
    check = check - 1
  }
  return streak
}

/** True if at least one analyzed session was completed today (local time). */
function hasSessionToday(sessions: readonly SessionEntity[], today: number = localTodayEpochDay()): boolean {
  return analyzedNonDeleted(sessions).some((it) => localDateOf(it.createdAt) === today)
}

/** Sessions that completed full analysis (for the home stats). */
function totalSessionsAnalyzed(sessions: readonly SessionEntity[]): number {
  return sessions.filter((it) => it.rawClaudeResponse != null && it.rawClaudeResponse.length > 0).length
}

function computeLifetimeStats(
  sessions: readonly SessionEntity[],
  masteredCount: number,
  today: number = localTodayEpochDay(),
): LifetimeStats {
  const analyzed = analyzedNonDeleted(sessions)
  let totalSeconds = 0
  for (const s of analyzed) totalSeconds = (totalSeconds + s.durationSeconds) | 0 // Int sumOf wraps
  return lifetimeStats(
    analyzed.length,
    javaMathRound(totalSeconds / 60.0),
    computeStreak(sessions, today),
    masteredCount,
  )
}

export const LifetimeStatsEngine = {
  computeStreak,
  hasSessionToday,
  totalSessionsAnalyzed,
  computeLifetimeStats,
}
