// Port of export/AnkiExporter.kt — session corrections as Anki import text / CSV.
import { type AnyMap, ktAnyToString, mapGet } from '@/domain/analysis/SessionMapper'
import { ktEqualsIgnoreCase } from '@/domain/analysis/ktText'
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { ktIsBlank, ktTrim } from '@/lib/kt'

/** AnkiExporter.kt:18 */
export interface AnkiCard {
  front: string
  back: string
  tags: string[]
}

/** AnkiExporter.kt:24 — one SRS mistake row flattened to plain strings. */
export interface SrsExportItem {
  original: string
  corrected: string
  explanation: string
  category: string
}

/** `x as? String` */
const asString = (v: unknown): string | null => (typeof v === 'string' ? v : null)

/** Kotlin `s.replace(" ", "_")` (literal, all). */
const underscoreSpaces = (s: string): string => s.replaceAll(' ', '_')

/** `JSONArray(raw)` guarded as in the Kotlin (`isNullOrBlank` -> empty, parse failure -> empty). */
function parseCorrectionsColumn(raw: string | null): JSONArray {
  try {
    return raw === null || ktIsBlank(raw) ? new JSONArray() : new JSONArray(raw)
  } catch {
    return new JSONArray()
  }
}

/** Anki's plain-text importer is line-based: flatten tabs/newlines, then trim. */
function clean(s: string): string {
  return ktTrim(s.replaceAll('\t', ' ').replaceAll('\n', ' ').replaceAll('\r', ' '))
}

