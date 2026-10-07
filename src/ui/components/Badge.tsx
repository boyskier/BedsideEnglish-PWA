// Badge (Material3: error container, 16dp high, 6dp dot when empty) and StatusLabel — the
// "color is never the only signal" primitive (DESIGN_SYSTEM.md §2, UX-DS-018): success/danger
// color always ships with an icon AND text.
import type { ReactNode } from 'react'
import { Icon, type MaterialIconName } from '../icons/Icon'

export interface BadgeProps {
  /** Count/short text; omit for the 6dp dot (then pass `ariaLabel`). */
  children?: ReactNode
  ariaLabel?: string
  tone?: 'error' | 'primary' | 'amber'
  className?: string
}

export function Badge({ children, ariaLabel, tone = 'error', className }: BadgeProps) {
  const dot = children == null || children === ''
  return (
    <span
      className={['md-badge', `md-badge--${tone}`, dot ? 'md-badge--dot' : 'type-label-small', className ?? ''].filter(Boolean).join(' ')}
      role={ariaLabel ? 'status' : undefined}
      aria-label={ariaLabel}
    >
      {dot ? null : children}
    </span>
  )
}

export type StatusTone = 'success' | 'danger' | 'warning' | 'info'

const DEFAULT_ICON: Record<StatusTone, MaterialIconName> = {
  success: 'CheckCircle',
  danger: 'Error',
  warning: 'Warning',
  info: 'Info',
}

export interface StatusLabelProps {
  tone: StatusTone
  /** Required text so the state is never conveyed by color alone. */
  text: string
  icon?: MaterialIconName
  className?: string
  /** Type token class (default label-medium). */
  typeClassName?: string
}

/**
 * Success = SuccessGreenStrong, danger = DangerRedStrong, warning = AccentAmberHover,
 * info = InfoInk (Color.kt). Icon is decorative because the text carries the meaning.
 */
export function StatusLabel({ tone, text, icon, className, typeClassName = 'type-label-medium' }: StatusLabelProps) {
  return (
    <span className={['md-status', `md-status--${tone}`, typeClassName, className ?? ''].filter(Boolean).join(' ')} data-tone={tone}>
      <Icon name={icon ?? DEFAULT_ICON[tone]} contentDescription={null} size={16} />
      <span className="md-status__text">{text}</span>
    </span>
  )
}
