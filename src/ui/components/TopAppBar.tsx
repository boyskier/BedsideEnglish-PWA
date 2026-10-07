// Material3 TopAppBar (small, 64dp): navigation icon, title, actions. Pads for the top safe area
// (status bar / notch) because index.html uses viewport-fit=cover.
import type { ReactNode } from 'react'

export interface TopAppBarProps {
  title: ReactNode
  navigationIcon?: ReactNode
  actions?: ReactNode
  /** TopAppBarDefaults.topAppBarColors(containerColor = …); default `var(--color-surface)`. */
  containerColor?: string
  className?: string
}

export function TopAppBar({ title, navigationIcon, actions, containerColor, className }: TopAppBarProps) {
  return (
    <header className={['md-top-app-bar', className ?? ''].filter(Boolean).join(' ')} style={containerColor ? { background: containerColor } : undefined}>
      <div className="md-top-app-bar__row">
        {navigationIcon && <div className="md-top-app-bar__nav">{navigationIcon}</div>}
        <div className="md-top-app-bar__title type-title-large">{title}</div>
        {actions && <div className="md-top-app-bar__actions">{actions}</div>}
      </div>
    </header>
  )
}
