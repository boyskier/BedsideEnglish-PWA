// PWA-ONLY (DRIFT_LOG 2026-11-14): when to suggest "Add to Home Screen" on iPhone/iPad Safari.
//
// docs/IOS_PLATFORM.md §2: install guidance is a non-blocking surface on a repeat visit; the app
// works fully without installing. iOS has no install prompt or `appinstalled` event, so the
// effect is measured by the standalone share of `web_app_open` (usageAnalytics.ts).
//
// Eligible only when every condition holds:
//   - iPhone/iPad/iPod, or iPadOS reporting a Macintosh UA with touch (maxTouchPoints > 1)
//   - Safari itself (Version/… Safari/…), not Chrome/Firefox/Edge for iOS and not an in-app
//     browser (KakaoTalk, Instagram, Facebook, NAVER, LINE, Daum, …): their Add to Home Screen
//     path differs or does not exist, so the steps would be wrong there
//   - running in a browser tab (displayMode() === 'browser')
//   - not dismissed before
//   - a repeat visit: at least one saved session, or the app was opened on two different days
// Everything stored is a local flag; storage failures simply hide the tip.
import { displayMode } from './usageAnalytics'

export const HOME_SCREEN_TIP_STORAGE_KEY = 'bedside_ios_home_screen_tip'

interface TipState {
  /** Local calendar day (YYYY-MM-DD) of the first recorded app open. */
  firstDay?: string
  /** True once the app was opened on a later local day than `firstDay`. */
  returned?: boolean
  dismissed?: boolean
}

const IN_APP_BROWSER =
  /KAKAOTALK|Instagram|FBAN|FBAV|FB_IAB|FBIOS|NAVER|Line\/|DaumApps|DaumDevice|everytimeApp|Snapchat|Twitter|TikTok|musical_ly|BytedanceWebview|LinkedInApp|Pinterest|GSA\/|WhatsApp|MicroMessenger|Telegram/i
const OTHER_IOS_BROWSER = /CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|YaBrowser|DuckDuckGo|Brave|Whale/i

type TipWindow = Pick<Window, 'navigator' | 'matchMedia'> & { localStorage?: Storage }

export function isIosDevice(nav: Pick<Navigator, 'userAgent' | 'maxTouchPoints'>): boolean {
  const ua = nav.userAgent ?? ''
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && (nav.maxTouchPoints ?? 0) > 1)
}

/** Safari proper on iOS/iPadOS (the steps name Safari's toolbar). */
export function isIosSafari(nav: Pick<Navigator, 'userAgent' | 'maxTouchPoints'>): boolean {
  const ua = nav.userAgent ?? ''
  return isIosDevice(nav) && /Version\/[\d.]+.*Safari\//.test(ua) && !IN_APP_BROWSER.test(ua) && !OTHER_IOS_BROWSER.test(ua)
}

function localDay(now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`
}

function readState(win: TipWindow): TipState | null {
  try {
    const raw = win.localStorage?.getItem(HOME_SCREEN_TIP_STORAGE_KEY)
    if (raw == null) return {}
    const parsed: unknown = JSON.parse(raw)
    return parsed !== null && typeof parsed === 'object' ? (parsed as TipState) : {}
  } catch {
    return null
  }
}

function writeState(win: TipWindow, state: TipState): void {
  try {
    win.localStorage?.setItem(HOME_SCREEN_TIP_STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Storage unavailable: the tip just stays hidden.
  }
}

/** Records today's app open (called once per app start from main.tsx). iOS Safari tabs only. */
export function recordHomeScreenTipVisit(win: TipWindow = window, now: Date = new Date()): void {
  try {
    if (!isIosSafari(win.navigator) || displayMode(win as Window) !== 'browser') return
    const state = readState(win)
    if (state === null || state.dismissed || state.returned) return
    const today = localDay(now)
    if (!state.firstDay) writeState(win, { ...state, firstDay: today })
    else if (state.firstDay !== today) writeState(win, { ...state, returned: true })
  } catch {
    // Best-effort only.
  }
}

export function isHomeScreenTipEligible(savedSessionCount: number, win: TipWindow = window): boolean {
  try {
    if (!isIosSafari(win.navigator) || displayMode(win as Window) !== 'browser') return false
    const state = readState(win)
    if (state === null || state.dismissed) return false
    return savedSessionCount > 0 || state.returned === true
  } catch {
    return false
  }
}

export function dismissHomeScreenTip(win: TipWindow = window): void {
  const state = readState(win) ?? {}
  writeState(win, { ...state, dismissed: true })
}
