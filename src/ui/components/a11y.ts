// Shared accessibility mechanics: modal focus trap + focus return (UX-DS-015), keyboard
// visibility (UX-DS-022), and the "touch target" constant (UX-DS-011).
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { prefersReducedMotion, scrollBehavior } from '../theme/Motion'

/** Minimum hit area in CSS px (Android 48dp; tokens.css `--touch-min`). */
export const TOUCH_MIN_PX = 48

const FOCUSABLE = [
  'a[href]', 'area[href]', 'button:not([disabled])', 'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])', 'textarea:not([disabled])', 'iframe', 'audio[controls]', 'video[controls]',
  '[contenteditable]:not([contenteditable="false"])', '[tabindex]:not([tabindex="-1"])',
].join(',')

export function focusableWithin(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.hasAttribute('inert') && el.getAttribute('aria-hidden') !== 'true',
  )
}

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

/**
 * Modal focus management for dialogs and sheets:
 *  - remembers the element focused when the modal opened (the opener),
 *  - moves focus to `initialFocus` (title or primary field) or the container,
 *  - keeps Tab / Shift+Tab inside the container,
 *  - on close/unmount returns focus to the opener if it is still in the document.
 */
export function useModalFocus(containerRef: RefObject<HTMLElement | null>, open: boolean, initialFocus?: RefObject<HTMLElement | null>) {
  const openerRef = useRef<HTMLElement | null>(null)
  useIsoLayoutEffect(() => {
    if (!open) return
    openerRef.current = (document.activeElement as HTMLElement | null) ?? null
    const container = containerRef.current
    const target = initialFocus?.current ?? container
    target?.focus({ preventScroll: true })
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !container) return
      const items = focusableWithin(container)
      if (items.length === 0) { e.preventDefault(); container.focus(); return }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      if (e.shiftKey && (active === first || active === container)) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      const opener = openerRef.current
      if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus({ preventScroll: true })
    }
  }, [open])
}

/** Locks page scroll behind a modal (iOS rubber-band scroll would otherwise move the page). */
export function useScrollLock(active: boolean) {
  useEffect(() => {
    if (!active) return
    const body = document.body
    const prev = body.style.overflow
    body.style.overflow = 'hidden'
    return () => { body.style.overflow = prev }
  }, [active])
}

export function isEditableElement(el: Element | null): boolean {
  if (!el) return false
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled
  if (el instanceof HTMLInputElement) {
    const nonText = ['button', 'checkbox', 'radio', 'range', 'submit', 'reset', 'file', 'color', 'image', 'hidden']
    return !nonText.includes(el.type) && !el.readOnly && !el.disabled
  }
  return (el as HTMLElement).isContentEditable === true
}

/** Height (CSS px) the visual viewport must shrink by before we treat it as the soft keyboard. */
export const KEYBOARD_THRESHOLD_PX = 120

/**
 * Soft-keyboard detection (Android: `WindowInsets.ime.getBottom() > 0`). iOS Safari shrinks the
 * visual viewport while the layout viewport stays put, so: an editable element has focus AND the
 * visual viewport is shorter than the layout viewport by more than the threshold. Where
 * visualViewport is missing, a focused editable element on a coarse pointer counts as visible.
 */
export function computeKeyboardVisible(win: Window = window): boolean {
  const doc = win.document
  if (!isEditableElement(doc.activeElement)) return false
  const vv = win.visualViewport
  if (vv) return win.innerHeight - (vv.height + vv.offsetTop) > KEYBOARD_THRESHOLD_PX
  try {
    return typeof win.matchMedia === 'function' && win.matchMedia('(pointer: coarse)').matches
  } catch {
    return false
  }
}

/**
 * `keyboardVisible` for the scaffold. When the keyboard appears, the focused field is scrolled
 * into the visible area (UX-DS-022: "the focused field stays visible").
 */
export function useKeyboardVisible(): boolean {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (typeof window === 'undefined') return
    const update = () => {
      const next = computeKeyboardVisible(window)
      setVisible((prev) => {
        if (next && !prev) {
          const el = document.activeElement as HTMLElement | null
          el?.scrollIntoView?.({ block: 'center', behavior: scrollBehavior(prefersReducedMotion()) })
        }
        return next
      })
    }
    const vv = window.visualViewport
    vv?.addEventListener('resize', update)
    vv?.addEventListener('scroll', update)
    window.addEventListener('resize', update)
    document.addEventListener('focusin', update)
    document.addEventListener('focusout', update)
    update()
    return () => {
      vv?.removeEventListener('resize', update)
      vv?.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
      document.removeEventListener('focusin', update)
      document.removeEventListener('focusout', update)
    }
  }, [])
  return visible
}

/** Current root text scale (1 = 16px). Compose `LocalDensity.current.fontScale`. */
export function rootFontScale(doc: Document = document): number {
  const px = parseFloat(doc.defaultView?.getComputedStyle(doc.documentElement).fontSize ?? '')
  return Number.isFinite(px) && px > 0 ? px / 16 : 1
}
