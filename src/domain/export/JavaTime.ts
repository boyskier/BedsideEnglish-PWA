// java.time helpers for the export ports (DocxExporter, ShareReport, ShareCardImage).
// Not a Kotlin file: a helper owned by group I-misc.
//
// `OffsetDateTime.parse(text)` uses DateTimeFormatter.ISO_OFFSET_DATE_TIME (ResolverStyle.STRICT,
// case-insensitive): uuuu-MM-dd'T'HH:mm[:ss[.fffffffff]] followed by 'Z' or +HH:MM[:SS] / -HH:MM[:SS]
// (offset within ±18:00). Anything else throws DateTimeParseException, which every export caller
// catches to fall back to the raw text.

export class DateTimeParseException extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DateTimeParseException'
  }
}

/** A parsed OffsetDateTime: the local date-time fields as written plus the offset in seconds. */
export interface OffsetDateTimeValue {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
  nano: number
  offsetSeconds: number
  /** The instant, epoch millis. */
  epochMs: number
}

const ISO_OFFSET_DATE_TIME =
  /^([+-]\d{4,9}|\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(?:([Zz])|([+-])(\d{2}):(\d{2})(?::(\d{2}))?)$/

function isLeap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
}

function daysInMonth(y: number, m: number): number {
  return [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
}

/** OffsetDateTime.parse(text) (ISO_OFFSET_DATE_TIME, strict). */
export function parseOffsetDateTime(text: string): OffsetDateTimeValue {
  const m = ISO_OFFSET_DATE_TIME.exec(text)
  if (!m) throw new DateTimeParseException(`Text '${text}' could not be parsed at index 0`)
  const yearText = m[1]
  // A year beyond 4 digits must carry an explicit sign (SignStyle.EXCEEDS_PAD).
  if (/^\d/.test(yearText) && yearText.length > 4) throw new DateTimeParseException(`Text '${text}' could not be parsed`)
  if (yearText.startsWith('+') && yearText.length <= 5) throw new DateTimeParseException(`Text '${text}' could not be parsed`)
  const year = parseInt(yearText, 10)
  const month = parseInt(m[2], 10)
  const day = parseInt(m[3], 10)
  const hour = parseInt(m[4], 10)
  const minute = parseInt(m[5], 10)
  const second = m[6] === undefined ? 0 : parseInt(m[6], 10)
  const nano = m[7] === undefined ? 0 : parseInt(m[7].padEnd(9, '0'), 10)
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month) || hour > 23 || minute > 59 || second > 59) {
    throw new DateTimeParseException(`Text '${text}' could not be parsed: Invalid date/time`)
  }
  let offsetSeconds = 0
  if (m[8] === undefined) {
    const sign = m[9] === '-' ? -1 : 1
    const oh = parseInt(m[10], 10)
    const om = parseInt(m[11], 10)
    const os = m[12] === undefined ? 0 : parseInt(m[12], 10)
    if (om > 59 || os > 59) throw new DateTimeParseException(`Text '${text}' could not be parsed: Invalid offset`)
    offsetSeconds = sign * (oh * 3600 + om * 60 + os)
    if (Math.abs(offsetSeconds) > 18 * 3600) throw new DateTimeParseException(`Text '${text}' could not be parsed: Invalid offset`)
  }
  const d = new Date(0)
  d.setUTCFullYear(year, month - 1, day)
  d.setUTCHours(hour, minute, second, Math.floor(nano / 1_000_000))
  const epochMs = d.getTime() - offsetSeconds * 1000
  return { year, month, day, hour, minute, second, nano, offsetSeconds, epochMs }
}

const pad = (n: number, w = 2): string => String(n).padStart(w, '0')

/** Year as DateTimeFormatter prints `yyyy` (4+ digits, '-' for BCE-proleptic negatives). */
function yyyy(y: number): string {
  return y < 0 ? '-' + pad(-y, 4) : pad(y, 4)
}

/** `odt.format(DateTimeFormatter.ofPattern("yyyy-MM-dd"))` — the date as written (same offset). */
export function formatOffsetDate(v: OffsetDateTimeValue): string {
  return `${yyyy(v.year)}-${pad(v.month)}-${pad(v.day)}`
}

/**
 * The system default zone (ZoneId.systemDefault()). The default reads the JS runtime's local zone;
 * tests may inject a fixed offset.
 */
export interface SystemZone {
  /** Local wall-clock fields for an instant. */
  localFields(epochMs: number): { year: number; month: number; day: number; hour: number; minute: number; second: number }
}

export const JS_LOCAL_ZONE: SystemZone = {
  localFields(epochMs) {
    const d = new Date(epochMs)
    return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes(), second: d.getSeconds() }
  },
}

/** `odt.atZoneSameInstant(ZoneId.systemDefault()).format(ofPattern("yyyy-MM-dd HH:mm"))` */
export function formatInZone(v: OffsetDateTimeValue, zone: SystemZone, pattern: 'yyyy-MM-dd HH:mm' | 'yyyyMMdd'): string {
  const f = zone.localFields(v.epochMs)
  if (pattern === 'yyyyMMdd') return `${yyyy(f.year)}${pad(f.month)}${pad(f.day)}`
  return `${yyyy(f.year)}-${pad(f.month)}-${pad(f.day)} ${pad(f.hour)}:${pad(f.minute)}`
}

/** `LocalDate.now().toString()` for an injected clock and zone. */
export function localDateString(nowMs: number, zone: SystemZone = JS_LOCAL_ZONE): string {
  const f = zone.localFields(nowMs)
  return `${yyyy(f.year)}-${pad(f.month)}-${pad(f.day)}`
}
