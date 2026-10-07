// Port of analysis/SrsEngine.kt (group B2-srs).
//
// Spaced-repetition ingestion of corrections and the "Practice My Mistakes" review update.
//
// Seams (Android -> PWA):
//  - `Repository` (Room) -> [SrsRepositoryPort]: exactly the four calls SrsEngine makes. The data
//    layer (group J, src/domain/db/Repository.ts) implements it over IndexedDB; insertErrorItem
//    must keep Room's OnConflictStrategy.REPLACE semantics (AppDao.kt:243).
//  - `Date()` -> an injectable clock ([SrsClock], epoch millis; default Date.now).
//  - `Calendar.getInstance()` (default time zone) -> JS Date local-time arithmetic, so adding days
//    keeps the local wall-clock time across DST exactly like Calendar.add(DAY_OF_YEAR, n).
//  - `CancellationException` is rethrown in Kotlin; the JS analogue of coroutine cancellation is an
//    `AbortError`, which is rethrown the same way. Every other exception is swallowed as in Kotlin.
import type { ErrorItemEntity } from '@/domain/db/Entities'
import { errorItemEntity } from '@/domain/db/Entities'
import { ErrorIdentity } from '@/domain/db/ErrorIdentity'
import { ktIsBlank, ktTrim } from '@/lib/kt'
import type { DebriefCorrection } from './DebriefEngine'
import type { KMap } from './ktText'
import { mapGet } from './SessionMapper'
import type { ReviewTarget } from './ReviewBuilder'

/** The Repository calls SrsEngine makes (Repository.kt:126-129). */
export interface SrsRepositoryPort {
  getAllErrorItemsList(): Promise<ErrorItemEntity[]>
  getErrorItemByKey(key: string): Promise<ErrorItemEntity | null>
  insertErrorItem(errorItem: ErrorItemEntity): Promise<unknown>
  updateErrorItem(errorItem: ErrorItemEntity): Promise<unknown>
}

/** Wall clock in epoch milliseconds (Kotlin `Date()`). */
export type SrsClock = () => number

const defaultClock: SrsClock = () => Date.now()

const INVISIBLE = /[﻿​]/g

function isCancellation(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'AbortError'
}

const pad = (n: number, w = 2): string => String(n).padStart(w, '0')

/** SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US) in UTC. */
function isoFormat(ms: number): string {
  const d = new Date(ms)
  const y = d.getUTCFullYear()
  // SimpleDateFormat 'yyyy' prints the year-of-era (no sign; BC years count from 1).
  const yoe = y <= 0 ? 1 - y : y
  return `${pad(yoe, 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}Z`
}

/**
 * isoFormat.parse for the texts this object feeds it (its own [isoFormat] output). Any text it
 * cannot read falls back to "now", like the Kotlin catch -> Date().
 */
function isoParse(text: string): number | null {
  const m = /^(\d{4,})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z/.exec(text)
  if (!m) return null
  const ms = Date.UTC(0, 0, 1, +m[4], +m[5], +m[6])
  const d = new Date(ms)
  d.setUTCFullYear(+m[1], +m[2] - 1, +m[3])
  const t = d.getTime()
  return Number.isNaN(t) ? null : t
}

function nowIso(clock: SrsClock): string {
  return isoFormat(clock())
}

/** SrsEngine.kt:27 addDays — capped at 365 days, day arithmetic in the default time zone. */
function addDays(isoDate: string, days: number, clock: SrsClock): string {
  const cappedDays = Math.min(days, 365)
  let date: number
  try {
    date = isoParse(isoDate) ?? clock()
  } catch (e) {
    if (isCancellation(e)) throw e
    date = clock()
  }
  const cal = new Date(date)
  cal.setDate(cal.getDate() + cappedDays)
  return isoFormat(cal.getTime())
}

