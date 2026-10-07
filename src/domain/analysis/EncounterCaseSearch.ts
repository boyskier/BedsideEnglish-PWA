// Port of analysis/EncounterCaseSearch.kt — literal-substring case search over a small catalog.
import { ktIsBlank, ktTrim } from '@/lib/kt'

/** EncounterCaseSearch.kt:7 — small catalog-only search document. */
export interface EncounterSearchDocument {
  title: string
  description: string
  diagnosis: string
  keywords: string
  specialty: string
}

/** EncounterCaseSearch.kt:30 */
interface PreparedEncounterSearchDocument {
  title: string
  description: string
  diagnosis: string
  keywords: string
  specialty: string
}

/** EncounterCaseSearch.kt:38 */
function prepare(d: EncounterSearchDocument): PreparedEncounterSearchDocument {
  return {
    title: normalizeEncounterSearchText(d.title),
    description: normalizeEncounterSearchText(d.description),
    diagnosis: normalizeEncounterSearchText(d.diagnosis),
    keywords: normalizeEncounterSearchText(d.keywords),
    specialty: normalizeEncounterSearchText(d.specialty),
  }
}

/** EncounterCaseSearch.kt:16 — pre-normalizes the catalog once; only the query is normalized per keystroke. */
export class EncounterCaseSearchIndex {
  private readonly documents: Map<string, PreparedEncounterSearchDocument>

  constructor(documents: ReadonlyMap<string, EncounterSearchDocument>) {
    this.documents = new Map([...documents].map(([id, document]) => [id, prepare(document)]))
  }

  /** EncounterCaseSearch.kt:19 */
  scores(query: string): Map<string, number> {
    const normalizedQuery = normalizeEncounterSearchText(query)
    if (ktIsBlank(normalizedQuery)) return new Map()
    const out = new Map<string, number>()
    for (const [id, document] of this.documents) {
      const s = scorePreparedDocument(document, normalizedQuery)
      if (s !== null) out.set(id, s)
    }
    return out
  }
}

/**
 * EncounterCaseSearch.kt:51 — relevance score, or null when some query token is absent. Literal
 * substring search (not Regex): "trichomonas" matches "trichomoniasis" and punctuation is safe.
 */
export function encounterSearchScore(document: EncounterSearchDocument, query: string): number | null {
  const normalizedQuery = normalizeEncounterSearchText(query)
  if (ktIsBlank(normalizedQuery)) return 0
  return scorePreparedDocument(prepare(document), normalizedQuery)
}

/** EncounterCaseSearch.kt:57 */
function scorePreparedDocument(document: PreparedEncounterSearchDocument, normalizedQuery: string): number | null {
  const { title, description, diagnosis, keywords, specialty } = document
  const allText = `${title} ${description} ${diagnosis} ${keywords} ${specialty}`
  const tokens = [...new Set(normalizedQuery.split(' ').filter((it) => !ktIsBlank(it)))]
  if (tokens.some((it) => !medicalTokenMatches(allText, it))) return null

  let score = 0
  if (diagnosis === normalizedQuery) score += 1_000
  else if (diagnosis.startsWith(normalizedQuery)) score += 800
  else if (diagnosis.includes(normalizedQuery)) score += 650
  else if (title === normalizedQuery) score += 600
  else if (title.startsWith(normalizedQuery)) score += 500
  else if (title.includes(normalizedQuery)) score += 400
  else if (description.includes(normalizedQuery)) score += 180
  else if (keywords.includes(normalizedQuery)) score += 120
  else score += 0
  for (const token of tokens) {
    if (medicalTokenMatches(diagnosis, token)) score += 160
    if (medicalTokenMatches(title, token)) score += 100
    if (medicalTokenMatches(description, token)) score += 40
    if (medicalTokenMatches(keywords, token)) score += 25
    if (medicalTokenMatches(specialty, token)) score += 20
  }
  return score
}

/** EncounterCaseSearch.kt:90 — covers common disease stem changes without a fuzzy index. */
function medicalTokenMatches(text: string, token: string): boolean {
  return text.includes(token) || (token.length >= 9 && text.includes(token.slice(0, 8)))
}

/**
 * EncounterCaseSearch.kt:93 — NFD, strip combining marks, lowercase (ROOT), non letter/number
 * runs to one space, trim, collapse whitespace. `\p{Mn}`, `\p{L}`, `\p{N}` are the same Unicode
 * categories in java.util.regex and JS `u` regexes; `\s` is ASCII-only in Java.
 */
export function normalizeEncounterSearchText(value: string): string {
  const s = value.normalize('NFD')
    .replace(/\p{Mn}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
  return ktTrim(s).replace(/[ \t\n\x0B\f\r]+/g, ' ')
}
