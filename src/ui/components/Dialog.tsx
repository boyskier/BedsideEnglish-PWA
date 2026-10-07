// Material3 AlertDialog (30 uses), Dialog (4) and ModalBottomSheet (8) for the web.
// Compose shows these while they are in composition, so here too: mount = open, unmount = closed.
// All three: scrim, focus trapped inside, Escape (Android back) → onDismissRequest, focus returned
// to the opener on close (UX-DS-015), page scroll locked, bottom safe-area padding for sheets
// (UX-DS-021).
import { useId, useRef, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Icon, type MaterialIconName } from '../icons/Icon'
import { useModalFocus, useScrollLock } from './a11y'

interface ModalBaseProps {
  onDismissRequest: () => void
  /** DialogProperties.dismissOnBackPress (Escape key on the web). */
  dismissOnBackPress?: boolean
  /** DialogProperties.dismissOnClickOutside (scrim tap). */
  dismissOnClickOutside?: boolean
  /** Element to focus first; default: the title, else the container. */
  initialFocusRef?: RefObject<HTMLElement | null>
}

function Portal({ children }: { children: ReactNode }) {
  if (typeof document === 'undefined') return <>{children}</>
  return createPortal(children, document.body)
}

function useModal(
  containerRef: RefObject<HTMLElement | null>,
  initialFocus: RefObject<HTMLElement | null> | undefined,
) {
  useModalFocus(containerRef, true, initialFocus)
  useScrollLock(true)
}

export interface AlertDialogProps extends ModalBaseProps {
  title?: ReactNode
  text?: ReactNode
  icon?: MaterialIconName
  /** Buttons are passed as elements, like Compose slots (usually TextButton). */
  confirmButton: ReactNode
  dismissButton?: ReactNode
  className?: string
}

export function AlertDialog({
  onDismissRequest, dismissOnBackPress = true, dismissOnClickOutside = true, initialFocusRef,
  title, text, icon, confirmButton, dismissButton, className,
}: AlertDialogProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const titleId = useId()
  const textId = useId()
  useModal(containerRef, initialFocusRef ?? (title ? titleRef : undefined))
  return (
    <Portal>
      <div
        className="md-scrim"
        onMouseDown={(e) => { if (e.target === e.currentTarget && dismissOnClickOutside) onDismissRequest() }}
      >
        <div
          ref={containerRef}
          role="alertdialog"
          aria-modal="true"
          aria-labelledby={title ? titleId : undefined}
          aria-describedby={text ? textId : undefined}
          tabIndex={-1}
          className={['md-dialog', className ?? ''].filter(Boolean).join(' ')}
          onKeyDown={(e) => { if (e.key === 'Escape' && dismissOnBackPress) { e.stopPropagation(); onDismissRequest() } }}
        >
          {icon && <Icon name={icon} contentDescription={null} className="md-dialog__icon" />}
          {title && <h2 ref={titleRef} id={titleId} tabIndex={-1} className="md-dialog__title type-headline-small">{title}</h2>}
          {text && <div id={textId} className="md-dialog__text type-body-medium">{text}</div>}
          <div className="md-dialog__actions">
            {dismissButton}
            {confirmButton}
          </div>
        </div>
      </div>
    </Portal>
  )
}

export interface DialogProps extends ModalBaseProps {
  /** Accessible name when there is no visible title element to reference. */
  ariaLabel?: string
  ariaLabelledBy?: string
  children: ReactNode
  className?: string
}

/** Compose `Dialog { … }`: custom content on a scrim. */
export function Dialog({
  onDismissRequest, dismissOnBackPress = true, dismissOnClickOutside = true, initialFocusRef,
  ariaLabel, ariaLabelledBy, children, className,
}: DialogProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  useModal(containerRef, initialFocusRef)
  return (
    <Portal>
      <div
        className="md-scrim"
        onMouseDown={(e) => { if (e.target === e.currentTarget && dismissOnClickOutside) onDismissRequest() }}
      >
        <div
          ref={containerRef}
          role="dialog"
          aria-modal="true"
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          tabIndex={-1}
          className={['md-dialog', 'md-dialog--custom', className ?? ''].filter(Boolean).join(' ')}
          onKeyDown={(e) => { if (e.key === 'Escape' && dismissOnBackPress) { e.stopPropagation(); onDismissRequest() } }}
        >
          {children}
        </div>
      </div>
    </Portal>
  )
}

export interface ModalBottomSheetProps extends ModalBaseProps {
  ariaLabel?: string
  ariaLabelledBy?: string
  /** Container color role/var; default surfaceContainerLow (Material3 ModalBottomSheet). */
  containerColor?: string
  /** Show the Material drag handle (decorative). */
  dragHandle?: boolean
  /**
   * Visually hidden dismiss control for VoiceOver users (who have no Escape key). Pass the
   * owning screen's Android copy for the sheet's close action.
   */
  dismissLabel?: string
  children: ReactNode
  className?: string
}

/** Compose `ModalBottomSheet`: bottom-anchored, 20dp top corners, safe-area padded. */
export function ModalBottomSheet({
  onDismissRequest, dismissOnBackPress = true, dismissOnClickOutside = true, initialFocusRef,
  ariaLabel, ariaLabelledBy, containerColor, dragHandle = true, dismissLabel, children, className,
}: ModalBottomSheetProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  useModal(containerRef, initialFocusRef)
  const drag = useRef<{ startY: number; dy: number } | null>(null)
  return (
    <Portal>
      <div
        className="md-scrim md-scrim--sheet"
        onMouseDown={(e) => { if (e.target === e.currentTarget && dismissOnClickOutside) onDismissRequest() }}
      >
        <div
          ref={containerRef}
          role="dialog"
          aria-modal="true"
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          tabIndex={-1}
          className={['md-sheet', className ?? ''].filter(Boolean).join(' ')}
          style={containerColor ? { background: containerColor } : undefined}
          onKeyDown={(e) => { if (e.key === 'Escape' && dismissOnBackPress) { e.stopPropagation(); onDismissRequest() } }}
        >
          {dragHandle && (
            <div
              className="md-sheet__handle"
              aria-hidden="true"
              onPointerDown={(e) => { drag.current = { startY: e.clientY, dy: 0 } }}
              onPointerMove={(e) => { if (drag.current) drag.current.dy = e.clientY - drag.current.startY }}
              onPointerUp={() => {
                const d = drag.current
                drag.current = null
                const h = containerRef.current?.getBoundingClientRect().height ?? 0
                if (d && h > 0 && d.dy > h * 0.3) onDismissRequest()
              }}
            >
              <span className="md-sheet__handle-bar" />
            </div>
          )}
          {dismissLabel && (
            <button type="button" className="visually-hidden" onClick={onDismissRequest}>{dismissLabel}</button>
          )}
          <div className="md-sheet__content">{children}</div>
        </div>
      </div>
    </Portal>
  )
}
