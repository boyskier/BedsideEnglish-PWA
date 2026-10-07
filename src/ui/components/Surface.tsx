// Material3 Surface / Card / ElevatedCard / OutlinedCard.
// Surface is the most used Compose primitive in the app (189 uses): a colored, shaped container
// whose content color follows `contentColorFor(color)`.
import type { CSSProperties, ElementType, MouseEventHandler, ReactNode } from 'react'
import { ColorRole, ON_COLOR, surfaceColorAtElevation, type ColorRoleName } from '../theme/Color'

export interface SurfaceProps {
  /** Container color: a color role name (preferred) or any CSS color expression using tokens. */
  color?: ColorRoleName | (string & {})
  /** Content color; defaults to contentColorFor(color) for role names. */
  contentColor?: ColorRoleName | (string & {})
  /** Corner radius in dp (RoundedCornerShape(N.dp)); 'pill' = CircleShape/999. */
  shape?: number | 'pill'
  /** Material tonal elevation (only tints when color is `surface`, like Compose). */
  tonalElevation?: number
  /** Shadow elevation in dp. */
  shadowElevation?: number
  /** BorderStroke(width, color). */
  border?: { width?: number; color: string }
  onClick?: MouseEventHandler<HTMLElement>
  /** Accessible label when the surface is clickable and its text does not describe the action. */
  ariaLabel?: string
  disabled?: boolean
  as?: ElementType
  className?: string
  style?: CSSProperties
  children?: ReactNode
  role?: string
}

function cssColor(c: string | undefined): string | undefined {
  if (!c) return undefined
  return (ColorRole as Record<string, string>)[c] ?? c
}

function shadow(dp: number): string | undefined {
  if (dp <= 0) return undefined
  // Two-layer approximation of Material elevation shadows, derived from the scrim token.
  const y = Math.max(1, Math.round(dp * 0.5))
  const blur = Math.round(dp * 1.5 + 1)
  return `0 ${y}px ${blur}px color-mix(in srgb, var(--color-scrim) 18%, transparent), 0 1px 2px color-mix(in srgb, var(--color-scrim) 12%, transparent)`
}

export function Surface({
  color = 'surface', contentColor, shape = 0, tonalElevation = 0, shadowElevation = 0, border,
  onClick, ariaLabel, disabled, as, className, style, children, role,
}: SurfaceProps) {
  const bg = color === 'surface' && tonalElevation > 0 ? surfaceColorAtElevation(tonalElevation) : cssColor(color)
  const fgName = contentColor ?? (ON_COLOR as Record<string, string | undefined>)[color]
  const fg = cssColor(fgName)
  const Tag: ElementType = as ?? (onClick ? 'button' : 'div')
  const s: CSSProperties = {
    background: bg,
    color: fg,
    borderRadius: shape === 'pill' ? 'var(--radius-pill)' : shape ? `${shape}px` : undefined,
    boxShadow: shadow(shadowElevation),
    border: border ? `${border.width ?? 1}px solid ${border.color}` : undefined,
    ...style,
  }
  const clickable = onClick ? { onClick, type: Tag === 'button' ? 'button' : undefined, disabled, 'aria-label': ariaLabel } : {}
  return (
    <Tag className={['md-surface', onClick ? 'md-surface--clickable' : '', className ?? ''].filter(Boolean).join(' ')} style={s} role={role} {...clickable}>
      {children}
    </Tag>
  )
}

export type CardVariant = 'filled' | 'elevated' | 'outlined'

export interface CardProps extends Omit<SurfaceProps, 'tonalElevation'> {
  variant?: CardVariant
}

/**
 * Card defaults (Material3 1.3): filled → surfaceContainerHighest, 12dp; ElevatedCard →
 * surfaceContainerLow + 1dp shadow; OutlinedCard → surface + outlineVariant 1dp border.
 * Screens usually pass an explicit `color` and `shape` (16dp) — use the owning screen doc.
 */
export function Card({ variant = 'filled', color, shape = 12, shadowElevation, border, className, ...rest }: CardProps) {
  const defaults: Record<CardVariant, Pick<SurfaceProps, 'color' | 'shadowElevation' | 'border'>> = {
    filled: { color: 'surfaceContainerHighest', shadowElevation: 0 },
    elevated: { color: 'surfaceContainerLow', shadowElevation: 1 },
    outlined: { color: 'surface', shadowElevation: 0, border: { width: 1, color: 'var(--color-outline-variant)' } },
  }
  const d = defaults[variant]
  return (
    <Surface
      {...rest}
      color={color ?? d.color}
      shape={shape}
      shadowElevation={shadowElevation ?? d.shadowElevation}
      border={border ?? d.border}
      className={['md-card', `md-card--${variant}`, className ?? ''].filter(Boolean).join(' ')}
    />
  )
}

export function ElevatedCard(props: Omit<CardProps, 'variant'>) {
  return <Card {...props} variant="elevated" />
}

export function OutlinedCard(props: Omit<CardProps, 'variant'>) {
  return <Card {...props} variant="outlined" />
}
