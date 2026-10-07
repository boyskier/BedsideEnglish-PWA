// Material `Icon(imageVector, contentDescription, tint, modifier.size)` for the web.
// Glyphs are the official Material Icons (filled) the Android UI uses — see
// materialIcons.generated.ts / scripts/fetch-material-icons.mjs (UX-DS-024).
import type { CSSProperties } from 'react'
import { materialIcons, type MaterialIconName } from './materialIcons.generated'

export type { MaterialIconName } from './materialIcons.generated'
export { materialIcons } from './materialIcons.generated'

export interface IconProps {
  name: MaterialIconName
  /**
   * Android `contentDescription`. `null` (decorative) hides the glyph from assistive tech. When an
   * icon sits inside a labelled control (IconButton, NavigationBarItem), pass `null` here and put
   * the description on the control.
   */
  contentDescription: string | null
  /** size in dp/CSS px (Material default 24). */
  size?: number
  /** CSS color (a `var(--color-…)` role); defaults to `currentColor` (LocalContentColor). */
  tint?: string
  className?: string
  style?: CSSProperties
  /** Mirror in RTL layouts — only for call sites that use `Icons.AutoMirrored.Filled.*` in Android. */
  autoMirrored?: boolean
}

export function Icon({ name, contentDescription, size = 24, tint, className, style, autoMirrored }: IconProps) {
  const body = materialIcons[name]
  const mirrored = autoMirrored ?? false
  const a11y = contentDescription == null
    ? { 'aria-hidden': true as const, focusable: 'false' as const }
    : { role: 'img', 'aria-label': contentDescription }
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="currentColor"
      data-icon={name}
      className={['md-icon', mirrored ? 'md-icon--auto-mirrored' : '', className ?? ''].filter(Boolean).join(' ')}
      style={{ color: tint, ...style }}
      {...a11y}
      dangerouslySetInnerHTML={{ __html: body }}
    />
  )
}
