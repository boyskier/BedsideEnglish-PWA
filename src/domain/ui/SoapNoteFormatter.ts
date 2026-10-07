// Port of ui/SoapNoteFormatter.kt — SOAP note flattening and display normalization.
import { JSONObject, isJsonNull } from '@/lib/orgjson'
import { ktTrim } from '@/lib/kt'
import { ktAnyToString } from '@/domain/analysis/SessionMapper'

/** SoapNoteFormatter.kt:14 — the exact marker for a history area the learner never asked about. */
export const SOAP_NOT_ELICITED = 'Not elicited'

/** SoapNoteFormatter.kt:23 — a history-taking area inside the Subjective section. */
export interface SoapSubjectiveSubsection {
  label: string
  keys: string[]
}

/** SoapNoteFormatter.kt:25 */
export const SOAP_SUBJECTIVE_SUBSECTIONS: readonly SoapSubjectiveSubsection[] = [
  { label: 'CC', keys: ['cc', 'chief_complaint'] },
  { label: 'PI/HPI', keys: ['hpi', 'pi', 'pi_hpi', 'present_illness', 'history_of_present_illness'] },
  { label: 'PMHx', keys: ['pmhx', 'pmh', 'past_medical_history'] },
  { label: 'FHx', keys: ['fhx', 'fh', 'family_history'] },
  { label: 'SHx', keys: ['shx', 'sh', 'social_history'] },
  { label: 'ROS', keys: ['ros', 'review_of_systems'] },
]

/** `(?i)\bnot\s+elicited\b` — `\s` is ASCII whitespace in java.util.regex. */
const NOT_ELICITED_MARKER = /\bnot[ \t\n\x0B\f\r]+elicited\b/gi

/** Kotlin IntRange (inclusive `first..last`). */
export interface IntRange {
  first: number
  last: number
}

/** SoapNoteFormatter.kt:40 — every "Not elicited" marker, so a renderer can style it. */
export function notElicitedRanges(text: string): IntRange[] {
  return [...text.matchAll(NOT_ELICITED_MARKER)].map((m) => ({ first: m.index, last: m.index + m[0].length - 1 }))
}

/** SoapNoteFormatter.kt:104 */
function normalizeSubjectiveKey(raw: string): string {
  return ktTrim(raw).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
}

/**
 * `value.opt(key)?.takeUnless { it == JSONObject.NULL }?.toString()` — for a value stored in a
 * JSONObject this is exactly `optString(key)` (literal number text, compact nested JSON), or null.
 */
function optToString(obj: JSONObject, key: string): string | null {
  const raw = obj.opt(key)
  if (raw == null || isJsonNull(raw)) return null
  return obj.optString(key)
}

/**
 * SoapNoteFormatter.kt:53 — renders the Subjective section. A structured six-subsection object is
 * flattened to one labelled line per subsection with [SOAP_NOT_ELICITED] for anything blank or
 * omitted; any other shape is returned untouched (trimmed).
 */
export function formatSoapSubjective(value: unknown): string {
  if (value == null || isJsonNull(value)) return ''
  if (!(value instanceof JSONObject)) return ktTrim(ktAnyToString(value))

  const byKey = new Map<string, string>()
  for (const rawKey of value.keys()) {
    const text = ktTrim(optToString(value, rawKey) ?? '')
    byKey.set(normalizeSubjectiveKey(rawKey), text)
  }

  const consumed = new Set<string>()
  const lines = SOAP_SUBJECTIVE_SUBSECTIONS.map((section) => {
    for (const k of section.keys) consumed.add(k)
    let text: string | null = null
    for (const key of section.keys) {
      const v = byKey.get(key)
      if (v !== undefined && v.length > 0) { text = v; break }
    }
    return `${section.label}: ${text ?? SOAP_NOT_ELICITED}`
  })
  // An unexpected extra key is content the learner may still need; show it rather than lose it.
  const extras = [...byKey.entries()]
    .filter(([k, v]) => !consumed.has(k) && v.length > 0)
    .map(([k, v]) => `${k.toUpperCase()}: ${v}`)

  return [...lines, ...extras].join('\n')
}

