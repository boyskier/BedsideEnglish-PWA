// Port of analysis/SessionReflection.kt (group B2-srs).
//
// Makes the lightweight post-session reflection contextual instead of periodic. A meaningful
// learning event chooses *whether* the UI opens itself; the time/session guards only prevent
// otherwise-useful prompts from becoming survey fatigue.
//
// java.time.LocalDate is represented as an epoch-day number (the src/lib/kt convention).
// `LocalDate.parse` is ported below as a strict ISO_LOCAL_DATE parser because the shared
// kt.parseLocalDate rejects years 0000-0099 and signed/extended years that Java accepts.
import type { SessionEntity } from '@/domain/db/Entities'
import { ktIsBlank, takeLast } from '@/lib/kt'
import { JSONArray, JSONObject } from '@/lib/orgjson'

export const SessionFeeling = {
  STUCK: { name: 'STUCK', ordinal: 0, wireName: 'stuck' },
  EFFORTFUL: { name: 'EFFORTFUL', ordinal: 1, wireName: 'effortful' },
  COMFORTABLE: { name: 'COMFORTABLE', ordinal: 2, wireName: 'comfortable' },

  entries(): SessionFeeling[] {
    return [SessionFeeling.STUCK, SessionFeeling.EFFORTFUL, SessionFeeling.COMFORTABLE]
  },

  /** SessionReflection.kt:16 fromWireName */
  fromWireName(value: string | null | undefined): SessionFeeling | null {
    return SessionFeeling.entries().find((it) => it.wireName === value) ?? null
  },
} as const
export type SessionFeeling = { readonly name: 'STUCK' | 'EFFORTFUL' | 'COMFORTABLE'; readonly ordinal: number; readonly wireName: string }

export const ReflectionPromptReason = {
  RETRY: { name: 'RETRY', ordinal: 0, wireName: 'retry' },
  NEW_MODE: { name: 'NEW_MODE', ordinal: 1, wireName: 'new_mode' },
  PERFORMANCE_SHIFT: { name: 'PERFORMANCE_SHIFT', ordinal: 2, wireName: 'performance_shift' },
} as const
export type ReflectionPromptReason = (typeof ReflectionPromptReason)[keyof typeof ReflectionPromptReason]

export interface SessionReflectionRecord {
  sessionId: number
  feeling: SessionFeeling
  date: string
  promptReason: string
}

/** java.time IsoChronology.isLeapYear. */
function isLeapYear(y: number): boolean {
  return (y & 3) === 0 && (y % 100 !== 0 || y % 400 === 0)
}

function lengthOfMonth(y: number, m: number): number {
  switch (m) {
    case 2: return isLeapYear(y) ? 29 : 28
    case 4: case 6: case 9: case 11: return 30
    default: return 31
  }
}

/** java.time.LocalDate.toEpochDay (integer arithmetic with truncating division). */
function toEpochDay(year: number, month: number, day: number): number {
  const y = year
  const m = month
  let total = 365 * y
  if (y >= 0) {
    total += Math.trunc((y + 3) / 4) - Math.trunc((y + 99) / 100) + Math.trunc((y + 399) / 400)
  } else {
    total -= Math.trunc(y / -4) - Math.trunc(y / -100) + Math.trunc(y / -400)
  }
  total += Math.trunc((367 * m - 362) / 12)
  total += day - 1
  if (m > 2) {
    total--
    if (!isLeapYear(y)) total--
  }
  return total - 719528
}

/**
 * `LocalDate.parse(text)` (DateTimeFormatter.ISO_LOCAL_DATE, ResolverStyle.STRICT) -> epoch day;
 * throws like the JVM on any text it rejects. Year: 4..10 ASCII digits with SignStyle.EXCEEDS_PAD
 * (a '+' only when more than 4 digits, required then; '-' allowed, "-0000" rejected); month and
 * day exactly two digits, validated against the proleptic ISO calendar.
 */
export function localDateParse(text: string): number {
  const m = /^([+-]?)([0-9]{4,10})-([0-9]{2})-([0-9]{2})$/.exec(text)
  if (!m) throw new Error(`DateTimeParseException: Text '${text}' could not be parsed`)
  const [, sign, digits, mm, dd] = m
  if (sign === '+' && digits.length <= 4) throw new Error(`DateTimeParseException: Text '${text}' could not be parsed`)
  if (sign === '' && digits.length > 4) throw new Error(`DateTimeParseException: Text '${text}' could not be parsed`)
  const magnitude = Number(digits)
  if (sign === '-' && magnitude === 0) throw new Error(`DateTimeParseException: Text '${text}' could not be parsed`)
  const year = sign === '-' ? -magnitude : magnitude
  if (year < -999999999 || year > 999999999) throw new Error(`DateTimeParseException: Text '${text}' could not be parsed`)
  const month = Number(mm)
  const day = Number(dd)
  if (month < 1 || month > 12 || day < 1 || day > 31 || day > lengthOfMonth(year, month)) {
    throw new Error(`DateTimeParseException: Text '${text}' could not be parsed`)
  }
  return toEpochDay(year, month, day)
}

/** `LocalDate.now()` in the system default time zone, as an epoch day. */
export function localDateNowEpochDay(nowMs: number = Date.now()): number {
  const d = new Date(nowMs)
  return toEpochDay(d.getFullYear(), d.getMonth() + 1, d.getDate())
}

/** Kotlin `Iterable<Double>.average()`. */
function average(values: readonly number[]): number {
  let sum = 0.0
  for (const v of values) sum += v
  return values.length === 0 ? NaN : sum / values.length
}

