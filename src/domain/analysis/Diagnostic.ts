// Port of analysis/Diagnostic.kt — the 10-minute diagnostic profile (level, per-domain averages,
// weakest-3 priorities) built from the clinical sessions' score columns.
import { javaParseDouble } from '@/lib/orgjson'
import { ktDouble, ktIsNotBlank, parseLocalDateTime } from '@/lib/kt'
import { ScoreDomains } from './ScoreDomains'
import { type AnyMap, ktAnyToString, mapGet } from './SessionMapper'

/** Java `Math.round(double)` (long): nearest, ties toward +Infinity; NaN -> 0. */
function javaMathRound(x: number): number {
  if (Number.isNaN(x)) return 0
  return Math.round(x)
}

/** java.lang.Double.compare (NaN greatest, -0.0 < 0.0) — what `sortedBy { it.value }` uses. */
function javaDoubleCompare(a: number, b: number): number {
  if (a < b) return -1
  if (a > b) return 1
  const an = Number.isNaN(a)
  const bn = Number.isNaN(b)
  if (an || bn) return an === bn ? 0 : an ? 1 : -1
  const az = Object.is(a, -0)
  const bz = Object.is(b, -0)
  return az === bz ? 0 : az ? -1 : 1
}

/** Kotlin `String.toDouble()` (java.lang.Double.parseDouble): throws on a malformed number. */
function parseDoubleStrict(s: string): number {
  // Double.parseDouble trims chars <= ' ' before parsing.
  const d = javaParseDouble(s.replace(/^[\u0000- ]+|[\u0000- ]+$/g, ''))
  if (d === null) throw new Error(`NumberFormatException: For input string: "${s}"`)
  return d
}

function getScore(row: AnyMap, col: string): number | null {
  try {
    const v = mapGet(row, col)
    const d = v === null || v === undefined ? null : parseDoubleStrict(ktAnyToString(v))
    return d !== null && d > 10.0 ? d / 10.0 : d
  } catch {
    return null
  }
}

/**
 * `LocalDateTime.parse(s, DateTimeFormatter.ISO_DATE_TIME).toLocalDate().toString()`.
 * ISO_DATE_TIME = ISO_LOCAL_DATE_TIME [offset ['[' zone-region ']']]; the offset/zone are parsed
 * and then ignored by LocalDateTime. Returns null where java.time throws.
 * (The zone region id is checked for shape only; java.time would also reject an unknown id.)
 */
function isoDateTimeToLocalDate(s: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?)(?:(Z|[+-](\d{2}):(\d{2})(?::(\d{2}))?)(?:\[([A-Za-z][A-Za-z0-9~/._+-]*)\])?)?$/.exec(s)
  if (!m) return null
  if (m[2] !== undefined && m[2] !== 'Z') {
    const hh = Number(m[3])
    const mm = Number(m[4])
    const ss = m[5] === undefined ? 0 : Number(m[5])
    if (hh > 18 || mm > 59 || ss > 59 || (hh === 18 && (mm > 0 || ss > 0))) return null
  }
  const ms = parseLocalDateTime(m[1])
  if (ms === null) return null
  return m[1].slice(0, 10)
}

export const Diagnostic = {
  buildDiagnosticProfile(sessions: readonly AnyMap[]): Map<string, unknown> {
    const clinical = ScoreDomains.clinicalSessions(sessions)

    const scored = clinical.filter((row) => {
      const grammar = getScore(row, 'grammar_score')
      const medical = getScore(row, 'medical_accuracy_score')
      const reasoning = getScore(row, 'clinical_reasoning_score')
      const professionalism = getScore(row, 'professionalism_score')
      const fluency = getScore(row, 'fluency_score')
      return grammar !== null || medical !== null || reasoning !== null || professionalism !== null || fluency !== null
    })

    const diagnostics = scored.filter((it) => {
      const id = mapGet(it, 'case_id')
      return id !== null && id !== undefined && ktAnyToString(id) === 'diagnostic_english_baseline'
    })
    const source = diagnostics.length > 0 ? diagnostics.slice(0, 1) : scored.slice(0, 5)

    if (source.length === 0) {
      return new Map<string, unknown>([
        ['has_profile', false],
        ['level', 'Not diagnosed'],
        ['summary', 'Run the 10-minute diagnostic to generate a personal roadmap.'],
        ['priorities', ['Run diagnostic', 'Complete one patient encounter', 'Review first corrections']],
      ])
    }

    const cols: ReadonlyArray<readonly [string, string]> = [
      ['grammar', 'grammar_score'],
      ['medical vocabulary', 'medical_accuracy_score'],
      ['structure', 'clinical_reasoning_score'],
      ['rapport', 'professionalism_score'],
      ['fluency', 'fluency_score'],
    ]

    const averages = new Map<string, number>()
    for (const [label, col] of cols) {
      const vals = source.map((it) => getScore(it, col)).filter((it): it is number => it !== null)
      if (vals.length > 0) {
        const avg = vals.reduce((a, b) => a + b, 0) / vals.length
        averages.set(label, javaMathRound(avg * 10) / 10.0)
      }
    }

    const averageValues = [...averages.values()]
    const overall = averages.size > 0
      ? javaMathRound((averageValues.reduce((a, b) => a + b, 0) / averages.size) * 10) / 10.0
      : 0.0

    let level: string
    if (overall >= 8.5) level = 'C1 clinical communicator'
    else if (overall >= 7.2) level = 'B2+ clinical communicator'
    else if (overall >= 6.0) level = 'B1-B2 developing communicator'
    else level = 'A2-B1 supported communicator'

    // entries.sortedBy { it.value } — stable.
    const weakest = [...averages.entries()]
      .sort((a, b) => javaDoubleCompare(a[1], b[1]))
      .slice(0, 3)
      .map(([k]) => k)
    const priorities = weakest.map((name) => `Raise ${name} from ${ktDouble(averages.get(name) ?? 0.0)}/10`)

    const first = source.length > 0 ? source[0] : null
    const createdAt = first === null ? null : mapGet(first, 'created_at')
    const lastStr = createdAt === null || createdAt === undefined ? '' : ktAnyToString(createdAt)
    let lastDate: string
    if (ktIsNotBlank(lastStr)) {
      lastDate = isoDateTimeToLocalDate(lastStr) ?? lastStr.slice(0, 10)
    } else {
      lastDate = ''
    }

    return new Map<string, unknown>([
      ['has_profile', true],
      ['level', level],
      ['overall', overall],
      ['averages', averages],
      ['last_diagnostic', lastDate],
      ['summary', `Estimated level: ${level}. Overall practice score ${ktDouble(overall)}/10.`],
      ['priorities', priorities],
    ])
  },
}
