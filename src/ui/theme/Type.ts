// Port of Android ui/theme/Type.kt (8 overridden styles) plus the Material 3 default styles the
// app also uses (DESIGN_SYSTEM.md §3). Sizes are sp; CSS uses rem (sp / 16) via tokens.css
// `--type-<token>-*` so browser/iOS text zoom scales every style (UX-DS-009).

export interface TypeStyle {
  /** font size in sp (= CSS px at 100% text size) */
  size: number
  /** line height in sp */
  line: number
  weight: number
  /** letter spacing in sp */
  tracking: number
  source: 'Type.kt' | 'M3 default'
}

export const Typography = {
  displayLarge: { size: 32, line: 40, weight: 800, tracking: -0.5, source: 'Type.kt' },
  displayMedium: { size: 24, line: 32, weight: 700, tracking: -0.25, source: 'Type.kt' },
  displaySmall: { size: 36, line: 44, weight: 400, tracking: 0, source: 'M3 default' },
  headlineLarge: { size: 32, line: 40, weight: 400, tracking: 0, source: 'M3 default' },
  headlineMedium: { size: 28, line: 36, weight: 400, tracking: 0, source: 'M3 default' },
  headlineSmall: { size: 24, line: 32, weight: 400, tracking: 0, source: 'M3 default' },
  titleLarge: { size: 20, line: 28, weight: 600, tracking: 0, source: 'Type.kt' },
  titleMedium: { size: 16, line: 24, weight: 500, tracking: 0, source: 'Type.kt' },
  titleSmall: { size: 14, line: 20, weight: 500, tracking: 0.1, source: 'M3 default' },
  bodyLarge: { size: 16, line: 24, weight: 400, tracking: 0.5, source: 'Type.kt' },
  bodyMedium: { size: 14, line: 20, weight: 400, tracking: 0.25, source: 'Type.kt' },
  bodySmall: { size: 12, line: 16, weight: 400, tracking: 0.4, source: 'M3 default' },
  labelLarge: { size: 14, line: 20, weight: 500, tracking: 0.1, source: 'Type.kt' },
  labelMedium: { size: 12, line: 16, weight: 500, tracking: 0.5, source: 'M3 default' },
  labelSmall: { size: 11, line: 16, weight: 500, tracking: 0.5, source: 'Type.kt' },
} as const satisfies Record<string, TypeStyle>

export type TypeToken = keyof typeof Typography

/** `displayLarge` → `display-large` (the tokens.css / class-name form). */
export function typeTokenSlug(token: TypeToken): string {
  return token.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())
}

/** Class name applying a type style: `type-body-small` etc. (defined in theme.css). */
export function typeClass(token: TypeToken): string {
  return 'type-' + typeTokenSlug(token)
}

/** FontWeight names used with `fontWeight =` overrides in Compose. */
export const FontWeight = {
  Normal: 400,
  Medium: 500,
  SemiBold: 600,
  Bold: 700,
  ExtraBold: 800,
  Black: 900,
} as const
