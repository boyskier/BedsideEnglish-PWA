// PWA-ONLY (DRIFT_LOG 2026-12-26): remembers that the learner left for Google AI Studio to make a key,
// so coming back (also after iOS reloads the tab, or in a new tab) opens "Copied your key?" /
// "키를 복사하셨나요?" and not the introduction again. Shared by the English wizard and Korean CPX. Only the time of the tap is stored, never the key or clipboard text.
export const KEY_RETURN_STORAGE_KEY = 'bedside_key_link_opened_at'
const VALID_MS = 24 * 60 * 60 * 1000

export function markKeyLinkOpened(now: number): void {
  try { window.localStorage.setItem(KEY_RETURN_STORAGE_KEY, String(now)) } catch { /* the open screen still remembers */ }
}

export function isKeyReturnPending(now: number): boolean {
  try {
    const at = Number(window.localStorage.getItem(KEY_RETURN_STORAGE_KEY) ?? NaN)
    return Number.isFinite(at) && now >= at && now - at < VALID_MS
  } catch { return false }
}

export function clearKeyReturn(): void {
  try { window.localStorage.removeItem(KEY_RETURN_STORAGE_KEY) } catch { /* expires by itself */ }
}
