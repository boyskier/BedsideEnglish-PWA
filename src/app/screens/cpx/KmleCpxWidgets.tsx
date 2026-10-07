// Small shared pieces of ui/screens/KmleCpxScreens.kt (L400-L416 LoadingRow / GroupHeader,
// L492-L502 ScorePill) plus the Back-handler hook the nested CPX levels share (KOREAN_CPX.md §7).
import { useEffect, useRef } from 'react'
import { CircularProgressIndicator } from '@/ui/components'
import { scoreTone } from './cpxModel'
import './cpx.css'

/** Registers the Back step of a nested screen level with the shell (`setChildBackHandler`). */
export type SetBackHandler = (handler: (() => void) | null) => void

/**
 * Compose `BackHandler(enabled) { … }`: while `handler` is non-null it is the shell's Back step.
 * Only the visible level passes a handler, so one level owns Back at a time.
 */
export function useCpxBack(setBackHandler: SetBackHandler | undefined, handler: (() => void) | null): void {
  const latest = useRef(handler)
  latest.current = handler
  const enabled = handler != null
  useEffect(() => {
    if (setBackHandler == null || !enabled) return
    setBackHandler(() => latest.current?.())
    return () => setBackHandler(null)
  }, [setBackHandler, enabled])
}

// @android LoadingRow
/** A centered indeterminate spinner row (padding 24dp). */
export function LoadingRow() {
  return (
    <div className="cpx-loading-row" data-testid="cpx-loading-row">
      <CircularProgressIndicator ariaLabel="불러오는 중" />
    </div>
  )
}

// @android GroupHeader
/** Category / body-system header: titleSmall Bold in primary, 8dp top padding. */
export function GroupHeader({ text }: { text: string }) {
  return <h2 className="cpx-group-header type-title-small cpx-bold cpx-primary">{text}</h2>
}

// @android ScorePill
/** "{score}점" or "미채점" in the score colour on a 15 % tint of it (CircleShape, 10×4dp padding). */
export function ScorePill({ score }: { score: number | null }) {
  const tone = scoreTone(score)
  return (
    <span className={`cpx-pill cpx-tone--${tone} type-label-large cpx-bold`} data-tone={tone} data-testid="cpx-score-pill">
      {score != null ? `${score}점` : '미채점'}
    </span>
  )
}
