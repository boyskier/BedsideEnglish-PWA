// Port of analysis/ReviewBuilder.kt (group B2-srs).
//
// Builds a personalised "Practice My Mistakes" session from the user's own history. DB access
// (due/active error items, recent sessions) is the caller's responsibility; this object only
// ranks/aggregates already-fetched data and builds the dynamic case + eval.
//
// Android-only seam: buildReviewEval read `eval/correction_review.json` through
// `Context.assets`. The PWA passes a [ReviewEvalAssets] reader instead (the shipped content lives
// byte-identical under public/content/eval/); everything after the read is ported unchanged.
import type { ErrorItemEntity } from '@/domain/db/Entities'
import { ktIsBlank, ktTrim } from '@/lib/kt'
import { JSONArray, JSONObject } from '@/lib/orgjson'
import type { KMap } from './ktText'
import { mapGet } from './SessionMapper'

export const REVIEW_MIN_TARGETS = 3
export const REVIEW_MAX_TARGETS = 6
export const REVIEW_SESSION_LOOKBACK = 50

export interface ReviewTarget {
  key: string | null
  original: string
  corrected: string
  explanation: string
  count: number
}

/** ReviewTarget(...) with the Kotlin default `key = null`. */
export function reviewTarget(init: Omit<ReviewTarget, 'key'> & Partial<Pick<ReviewTarget, 'key'>>): ReviewTarget {
  return { key: null, ...init }
}

/** Replacement for `Context.assets.open(path).bufferedReader().readText()`. */
export interface ReviewEvalAssets {
  readAssetText(path: string): string
}

const JAVA_WS_RUN = /[ \t\n\x0B\f\r]+/

/** Kotlin `List.take(n)`: throws on a negative count. */
function take<T>(xs: readonly T[], n: number): T[] {
  if (n < 0) throw new Error(`IllegalArgumentException: Requested element count ${n} is less than zero.`)
  return xs.slice(0, n)
}

/** ReviewBuilder.kt:29 norm — lowercase (Locale.ROOT), trim, collapse Java `\s+` runs. */
function norm(s: string | null | undefined): string {
  return ktTrim((s ?? '').toLowerCase()).split(JAVA_WS_RUN).join(' ')
}

/** ReviewBuilder.kt:63 */
function dbRowToTarget(row: ErrorItemEntity): ReviewTarget {
  return {
    key: row.key,
    original: row.original,
    corrected: row.corrected,
    explanation: row.explanation,
    count: row.seenCount > 0 ? row.seenCount : 1,
  }
}

/** ReviewBuilder.kt:93 */
function buildPersona(targets: readonly ReviewTarget[]): string {
  const lines = targets.map((t, i) => {
    let line = `${i + 1}. was: "${t.original}"  ->  aim: "${t.corrected}"`
    if (t.explanation.length > 0) {
      line += `  (why: ${t.explanation})`
    }
    return line
  })
  const targetBlock = lines.join('\n')
  return 'You are a friendly clinical-English coach running a PERSONALISED REVIEW for a ' +
    'beginner medical student.\n' +
    'The student previously made the language errors listed below. Create short, natural ' +
    'practice moments that prompt the student to PRODUCE the improved version OUT LOUD — ' +
    'without telling them the answer first.\n\n' +
    'TARGET ITEMS (the student should now produce the improved form):\n' +
    `${targetBlock}\n\n` +
    'Rules:\n' +
    '- Each turn, role-play ONE realistic situation (usually as a patient) that naturally ' +
    'calls for one target item, then pause and wait for the student.\n' +
    '- Do NOT say the improved phrase yourself. Let the student attempt it.\n' +
    '- If they produce it well, briefly praise and move to the next item.\n' +
    '- If they miss it or fall back into the old form, give a SMALL hint (not the full ' +
    'answer) and let them try again.\n' +
    '- Cover every target item at least once, then revisit any they struggled with.\n' +
    '- Keep your turns short. The session ends when the student says ' +
    '"I\'d like to end the session."'
}

