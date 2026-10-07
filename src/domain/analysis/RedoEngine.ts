// Port of analysis/RedoEngine.kt — picks which corrections deserve an immediate spoken redo.
import { ErrorIdentity } from '@/domain/db/ErrorIdentity'
import { ktTrim } from '@/lib/kt'

/** RedoEngine.kt:23 — `data class RedoTarget`. */
export interface RedoTarget {
  original: string
  corrected: string
  explanation: string
  category: string
}

const DEFAULT_MAX_TARGETS = 3

export const RedoEngine = {
  /** RedoEngine.kt:18 */
  DEFAULT_MAX_TARGETS,

  /** RedoEngine.kt:21 — a corrected sentence longer than this many words is a rewrite. */
  MAX_TARGET_WORDS: 24,

  /** RedoEngine.kt:30 */
  selectRedoTargets(candidates: readonly RedoTarget[], maxTargets = DEFAULT_MAX_TARGETS): RedoTarget[] {
    const out: RedoTarget[] = []
    const seenKeys = new Set<string>()
    for (const c of candidates) {
      if (out.length >= maxTargets) break
      const original = ktTrim(c.original)
      const corrected = ktTrim(c.corrected)
      if (original.length === 0 || corrected.length === 0) continue

      const key = ErrorIdentity.normalize(corrected)
      if (key.length === 0 || seenKeys.has(key)) continue
      // The redo must change something audible: identical normalized forms are no-ops.
      if (key === ErrorIdentity.normalize(original)) continue
      if (key.split(' ').length > RedoEngine.MAX_TARGET_WORDS) continue

      seenKeys.add(key)
      out.push({ ...c, original, corrected })
    }
    return out
  },
}
