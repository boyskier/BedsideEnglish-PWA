// Port of Android ui/theme/Theme.kt `MedVoiceTrainerTheme`.
//  - darkTheme defaults to the system setting (isSystemInDarkTheme) → `prefers-color-scheme`.
//  - dynamicColor = false: the exact brand palette always (no platform accent color).
//  - statusBarColor = colorScheme.secondary → `<meta name="theme-color">` (index.html ships one
//    per scheme with media queries; an explicit override rewrites both to the forced scheme).
// Android has no in-app theme switch; the `mode` override exists because DESIGN_SYSTEM.md §2 names
// `data-theme` on <html> as the manual override mechanism. It is not a persisted setting.
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import './tokens.css'
import './theme.css'

export type ThemeMode = 'system' | 'light' | 'dark'

export const DARK_SCHEME_QUERY = '(prefers-color-scheme: dark)'

export interface ThemeState {
  mode: ThemeMode
  /** The scheme actually applied (Compose `darkTheme`). */
  dark: boolean
}

const ThemeContext = createContext<ThemeState>({ mode: 'system', dark: false })

export function systemPrefersDark(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(DARK_SCHEME_QUERY).matches
      : false
  } catch {
    return false
  }
}

/** `isSystemInDarkTheme()`, live-updating when the OS appearance changes. */
export function useSystemDarkTheme(): boolean {
  const [dark, setDark] = useState(systemPrefersDark)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mql = window.matchMedia(DARK_SCHEME_QUERY)
    const onChange = () => setDark(mql.matches)
    onChange()
    mql.addEventListener?.('change', onChange)
    return () => mql.removeEventListener?.('change', onChange)
  }, [])
  return dark
}

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

/**
 * Applies the scheme to <html>: `data-theme` only for an explicit override (tokens.css then
 * selects `:root[data-theme=…]`); with `system` the attribute is removed so the
 * `prefers-color-scheme` block in tokens.css decides, exactly like `isSystemInDarkTheme()`.
 */
export function applyThemeMode(mode: ThemeMode, doc: Document = document): void {
  const root = doc.documentElement
  if (mode === 'system') root.removeAttribute('data-theme')
  else root.setAttribute('data-theme', mode)
  syncThemeColorMeta(mode, doc)
}

const ORIGINAL_CONTENT = 'data-scheme-content'

/**
 * Status bar tint = colorScheme.secondary (Theme.kt SideEffect). index.html carries
 * `<meta name="theme-color" media="(prefers-color-scheme: light|dark)">` with the two values. An
 * override forces both metas to the overridden scheme's `--color-secondary` (read from the
 * applied tokens, so no color literal lives here); `system` restores the shipped values.
 */
export function syncThemeColorMeta(mode: ThemeMode, doc: Document = document): void {
  const metas = Array.from(doc.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'))
  if (metas.length === 0) return
  for (const m of metas) {
    if (!m.hasAttribute(ORIGINAL_CONTENT)) m.setAttribute(ORIGINAL_CONTENT, m.content)
  }
  if (mode === 'system') {
    for (const m of metas) m.content = m.getAttribute(ORIGINAL_CONTENT) ?? m.content
    return
  }
  const view = doc.defaultView
  const secondary = view?.getComputedStyle(doc.documentElement).getPropertyValue('--color-secondary').trim()
  if (!secondary) return
  for (const m of metas) m.content = secondary
}

// @android MedVoiceTrainerTheme
export function MedVoiceTrainerTheme({ mode = 'system', children }: { mode?: ThemeMode; children: ReactNode }) {
  const systemDark = useSystemDarkTheme()
  const dark = mode === 'system' ? systemDark : mode === 'dark'
  useIsoLayoutEffect(() => {
    applyThemeMode(mode)
  }, [mode])
  const value = useMemo<ThemeState>(() => ({ mode, dark }), [mode, dark])
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

/** `MaterialTheme` scheme info for components that must branch on dark (rare; prefer CSS roles). */
export function useTheme(): ThemeState {
  return useContext(ThemeContext)
}
