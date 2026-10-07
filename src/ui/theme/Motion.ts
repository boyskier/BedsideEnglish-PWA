// Port of Android ui/Motion.kt. Android reads Settings.Global.ANIMATOR_DURATION_SCALE == 0
// ("Remove animations"); the web equivalent is `prefers-reduced-motion: reduce` (DESIGN_SYSTEM.md §6).
// Call sites that animate must check this and cut instead of tweening — exactly like Compose,
// CSS transitions are also disabled globally in theme.css for the reduced case.
import { useEffect, useState } from 'react'

export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

/** Durations from the legacy spec §14 / tokens.css (`--motion-screen`, `--motion-mic-pulse`). */
export const MotionDurations = {
  /** Screen transitions: ≤250ms fade-through. */
  screenMs: 250,
  /** Mic pulse loop (MainActivity.kt micPulse: tween(1200, LinearEasing), scale 1→1.35, alpha 0.35→0). */
  micPulseMs: 1200,
} as const

/** Non-hook read of the current system preference (false where matchMedia is unavailable). */
export function prefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(REDUCED_MOTION_QUERY).matches
      : false
  } catch {
    return false
  }
}

// @android rememberReducedMotion
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(prefersReducedMotion)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mql = window.matchMedia(REDUCED_MOTION_QUERY)
    const onChange = () => setReduced(mql.matches)
    onChange()
    mql.addEventListener?.('change', onChange)
    return () => mql.removeEventListener?.('change', onChange)
  }, [])
  return reduced
}

// @android motionSpec
export function motionSpec(millis: number, reducedMotion: boolean): number {
  // tween(millis) → the duration; snap() → 0 (an instant cut).
  return reducedMotion ? 0 : millis
}

/** Hook form of [motionSpec]: `useMotionSpec(250)` → 250 or 0. */
export function useMotionSpec(millis: number): number {
  return motionSpec(millis, useReducedMotion())
}

/** Autoscroll policy: smooth normally, an instant jump under reduced motion (spec §14 "Motion"). */
export function scrollBehavior(reducedMotion: boolean): ScrollBehavior {
  return reducedMotion ? 'auto' : 'smooth'
}

/** Scrolls `el` into view honoring reduced motion (transcript autoscroll etc.). */
export function scrollIntoViewMotionAware(
  el: Element | null | undefined,
  reducedMotion: boolean,
  block: ScrollLogicalPosition = 'end',
): void {
  if (!el || typeof (el as HTMLElement).scrollIntoView !== 'function') return
  el.scrollIntoView({ behavior: scrollBehavior(reducedMotion), block })
}