export const AnkiExporter = {
  /** AnkiExporter.kt:38 — cards straight from the SRS mistake list. */
  extractSrsCards(items: readonly SrsExportItem[]): AnkiCard[] {
    const out: AnkiCard[] = []
    for (const item of items) {
      const front = ktTrim(item.original)
      const corrected = ktTrim(item.corrected)
      if (front.length === 0 || corrected.length === 0) continue
      const explanation = ktTrim(item.explanation)
      out.push({
        front,
        back: corrected + (explanation.length === 0 ? '' : ` — ${explanation}`),
        tags: [underscoreSpaces(ktIsBlank(item.category) ? 'other' : item.category), 'mvt-srs'],
      })
    }
    return out
  },

  /** AnkiExporter.kt:58 — cards from sessions: own tags + `mvt-<mode>` + `date-<YYYY-MM-DD>`. */
  extractCards(sessions: readonly AnyMap[]): AnkiCard[] {
    const cards: AnkiCard[] = []
    for (const session of sessions) {
      let analysis = new JSONObject()
      const rawResponse = asString(mapGet(session, 'raw_claude_response'))
      if (rawResponse !== null && rawResponse.length > 0) {
        try {
          analysis = new JSONObject(rawResponse)
        } catch {
          analysis = new JSONObject()
        }
      }
      const auditedCorrections = parseCorrectionsColumn(asString(mapGet(session, 'corrections')))
      let hasDecisionAudit = false
      for (let index = 0; index < auditedCorrections.length(); index++) {
        if (auditedCorrections.optJSONObject(index)?.has('decision') === true) { hasDecisionAudit = true; break }
      }
      // New sessions treat model corrections as pending suggestions: export only accepted items.
      if (hasDecisionAudit) {
        const acceptedCards = new JSONArray()
        for (let i = 0; i < auditedCorrections.length(); i++) {
          const correction = auditedCorrections.optJSONObject(i)
          if (correction === null) continue
          if (!ktEqualsIgnoreCase(correction.optString('decision'), 'accepted')) continue
          const original = ktTrim(correction.optString('original', ''))
          const corrected = ktTrim(correction.optString('corrected', ''))
          if (original.length === 0 || corrected.length === 0) continue
          const explanation = ktTrim(correction.optString('explanation', ''))
          acceptedCards.put(
            new JSONObject()
              .put('front', original)
              .put('back', corrected + (explanation.length === 0 ? '' : ` — ${explanation}`))
              .put('tags', new JSONArray().put(correction.optString('category', 'other'))),
          )
        }
        analysis.put('anki_cards', acceptedCards)
      }
      // Cards can live in their own DB column even when raw_claude_response has scores/metrics.
      const existing = analysis.optJSONArray('anki_cards')
      if (!hasDecisionAudit && (existing === null || existing.length() === 0)) {
        const ankiCardsRaw = asString(mapGet(session, 'anki_cards'))
        if (ankiCardsRaw !== null && ankiCardsRaw.length > 0) {
          try {
            analysis.put('anki_cards', new JSONArray(ankiCardsRaw))
          } catch {
            // fall through to the correction-derived compatibility cards below
          }
        }
      }

      let cardsArr = analysis.optJSONArray('anki_cards') ?? new JSONArray()
      // Older sessions were never asked for anki_cards: derive one recall card per correction.
      if (cardsArr.length() === 0 && !hasDecisionAudit) {
        const corrections = analysis.optJSONArray('corrections') ??
          parseCorrectionsColumn(asString(mapGet(session, 'corrections')))
        const derived = new JSONArray()
        for (let i = 0; i < corrections.length(); i++) {
          const correction = corrections.optJSONObject(i)
          if (correction === null) continue
          const original = ktTrim(correction.optString('original', ''))
          const corrected = ktTrim(correction.optString('corrected', ''))
          if (original.length === 0 || corrected.length === 0) continue
          const explanation = ktTrim(correction.optString('explanation', ''))
          const category = correction.optString('category', 'other')
          derived.put(
            new JSONObject()
              .put('front', original)
              .put('back', corrected + (explanation.length === 0 ? '' : ` — ${explanation}`))
              .put('tags', new JSONArray().put(category)),
          )
        }
        cardsArr = derived
      }
      const createdAtV = mapGet(session, 'created_at')
      const createdAt = (createdAtV == null ? '' : ktAnyToString(createdAtV)).slice(0, 10)
      const mode = asString(mapGet(session, 'mode')) ?? 'session'
      const cleanMode = underscoreSpaces(mode)

      for (let i = 0; i < cardsArr.length(); i++) {
        const card = cardsArr.optJSONObject(i)
        if (card === null) continue
        const tagsArr = card.optJSONArray('tags') ?? new JSONArray()
        const cleanTags: string[] = []
        for (let t = 0; t < tagsArr.length(); t++) cleanTags.push(underscoreSpaces(tagsArr.optString(t, '')))
        cards.push({
          front: card.optString('front', ''),
          back: card.optString('back', ''),
          tags: [...cleanTags, `mvt-${cleanMode}`, `date-${createdAt}`],
        })
      }
    }
    return cards
  },

  /** AnkiExporter.kt:171 — Anki's tab-separated plain-text import format. */
  buildAnkiImportText(cards: readonly AnkiCard[]): string {
    const cleanFront = (s: string): string => {
      const c = clean(s)
      return c.startsWith('#') ? '&#35;' + c.substring(1) : c
    }
    const lines = [
      '#separator:tab',
      '#html:false',
      '#columns:Front\tBack\tTags',
      '#tags column:3',
    ]
    for (const card of cards) lines.push(`${cleanFront(card.front)}\t${clean(card.back)}\t${card.tags.join(' ')}`)
    return lines.join('\n')
  },

  /** AnkiExporter.kt:199 — CSV (every field quoted; `#separator:comma`). */
  buildCsv(cards: readonly AnkiCard[]): string {
    const quote = (s: string): string => '"' + clean(s).replaceAll('"', '""') + '"'
    const lines = [
      '#separator:comma',
      '#html:false',
      '#columns:Front,Back,Tags',
      '#tags column:3',
    ]
    for (const card of cards) lines.push([quote(card.front), quote(card.back), quote(card.tags.join(' '))].join(','))
    return lines.join('\n')
  },

  /** AnkiExporter.kt:225 — null when there were no cards (callers must not claim a deck was saved). */
  exportSessionsToImportText(sessions: readonly AnyMap[]): string | null {
    const cards = AnkiExporter.extractCards(sessions)
    if (cards.length === 0) return null
    return AnkiExporter.buildAnkiImportText(cards)
  },

  /** AnkiExporter.kt:232 */
  exportSessionsToCsv(sessions: readonly AnyMap[]): string | null {
    const cards = AnkiExporter.extractCards(sessions)
    if (cards.length === 0) return null
    return AnkiExporter.buildCsv(cards)
  },
}