/** SessionReflection.kt:135 */
function isMeaningfulAnalyzedSession(session: SessionEntity): boolean {
  return session.deletedAt == null &&
    !ktIsBlank(session.rawClaudeResponse) &&
    session.learnerTurnCount > 0 &&
    !new Set(['demo', 'imported']).has(session.voiceBackend)
}

/** Kotlin `String.equals(other, ignoreCase = true)`: per char, uppercase then lowercase compare. */
function equalsIgnoreCase(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i]
    const y = b[i]
    if (x === y) continue
    const ux = x.toUpperCase()
    const uy = y.toUpperCase()
    // Character.toUpperCase(char) maps one unit to one unit; JS may expand (e.g. 'ß' -> "SS"),
    // in which case Java keeps the char unchanged.
    const cx = ux.length === 1 ? ux : x
    const cy = uy.length === 1 ? uy : y
    if (cx === cy) continue
    const lx = cx.toLowerCase()
    const ly = cy.toLowerCase()
    if ((lx.length === 1 ? lx : cx) === (ly.length === 1 ? ly : cy)) continue
    return false
  }
  return true
}

/** SessionReflection.kt:141 */
function sameMode(left: SessionEntity, right: SessionEntity): boolean {
  return equalsIgnoreCase(left.mode, right.mode) && left.analysisDomain === right.analysisDomain
}

/** SessionReflection.kt:144 */
function overallScore(session: SessionEntity): number {
  const scores = session.analysisDomain === 'everyday'
    ? [session.grammarScore, session.medicalAccuracyScore, session.clinicalReasoningScore, session.fluencyScore]
    : [session.grammarScore, session.medicalAccuracyScore, session.clinicalReasoningScore, session.professionalismScore, session.fluencyScore]
  return average(scores)
}

export const SessionReflection = {
  HISTORY_KEY: 'session_reflection_history',
  LAST_AUTO_DATE_KEY: 'session_reflection_last_auto_date',
  LAST_AUTO_SESSION_KEY: 'session_reflection_last_auto_session',
  AUTO_COOLDOWN_DAYS: 7,
  MIN_SESSIONS_BETWEEN_AUTO_PROMPTS: 2,
  PERFORMANCE_SHIFT_POINTS: 15.0,

  /**
   * SessionReflection.kt:48 automaticPromptReason. [today] is a LocalDate as an epoch day
   * (default: LocalDate.now()).
   */
  automaticPromptReason(
    sessionsNewestFirst: readonly SessionEntity[],
    currentSessionId: number,
    lastAutoDateIso: string,
    lastAutoSessionId: number,
    today: number = localDateNowEpochDay(),
  ): ReflectionPromptReason | null {
    const analyzed = sessionsNewestFirst.filter(isMeaningfulAnalyzedSession)
    const current = analyzed.find((it) => it.id === currentSessionId)
    if (current === undefined) return null
    const previous = analyzed.filter((it) => it.id !== current.id)

    // Avoid adding another first-run demand, and never open more than once in seven days.
    if (ktIsBlank(lastAutoDateIso)) {
      if (analyzed.length < 3) return null
    } else {
      let lastDate: number | null
      try {
        lastDate = localDateParse(lastAutoDateIso)
      } catch {
        lastDate = null
      }
      if (lastDate !== null && today - lastDate < SessionReflection.AUTO_COOLDOWN_DAYS) {
        return null
      }
      if (lastAutoSessionId > 0 &&
        analyzed.filter((it) => it.id > lastAutoSessionId).length < SessionReflection.MIN_SESSIONS_BETWEEN_AUTO_PROMPTS) {
        return null
      }
    }

    const caseId = current.caseId ?? ''
    if (!ktIsBlank(caseId) && previous.some((it) => it.caseId === caseId)) {
      return ReflectionPromptReason.RETRY
    }

    // A mode earns a proactive check only after the learner already knows the basic feedback
    // flow; the third-session guard above keeps onboarding free of this card.
    if (!previous.some((it) => sameMode(it, current))) {
      return ReflectionPromptReason.NEW_MODE
    }

    const comparison = previous.filter((it) => it.analysisDomain === current.analysisDomain).slice(0, 3)
    if (comparison.length >= 2) {
      const baseline = average(comparison.map(overallScore))
      if (Math.abs(overallScore(current) - baseline) >= SessionReflection.PERFORMANCE_SHIFT_POINTS) {
        return ReflectionPromptReason.PERFORMANCE_SHIFT
      }
    }
    return null
  },

  /** SessionReflection.kt:93 parseHistory */
  parseHistory(json: string): SessionReflectionRecord[] {
    try {
      const array = new JSONArray(ktIsBlank(json) ? '[]' : json)
      const out: SessionReflectionRecord[] = []
      for (let index = 0; index < array.length(); index++) {
        const item = array.optJSONObject(index)
        if (item == null) continue
        const feeling = SessionFeeling.fromWireName(item.optString('feeling'))
        if (feeling == null) continue
        out.push({
          sessionId: item.optInt('session_id', 0),
          feeling,
          date: item.optString('date'),
          promptReason: item.optString('prompt_reason', 'manual'),
        })
      }
      return out
    } catch {
      return []
    }
  },

  /** SessionReflection.kt:113 record */
  record(historyJson: string, sessionId: number, feeling: SessionFeeling, dateIso: string, promptReason: string): string {
    const next = takeLast(
      [
        ...SessionReflection.parseHistory(historyJson).filter((it) => it.sessionId !== sessionId),
        { sessionId, feeling, date: dateIso, promptReason },
      ],
      100,
    )
    const array = new JSONArray()
    next.forEach((record) => {
      array.put(
        new JSONObject()
          .put('session_id', record.sessionId)
          .put('feeling', record.feeling.wireName)
          .put('date', record.date)
          .put('prompt_reason', record.promptReason),
      )
    })
    return array.toString()
  },
}
