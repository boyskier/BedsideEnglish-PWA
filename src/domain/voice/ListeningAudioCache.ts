// Port of voice/ListeningAudioCache.kt — short-lived in-memory cache of Listening Lab narration.
// Kotlin data-class keys compare by value; a LinkedHashMap<Key, Entry> becomes a Map keyed by a
// value-derived string, with insertion order (and `entries.keys.first()` eviction) preserved.

const TTL_MILLIS = 6 * 60 * 1000
const MAX_ENTRIES = 24

/** `data class Key(val drillId: String, val accent: String, val genderPreference: String)` */
export interface ListeningAudioKey {
  readonly drillId: string
  readonly accent: string
  readonly genderPreference: string
}

/** `data class Clip(val pcm: ByteArray, val sampleRate: Int, val voiceName: String)` */
export interface ListeningAudioClip {
  readonly pcm: Uint8Array
  readonly sampleRate: number
  readonly voiceName: string
}

interface Entry {
  readonly clip: ListeningAudioClip
  readonly expiresAt: number
}

const entries = new Map<string, Entry>()
const keyOf = (k: ListeningAudioKey): string => JSON.stringify([k.drillId, k.accent, k.genderPreference])

export const ListeningAudioCache = {
  get(key: ListeningAudioKey, now: number = Date.now()): ListeningAudioClip | null {
    const k = keyOf(key)
    const entry = entries.get(k)
    if (entry == null) return null
    if (now > entry.expiresAt) {
      entries.delete(k)
      return null
    }
    return entry.clip
  },

  put(key: ListeningAudioKey, clip: ListeningAudioClip, now: number = Date.now()): void {
    for (const [k, v] of [...entries]) if (now > v.expiresAt) entries.delete(k)
    while (entries.size >= MAX_ENTRIES) {
      const oldest = entries.keys().next()
      if (oldest.done) break
      entries.delete(oldest.value)
    }
    // LinkedHashMap.put on an existing key keeps its original position.
    entries.set(keyOf(key), { clip, expiresAt: now + TTL_MILLIS })
  },

  clear(): void {
    entries.clear()
  },
}
