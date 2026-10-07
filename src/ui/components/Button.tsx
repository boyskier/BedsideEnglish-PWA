// Material3 buttons as used by the app (TextButton 112, Button 83, OutlinedButton 64,
// IconButton 55, FloatingActionButton 3) plus the two filled variants DESIGN_SYSTEM.md §5 names:
// danger (DangerRedStrong/error) and amber (streak/unlock moments, OnAccentInk text — never white).
//
// Layout mirrors Compose `minimumInteractiveComponentSize()`: the <button> hit area is ≥48×48 CSS
// px (UX-DS-011) while the visible container keeps the Material size (40dp buttons, 40dp icon
// button state layer), centered inside it.
import {
  createContext, forwardRef, useContext, useEffect, useId, useRef, type ButtonHTMLAttributes,
  type ReactNode,
} from 'react'
import { Icon, type MaterialIconName } from '../icons/Icon'

export type ButtonVariant = 'filled' | 'danger' | 'amber' | 'tonal' | 'elevated' | 'outlined' | 'text'

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type'> {
  variant?: ButtonVariant
  /** Leading icon (ButtonDefaults.IconSize 18dp). Decorative: the label names the action. */
  icon?: MaterialIconName
  trailingIcon?: MaterialIconName
  /** Corner radius in dp; Material3 default is a full pill. Screen docs name 12dp/14dp overrides. */
  shape?: number | 'pill'
  fullWidth?: boolean
  type?: 'button' | 'submit' | 'reset'
  children: ReactNode
}

// ---- One filled primary CTA per region (UX-DS-019) -------------------------------------------

interface RegionRegistry { register(id: string): () => void }
const RegionContext = createContext<RegionRegistry | null>(null)

/**
 * A screen region (hero card, sheet footer, dialog, section). Filled primary buttons register
 * here; more than one in the same region is reported in development (it is a design bug).
 */
export function ActionRegion({ children, label, className }: { children: ReactNode; label?: string; className?: string }) {
  const ids = useRef(new Set<string>())
  const registry = useRef<RegionRegistry>({
    register(id) {
      ids.current.add(id)
      if (ids.current.size > 1 && import.meta.env?.DEV) {
        console.error(`[design-system] ${ids.current.size} filled primary buttons in one region${label ? ` ("${label}")` : ''}; DESIGN_SYSTEM.md §5 allows one.`)
      }
      return () => { ids.current.delete(id) }
    },
  })
  return (
    <RegionContext.Provider value={registry.current}>
      <div className={['md-action-region', className ?? ''].filter(Boolean).join(' ')} data-action-region={label ?? ''}>{children}</div>
    </RegionContext.Provider>
  )
}

/** Number of filled primary buttons inside `root` (for screen tests of UX-DS-019). */
export function countFilledPrimaryButtons(root: ParentNode): number {
  return root.querySelectorAll('[data-variant="filled"]').length
}

/** Throws when any `[data-action-region]` inside `root` holds more than one filled primary button. */
export function assertSingleFilledPrimaryPerRegion(root: ParentNode): void {
  const regions = Array.from(root.querySelectorAll('[data-action-region]'))
  for (const r of regions) {
    // count only buttons whose nearest region is r
    const own = Array.from(r.querySelectorAll('[data-variant="filled"]')).filter((b) => b.closest('[data-action-region]') === r)
    if (own.length > 1) throw new Error(`region "${r.getAttribute('data-action-region')}" has ${own.length} filled primary buttons`)
  }
}

// ---- Buttons ---------------------------------------------------------------------------------

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'filled', icon, trailingIcon, shape = 'pill', fullWidth, type = 'button', className, children, style, ...rest },
  ref,
) {
  const region = useContext(RegionContext)
  const id = useId()
  useEffect(() => (variant === 'filled' && region ? region.register(id) : undefined), [variant, region, id])
  const radius = shape === 'pill' ? 'var(--radius-pill)' : `${shape}px`
  return (
    <button
      ref={ref}
      type={type}
      data-variant={variant}
      className={['md-btn', `md-btn--${variant}`, fullWidth ? 'md-btn--full' : '', className ?? ''].filter(Boolean).join(' ')}
      style={style}
      {...rest}
    >
      <span className="md-btn__container type-label-large" style={{ borderRadius: radius }}>
        {icon && <Icon name={icon} contentDescription={null} size={18} />}
        <span className="md-btn__label">{children}</span>
        {trailingIcon && <Icon name={trailingIcon} contentDescription={null} size={18} />}
      </span>
    </button>
  )
})

/** Compose `TextButton`. */
export const TextButton = forwardRef<HTMLButtonElement, Omit<ButtonProps, 'variant'>>(function TextButton(props, ref) {
  return <Button ref={ref} {...props} variant="text" />
})

/** Compose `OutlinedButton`. */
export const OutlinedButton = forwardRef<HTMLButtonElement, Omit<ButtonProps, 'variant'>>(function OutlinedButton(props, ref) {
  return <Button ref={ref} {...props} variant="outlined" />
})

/** Compose `FilledTonalButton`. */
export const FilledTonalButton = forwardRef<HTMLButtonElement, Omit<ButtonProps, 'variant'>>(function FilledTonalButton(props, ref) {
  return <Button ref={ref} {...props} variant="tonal" />
})

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'aria-label' | 'children'> {
  icon: MaterialIconName
  /**
   * The Android `contentDescription`, verbatim (UX-DS-014). Required: an icon-only control must
   * have an accessible name.
   */
  contentDescription: string
  /** Icon tint (CSS color / role var); default: inherits (LocalContentColor). */
  tint?: string
  iconSize?: number
  /** Toggle icon buttons (e.g. favorite) expose aria-pressed. */
  pressed?: boolean
  variant?: 'standard' | 'filled' | 'tonal' | 'outlined'
  autoMirrored?: boolean
}

/** Compose `IconButton` (40dp state layer inside a 48dp touch target). */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon, contentDescription, tint, iconSize = 24, pressed, variant = 'standard', className, autoMirrored, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={contentDescription}
      aria-pressed={pressed}
      className={['md-icon-btn', `md-icon-btn--${variant}`, className ?? ''].filter(Boolean).join(' ')}
      {...rest}
    >
      <span className="md-icon-btn__container" style={{ color: tint }}>
        <Icon name={icon} contentDescription={null} size={iconSize} autoMirrored={autoMirrored} />
      </span>
    </button>
  )
})

export interface FabProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'aria-label' | 'children'> {
  icon: MaterialIconName
  contentDescription: string
  /** Optional text → ExtendedFloatingActionButton. */
  text?: string
}

/** Compose `FloatingActionButton`: 56dp, primaryContainer, 16dp corners. */
export const FloatingActionButton = forwardRef<HTMLButtonElement, FabProps>(function FloatingActionButton(
  { icon, contentDescription, text, className, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={text ? undefined : contentDescription}
      className={['md-fab', text ? 'md-fab--extended' : '', className ?? ''].filter(Boolean).join(' ')}
      {...rest}
    >
      <Icon name={icon} contentDescription={null} />
      {text && <span className="type-label-large">{text}</span>}
    </button>
  )
})
