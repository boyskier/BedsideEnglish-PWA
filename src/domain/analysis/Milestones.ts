// Port of analysis/Milestones.kt — practice milestones (lifetime thresholds for sessions, spoken
// minutes, streak days, mistakes mastered), checked after each analyzed session. Pure: the caller
// supplies stats plus a settings get/set pair (Repository.getSetting/setSetting).
import { JSONArray } from '@/lib/orgjson'
import { ktIsNotBlank } from '@/lib/kt'
import { isCancellation } from '@/domain/api/JvmExceptions'

export interface Milestone {
  id: string
  metric: string
  threshold: number
  label: string
}

const m = (id: string, metric: string, threshold: number, label: string): Milestone => ({ id, metric, threshold, label })

/** Kotlin `Map<String, Int>` stats; a plain record is accepted too. */
export type MilestoneStats = ReadonlyMap<string, number> | Readonly<Record<string, number>>

function statOf(stats: MilestoneStats, key: string): number | undefined {
  if (stats instanceof Map) return stats.get(key)
  const rec = stats as Readonly<Record<string, number>>
  return Object.prototype.hasOwnProperty.call(rec, key) ? rec[key] : undefined
}

function parseIdSet(json: string): Set<string> {
  try {
    const arr = new JSONArray(ktIsNotBlank(json) ? json : '[]')
    const out = new Set<string>()
    for (let i = 0; i < arr.length(); i++) out.add(arr.getString(i))
    return out
  } catch (e) {
    if (isCancellation(e)) throw e
    return new Set()
  }
}

export const Milestones = {
  MILESTONES: [
    m('sessions_1', 'sessions', 1, 'First session complete — the hardest step is behind you'),
    m('sessions_10', 'sessions', 10, '10 practice sessions'),
    m('sessions_25', 'sessions', 25, '25 practice sessions'),
    m('sessions_50', 'sessions', 50, '50 practice sessions'),
    m('sessions_100', 'sessions', 100, '100 practice sessions'),
    m('sessions_250', 'sessions', 250, '250 practice sessions'),
    m('minutes_60', 'minutes', 60, '1 hour of English spoken out loud'),
    m('minutes_300', 'minutes', 300, '5 hours of English spoken out loud'),
    m('minutes_1000', 'minutes', 1000, '1,000 minutes of English spoken out loud'),
    m('streak_3', 'streak', 3, '3-day practice streak'),
    m('streak_7', 'streak', 7, '7-day practice streak'),
    m('streak_14', 'streak', 14, '14-day practice streak'),
    m('streak_30', 'streak', 30, '30-day practice streak'),
    m('mastered_1', 'mastered', 1, "First mistake mastered — it won't fool you again"),
    m('mastered_10', 'mastered', 10, '10 mistakes mastered'),
    m('mastered_25', 'mastered', 25, '25 mistakes mastered'),
    m('mastered_50', 'mastered', 50, '50 mistakes mastered'),
  ] as readonly Milestone[],

  SETTING_KEY: 'milestones_celebrated',
  MAX_CELEBRATED_AT_ONCE: 3,

  /** Every milestone whose threshold `stats` meets, in ladder order. */
  crossed(stats: MilestoneStats): Milestone[] {
    return Milestones.MILESTONES.filter((it) => (statOf(stats, it.metric) ?? 0) >= it.threshold)
  },

  /**
   * Return the milestones to celebrate right now, marking ALL crossed ones via [setSetting].
   * Celebrated = newly crossed since the last check, capped to MAX_CELEBRATED_AT_ONCE, highest
   * threshold first, so a returning user with a big backlog gets one dialog, not a pile.
   */
  checkAndMarkNew(stats: MilestoneStats, getSetting: () => string, setSetting: (value: string) => void): Milestone[] {
    const already = parseIdSet(getSetting())
    const allCrossed = Milestones.crossed(stats)
    const fresh = allCrossed.filter((it) => !already.has(it.id))
    if (fresh.length === 0) return []

    const union = [...new Set([...allCrossed.map((it) => it.id), ...already])].sort()
    setSetting(new JSONArray(union).toString())

    return [...fresh].sort((a, b) => b.threshold - a.threshold).slice(0, Milestones.MAX_CELEBRATED_AT_ONCE)
  },

  /** How many milestones this install has unlocked (dashboard flair). */
  celebratedCount(getSetting: () => string): number {
    return parseIdSet(getSetting()).size
  },
}
