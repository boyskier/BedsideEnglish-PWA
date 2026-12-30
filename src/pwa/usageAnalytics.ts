// Aggregate usage measurement for the hosted web app (matches Android's UsageAnalytics.kt).
//
// Google Analytics 4, same property as the landing page and Android app, so the site's `_ga`
// cookie already identifies a visitor who continues from the landing page into /app/. The
// measurement id comes from the build (`VITE_GA_MEASUREMENT_ID`, set by
// tools/public-release/publish-app.ps1): dev servers, tests and local builds have none and load
// nothing.
//
// Opt-out privacy contract:
// - Enabled by default (`usage_analytics_enabled` = 'true').
// - Users can toggle "Anonymous usage statistics" off at any time in Preferences -> Data & privacy.
// - Toggling off sets `window['ga-disable-<ID>'] = true`, persists the opt-out in localStorage and
//   IndexedDB settings, and prevents any further gtag calls or script loads.
// - Nothing from a practice session transcript, audio, API key, or personal identifier is ever
//   passed to gtag.
//
//   web_app_open            every app start; `display_mode` = standalone | browser
//   web_app_installed_open  app start from the home screen / installed window
//   web_app_install         the browser reported `appinstalled` (Chromium only; iOS has no event)
export const GA_MEASUREMENT_ID: string = (import.meta.env?.VITE_GA_MEASUREMENT_ID as string | undefined) ?? ''

export const USAGE_ANALYTICS_SETTING_KEY = 'usage_analytics_enabled'
export const USAGE_ANALYTICS_STORAGE_KEY = 'bedside_usage_analytics_enabled'

export type DisplayMode = 'standalone' | 'browser'

type AnalyticsWindow = Window & {
  dataLayer?: unknown[]
  gtag?: (...args: unknown[]) => void
  localStorage?: Storage
  [key: `ga-disable-${string}`]: boolean | undefined
}

const BLOCKED_PARAM_KEYS = new Set([
  'transcript',
  'audio',
  'api_key',
  'apikey',
  'key',
  'token',
  'prompt',
  'text',
  'notes',
])

let activeMeasurementId = GA_MEASUREMENT_ID

export function displayMode(win: Window = window): DisplayMode {
  const installed =
    win.matchMedia?.('(display-mode: standalone)').matches === true ||
    (win.navigator as Navigator & { standalone?: boolean }).standalone === true
  return installed ? 'standalone' : 'browser'
}

export function isUsageAnalyticsEnabled(win: Window = window): boolean {
  try {
    const raw = (win as AnalyticsWindow).localStorage?.getItem(USAGE_ANALYTICS_STORAGE_KEY)?.trim().toLowerCase()
    if (raw === 'false' || raw === '0' || raw === 'denied' || raw === 'off') {
      return false
    }
  } catch {
    // Ignore storage access errors (private browsing / sandboxed test windows).
  }
  return true
}

export function setUsageAnalyticsEnabled(
  enabled: boolean,
  measurementId: string = activeMeasurementId || GA_MEASUREMENT_ID,
  win: Window = window,
): void {
  const w = win as AnalyticsWindow
  try {
    w.localStorage?.setItem(USAGE_ANALYTICS_STORAGE_KEY, enabled ? 'true' : 'false')
  } catch {
    // Ignore storage errors
  }
  const id = measurementId || activeMeasurementId || GA_MEASUREMENT_ID
  if (/^G-[A-Z0-9]+$/.test(id)) {
    w[`ga-disable-${id}`] = !enabled
    if (enabled && !w.gtag) {
      installUsageAnalytics(id, win)
    }
  }
}

/** Loads gtag.js and records the app start. Returns false when no measurement id is configured or opted out. */
export function installUsageAnalytics(measurementId: string = GA_MEASUREMENT_ID, win: Window = window): boolean {
  if (!/^G-[A-Z0-9]+$/.test(measurementId)) return false
  activeMeasurementId = measurementId
  const w = win as AnalyticsWindow
  if (!isUsageAnalyticsEnabled(win)) {
    w[`ga-disable-${measurementId}`] = true
    return false
  }
  w[`ga-disable-${measurementId}`] = false
  if (w.gtag) return true
  try {
    const dataLayer = (w.dataLayer = w.dataLayer ?? [])
    // gtag.js reads the queued `arguments` objects themselves; an array is ignored.
    const gtag = function () { dataLayer.push(arguments) } as (...args: unknown[]) => void
    w.gtag = gtag
    const mode = displayMode(win)
    gtag('js', new Date())
    gtag('set', 'user_properties', { app_display_mode: mode })
    gtag('config', measurementId, { content_group: 'web_app' })
    gtag('event', 'web_app_open', { display_mode: mode })
    if (mode === 'standalone') gtag('event', 'web_app_installed_open')
    win.addEventListener('appinstalled', () => {
      if (isUsageAnalyticsEnabled(win)) {
        gtag('event', 'web_app_install')
      }
    })

    const script = win.document.createElement('script')
    script.async = true
    script.src = `https://www.googletagmanager.com/gtag/js?id=${measurementId}`
    win.document.head.appendChild(script)
  } catch {
    // Measurement is best-effort: offline, blocked or unsupported must never affect the app.
  }
  return true
}

/** Forwards sanitized scalar usage events to gtag when enabled. */
export function trackUsageEvent(
  eventName: string,
  params: Record<string, unknown> = {},
  win: Window | undefined = typeof window === 'undefined' ? undefined : window,
): boolean {
  try {
    if (!win) return false
    if (!isUsageAnalyticsEnabled(win)) return false
    const w = win as AnalyticsWindow
    if (typeof w.gtag !== 'function') return false
    const safeEvent = eventName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 40)
    if (!safeEvent) return false

    const safeParams: Record<string, string | number | boolean> = {}
    for (const [rawKey, rawVal] of Object.entries(params)) {
      if (rawVal === null || rawVal === undefined) continue
      const safeKey = rawKey
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_]/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '')
        .slice(0, 40)
      if (!safeKey || BLOCKED_PARAM_KEYS.has(safeKey)) continue
      if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
        safeParams[safeKey] = rawVal
      } else if (typeof rawVal === 'boolean') {
        safeParams[safeKey] = rawVal
      } else if (typeof rawVal === 'string') {
        const trimmed = rawVal.trim().slice(0, 100)
        if (trimmed) safeParams[safeKey] = trimmed
      }
    }
    if (Object.keys(safeParams).length > 0) {
      w.gtag('event', safeEvent, safeParams)
    } else {
      w.gtag('event', safeEvent)
    }
    return true
  } catch {
    return false
  }
}
