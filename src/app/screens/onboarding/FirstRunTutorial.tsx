// Port of ui/screens/FirstRunTutorial.kt (ONBOARDING.md §2.16). A full-screen spotlight tour over
// the main scaffold: a black 82% scrim with a rounded hole around the current step's real control
// (SVG mask over its measured getBoundingClientRect), a 2px primary ring, a pointer, and a
// caption card. Taps outside the card are swallowed. Next/Back move; Skip/Done call onFinish.
import { useEffect, useId, useLayoutEffect, useState } from 'react'
import { Button, TextButton } from '@/ui/components'
import { useT } from '@/i18n'
import './onboarding.css'

/** FirstRunTutorial.kt:35 */
export type TutorialTarget = 'HOME' | 'PRACTICE' | 'PRON_LAB' | 'SRS' | 'HISTORY' | 'COACH_FAB' | 'HELP'

export interface TutorialStep { target: TutorialTarget | null; titleKey: string; bodyKey: string }

/** FirstRunTutorial.kt:40 */
export function tutorialSteps(coachFabPresent: boolean): TutorialStep[] {
  const steps: TutorialStep[] = [
    { target: null, titleKey: 'tour.welcome_title', bodyKey: 'tour.welcome_body' },
    { target: 'HOME', titleKey: 'tour.home_title', bodyKey: 'tour.home_body' },
    { target: 'PRACTICE', titleKey: 'tour.practice_title', bodyKey: 'tour.practice_body' },
    { target: 'PRON_LAB', titleKey: 'tour.pron_title', bodyKey: 'tour.pron_body' },
    { target: 'SRS', titleKey: 'tour.srs_title', bodyKey: 'tour.srs_body' },
    { target: 'HISTORY', titleKey: 'tour.history_title', bodyKey: 'tour.history_body' },
  ]
  // The coach FAB only exists with a Gemini key on Home: never point at an absent control.
  if (coachFabPresent) steps.push({ target: 'COACH_FAB', titleKey: 'tour.coach_title', bodyKey: 'tour.coach_body' })
  steps.push({ target: 'HELP', titleKey: 'tour.help_title', bodyKey: 'tour.help_body' })
  return steps
}

export interface Rect { left: number; top: number; width: number; height: number }

const CUTOUT_PAD = 6
const GAP = 12
const ARROW_HALF = 9
const ARROW_H = 9
const HOLE_RADIUS = 18

export interface TourGeometry {
  hole: Rect & { radius: number }
  placeAbove: boolean
  /** Pointer triangle points (tip first). */
  pointer: Array<[number, number]>
  /** Card inset from the bottom (placeAbove) or top (below) of the viewport. */
  cardInset: number
}

/** FirstRunTutorial.kt:96-190 — hole, pointer and caption placement for a measured target. */
export function tourGeometry(target: Rect, viewportHeight: number): TourGeometry {
  const hole = { left: target.left - CUTOUT_PAD, top: target.top - CUTOUT_PAD, width: target.width + CUTOUT_PAD * 2, height: target.height + CUTOUT_PAD * 2, radius: HOLE_RADIUS }
  // Bottom-nav items and the FAB live in the lower half → caption above; the top-bar help below.
  const placeAbove = target.top + target.height / 2 > viewportHeight / 2
  const cx = target.left + target.width / 2
  if (placeAbove) {
    const tipY = target.top - CUTOUT_PAD - GAP
    return { hole, placeAbove, pointer: [[cx, tipY], [cx - ARROW_HALF, tipY - ARROW_H], [cx + ARROW_HALF, tipY - ARROW_H]], cardInset: Math.max(0, viewportHeight - (tipY - ARROW_H)) }
  }
  const tipY = target.top + target.height + CUTOUT_PAD + GAP
  return { hole, placeAbove, pointer: [[cx, tipY], [cx - ARROW_HALF, tipY + ARROW_H], [cx + ARROW_HALF, tipY + ARROW_H]], cardInset: Math.max(0, tipY + ARROW_H) }
}

function measure(el: HTMLElement | undefined): Rect | null {
  if (!el || !el.isConnected) return null
  const r = el.getBoundingClientRect()
  if (r.width <= 0 && r.height <= 0) return null
  return { left: r.left, top: r.top, width: r.width, height: r.height }
}

