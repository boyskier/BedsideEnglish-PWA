// Material3 HorizontalDivider / VerticalDivider: 1dp, default color outlineVariant.
export interface DividerProps {
  /** CSS color, default `var(--color-outline-variant)` (DividerDefaults.color). */
  color?: string
  thickness?: number
  className?: string
}

export function HorizontalDivider({ color, thickness = 1, className }: DividerProps) {
  return (
    <hr
      className={['md-divider', className ?? ''].filter(Boolean).join(' ')}
      style={{ borderTopWidth: thickness, borderTopColor: color }}
    />
  )
}

export function VerticalDivider({ color, thickness = 1, className }: DividerProps) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      className={['md-divider-vertical', className ?? ''].filter(Boolean).join(' ')}
      style={{ borderLeftWidth: thickness, borderLeftColor: color }}
    />
  )
}
