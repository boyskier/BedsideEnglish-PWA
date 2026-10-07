// Port of analysis/L1InterferenceAnalyzer.kt — legacy category roll-up of SRS error items.
import type { ErrorItemEntity } from '@/domain/db/Entities'

function analyzeMistakeGenome(errors: readonly ErrorItemEntity[]): Map<string, number> {
  const genome = new Map<string, number>()

  for (const error of errors) {
    const rawCategory = error.category.toLowerCase()

    let mappedCategory: string
    if (rawCategory.includes('article')) mappedCategory = 'Articles (a/the)'
    else if (rawCategory.includes('plural')) mappedCategory = 'Pluralization'
    else if (rawCategory.includes('verb_tense') || rawCategory.includes('tense')) mappedCategory = 'Verb Tense'
    else if (rawCategory.includes('preposition')) mappedCategory = 'Prepositions'
    else if (rawCategory.includes('word_order')) mappedCategory = 'Word Order'
    else if (rawCategory.includes('word_choice') || rawCategory.includes('vocabulary')) mappedCategory = 'Vocabulary/Word Choice'
    else if (rawCategory.includes('konglish') || rawCategory.includes('conglish')) mappedCategory = 'L1 Direct Translation'
    else if (rawCategory.includes('register')) mappedCategory = 'Register/Tone'
    else if (rawCategory.includes('pronunciation')) mappedCategory = 'Pronunciation'
    else {
      const expl = error.explanation.toLowerCase()
      if (expl.includes('article') || expl.includes('a/an') || expl.includes('the')) mappedCategory = 'Articles (a/the)'
      else if (expl.includes('tense') || expl.includes('past') || expl.includes('future')) mappedCategory = 'Verb Tense'
      else if (expl.includes('preposition') || expl.includes('in/on/at')) mappedCategory = 'Prepositions'
      else if (expl.includes('plural') || expl.includes('singular')) mappedCategory = 'Pluralization'
      else if (expl.includes('vocabulary') || expl.includes('word choice')) mappedCategory = 'Vocabulary/Word Choice'
      else if (expl.includes('conglish') || expl.includes('konglish') || expl.includes('literal translation')) mappedCategory = 'L1 Direct Translation'
      else if (expl.includes('word order')) mappedCategory = 'Word Order'
      else if (expl.includes('register') || expl.includes('tone')) mappedCategory = 'Register/Tone'
      else if (expl.includes('pronunciation')) mappedCategory = 'Pronunciation'
      else mappedCategory = 'Other Grammar'
    }

    genome.set(mappedCategory, (genome.get(mappedCategory) ?? 0) + error.seenCount + 1)
  }

  // sortedByDescending is stable; associate keeps that order (LinkedHashMap).
  return new Map([...genome.entries()].sort((a, b) => b[1] - a[1]))
}

export const L1InterferenceAnalyzer = {
  analyzeMistakeGenome,
}
