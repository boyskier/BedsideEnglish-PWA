// Port of analysis/ErrorTrackerStats.kt — error-item stats/leech helpers and the tracker view's
// progress-dot / due-string helpers. java.time.OffsetDateTime is modelled as OffsetDateTimeValue
// (instant + offset); the default `now` reads the system clock and local offset.
import type { ErrorItemEntity } from '@/domain/db/Entities'
import { ktTrim } from '@/lib/kt'
import { PronunciationEvidencePolicy } from './PronunciationEvidencePolicy'
import { ktStartsWithIgnoreCase } from './KtStringCompat'

/** A java.time.OffsetDateTime reduced to what the port observes: the instant and the offset. */
export interface OffsetDateTimeValue {
  /** Seconds since the epoch of the instant (UTC). */
  epochSecond: number
  /** Nano-of-second of the instant (0..999,999,999). */
  nano: number
  /** Total zone offset in seconds. */
  offsetSeconds: number
}

const SECONDS_PER_DAY = 86_400

/** Days since 1970-01-01 of a proleptic-Gregorian date (java.time.LocalDate.toEpochDay). */
function epochDayOf(year: number, month: number, day: number): number {
  const d = new Date(0)
  d.setUTCFullYear(year, month - 1, day)
  d.setUTCHours(0, 0, 0, 0)
  return Math.round(d.getTime() / 86_400_000)
}

function isLeap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
}

function lengthOfMonth(y: number, m: number): number {
  return [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
}

interface LocalDateTimeParts { epochDay: number; secondOfDay: number; nano: number }

/**
 * DateTimeFormatter.ISO_LOCAL_DATE_TIME (case-insensitive, strict resolver) at `pos`; returns the
 * parsed parts and the index after the parsed text, or null.
 */
function parseIsoLocalDateTimeAt(s: string, pos: number): { parts: LocalDateTimeParts; end: number } | null {
  // Year: exactly 4 digits, or a sign followed by 4+ digits (SignStyle.EXCEEDS_PAD).
  const ym = /^(?:([+-])(\d{4,10})|(\d{4}))-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{0,9}))?)?/.exec(s.slice(pos))
  if (!ym) return null
  let year: number
  if (ym[3] !== undefined) {
    year = Number(ym[3])
  } else {
    // '+' is required for more than 4 digits, and a 4-digit year must not carry a sign.
    if (ym[2].length <= 4) return null
    year = Number(ym[2]) * (ym[1] === '-' ? -1 : 1)
  }
  const month = Number(ym[4])
  const day = Number(ym[5])
  const hour = Number(ym[6])
  const minute = Number(ym[7])
  const second = ym[8] === undefined ? 0 : Number(ym[8])
  const frac = ym[9] ?? ''
  if (month < 1 || month > 12 || day < 1 || day > lengthOfMonth(year, month)) return null
  if (hour > 23 || minute > 59 || second > 59) return null
  const nano = frac.length === 0 ? 0 : Number(frac.padEnd(9, '0'))
  return {
    parts: { epochDay: epochDayOf(year, month, day), secondOfDay: hour * 3600 + minute * 60 + second, nano },
    end: pos + ym[0].length,
  }
}

