// Port of analysis/PronunciationEvidencePolicy.kt — target-specific confirmation of acoustic findings.
import type { ErrorItemEntity } from '@/domain/db/Entities'
import { ktTrim } from '@/lib/kt'
import { ktStartsWithIgnoreCase } from './KtStringCompat'

const OBSERVED_STATE = 'observed'

function isPronunciation(category: string): boolean {
  return ktStartsWithIgnoreCase(ktTrim(category), 'pronunciation')
}

function pattern(category: string): string {
  // substringAfter(':', "other")
  const i = category.indexOf(':')
  const after = i < 0 ? 'other' : category.slice(i + 1)
  const p = ktTrim(after).toLowerCase()
  return ktTrim(p).length === 0 ? 'other' : p
}

/** Kotlin `trim('_')`: strips leading/trailing underscores only. */
function trimUnderscore(s: string): string {
  let a = 0
  let b = s.length
  while (a < b && s[a] === '_') a++
  while (b > a && s[b - 1] === '_') b--
  return s.slice(a, b)
}

/**
 * Confirmation is target-specific. Two unrelated words that both received a broad
 * "word_stress" label are not independent evidence of the same learner habit.
 */
function evidenceKey(category: string, target: string): string {
  const cut = trimUnderscore(target.toLowerCase().replace(/[^a-z0-9']+/g, '_')).slice(0, 80)
  const normalizedTarget = ktTrim(cut).length === 0 ? 'unknown_target' : cut
  return `pronunciation.${pattern(category)}.${normalizedTarget}`
}

function hasPriorSessionEvidence(
  category: string,
  target: string,
  currentSessionId: number | null,
  items: readonly ErrorItemEntity[],
): boolean {
  if (!isPronunciation(category)) return true
  const targetEvidenceKey = evidenceKey(category, target)
  return items.some((item) =>
    isPronunciation(item.category) &&
    (item.patternId === targetEvidenceKey || item.key === `pron:${targetEvidenceKey}`) &&
    item.lastSessionId !== currentSessionId,
  )
}

export const PronunciationEvidencePolicy = {
  OBSERVED_STATE,
  isPronunciation,
  pattern,
  evidenceKey,
  hasPriorSessionEvidence,
}
