// ui/screens/PronunciationLabScreen.kt:62-118. Pure list and display decisions.
import type { ErrorItemEntity } from '@/domain/db/Entities'
import { PronunciationEvidencePolicy } from '@/domain/analysis/PronunciationEvidencePolicy'

const LABELS: Record<string, string> = {
  r_l: 'r · l', f_p: 'f · p', th: 'th', final_consonant: 'final',
  consonant_cluster: 'cluster', word_stress: 'stress', sentence_stress: 'sentence stress',
  rhythm: 'rhythm', intonation: 'intonation', linking_reduction: 'linking',
  inserted_vowel: 'extra vowel', vowel: 'vowel',
}

export type Mastery = 'DUE' | 'LEARNING' | 'OBSERVED' | 'DONE'

export const PronunciationLab = {
  pronunciationItems(items: readonly ErrorItemEntity[]): ErrorItemEntity[] {
    return items.filter((it) => it.category.toLowerCase().startsWith('pronunciation'))
  },
  pattern: PronunciationEvidencePolicy.pattern,
  patternLabel(pattern: string): string { return LABELS[pattern] ?? 'other' },
  patternsPresent(items: readonly ErrorItemEntity[]): string[] {
    const counts = new Map<string, number>()
    for (const item of PronunciationLab.pronunciationItems(items)) {
      const pattern = PronunciationEvidencePolicy.pattern(item.category)
      counts.set(pattern, (counts.get(pattern) ?? 0) + 1)
    }
    return [...counts.keys()].sort((a, b) => (counts.get(b)! - counts.get(a)!) || a.localeCompare(b))
  },
  mastery(item: ErrorItemEntity, nowIso: string): Mastery {
    if (item.state === 'mastered') return 'DONE'
    if (item.state === 'observed') return 'OBSERVED'
    return item.dueAt <= nowIso ? 'DUE' : 'LEARNING'
  },
  progress(item: ErrorItemEntity): number {
    return ({ mastered: 1, review: .75, learning: .45, observed: .08 } as Record<string, number>)[item.state] ?? .18
  },
  sorted(items: readonly ErrorItemEntity[], nowIso: string, pattern: string | null): ErrorItemEntity[] {
    const order: Record<Mastery, number> = { DUE: 0, LEARNING: 1, OBSERVED: 2, DONE: 3 }
    return items.filter((it) => pattern == null || PronunciationEvidencePolicy.pattern(it.category) === pattern)
      .sort((a, b) => order[PronunciationLab.mastery(a, nowIso)] - order[PronunciationLab.mastery(b, nowIso)] ||
        (a.lastSeen < b.lastSeen ? 1 : a.lastSeen > b.lastSeen ? -1 : 0))
  },
}
