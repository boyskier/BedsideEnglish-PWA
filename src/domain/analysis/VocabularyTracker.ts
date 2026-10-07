// Port of analysis/VocabularyTracker.kt (app/analysis/vocabulary_tracker.py).
//
// Android reads `oet_wordlist.json` from the APK assets through a Context. The domain port takes
// the asset read as an injected `WordlistSource` (returns the file text, or throws when the read
// fails); the PWA wires it to the shipped `public/content/oet_wordlist.json`.
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { capitalizeFirst, ktTrim } from '@/lib/kt'

/** VocabularyTracker.kt:9 */
export interface VocabTerm {
  jargon: string
  laymanTerm: string
  category: string
}

/** VocabularyTracker.kt:15 */
export interface VocabularyCoverage {
  usedCount: number
  totalCount: number
  percentage: number
  unlocked: VocabTerm[]
  locked: VocabTerm[]
}

/** Replaces `context.assets.open("oet_wordlist.json").readText()`. */
export type WordlistSource = () => string

/** One wordlist entry with its needles already lower-cased (VocabularyTracker.kt:33). */
interface PreparedTerm {
  term: VocabTerm
  needles: string[]
}

// Kotlin keeps a SoftReference; the PWA keeps a plain module cache (never caches an empty list).
let cachedTerms: PreparedTerm[] | null = null

function loadWordlist(source: WordlistSource): JSONObject {
  try {
    return new JSONObject(source())
  } catch {
    return new JSONObject()
  }
}

function titleCase(value: string): string {
  return value.replaceAll('_', ' ').split(' ').map((w) => capitalizeFirst(w)).join(' ')
}

/** VocabularyTracker.kt:62 prepareTerms */
function prepareTerms(wordlist: JSONObject): PreparedTerm[] {
  if (wordlist.length() === 0) return []
  const prepared: PreparedTerm[] = []
  for (const category of wordlist.keys()) {
    const items = wordlist.optJSONArray(category)
    if (items == null) continue
    if (category === 'communication_phrases') {
      for (let i = 0; i < items.length(); i++) {
        const item = items.optJSONObject(i)
        if (item == null) continue
        const intent = item.optString('intent', '')
        const phrasesArr = item.optJSONArray('phrases') ?? new JSONArray()
        const phrases: string[] = []
        for (let j = 0; j < phrasesArr.length(); j++) phrases.push(phrasesArr.getString(j))
        prepared.push({
          term: { jargon: titleCase(intent), laymanTerm: phrases.join(', '), category: 'Communication Phrases' },
          needles: phrases.map((it) => it.toLowerCase()),
        })
      }
    } else {
      const catName = titleCase(category)
      for (let i = 0; i < items.length(); i++) {
        const item = items.optJSONObject(i)
        if (item == null) continue
        const layman = item.optString('layman_term', '')
        prepared.push({
          term: { jargon: item.optString('jargon', ''), laymanTerm: layman, category: catName },
          // Matches the previous `layman.split(",")` synonym handling, minus the empty entries.
          needles: layman.split(',').map((it) => ktTrim(it).toLowerCase()).filter((it) => it.length > 0),
        })
      }
    }
  }
  return prepared
}

function preparedTerms(source: WordlistSource): PreparedTerm[] {
  if (cachedTerms) return cachedTerms
  const prepared = prepareTerms(loadWordlist(source))
  // An empty list means the asset read/parse failed; don't cache that permanently.
  if (prepared.length > 0) cachedTerms = prepared
  return prepared
}

export const VocabularyTracker = {
  /** VocabularyTracker.kt:103 — transcripts use the Python role convention ("user" = learner). */
  calculateVocabularyCoverage(source: WordlistSource, transcripts: readonly string[]): VocabularyCoverage {
    const terms = preparedTerms(source)
    if (terms.length === 0) return { usedCount: 0, totalCount: 0, percentage: 0, unlocked: [], locked: [] }

    let allUserText = ' '
    for (const tJson of transcripts) {
      try {
        const turns = new JSONArray(tJson)
        for (let i = 0; i < turns.length(); i++) {
          const turn = turns.getJSONObject(i)
          if (turn.optString('role') === 'user') allUserText += turn.optString('text', '').toLowerCase() + ' '
        }
      } catch {
        continue
      }
    }
    const fullText = allUserText

    const unlocked: VocabTerm[] = []
    const locked: VocabTerm[] = []
    for (const prepared of terms) {
      if (prepared.needles.some((it) => fullText.includes(it))) unlocked.push(prepared.term)
      else locked.push(prepared.term)
    }

    const total = unlocked.length + locked.length
    const percentage = total > 0 ? Math.trunc((unlocked.length / total) * 100) : 0
    return { usedCount: unlocked.length, totalCount: total, percentage, unlocked, locked }
  },

  /** Test hook: drop the prepared-term cache (Kotlin's SoftReference may be reclaimed at any time). */
  clearCache(): void {
    cachedTerms = null
  },
}
