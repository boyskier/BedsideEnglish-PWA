// Web counterparts of Compose AnimatedVisibility (expand/shrink + fade) and the ≤250ms
// fade-through used between screens. Both go through `motionSpec`, so under
// prefers-reduced-motion they are instant cuts (UX-DS-012), like Compose `snap()`.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { MotionDurations, motionSpec, useReducedMotion } from '../theme/Motion'

export interface CollapseProps {
  open: boolean
  children: ReactNode
  /** tween duration in ms before reduced-motion handling (default: screen token 250). */
  durationMs?: number
  id?: string
  className?: string
}

/**
 * AnimatedVisibility(visible) { … }: content is mounted only while visible (plus the exit
 * animation), so collapsed content is not focusable or announced.
 */
export function Collapse({ open, children, durationMs = MotionDurations.screenMs, id, className }: CollapseProps) {
  const reduced = useReducedMotion()
  const duration = motionSpec(durationMs, reduced)
  const [mounted, setMounted] = useState(open)
  const [expanded, setExpanded] = useState(open)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null }
    if (open) {
      setMounted(true)
      if (duration === 0) { setExpanded(true); return }
      // next frame so the 0fr → 1fr transition runs
      const raf = requestAnimationFrame(() => setExpanded(true))
      return () => cancelAnimationFrame(raf)
    }
    setExpanded(false)
    if (duration === 0) { setMounted(false); return }
    timer.current = setTimeout(() => setMounted(false), duration)
    return () => { if (timer.current) clearTimeout(timer.current) }
  }, [open, duration])

  if (!mounted) return null
  const style: CSSProperties = {
    transitionDuration: `${duration}ms`,
  }
  return (
    <div
      id={id}
      className={['md-collapse', expanded ? 'md-collapse--open' : '', className ?? ''].filter(Boolean).join(' ')}
      style={style}
      data-motion={duration === 0 ? 'snap' : 'tween'}
    >
      <div className="md-collapse__inner">{children}</div>
    </div>
  )
}

export interface FadeThroughProps {
  /** Changing the key (route/screen id) replays the fade. */
  transitionKey: string
  children: ReactNode
  className?: string
}

/** Screen transition: fade-through ≤250ms; a cut under reduced motion. */
export function FadeThrough({ transitionKey, children, className }: FadeThroughProps) {
  const reduced = useReducedMotion()
  const duration = motionSpec(MotionDurations.screenMs, reduced)
  return (
    <div
      key={transitionKey}
      className={['md-fade-through', className ?? ''].filter(Boolean).join(' ')}
      style={{ animationDuration: `${duration}ms` }}
      data-motion={duration === 0 ? 'snap' : 'tween'}
    >
      {children}
    </div>
  )
}
