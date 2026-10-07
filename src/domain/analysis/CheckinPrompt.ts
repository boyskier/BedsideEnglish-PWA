// Port of analysis/CheckinPrompt.kt (Android HEAD fbb2da4e; unchanged since a39adacf).
// Decision/persistence logic for the confidence micro check-in shown every N sessions.
// Privacy contract: rating is a 1/2/3 integer stored locally only; testimonials never auto-sent.
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { ifBlank, takeLast } from '@/lib/kt'

export interface CheckinRecord { readonly rating: number; readonly date: string }
export interface Testimonial { readonly text: string; readonly date: string }

const CHECKIN_INTERVAL = 5 // show after every 5th completed session

function parseCheckinHistory(json: string): CheckinRecord[] {
  try {
    const arr = new JSONArray(ifBlank(json, () => '[]'))
    const out: CheckinRecord[] = []
    for (let i = 0; i < arr.length(); i++) {
      const o = arr.getJSONObject(i)
      out.push({ rating: o.optInt('rating', 0), date: o.optString('date', '') })
    }
    return out
  } catch {
    return []
  }
}

function parseTestimonials(json: string): Testimonial[] {
  try {
    const arr = new JSONArray(ifBlank(json, () => '[]'))
    const out: Testimonial[] = []
    for (let i = 0; i < arr.length(); i++) {
      const o = arr.getJSONObject(i)
      out.push({ text: o.optString('text', ''), date: o.optString('date', '') })
    }
    return out
  } catch {
    return []
  }
}

export const CheckinPrompt = {
  CHECKIN_INTERVAL,

  /** Whether the check-in dialog should be shown now (never on the "demo" voice backend, R2-4). */
  shouldShowCheckin(voiceBackend: string, totalSessionsAnalyzed: number, lastCheckinSession: number): boolean {
    if (voiceBackend === 'demo') return false
    if (totalSessionsAnalyzed < CHECKIN_INTERVAL) return false
    return totalSessionsAnalyzed - lastCheckinSession >= CHECKIN_INTERVAL
  },

  shouldAskTestimonial(rating: number): boolean {
    return rating >= 2
  },

  parseCheckinHistory,

  appendRating(historyJson: string, rating: number, todayIso: string): string {
    const history = takeLast<CheckinRecord>([...parseCheckinHistory(historyJson), { rating, date: todayIso }], 50)
    const arr = new JSONArray()
    for (const r of history) arr.put(new JSONObject().put('rating', r.rating).put('date', r.date))
    return arr.toString()
  },

  parseTestimonials,

  /** Store testimonial locally only — never transmitted automatically. */
  appendTestimonial(itemsJson: string, text: string, todayIso: string): string {
    const items = takeLast<Testimonial>([...parseTestimonials(itemsJson), { text, date: todayIso }], 20)
    const arr = new JSONArray()
    for (const t of items) arr.put(new JSONObject().put('text', t.text).put('date', t.date))
    return arr.toString()
  },
}
