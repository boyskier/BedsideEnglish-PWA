// Aggregate usage measurement for the hosted web app (PWA-ONLY; Android and Desktop have none).
//
// Google Analytics 4, same property as the landing page, so the site's `_ga` cookie already
// identifies a visitor who continues from the landing page into /app/. The measurement id comes
// from the build (`VITE_GA_MEASUREMENT_ID`, set only by tools/public-release/publish-app.ps1):
// dev servers, tests and local builds have none and load nothing.
//
// What is sent: GA4's automatic page views (the URL mirrors the tab/overlay only — see
// ShellController.pathSegment) and the three events below. Nothing from a practice session, no
// transcript, audio, API key, setting or case id is ever passed to gtag. This is separate from the
// consent-gated `domain/analysis/Telemetry`, which stays a no-op without an endpoint.
//
//   web_app_open            every app start; `display_mode` = standalone | browser
//   web_app_installed_open  app start from the home screen / installed window
//   web_app_install         the browser reported `appinstalled` (Chromium only; iOS has no event)
export const GA_MEASUREMENT_ID: string = (import.meta.env?.VITE_GA_MEASUREMENT_ID as string | undefined) ?? ''

export type DisplayMode = 'standalone' | 'browser'

type AnalyticsWindow = Window & { dataLayer?: unknown[]; gtag?: (...args: unknown[]) => void }

export function displayMode(win: Window = window): DisplayMode {
  const installed =
    win.matchMedia?.('(display-mode: standalone)').matches === true ||
    (win.navigator as Navigator & { standalone?: boolean }).standalone === true
  return installed ? 'standalone' : 'browser'
}

/** Loads gtag.js and records the app start. Returns false when no measurement id is configured. */
export function installUsageAnalytics(measurementId: string = GA_MEASUREMENT_ID, win: Window = window): boolean {
  if (!/^G-[A-Z0-9]+$/.test(measurementId)) return false
  const w = win as AnalyticsWindow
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
    win.addEventListener('appinstalled', () => gtag('event', 'web_app_install'))

    const script = win.document.createElement('script')
    script.async = true
    script.src = `https://www.googletagmanager.com/gtag/js?id=${measurementId}`
    win.document.head.appendChild(script)
  } catch {
    // Measurement is best-effort: offline, blocked or unsupported must never affect the app.
  }
  return true
}
