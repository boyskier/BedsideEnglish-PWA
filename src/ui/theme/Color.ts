// Port of Android ui/theme/Color.kt + the colorScheme roles of Theme.kt as CSS variable references.
// Values live only in tokens.css (byte-identical copy of design/tokens.css); this file never holds
// a color literal, so components reference palette/roles by their Android names.

/** Color.kt palette names → `var(--palette-…)`. Direct palette use is rare in screens (see DESIGN_SYSTEM.md §2). */
export const Palette = {
  PrimaryBlue: 'var(--palette-primary-blue)',
  PrimaryDark: 'var(--palette-primary-dark)',
  PrimaryBright: 'var(--palette-primary-bright)',
  BrandTint: 'var(--palette-brand-tint)',
  AccentAmber: 'var(--palette-accent-amber)',
  AccentAmberHover: 'var(--palette-accent-amber-hover)',
  OnAccentInk: 'var(--palette-on-accent-ink)',
  SuccessGreen: 'var(--palette-success-green)',
  SuccessGreenStrong: 'var(--palette-success-green-strong)',
  DangerRed: 'var(--palette-danger-red)',
  DangerRedStrong: 'var(--palette-danger-red-strong)',
  DangerContainer: 'var(--palette-danger-container)',
  InfoBg: 'var(--palette-info-bg)',
  InfoInk: 'var(--palette-info-ink)',
  LightBackground: 'var(--palette-light-background)',
  LightSurface: 'var(--palette-light-surface)',
  TextDark: 'var(--palette-text-dark)',
  TextMuted: 'var(--palette-text-muted)',
  TextMutedFloor: 'var(--palette-text-muted-floor)',
  TextSubtle: 'var(--palette-text-subtle)',
  BorderGray: 'var(--palette-border-gray)',
  DarkBackground: 'var(--palette-dark-background)',
  DarkSurface: 'var(--palette-dark-surface)',
  DarkPrimary: 'var(--palette-dark-primary)',
  DarkBrandTint: 'var(--palette-dark-brand-tint)',
  TextLight: 'var(--palette-text-light)',
  TextMutedDark: 'var(--palette-text-muted-dark)',
  TextSubtleDark: 'var(--palette-text-subtle-dark)',
  BorderDark: 'var(--palette-border-dark)',
} as const
export type PaletteName = keyof typeof Palette

/** `MaterialTheme.colorScheme.<role>` → CSS custom property (theme-switched by tokens.css). */
export const ColorRole = {
  primary: 'var(--color-primary)',
  onPrimary: 'var(--color-on-primary)',
  primaryContainer: 'var(--color-primary-container)',
  onPrimaryContainer: 'var(--color-on-primary-container)',
  secondary: 'var(--color-secondary)',
  onSecondary: 'var(--color-on-secondary)',
  secondaryContainer: 'var(--color-secondary-container)',
  onSecondaryContainer: 'var(--color-on-secondary-container)',
  tertiary: 'var(--color-tertiary)',
  onTertiary: 'var(--color-on-tertiary)',
  tertiaryContainer: 'var(--color-tertiary-container)',
  onTertiaryContainer: 'var(--color-on-tertiary-container)',
  background: 'var(--color-background)',
  onBackground: 'var(--color-on-background)',
  surface: 'var(--color-surface)',
  onSurface: 'var(--color-on-surface)',
  surfaceVariant: 'var(--color-surface-variant)',
  onSurfaceVariant: 'var(--color-on-surface-variant)',
  error: 'var(--color-error)',
  onError: 'var(--color-on-error)',
  errorContainer: 'var(--color-error-container)',
  onErrorContainer: 'var(--color-on-error-container)',
  outline: 'var(--color-outline)',
  outlineVariant: 'var(--color-outline-variant)',
  inverseSurface: 'var(--color-inverse-surface)',
  inverseOnSurface: 'var(--color-inverse-on-surface)',
  inversePrimary: 'var(--color-inverse-primary)',
  surfaceContainerLowest: 'var(--color-surface-container-lowest)',
  surfaceContainerLow: 'var(--color-surface-container-low)',
  surfaceContainer: 'var(--color-surface-container)',
  surfaceContainerHigh: 'var(--color-surface-container-high)',
  surfaceContainerHighest: 'var(--color-surface-container-highest)',
  scrim: 'var(--color-scrim)',
} as const
export type ColorRoleName = keyof typeof ColorRole

/** Text/icon color Material3 `contentColorFor(container)` picks for a container role. */
export const ON_COLOR: Partial<Record<ColorRoleName, ColorRoleName>> = {
  primary: 'onPrimary',
  primaryContainer: 'onPrimaryContainer',
  secondary: 'onSecondary',
  secondaryContainer: 'onSecondaryContainer',
  tertiary: 'onTertiary',
  tertiaryContainer: 'onTertiaryContainer',
  background: 'onBackground',
  surface: 'onSurface',
  surfaceVariant: 'onSurfaceVariant',
  error: 'onError',
  errorContainer: 'onErrorContainer',
  inverseSurface: 'inverseOnSurface',
  surfaceContainerLowest: 'onSurface',
  surfaceContainerLow: 'onSurface',
  surfaceContainer: 'onSurface',
  surfaceContainerHigh: 'onSurface',
  surfaceContainerHighest: 'onSurface',
}

/**
 * Material3 `surfaceColorAtElevation`: a Surface whose color is `colorScheme.surface` gets
 * `primary` at alpha ((4.5 * ln(elevation + 1)) + 2) / 100 composited over it.
 * Returned as a CSS `color-mix` so the value tracks the active scheme.
 */
export function tonalElevationAlpha(elevationDp: number): number {
  if (elevationDp <= 0) return 0
  return (4.5 * Math.log(elevationDp + 1) + 2) / 100
}

export function surfaceColorAtElevation(elevationDp: number): string {
  const alpha = tonalElevationAlpha(elevationDp)
  if (alpha === 0) return ColorRole.surface
  const pct = Math.round(alpha * 10000) / 100
  return `color-mix(in srgb, var(--color-primary) ${pct}%, var(--color-surface))`
}
