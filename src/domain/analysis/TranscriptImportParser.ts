// Port of analysis/TranscriptImportParser.kt — parses a pasted external conversation into the
// (role, text) turn shape the live session pipeline produces ("doctor" = learner).
import { ktIsBlank, ktLines, ktTrim } from '@/lib/kt'

/** TranscriptImportParser.kt:9 */
export const ImportSpeakerOrder = { LEARNER_FIRST: 'LEARNER_FIRST', OTHER_FIRST: 'OTHER_FIRST' } as const
export type ImportSpeakerOrder = (typeof ImportSpeakerOrder)[keyof typeof ImportSpeakerOrder]

/** Kotlin `Pair<String, String>` (role, text). */
export type ImportedTurn = readonly [role: string, text: string]

const LEARNER_ROLE = 'doctor'
const OTHER_ROLE = 'patient'

const LEARNER_PREFIXES = ['you:', 'me:', 'doctor:', 'learner:', 'student:', 'candidate:', 'user:']
const OTHER_PREFIXES = ['ai:', 'assistant:', 'patient:', 'chatgpt:', 'gpt:', 'gemini:', 'interviewer:', 'bot:', 'model:']

const LEARNER_MARKERS = new Set(['you said', 'me', 'you'])
const OTHER_MARKERS = new Set([
  'chatgpt said', 'gemini said', 'claude said', 'assistant said', 'ai said',
  'chatgpt', 'gemini', 'claude', 'assistant',
])

interface LabelledResult {
  turns: ImportedTurn[]
  foundLabel: boolean
}

/** TranscriptImportParser.kt:79 — Layers 1 + 2 (inline prefixes and standalone markers). */
function parseLabelled(raw: string): LabelledResult {
  const turns: ImportedTurn[] = []
  let currentRole: string | null = null
  let foundLabel = false
  let buffer = ''

  const flush = () => {
    const text = ktTrim(buffer)
    if (text.length > 0 && currentRole !== null) turns.push([currentRole, text])
    buffer = ''
  }

  for (const rawLine of ktLines(raw)) {
    const line = ktTrim(rawLine)
    if (line.length === 0) continue
    const lower = line.toLowerCase()
    const markerRole = standaloneMarkerRole(lower)
    const learnerPrefix = LEARNER_PREFIXES.find((it) => lower.startsWith(it)) ?? null
    const otherPrefix = OTHER_PREFIXES.find((it) => lower.startsWith(it)) ?? null
    if (markerRole !== null) {
      flush()
      foundLabel = true
      currentRole = markerRole
    } else if (learnerPrefix !== null) {
      flush()
      foundLabel = true
      currentRole = LEARNER_ROLE
      buffer += ktTrim(line.substring(learnerPrefix.length))
    } else if (otherPrefix !== null) {
      flush()
      foundLabel = true
      currentRole = OTHER_ROLE
      buffer += ktTrim(line.substring(otherPrefix.length))
    } else if (currentRole !== null) {
      if (buffer.length > 0) buffer += ' '
      buffer += line
    }
    // else: no speaker recognized yet — drop preamble
  }
  flush()
  return { turns, foundLabel }
}

/** TranscriptImportParser.kt:132 — the role a whole-line speaker marker names, or null. */
function standaloneMarkerRole(lowerLine: string): string | null {
  const stripped = ktTrim(lowerLine.endsWith(':') ? lowerLine.slice(0, -1) : lowerLine)
  if (stripped.length === 0) return null
  if (LEARNER_MARKERS.has(stripped)) return LEARNER_ROLE
  if (OTHER_MARKERS.has(stripped)) return OTHER_ROLE
  return null
}

// Regex("\\r?\\n\\s*\\r?\\n") with java.util.regex's ASCII-only `\s`.
const BLANK_LINE_SPLIT = /\r?\n[ \t\n\x0B\f\r]*\r?\n/

/** TranscriptImportParser.kt:149 — Layer 3, speaker-less alternation. */
function parseAlternating(raw: string, speakerOrder: ImportSpeakerOrder): ImportedTurn[] {
  const blocks = raw.split(BLANK_LINE_SPLIT)
    .map((block) => ktLines(block).map(ktTrim).filter((it) => it.length > 0).join(' '))
    .filter((it) => it.length > 0)

  const units = blocks.length >= 2 ? blocks : ktLines(raw).map(ktTrim).filter((it) => it.length > 0)
  if (units.length < 2) return []

  const firstRole = speakerOrder === ImportSpeakerOrder.LEARNER_FIRST ? LEARNER_ROLE : OTHER_ROLE
  const secondRole = firstRole === LEARNER_ROLE ? OTHER_ROLE : LEARNER_ROLE
  return units.map((text, index) => [index % 2 === 0 ? firstRole : secondRole, text] as const)
}

export const TranscriptImportParser = {
  /** TranscriptImportParser.kt:56 */
  parse(raw: string, speakerOrder: ImportSpeakerOrder = ImportSpeakerOrder.LEARNER_FIRST): ImportedTurn[] {
    const labelled = parseLabelled(raw)
    if (labelled.foundLabel) return labelled.turns
    return parseAlternating(raw, speakerOrder)
  },

  /** TranscriptImportParser.kt:69 */
  hasSpeakerLabels(raw: string): boolean {
    return parseLabelled(raw).foundLabel
  },

  /** TranscriptImportParser.kt:173 */
  hasLearnerTurn(turns: readonly ImportedTurn[]): boolean {
    return turns.some((it) => it[0] === LEARNER_ROLE && !ktIsBlank(it[1]))
  },
}