/**
 * SoapNoteFormatter.kt:85 — flattens the evaluator's `soap_note` object into the single labelled
 * string that sessions store. S/O/A/P order is imposed; unknown sections are appended.
 */
export function flattenSoapNote(value: unknown): string {
  if (value == null || isJsonNull(value)) return ''
  if (!(value instanceof JSONObject)) return ktTrim(ktAnyToString(value))
  const preferred = ['subjective', 'objective', 'assessment', 'plan']
  const keys = [...preferred.filter((it) => value.has(it)), ...value.keys().filter((it) => !preferred.includes(it))]
  const out: string[] = []
  for (const key of [...new Set(keys)]) {
    const raw = value.opt(key)
    const present = raw != null && !isJsonNull(raw)
    let text: string | null
    if (key === 'subjective') {
      // formatSoapSubjective(raw): a non-object value renders as raw.toString().trim().
      text = !present ? '' : raw instanceof JSONObject ? formatSoapSubjective(raw) : ktTrim(value.optString(key))
    } else {
      text = present ? ktTrim(value.optString(key)) : null
    }
    if (text == null || text.length === 0) continue
    const label = key.toUpperCase()
    // The subsection block starts on its own line so the first subsection is not swallowed by the
    // section label; every other section keeps the one-line-per-section form.
    out.push(key === 'subjective' && text.includes('\n') ? `${label}:\n${text}` : `${label}: ${text}`)
  }
  return out.join('\n')
}

const SOAP_SECTION_ORDER = ['S', 'O', 'A', 'P']

const SOAP_SECTION_ALIASES = new Map<string, string>([
  ['S', 'S'], ['SUBJECTIVE', 'S'],
  ['O', 'O'], ['OBJECTIVE', 'O'],
  ['A', 'A'], ['ASSESSMENT', 'A'],
  ['P', 'P'], ['PLAN', 'P'],
])

/**
 * `(?im)^(?:\s*[-*]\s*)?(S|O|A|P|SUBJECTIVE|OBJECTIVE|ASSESSMENT|PLAN)\s*:\s*`.
 * Java MULTILINE `^` matches at input start and after any line terminator (LF, CR, U+0085, U+2028,
 * U+2029; CR LF counts as one terminator). JS `m` does not know U+0085, so the line start is an
 * explicit lookbehind. `\s` is ASCII whitespace (and, as in Java, may span newlines).
 */
const SOAP_SECTION_HEADER =
  /(?<=^|[\n\u0085\u2028\u2029]|\r(?!\n))(?:[ \t\n\x0B\f\r]*[-*][ \t\n\x0B\f\r]*)?(S|O|A|P|SUBJECTIVE|OBJECTIVE|ASSESSMENT|PLAN)[ \t\n\x0B\f\r]*:[ \t\n\x0B\f\r]*/gi

/**
 * SoapNoteFormatter.kt:116 — normalizes provider section labels in a plain-text SOAP note for
 * display. An unlabelled note (or one whose labels are all empty) is shown as-is.
 */
export function formatSoapForDisplay(note: string): string {
  const normalized = ktTrim(note.replaceAll('\r\n', '\n'))
  if (normalized.length === 0) return ''

  const headers = [...normalized.matchAll(SOAP_SECTION_HEADER)]
  if (headers.length === 0) return normalized

  const sections = new Map<string, string>()
  headers.forEach((match, index) => {
    const section = SOAP_SECTION_ALIASES.get(match[1].toUpperCase())
    if (section === undefined) return
    const next = headers[index + 1]
    const end = next !== undefined ? next.index : normalized.length
    const content = ktTrim(normalized.substring(match.index + match[0].length, end))
    if (content.length > 0) sections.set(section, content)
  })

  // A stray label alone should not hide the rest of a model response.
  if (sections.size === 0) return normalized

  return SOAP_SECTION_ORDER
    .filter((section) => sections.has(section))
    .map((section) => `${section}:\n${sections.get(section)}`)
    .join('\n\n')
}
