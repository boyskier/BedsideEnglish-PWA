// Material3 DropdownMenu (7) + DropdownMenuItem (23): an anchored popup menu. Escape or an outside
// tap closes it and returns focus to the anchor; arrow keys move between items.
import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { Icon, type MaterialIconName } from '../icons/Icon'

export interface DropdownMenuProps {
  expanded: boolean
  onDismissRequest: () => void
  /** The control that opened the menu (focus returns to it on close). */
  anchorRef: RefObject<HTMLElement | null>
  ariaLabel?: string
  children: ReactNode
  className?: string
}

export function DropdownMenu({ expanded, onDismissRequest, anchorRef, ariaLabel, children, className }: DropdownMenuProps) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!expanded) return
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')?.focus()
    const anchor = anchorRef.current
    return () => { if (anchor?.isConnected) anchor.focus() }
  }, [expanded, anchorRef])
  useEffect(() => {
    if (!expanded) return
    const onDown = (e: PointerEvent | MouseEvent) => {
      const t = e.target as Node
      if (ref.current?.contains(t) || anchorRef.current?.contains(t)) return
      onDismissRequest()
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [expanded, onDismissRequest, anchorRef])
  if (!expanded) return null
  return (
    <div
      ref={ref}
      role="menu"
      aria-label={ariaLabel}
      className={['md-menu', className ?? ''].filter(Boolean).join(' ')}
      onKeyDown={(e) => {
        const items = Array.from(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])') ?? [])
        const i = items.indexOf(document.activeElement as HTMLElement)
        if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); onDismissRequest() }
        else if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length]?.focus() }
        else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length]?.focus() }
      }}
    >
      {children}
    </div>
  )
}

export interface DropdownMenuItemProps {
  text: ReactNode
  onClick: () => void
  leadingIcon?: MaterialIconName
  trailingIcon?: MaterialIconName
  enabled?: boolean
}

export function DropdownMenuItem({ text, onClick, leadingIcon, trailingIcon, enabled = true }: DropdownMenuItemProps) {
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      aria-disabled={!enabled || undefined}
      className="md-menu-item type-body-large"
      onClick={() => { if (enabled) onClick() }}
    >
      {leadingIcon && <Icon name={leadingIcon} contentDescription={null} />}
      <span className="md-menu-item__text">{text}</span>
      {trailingIcon && <Icon name={trailingIcon} contentDescription={null} />}
    </button>
  )
}