// @android FirstRunTutorialOverlay
export function FirstRunTutorialOverlay({ anchors, coachFabPresent, onFinish }: {
  anchors: ReadonlyMap<string, HTMLElement>; coachFabPresent: boolean; onFinish: () => void
}) {
  const t = useT()
  const steps = tutorialSteps(coachFabPresent)
  const [index, setIndex] = useState(0)
  // Guard against the step list shrinking (e.g. the FAB disappearing mid-tour).
  const safeIndex = Math.min(Math.max(index, 0), steps.length - 1)
  const step = steps[safeIndex]
  const isLast = safeIndex === steps.length - 1
  const maskId = useId()
  const titleId = useId()

  const [viewport, setViewport] = useState(() => ({ w: globalThis.innerWidth ?? 0, h: globalThis.innerHeight ?? 0 }))
  const [target, setTarget] = useState<Rect | null>(null)
  useLayoutEffect(() => {
    setTarget(step.target ? measure(anchors.get(step.target)) : null)
  }, [step.target, anchors, viewport])
  useEffect(() => {
    // Recompute on resize / orientation change.
    const onResize = () => setViewport({ w: globalThis.innerWidth, h: globalThis.innerHeight })
    globalThis.addEventListener?.('resize', onResize)
    globalThis.addEventListener?.('orientationchange', onResize)
    return () => {
      globalThis.removeEventListener?.('resize', onResize)
      globalThis.removeEventListener?.('orientationchange', onResize)
    }
  }, [])

  const geometry = target ? tourGeometry(target, viewport.h) : null
  const cardStyle = geometry == null ? undefined
    : geometry.placeAbove ? { bottom: `${geometry.cardInset}px` } : { top: `${geometry.cardInset}px` }

  return (
    <div className="onb-tour" data-testid="onb-tour" data-step={safeIndex}>
      {/* Swallow every touch that is not on the caption card. */}
      <div
        className="onb-tour__blocker"
        data-testid="onb-tour-blocker"
        onPointerDown={(e) => { e.preventDefault(); e.stopPropagation() }}
        onClick={(e) => { e.preventDefault(); e.stopPropagation() }}
      />
      <svg className="onb-tour__scrim" aria-hidden="true" width={viewport.w} height={viewport.h}>
        <defs>
          <mask id={maskId}>
            <rect x={0} y={0} width="100%" height="100%" fill="white" />
            {geometry && (
              <rect data-testid="onb-tour-hole" x={geometry.hole.left} y={geometry.hole.top} width={geometry.hole.width} height={geometry.hole.height}
                rx={geometry.hole.radius} ry={geometry.hole.radius} fill="black" />
            )}
          </mask>
        </defs>
        <rect data-testid="onb-tour-scrim" x={0} y={0} width="100%" height="100%" fill="var(--color-scrim)" fillOpacity={0.82} mask={`url(#${maskId})`} />
        {geometry && (
          <>
            <rect data-testid="onb-tour-ring" x={geometry.hole.left} y={geometry.hole.top} width={geometry.hole.width} height={geometry.hole.height}
              rx={geometry.hole.radius} ry={geometry.hole.radius} fill="none" stroke="var(--color-primary)" strokeWidth={2} />
            <polygon data-testid="onb-tour-pointer" points={geometry.pointer.map(([x, y]) => `${x},${y}`).join(' ')} fill="var(--color-surface)" />
          </>
        )}
      </svg>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={['onb-tour__card', geometry == null ? 'onb-tour__card--center' : 'onb-tour__card--anchored'].join(' ')}
        data-placement={geometry == null ? 'center' : geometry.placeAbove ? 'above' : 'below'}
        style={cardStyle}
      >
        <h2 id={titleId} className="onb-tour__title type-title-medium">{t(step.titleKey)}</h2>
        <p className="onb-tour__body type-body-medium">{t(step.bodyKey)}</p>
        <div className="onb-tour__row">
          <div className="onb-tour__dots" aria-hidden="true">
            {steps.map((s, i) => <span key={s.titleKey} className={['onb-tour__dot', i === safeIndex ? 'onb-tour__dot--on' : ''].join(' ')} />)}
          </div>
          <div className="onb-tour__buttons">
            {safeIndex > 0 && <TextButton onClick={() => setIndex(safeIndex - 1)}>{t('tour.back')}</TextButton>}
            {isLast
              ? <Button onClick={onFinish}>{t('tour.done')}</Button>
              : <Button onClick={() => setIndex(safeIndex + 1)}>{t('tour.next')}</Button>}
          </div>
        </div>
        {!isLast && (
          <div className="onb-tour__skip">
            <TextButton onClick={onFinish}><span className="type-label-medium">{t('tour.skip')}</span></TextButton>
          </div>
        )}
      </div>
    </div>
  )
}