export const ReviewBuilder = {
  /**
   * ReviewBuilder.kt:36 — collapse the `corrections` field across sessions (most-recent-first)
   * into a ranked list keyed by normalized `corrected` text; insertion order (== recency) is the
   * stable tie-breaker.
   */
  aggregateCorrections(sessions: readonly KMap[], maxItems: number = REVIEW_MAX_TARGETS): ReviewTarget[] {
    const groups = new Map<string, ReviewTarget>()
    for (const sess of sessions) {
      const raw = mapGet(sess, 'corrections')
      if (typeof raw !== 'string') continue
      if (ktIsBlank(raw)) continue
      let items: JSONArray
      try {
        items = new JSONArray(raw)
      } catch {
        continue
      }
      for (let i = 0; i < items.length(); i++) {
        const c = items.optJSONObject(i)
        if (c == null) continue
        const corrected = ktTrim(c.optString('corrected', ''))
        if (corrected.length === 0) continue
        const key = norm(corrected)
        const existing = groups.get(key)
        if (existing === undefined) {
          groups.set(key, {
            key: null,
            original: ktTrim(c.optString('original', '')),
            corrected,
            explanation: ktTrim(c.optString('explanation', '')),
            count: 1,
          })
        } else {
          // LinkedHashMap.put on an existing key keeps its original position.
          groups.set(key, { ...existing, count: existing.count + 1 })
        }
      }
    }
    // sortedByDescending { count } — stable.
    const sorted = [...groups.values()].sort((a, b) => (a.count < b.count ? 1 : a.count > b.count ? -1 : 0))
    return take(sorted, maxItems)
  },

  /**
   * ReviewBuilder.kt:78 — select review targets, preferring SRS-due items over raw aggregation:
   * 1) overdue items, 2) any active (non-mastered) items if nothing is due, 3) cold-start
   * aggregation of recent session `corrections` blobs.
   */
  prepareTargets(
    dueItems: readonly ErrorItemEntity[],
    activeItems: readonly ErrorItemEntity[],
    recentSessions: readonly KMap[],
    maxItems: number = REVIEW_MAX_TARGETS,
  ): ReviewTarget[] {
    if (dueItems.length > 0) {
      return take(dueItems, maxItems).map(dbRowToTarget)
    }
    if (activeItems.length >= REVIEW_MIN_TARGETS) {
      return take(activeItems, maxItems).map(dbRowToTarget)
    }
    return ReviewBuilder.aggregateCorrections(take(recentSessions, REVIEW_SESSION_LOOKBACK), maxItems)
  },

  /** ReviewBuilder.kt:122 — a dynamic case object compatible with the encounter session. */
  buildReviewCase(targets: readonly ReviewTarget[]): JSONObject {
    const kase = new JSONObject()
    kase.put('id', 'review_corrections')
    kase.put('system', 'review')
    kase.put('difficulty', 'beginner')
    kase.put('eval_template', 'correction_review')
    kase.put('learner_level', 'preclinical')
    kase.put('coaching_mode', true)
    kase.put('patient_name', 'My Mistakes Review')
    kase.put('chief_complaint', 'personalised review of your past corrections')
    kase.put('persona_override', buildPersona(targets))
    kase.put('target_corrections', new JSONArray(targets.map((it) =>
      // org.json put(key, null) removes the key, so a null ReviewTarget.key is simply absent.
      new JSONObject().put('key', it.key).put('original', it.original).put('corrected', it.corrected).put('explanation', it.explanation),
    )))
    kase.put('suggested_questions', new JSONArray())

    const aim = new JSONObject()
    aim.put('name', 'Aim for these improved phrases')
    aim.put('phrases', new JSONArray(targets.map((it) => it.corrected)))
    kase.put('phrase_categories', new JSONArray().put(aim))
    return kase
  },

  /** ReviewBuilder.kt:146 — load the base eval and inject one checklist item per target. */
  buildReviewEval(assets: ReviewEvalAssets, targets: readonly ReviewTarget[]): JSONObject {
    const text = assets.readAssetText('eval/correction_review.json')
    const ev = new JSONObject(text)
    const checklist = new JSONArray()
    for (const t of targets) {
      checklist.put(
        new JSONObject()
          .put('item', `used the improved form: "${t.corrected}"`)
          .put('required', true),
      )
    }
    ev.put('checklist', checklist)
    return ev
  },
}