export const SrsEngine = {
  // config.py's SRS tunables (SRS_INTERVALS / SRS_MASTERY_STREAK), shared with MainViewModel's
  // explicit review schedules.
  SRS_INTERVALS: [1, 3, 7, 14, 30] as readonly number[],
  MASTERY_STREAK: 3,

  /**
   * SrsEngine.kt:44 ingestCorrections. sessionId is nullable so a correction can be captured with
   * no owning session (the standalone home-screen English coach).
   */
  async ingestCorrections(
    corrections: readonly DebriefCorrection[],
    sessionId: number | null,
    repository: SrsRepositoryPort,
    clock: SrsClock = defaultClock,
  ): Promise<Set<string>> {
    const keys = new Set<string>()
    if (corrections.length === 0) return keys

    const existingItems = await repository.getAllErrorItemsList()

    for (const c of corrections) {
      const corrected = ktTrim(c.corrected.replace(INVISIBLE, ''))
      const original = ktTrim(c.original.replace(INVISIBLE, ''))
      if (corrected.length === 0) continue

      try {
        // Find fuzzy match
        const bestKey = ErrorIdentity.bestMatch(corrected, original, c.category, existingItems)

        if (bestKey != null) {
          // Update existing
          const existing = await repository.getErrorItemByKey(bestKey)
          if (existing != null) {
            const updated: ErrorItemEntity = {
              ...existing,
              seenCount: (existing.seenCount + 1) | 0,
              absentStreak: 0,
              lastSeen: nowIso(clock),
              lastSessionId: sessionId,
            }
            await repository.updateErrorItem(updated)
            keys.add(bestKey)
          }
        } else {
          // Create new
          const newKey = ErrorIdentity.normalize(corrected)
          const newItem = errorItemEntity({
            key: newKey,
            category: c.category.length === 0 ? 'other' : c.category,
            original,
            corrected,
            explanation: ktTrim(c.explanation),
            state: 'new',
            seenCount: 1,
            correctStreak: 0,
            intervalDays: 1,
            dueAt: addDays(nowIso(clock), 1, clock),
            firstSeen: nowIso(clock),
            lastSeen: nowIso(clock),
            lastSessionId: sessionId,
            absentStreak: 0,
            lapses: 0,
            domain: 'clinical',
          })
          await repository.insertErrorItem(newItem)
          keys.add(newKey)
        }
      } catch (e) {
        if (isCancellation(e)) throw e
        // Ignore
      }
    }
    return keys
  },

  /**
   * SrsEngine.kt:113 updateAfterReview — port of srs_engine.py's `update_after_review`. A
   * checklist result is matched by the quoted improved form inside the item text, then by
   * position; an item with no verdict is left untouched (a parsing miss is never a failure).
   */
  async updateAfterReview(
    checklistResults: readonly KMap[],
    targets: readonly ReviewTarget[],
    repository: SrsRepositoryPort,
    clock: SrsClock = defaultClock,
  ): Promise<void> {
    if (targets.length === 0) return

    try {
      for (let i = 0; i < targets.length; i++) {
        const t = targets[i]
        const key = t.key
        if (key == null || ktIsBlank(key)) continue
        let met: boolean | null = null

        if (i < checklistResults.length) {
          const resultItem = checklistResults[i]
          const rawText = mapGet(resultItem, 'item')
          const text = typeof rawText === 'string' ? rawText : ''

          let quoteCount = 0
          for (const ch of text) if (ch === '"') quoteCount++
          if (quoteCount >= 2) {
            const inner = text.split('"')[1]
            if (ErrorIdentity.normalize(inner) === ErrorIdentity.normalize(t.corrected)) {
              met = SrsEngine.reviewVerdict(resultItem)
            }
          } else if (!ktIsBlank(text)) {
            met = SrsEngine.reviewVerdict(resultItem)
          }
        }

        if (met !== null) {
          const existing = await repository.getErrorItemByKey(key)
          if (existing != null && existing.domain === 'clinical') {
            // Same schedule as submitSrsAnswer: the SM-2-lite ladder, mastery at streak 3,
            // lapse back to a 1-day interval. Any graded review also counts as "seen".
            let updated: ErrorItemEntity
            if (met) {
              const newStreak = (existing.correctStreak + 1) | 0
              const newInterval = SrsEngine.SRS_INTERVALS[Math.min(newStreak, SrsEngine.SRS_INTERVALS.length - 1)]
              updated = {
                ...existing,
                correctStreak: newStreak,
                intervalDays: newInterval,
                state: newStreak >= SrsEngine.MASTERY_STREAK ? 'mastered' : 'learning',
                dueAt: addDays(nowIso(clock), newInterval, clock),
                lastSeen: nowIso(clock),
                absentStreak: 0,
              }
            } else {
              updated = {
                ...existing,
                correctStreak: 0,
                intervalDays: 1,
                lapses: (existing.lapses + 1) | 0,
                state: 'learning',
                dueAt: addDays(nowIso(clock), 1, clock),
                lastSeen: nowIso(clock),
                absentStreak: 0,
              }
            }
            await repository.updateErrorItem(updated)
          }
        }
      }
    } catch (e) {
      if (isCancellation(e)) throw e
      // Ignore
    }
  },

  /**
   * SrsEngine.kt:177 reviewVerdict (Kotlin `internal`) — tolerant of `met` (Python) or
   * `passed`/`elicited` (this app's parsed analysis schema). Absent/non-boolean -> false; a String
   * uses Kotlin String.toBoolean() (equals "true" ignoring case).
   */
  reviewVerdict(item: KMap): boolean {
    const raw = mapGet(item, 'met') ?? mapGet(item, 'passed') ?? mapGet(item, 'elicited')
    if (typeof raw === 'boolean') return raw
    if (typeof raw === 'string') return raw.toLowerCase() === 'true' && raw.length === 4
    return false
  },
}
