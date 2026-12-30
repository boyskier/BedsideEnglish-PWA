// Port of ui/screens/VoiceWaveform.kt — the live mic-level waveform (also used by Debrief). Bars
// react to the loudness actually forwarded to the provider; at level 0 they settle to a flat
// centreline, which is itself the cue that speech is not reaching the model. Under reduced motion
// there is no time-based shimmer (bars follow the level only).
import { useEffect, useRef, useState } from 'react'

export interface WaveformBar { x: number; y1: number; y2: number; strokeWidth: number; alpha: number }

/** VoiceWaveform.kt Canvas block: geometry of every bar for one frame. */
export function waveformBars(opts: {
  level: number; active: boolean; reducedMotion: boolean; phase: number; width: number; height: number; barCount?: number
}): WaveformBar[] {
  const n = Math.max(2, opts.barCount ?? 15)
  const level = opts.active ? Math.min(1, Math.max(0, opts.level)) : 0
  const step = opts.width / n
  const barWidth = Math.max(1, step * 0.5)
  const centerY = opts.height / 2
  const minHalf = opts.height * 0.055
  const maxHalf = opts.height * 0.5 - barWidth / 2
  const bars: WaveformBar[] = []
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1)
    const envelope = Math.min(1, Math.max(0, Math.sin(t * Math.PI)))
    const shimmer = opts.reducedMotion || !opts.active ? 1 : 0.45 + 0.55 * ((Math.sin(opts.phase + i * 0.8) + 1) / 2)
    const half = minHalf + (maxHalf - minHalf) * level * envelope * shimmer
    const alpha = 0.30 + 0.70 * (level * envelope)
    bars.push({ x: step * (i + 0.5), y1: centerY - half, y2: centerY + half, strokeWidth: barWidth, alpha: Math.min(1, Math.max(0.18, alpha)) })
  }
  return bars
}

// Compose animation labels (Animation Inspector) become the SVG's data-animations attribute.
const SMOOTH_MS = 130
const PHASE_LOOP_MS = 900

// @android VoiceWaveform
export function VoiceWaveform({ level, active, reducedMotion, color = 'var(--color-primary)', barCount = 15, height = 26, className }: {
  level: number; active: boolean; reducedMotion: boolean; color?: string; barCount?: number; height?: number; className?: string
}) {
  const target = active ? Math.min(1, Math.max(0, level)) : 0
  const [smoothed, setSmoothed] = useState(target)
  const [phase, setPhase] = useState(0)
  const targetRef = useRef(target)
  targetRef.current = target
  const smoothedRef = useRef(target)
  const width = 200
  const canAnimate = !reducedMotion && typeof requestAnimationFrame === 'function'

  // animateFloatAsState(tween(130, Linear)): glide toward the latest target. One long-lived frame
  // loop reads the target from a ref — the browser mic tap reports a level every 128-sample render
  // quantum (~8 ms), faster than a frame, so restarting a tween per level change cancelled every
  // frame before it ran and left the bars flat while the learner spoke.
  useEffect(() => {
    if (!canAnimate) return
    let raf = 0
    let last = performance.now()
    const tick = (now: number) => {
      const k = Math.min(1, Math.max(0, now - last) / SMOOTH_MS)
      last = now
      const current = smoothedRef.current
      const goal = targetRef.current
      const next = Math.abs(goal - current) < 0.002 ? goal : current + (goal - current) * k
      if (next !== current) { smoothedRef.current = next; setSmoothed(next) }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [canAnimate])

  // rememberInfiniteTransition: 0 → 2π over 900 ms, restart — only while active and not reduced.
  useEffect(() => {
    if (reducedMotion || !active || typeof requestAnimationFrame !== 'function') { setPhase(0); return }
    let raf = 0
    const start = performance.now()
    const tick = (now: number) => {
      setPhase((((now - start) % PHASE_LOOP_MS) / PHASE_LOOP_MS) * 2 * Math.PI)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [active, reducedMotion])

  if (!canAnimate) smoothedRef.current = target
  const bars = waveformBars({ level: canAnimate ? smoothed : target, active, reducedMotion, phase, width, height, barCount })
  return (
    <svg className={['live-waveform', className ?? ''].filter(Boolean).join(' ')} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none"
      width="100%" height={height} aria-hidden="true" data-shimmer={!reducedMotion && active ? 'on' : 'off'}
      data-animations={!reducedMotion && active ? 'micLevelSmooth waveformPhase waveformPhaseValue' : 'micLevelSmooth'}>
      {bars.map((b, i) => (
        <line key={i} x1={b.x} x2={b.x} y1={b.y1} y2={b.y2} stroke={color} strokeOpacity={b.alpha} strokeWidth={b.strokeWidth} strokeLinecap="round" />
      ))}
    </svg>
  )
}
