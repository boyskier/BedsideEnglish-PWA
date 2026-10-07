// Port of analysis/PronunciationDrillBuilder.kt — perception -> articulation -> controlled
// production -> contextual transfer.
import { ktIsBlank, ktTrim } from '@/lib/kt'
import { PronunciationEvidencePolicy } from './PronunciationEvidencePolicy'
import { ktEqualsIgnoreCase } from './KtStringCompat'

export interface PronunciationDrillStage {
  label: string
  text: string
  instruction: string
  /**
   * When present, the UI can run a perception-discrimination quiz before asking for production.
   * Kotlin Pair<String, String> as [first, second]; null when the pattern has no clean minimal pair.
   */
  minimalPair: readonly [string, string] | null
}

export function pronunciationDrillStage(
  label: string,
  text: string,
  instruction = '',
  minimalPair: readonly [string, string] | null = null,
): PronunciationDrillStage {
  return { label, text, instruction, minimalPair }
}

const contrasts: ReadonlyMap<string, string> = new Map([
  ['r_l', 'right, light'],
  ['f_p', 'fan, pan'],
  ['th', 'thin, tin; this, dis'],
  ['final_consonant', 'cap, cab'],
  ['consonant_cluster', 'ask, asked'],
  ['inserted_vowel', 'school, not suh-cool'],
  ['vowel', 'ship, sheep'],
])

const mouthCues: ReadonlyMap<string, string> = new Map([
  ['r_l', 'For /l/, touch the tongue tip behind the upper teeth. For /r/, keep it back.'],
  ['f_p', 'For /f/, keep air flowing between the lower lip and upper teeth; /p/ is one burst.'],
  ['th', 'Place the tongue tip lightly between the teeth and let air pass.'],
  ['final_consonant', 'Finish the last consonant without adding an extra vowel.'],
  ['consonant_cluster', 'Keep every consonant; slow down first, then reconnect them.'],
  ['inserted_vowel', 'Move directly between consonants without adding an extra uh sound.'],
  ['word_stress', 'Make one syllable longer, clearer, and slightly louder than the others.'],
  ['sentence_stress', 'Stress the meaning-critical word and reduce less important words.'],
  ['rhythm', 'Keep stressed beats clear and compress the unstressed syllables between them.'],
  ['intonation', 'Use pitch movement to mark whether you are asking, checking, or stating.'],
  ['linking_reduction', 'Connect word boundaries smoothly without deleting the key consonant.'],
  ['vowel', 'Hold the target vowel steady before adding the surrounding consonants.'],
])

/**
 * A clean two-single-word minimal pair from a contrast string, or null. "right, light" ->
 * ["right","light"]; "thin, tin; this, dis" -> ["thin","tin"]; "school, not suh-cool" -> null.
 */
function minimalPairOf(contrast: string): readonly [string, string] | null {
  const firstPair = contrast.split(';')[0]
  const words = firstPair.split(',').map((it) => ktTrim(it)).filter((it) => it.length > 0)
  if (words.length < 2) return null
  const a = words[0]
  const b = words[1]
  const singleWord = /^[A-Za-z]+$/
  if (!singleWord.test(a) || !singleWord.test(b)) return null
  if (ktEqualsIgnoreCase(a, b)) return null
  return [a, b]
}

function build(target: string, category: string, domain: string): PronunciationDrillStage[] {
  const clean = ktTrim(target)
  if (ktIsBlank(clean)) return []
  const pattern = PronunciationEvidencePolicy.pattern(category)
  const stages: PronunciationDrillStage[] = []
  const contrast = contrasts.get(pattern)
  if (contrast !== undefined) {
    stages.push(pronunciationDrillStage(
      'Hear the contrast',
      contrast,
      'Listen first. Identify which side contains the sound you need before repeating.',
      minimalPairOf(contrast),
    ))
  }
  const cue = mouthCues.get(pattern)
  if (cue !== undefined) {
    stages.push(pronunciationDrillStage('Mouth or stress cue', clean, cue))
  }
  stages.push(pronunciationDrillStage(
    'Target',
    clean,
    'Say it slowly once, then at a natural speed without changing the key sound or stress.',
  ))
  stages.push(pronunciationDrillStage(
    'Carrier phrase',
    `Please confirm the term: ${clean}.`,
    'Keep the target clear inside a short phrase.',
  ))
  stages.push(pronunciationDrillStage(
    'New context',
    ktEqualsIgnoreCase(domain, 'clinical')
      ? `I want to clarify the clinical term ${clean}.`
      : `I want to make the word ${clean} clear.`,
    'Say the whole sentence naturally. Preserve the target while shifting attention to meaning.',
  ))
  // distinctBy { it.label to it.text.lowercase() }
  const seen = new Set<string>()
  return stages.filter((s) => {
    const key = JSON.stringify([s.label, s.text.toLowerCase()])
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export const PronunciationDrillBuilder = {
  minimalPairOf,
  build,
}
