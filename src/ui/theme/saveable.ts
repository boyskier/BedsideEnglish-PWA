// `rememberSaveable` equivalent. Compose restores saveable UI state across recomposition,
// navigation back-stack re-entry and Activity recreation. In the PWA the same UI state survives
// component unmount/remount (navigating away within the app and back) through an in-memory
// registry, and a reload of the same tab through sessionStorage. Storage failures (private mode,
// blocked storage) degrade to the in-memory registry only.
import { useCallback, useState } from 'react'

const STORAGE_PREFIX = 'bse.saveable:'
const registry = new Map<string, unknown>()

function readStored<T>(key: string): { found: boolean; value?: T } {
  if (registry.has(key)) return { found: true, value: registry.get(key) as T }
  try {
    const raw = globalThis.sessionStorage?.getItem(STORAGE_PREFIX + key)
    if (raw != null) {
      const value = JSON.parse(raw) as T
      registry.set(key, value)
      return { found: true, value }
    }
  } catch {
    /* storage unavailable or corrupt: fall through to the initial value */
  }
  return { found: false }
}

function writeStored<T>(key: string, value: T): void {
  registry.set(key, value)
  try {
    globalThis.sessionStorage?.setItem(STORAGE_PREFIX + key, JSON.stringify(value))
  } catch {
    /* in-memory registry still holds it */
  }
}

/** Reads a saved value without subscribing (tests, non-React callers). */
export function peekSaveable<T>(key: string): T | undefined {
  const r = readStored<T>(key)
  return r.found ? r.value : undefined
}

/** Clears every saved UI value (e.g. on sign-out / data wipe / tests). */
export function clearSaveableRegistry(): void {
  for (const key of registry.keys()) {
    try { globalThis.sessionStorage?.removeItem(STORAGE_PREFIX + key) } catch { /* ignore */ }
  }
  registry.clear()
}

/**
 * `var x by rememberSaveable(key) { mutableStateOf(initial) }`. `key` must be stable and unique
 * for the UI element (Compose keys by composition position + the explicit key; the PWA needs an
 * explicit string, e.g. `disclosure:<screen>:<title>`).
 */
export function useSaveable<T>(key: string, initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    const r = readStored<T>(key)
    if (r.found) return r.value as T
    return typeof initial === 'function' ? (initial as () => T)() : initial
  })
  const set = useCallback(
    (next: T | ((prev: T) => T)) => {
      setValue((prev) => {
        const v = typeof next === 'function' ? (next as (p: T) => T)(prev) : next
        writeStored(key, v)
        return v
      })
    },
    [key],
  )
  return [value, set]
}
