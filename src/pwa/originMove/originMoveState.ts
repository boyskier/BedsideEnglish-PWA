// PWA-ONLY origin move: small per-origin flags kept in localStorage (device-local by nature).

export const MOVE_DONE_KEY = 'bse_origin_move_done'
export const BANNER_DISMISSED_KEY = 'bse_origin_move_banner_dismissed_until'
/** A dismissed banner comes back after this long: the old address will stop working eventually. */
export const BANNER_SNOOZE_MS = 3 * 24 * 60 * 60 * 1000

function storage(win: Window): Storage | null {
  try { return win.localStorage } catch { return null }
}

export function markOriginMoveDone(win: Window, sessions: number, now: number = Date.now()): void {
  try { storage(win)?.setItem(MOVE_DONE_KEY, JSON.stringify({ at: now, sessions })) } catch { /* private mode */ }
}

export function isOriginMoveDone(win: Window): boolean {
  try { return storage(win)?.getItem(MOVE_DONE_KEY) != null } catch { return false }
}

export function snoozeOriginMoveBanner(win: Window, now: number = Date.now()): void {
  try { storage(win)?.setItem(BANNER_DISMISSED_KEY, String(now + BANNER_SNOOZE_MS)) } catch { /* private mode */ }
}

export function isOriginMoveBannerSnoozed(win: Window, now: number = Date.now()): boolean {
  try {
    const until = Number(storage(win)?.getItem(BANNER_DISMISSED_KEY) ?? 0)
    return Number.isFinite(until) && until > now
  } catch {
    return false
  }
}

/**
 * Build-time switch for the switch-over itself (publish-app.ps1 -CutoverOriginMove). On the OLD
 * address only, the app is replaced by the move screen, or by a redirect when nothing is stored.
 */
export function originMoveCutoverEnabled(env: Record<string, unknown> = import.meta.env ?? {}): boolean {
  return env.VITE_ORIGIN_MOVE_CUTOVER === '1'
}

/** Build-time switch for the announcement banner (set by publish-app.ps1 when the move is announced). */
export function originMoveBannerEnabled(env: Record<string, unknown> = import.meta.env ?? {}): boolean {
  return env.VITE_ORIGIN_MOVE_BANNER === '1'
}
