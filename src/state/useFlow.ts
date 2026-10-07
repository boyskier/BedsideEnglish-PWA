// React binding for StateFlow (Compose `collectAsState()`).
import { useSyncExternalStore } from 'react'
import type { StateFlow } from './flow'

export function useFlow<T>(flow: StateFlow<T>): T {
  return useSyncExternalStore(
    (onChange) => flow.subscribe(() => onChange()),
    () => flow.value,
    () => flow.value,
  )
}
