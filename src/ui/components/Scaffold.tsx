// Material3 Scaffold for the web: top bar, scrolling content, bottom bar, FAB and snackbar host
// in a 100dvh column. Like MainActivity.kt (`if (!activeSession.isActive && !keyboardVisible)`),
// the bottom bar folds away while the soft keyboard is up so the focused field stays visible
// (UX-DS-022). Presentational: the shell decides what goes in each slot.
import type { ReactNode } from 'react'
import { useKeyboardVisible } from './a11y'

export interface ScaffoldProps {
  topBar?: ReactNode
  bottomBar?: ReactNode
  floatingActionButton?: ReactNode
  snackbarHost?: ReactNode
  children: ReactNode
  /** Default true: hide `bottomBar` (and the FAB) while the keyboard is visible. */
  hideBottomBarWithKeyboard?: boolean
  className?: string
}

export function Scaffold({ topBar, bottomBar, floatingActionButton, snackbarHost, children, hideBottomBarWithKeyboard = true, className }: ScaffoldProps) {
  const keyboardVisible = useKeyboardVisible()
  const showBottom = !(hideBottomBarWithKeyboard && keyboardVisible)
  return (
    <div className={['md-scaffold', className ?? ''].filter(Boolean).join(' ')} data-keyboard-visible={keyboardVisible ? 'true' : 'false'}>
      {topBar}
      <main className="md-scaffold__content">{children}</main>
      <div className="md-scaffold__bottom">
        {snackbarHost && <div className="md-scaffold__snackbar">{snackbarHost}</div>}
        {floatingActionButton && showBottom && <div className="md-scaffold__fab">{floatingActionButton}</div>}
        {showBottom ? bottomBar : null}
        {/* Without a bottom bar the host pads for the home indicator itself. */}
        {!bottomBar ? <div className="safe-area-bottom" /> : null}
      </div>
    </div>
  )
}
