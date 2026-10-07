// Port of analysis/MyPhrasebook.kt — the learner's own collected expressions (the half of the
// phrasebook the app does not write). Stored as one compact settings value; drills under
// SayItProgressTracker keys `category|phrase` with category [MyPhrasebook.CATEGORY].
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { ktIsBlank, ktIsNotBlank, ktTrim } from '@/lib/kt'
import { isCancellation } from '@/domain/api/JvmExceptions'
import { ErrorIdentity } from '@/domain/db/ErrorIdentity'
import { EverydayPhrasebook, everydayPhrase, type EverydayPhraseCategory } from './EverydayPhrasebook'

/** One expression the learner kept from their own conversation. */
export interface MyPhrase {
  /** The better way to say it — the sentence they will drill. */
  en: string
  /** What they actually said, kept as the reason this line is here. */
  original: string
  /** One line on why the replacement is better, from the correction it came from. */
  note: string
  /** Where it came from ("Everyday · At the lab"), for the drill list. */
  source: string
  addedAt: number
}

export function myPhrase(init: Pick<MyPhrase, 'en'> & Partial<MyPhrase>): MyPhrase {
  return { original: '', note: '', source: '', addedAt: 0, ...init }
}

export const MyPhrasebook = {
  SETTING_KEY: 'my_phrasebook_v1',

  /** The Say It category kept expressions drill under. Part of every stored progress key. */
  CATEGORY: 'My expressions',

  /** Ceiling on kept expressions; past this the oldest entries are dropped. */
  MAX_ENTRIES: 60,

  read(json: string): MyPhrase[] {
    try {
      const array = new JSONArray(ktIsNotBlank(json) ? json : '[]')
      const out: MyPhrase[] = []
      for (let index = 0; index < array.length(); index++) {
        const entry = array.optJSONObject(index)
        if (entry === null) continue
        const en = ktTrim(entry.optString('en'))
        if (en.length === 0) continue
        out.push({
          en,
          original: ktTrim(entry.optString('original')),
          note: ktTrim(entry.optString('note')),
          source: ktTrim(entry.optString('source')),
          addedAt: Math.max(entry.optLong('addedAt', 0), 0),
        })
      }
      return out
    } catch (e) {
      if (isCancellation(e)) throw e
      return []
    }
  },

  write(phrases: readonly MyPhrase[]): string {
    const array = new JSONArray()
    phrases.forEach((phrase) => {
      array.put(new JSONObject()
        .put('en', phrase.en)
        .put('original', phrase.original)
        .put('note', phrase.note)
        .put('source', phrase.source)
        .put('addedAt', phrase.addedAt))
    })
    return array.toString()
  },

  /**
   * Add one expression, newest first. Re-adding a line already kept updates it in place (keeping
   * its position and original timestamp) rather than duplicating it.
   */
  add(phrases: readonly MyPhrase[], phrase: MyPhrase): MyPhrase[] {
    if (ktIsBlank(phrase.en)) return [...phrases]
    const key = ErrorIdentity.normalize(phrase.en)
    const existingIndex = phrases.findIndex((it) => ErrorIdentity.normalize(it.en) === key)
    if (existingIndex >= 0) {
      const out = [...phrases]
      const existing = out[existingIndex]
      out[existingIndex] = { ...phrase, addedAt: existing.addedAt > 0 ? existing.addedAt : phrase.addedAt }
      return out
    }
    return [phrase, ...phrases].slice(0, MyPhrasebook.MAX_ENTRIES)
  },

  /** Forget one expression. Matching is normalized so the UI can pass the displayed text back. */
  remove(phrases: readonly MyPhrase[], en: string): MyPhrase[] {
    const key = ErrorIdentity.normalize(en)
    return phrases.filter((it) => ErrorIdentity.normalize(it.en) !== key)
  },

  contains(phrases: readonly MyPhrase[], en: string): boolean {
    const key = ErrorIdentity.normalize(en)
    return phrases.some((it) => ErrorIdentity.normalize(it.en) === key)
  },

  /** The kept expressions as a phrasebook category, so the drill screen reads one shape. */
  asCategory(phrases: readonly MyPhrase[]): EverydayPhraseCategory | null {
    if (phrases.length === 0) return null
    return {
      id: 'mine',
      name: MyPhrasebook.CATEGORY,
      goal: null,
      phrases: phrases.map((phrase) => everydayPhrase({
        en: phrase.en,
        function: phrase.source,
        gloss: ktIsBlank(phrase.note) ? null : phrase.note,
        register: null,
        why: ktIsNotBlank(phrase.original) ? phrase.original : null,
        skeleton: EverydayPhrasebook.skeletonFor(phrase.en),
        categoryId: 'mine',
        categoryName: MyPhrasebook.CATEGORY,
      })),
    }
  },
}
