// Port of analysis/SayItTakeLog.kt — index of the learner's kept Say It recordings (the audio
// itself lives in LearnerAudioStore). Both caps evict oldest-first and hand the dropped entries
// back so the caller deletes their files in the same step.
//
// Kotlin `Map<String, List<SayItTake>>` -> JS Map (insertion order == LinkedHashMap; Kotlin's
// `map + (k to v)` keeps an existing key's position and appends a new one, like Map.set on a copy).
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { ktIsBlank, ktIsNotBlank, ktTrim, maxByOrNull, minByOrNull } from '@/lib/kt'
import { isCancellation } from '@/domain/api/JvmExceptions'

/** One kept Say It recording: the learner's own voice saying one phrase, replayable later. */
export interface SayItTake {
  /** Path relative to the learner-audio root, resolved through LearnerAudioStore.resolve. */
  path: string
  durationMs: number
  recordedAt: number
  /** IntelligibilityOutcome name once an AI check graded this take; blank until then. */
  outcome: string
}

export function sayItTake(init: Pick<SayItTake, 'path'> & Partial<SayItTake>): SayItTake {
  return { durationMs: 0, recordedAt: 0, outcome: '', ...init }
}

export type SayItLog = ReadonlyMap<string, readonly SayItTake[]>

/** A log update plus the entries the caps pushed out, whose audio files the caller deletes. */
export interface SayItTakeLogUpdate {
  log: Map<string, SayItTake[]>
  evicted: SayItTake[]
}

/** Shallow copy of an (immutable) Kotlin map; observably identical to returning the same instance. */
function copyLog(log: SayItLog): Map<string, SayItTake[]> {
  const out = new Map<string, SayItTake[]>()
  for (const [k, v] of log) out.set(k, [...v])
  return out
}

/** Kotlin `map + (key to value)`. */
function plus(log: SayItLog, key: string, value: SayItTake[]): Map<string, SayItTake[]> {
  const out = copyLog(log)
  out.set(key, value)
  return out
}

/** Kotlin `map - key`. */
function minus(log: SayItLog, key: string): Map<string, SayItTake[]> {
  const out = copyLog(log)
  out.delete(key)
  return out
}

function removeTake(log: SayItLog, phraseId: string, path: string): Map<string, SayItTake[]> {
  const remaining = (log.get(phraseId) ?? []).filter((it) => it.path !== path)
  return remaining.length === 0 ? minus(log, phraseId) : plus(log, phraseId, remaining)
}

export const SayItTakeLog = {
  SETTING_KEY: 'say_it_takes_v1',

  /** Enough to hear "first try vs. now" on one phrase without turning into an archive. */
  MAX_PER_PHRASE: 3,

  /** Whole-feature ceiling (~2 MB of 32 kbps mono at typical phrase length). */
  MAX_TOTAL: 120,

  read(json: string): Map<string, SayItTake[]> {
    try {
      const root = new JSONObject(ktIsNotBlank(json) ? json : '{}')
      const out = new Map<string, SayItTake[]>()
      for (const id of root.keys()) {
        const array = root.optJSONArray(id)
        if (array === null) continue
        const takes: SayItTake[] = []
        for (let index = 0; index < array.length(); index++) {
          const item = array.optJSONObject(index)
          if (item === null) continue
          const path = ktTrim(item.optString('path'))
          if (path.length === 0) continue
          takes.push({
            path,
            durationMs: Math.max(item.optLong('durationMs', 0), 0),
            recordedAt: Math.max(item.optLong('recordedAt', 0), 0),
            outcome: item.optString('outcome'),
          })
        }
        // sortedByDescending(recordedAt): stable, larger first.
        if (takes.length > 0) out.set(id, [...takes].sort((a, b) => (a.recordedAt > b.recordedAt ? -1 : a.recordedAt < b.recordedAt ? 1 : 0)))
      }
      return out
    } catch (e) {
      if (isCancellation(e)) throw e
      return new Map()
    }
  },

  write(log: SayItLog): string {
    const root = new JSONObject()
    log.forEach((takes, id) => {
      if (takes.length === 0) return
      const array = new JSONArray()
      takes.forEach((take) => {
        array.put(new JSONObject()
          .put('path', take.path)
          .put('durationMs', take.durationMs)
          .put('recordedAt', take.recordedAt)
          .put('outcome', take.outcome))
      })
      root.put(id, array)
    })
    return root.toString()
  },

  /** Add [take] as the newest recording for [phraseId], applying both caps. */
  add(log: SayItLog, phraseId: string, take: SayItTake): SayItTakeLogUpdate {
    if (ktIsBlank(phraseId) || ktIsBlank(take.path)) return { log: copyLog(log), evicted: [] }
    const existing = (log.get(phraseId) ?? []).filter((it) => it.path !== take.path)
    const kept = [take, ...existing].slice(0, SayItTakeLog.MAX_PER_PHRASE)
    const evicted = existing.slice(SayItTakeLog.MAX_PER_PHRASE - 1)
    let next = plus(log, phraseId, kept)

    // Global ceiling: the oldest recording anywhere goes first, so today's practice is never
    // the thing that gets dropped.
    let total = 0
    for (const takes of next.values()) total += takes.length
    while (total > SayItTakeLog.MAX_TOTAL) {
      const candidates: [string, SayItTake][] = []
      for (const [id, takes] of next) {
        const min = minByOrNull(takes, (t) => t.recordedAt)
        if (min !== null) candidates.push([id, min])
      }
      const oldest = minByOrNull(candidates, (it) => it[1].recordedAt)
      if (oldest === null) break
      evicted.push(oldest[1])
      next = removeTake(next, oldest[0], oldest[1].path)
      total -= 1
    }
    return { log: next, evicted }
  },

  /** Attach an AI verdict to the newest take of [phraseId] (no-op when nothing was kept). */
  tagLatest(log: SayItLog, phraseId: string, outcome: string): Map<string, SayItTake[]> {
    const takes = log.get(phraseId) ?? []
    if (takes.length === 0) return copyLog(log)
    const newest = maxByOrNull(takes, (t) => t.recordedAt)
    if (newest === null) return copyLog(log)
    return plus(log, phraseId, takes.map((it) => (it.path === newest.path ? { ...it, outcome } : it)))
  },

  /** Drop one recording the learner deleted; the caller deletes its file. */
  remove(log: SayItLog, phraseId: string, path: string): Map<string, SayItTake[]> {
    return removeTake(log, phraseId, path)
  },
}