/** ZoneOffset parse of ISO_OFFSET_DATE_TIME's `appendOffsetId()` ("+HH:MM:ss", or "Z"/"z"). */
function parseOffsetId(s: string): number | null {
  if (s === 'Z' || s === 'z') return 0
  const m = /^([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(s)
  if (!m) return null
  const h = Number(m[2])
  const mi = Number(m[3])
  const se = m[4] === undefined ? 0 : Number(m[4])
  if (h > 18 || mi > 59 || se > 59) return null
  const total = h * 3600 + mi * 60 + se
  if (total > 18 * 3600) return null
  return m[1] === '-' ? -total : total
}

/** java.time.OffsetDateTime.parse(text) (ISO_OFFSET_DATE_TIME); throws on failure. */
export function parseOffsetDateTime(text: string): OffsetDateTimeValue {
  const local = parseIsoLocalDateTimeAt(text, 0)
  if (local !== null) {
    const offset = parseOffsetId(text.slice(local.end))
    if (offset !== null) {
      const { epochDay, secondOfDay, nano } = local.parts
      return { epochSecond: epochDay * SECONDS_PER_DAY + secondOfDay - offset, nano, offsetSeconds: offset }
    }
  }
  throw new Error(`DateTimeParseException: Text '${text}' could not be parsed`)
}

/** java.time.LocalDateTime.parse(text); throws on failure. Returns the parts. */
function parseLocalDateTimeStrict(text: string): LocalDateTimeParts {
  const local = parseIsoLocalDateTimeAt(text, 0)
  if (local === null || local.end !== text.length) {
    throw new Error(`DateTimeParseException: Text '${text}' could not be parsed`)
  }
  return local.parts
}

/** OffsetDateTime.now(): system clock in the system default offset. */
export function offsetDateTimeNow(): OffsetDateTimeValue {
  const ms = Date.now()
  const offsetSeconds = -new Date(ms).getTimezoneOffset() * 60
  return { epochSecond: Math.floor(ms / 1000), nano: (ms % 1000) * 1_000_000, offsetSeconds }
}

/** OffsetDateTime.toLocalDate() as an epoch day. */
function localEpochDay(dt: OffsetDateTimeValue): number {
  return Math.floor((dt.epochSecond + dt.offsetSeconds) / SECONDS_PER_DAY)
}

/** Mirrors queries.py `_MASTERY_STREAK`. */
const MASTERY_STREAK = 3
/** Mirrors queries.py `_LEECH_LAPSES`. */
const LEECH_LAPSES = 4

/** Mirrors `_STATE_ICON` from error_tracker_window.py. */
const STATE_ICON: ReadonlyMap<string, string> = new Map([
  ['new', '🆕'],
  ['learning', '📈'],
  ['mastered', '✅'],
])

/** Mirrors `_STATE_ORDER` from error_tracker_window.py (learning, new, mastered, other). */
const STATE_ORDER: ReadonlyMap<string, number> = new Map([
  ['learning', 0],
  ['new', 1],
  ['mastered', 2],
])

/** ErrorTrackerStats.Stats */
export interface ErrorTrackerStatsValue {
  newCount: number
  learning: number
  mastered: number
  active: number
  total: number
  leech: number
}

export function errorTrackerStatsValue(init: Partial<ErrorTrackerStatsValue> = {}): ErrorTrackerStatsValue {
  return { newCount: 0, learning: 0, mastered: 0, active: 0, total: 0, leech: 0, ...init }
}

const TRACKED_DOMAINS: ReadonlySet<string> = new Set(['clinical', 'everyday'])

/** Mirrors `get_error_item_stats()`. */
function stats(items: readonly ErrorItemEntity[]): ErrorTrackerStatsValue {
  const tracked = items.filter((it) =>
    (TRACKED_DOMAINS.has(it.domain) || ktStartsWithIgnoreCase(it.category, 'pronunciation')) &&
    it.state !== PronunciationEvidencePolicy.OBSERVED_STATE,
  )
  const newCount = tracked.filter((it) => it.state === 'new').length
  const learning = tracked.filter((it) => it.state === 'learning').length
  const mastered = tracked.filter((it) => it.state === 'mastered').length
  const active = newCount + learning
  const total = active + mastered
  const leechCount = tracked.filter((it) => isLeech(it)).length
  return errorTrackerStatsValue({ newCount, learning, mastered, active, total, leech: leechCount })
}

/** Mirrors `is_leech()`: a still-active item the student keeps failing. */
function isLeech(item: ErrorItemEntity): boolean {
  return item.state !== 'mastered' &&
    item.state !== PronunciationEvidencePolicy.OBSERVED_STATE &&
    item.lapses >= LEECH_LAPSES
}

/** State order (learning, new, mastered, then anything else), then seen count descending. */
function sortedForDisplay(items: readonly ErrorItemEntity[]): ErrorItemEntity[] {
  return [...items].sort((a, b) =>
    ((STATE_ORDER.get(a.state) ?? 9) - (STATE_ORDER.get(b.state) ?? 9)) || (b.seenCount - a.seenCount))
}

/** Mirrors `_progress_dots()`: filled dots for correct-streak progress toward mastery. */
function progressDots(item: ErrorItemEntity): string {
  const target = Math.max(1, MASTERY_STREAK)
  if (item.state === 'mastered') {
    return '●'.repeat(target)
  }
  const streak = Math.min(Math.max(item.correctStreak, 0), target)
  return '●'.repeat(streak) + '○'.repeat(target - streak)
}

/** Mirrors Python's `datetime.fromisoformat` + naive-defaults-to-UTC-then-astimezone(). */
function parseIsoDateTime(raw: string): OffsetDateTimeValue {
  try {
    return parseOffsetDateTime(raw)
  } catch {
    // No offset in the string (naive) -> treat as UTC, like the Python code does.
    const local = parseLocalDateTimeStrict(raw)
    return { epochSecond: local.epochDay * SECONDS_PER_DAY + local.secondOfDay, nano: local.nano, offsetSeconds: 0 }
  }
}

/**
 * Mirrors `_due_str()`: "—" once mastered, "due now" for today-or-past, "tomorrow" for +1 day,
 * else "in {n}d". Falls back to the raw date's first 10 chars on parse failure.
 */
function dueStr(item: ErrorItemEntity, now: OffsetDateTimeValue = offsetDateTimeNow()): string {
  if (item.state === 'mastered') {
    return '—'
  }
  const raw = item.dueAt
  try {
    const dt = parseIsoDateTime(raw)
    // Compare in the caller's offset (withOffsetSameInstant(now.offset).toLocalDate()).
    const localDate = localEpochDay({ ...dt, offsetSeconds: now.offsetSeconds })
    const nowDate = localEpochDay(now)
    const days = localDate - nowDate
    if (days <= 0) return 'due now'
    if (days === 1) return 'tomorrow'
    return `in ${days}d`
  } catch {
    return raw.slice(0, 10)
  }
}

/** Mirrors the window's `mistake = f'{was}  ->  {aim}' if was else aim` formatting. */
function mistakeLine(item: ErrorItemEntity): string {
  const was = ktTrim(item.original)
  const aim = ktTrim(item.corrected)
  return was.length > 0 ? `${was}  →  ${aim}` : aim
}

/** Mirrors the window's icon composition: "⚠ " prefix for leeches, plus the state icon. */
function stateIcon(item: ErrorItemEntity): string {
  const icon = STATE_ICON.get(item.state) ?? ''
  return isLeech(item) ? `⚠ ${icon}` : icon
}

export const ErrorTrackerStats = {
  MASTERY_STREAK,
  LEECH_LAPSES,
  STATE_ICON,
  STATE_ORDER,
  stats,
  isLeech,
  sortedForDisplay,
  progressDots,
  dueStr,
  mistakeLine,
  stateIcon,
}
