// Copy catalog infrastructure for screens.
//
//  - Translation keys resolve through the ported Android I18n (src/domain/ui/I18n.ts, I18n.kt):
//    `dictionaries[lang][key] ?: dictionaries["en"][key] ?: key`.
//  - The English dictionary is the bundled public/content/i18n/locales/en.json (byte-identical to
//    Android assets), loaded by `initI18n()` before the first frame like `I18n.init(this)` in
//    MainActivity.onCreate. Until then — and in unit tests — the generated catalog
//    `src/i18n/en.json` (every key the Android UI calls, from golden/current/ux/ui-strings.json)
//    answers, so t() never flashes a raw key.
//  - Onboarding/guide locales load on demand (`ensureLanguage`), as on Android.
//  - PWA-ONLY copy overrides (docs/ux/ANDROID_ODDITIES.md) sit in PWA_COPY_OVERRIDES and apply to
//    English only; the bundled locale JSON stays untouched.
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { I18n, normalizeLanguageCode, type I18nStore, type LocaleTextLoader } from '@/domain/ui/I18n'
import enCatalogJson from './en.json'

/** Generated English catalog: translation key → English text (ui-strings.json `en` ?: key). */
export const EN_CATALOG: ReadonlyMap<string, string> = new Map(Object.entries(enCatalogJson as Record<string, string>))

/**
 * PWA-ONLY copy (ANDROID_ODDITIES.md "PWA must" column). Keyed by the Android translation key;
 * each needs a matching docs/ux/WAIVERS.json `strings` entry approved by the user.
 */
export const PWA_COPY_OVERRIDES: ReadonlyMap<string, string> = new Map([
  // FB-9: browser speechSynthesis, not Android TTS.
  ['Preparing Android text-to-speech…', 'Preparing text-to-speech…'],
  // The web has no Google Play and no store page; updates come from the service worker.
  ['update.checking', 'Checking for updates…'],
  ['update.play_fallback', "Couldn't check for updates right now. Try again later."],
])

/** Fetches `/content/<assetPath>` (the shipped copy of Android `assets/…`). */
export const fetchLocaleText: LocaleTextLoader = async (assetPath) => {
  const base = (import.meta.env?.BASE_URL ?? '/').replace(/\/?$/, '/')
  const res = await fetch(`${base}content/${assetPath}`)
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${assetPath}`)
  return res.text()
}

/** `I18n.init(context)`: loads the English dictionary. Safe to call more than once. */
export function initI18n(loader: LocaleTextLoader = fetchLocaleText, store: I18nStore = I18n): Promise<void> {
  return store.init(loader)
}

/**
 * Resolve a translation key. English: PWA override → bundled dictionary → generated catalog →
 * key. Other languages: that dictionary, then the English chain.
 */
export function translate(key: string, lang: string = 'en', store: I18nStore = I18n): string {
  const code = normalizeLanguageCode(lang)
  const english = store.t(key, 'en')
  if (code !== 'en') {
    const localized = store.t(key, code)
    if (localized !== english) return localized
  }
  const override = PWA_COPY_OVERRIDES.get(key)
  if (override !== undefined) return override
  return english !== key ? english : EN_CATALOG.get(key) ?? key
}

/** Android `LocalLayoutDirection`: RTL iff the language is Arabic. */
export function localeDirection(lang: string): 'rtl' | 'ltr' {
  return normalizeLanguageCode(lang) === 'ar' ? 'rtl' : 'ltr'
}

// ---- React plumbing: LocalTranslate -------------------------------------------------------------

type Translate = (key: string) => string

const TranslateContext = createContext<{ lang: string; t: Translate }>({ lang: 'en', t: (k) => translate(k, 'en') })

/**
 * `CompositionLocalProvider(LocalTranslate provides { key -> I18n.t(key, lang) })`. The English
 * main UI uses lang "en"; onboarding/guide surfaces wrap themselves in a provider with the
 * learner's temporary/guide language (loaded on demand).
 */
export function TranslateProvider({ lang = 'en', loader = fetchLocaleText, children }: { lang?: string; loader?: LocaleTextLoader; children: ReactNode }) {
  const [version, setVersion] = useState(0)
  useEffect(() => {
    let cancelled = false
    const code = normalizeLanguageCode(lang)
    const work = code === 'en' ? I18n.init(loader) : I18n.init(loader).then(() => I18n.ensureLanguage(loader, code))
    work.then(() => { if (!cancelled) setVersion((v) => v + 1) }, () => { /* English fallback stays */ })
    return () => { cancelled = true }
  }, [lang, loader])
  const value = useMemo(() => ({ lang, t: (key: string) => translate(key, lang) }), [lang, version])
  return <TranslateContext.Provider value={value}>{children}</TranslateContext.Provider>
}

/** `LocalTranslate.current` */
export function useT(): Translate {
  return useContext(TranslateContext).t
}

export function useLang(): string {
  return useContext(TranslateContext).lang
}

/**
 * A localized surface (onboarding temporary locale, guide language). Applies `dir`/`lang` to this
 * subtree only, so the English-fixed main UI stays LTR (UX-DS-023).
 */
export function LocaleSurface({ lang, children, className }: { lang: string; children: ReactNode; className?: string }) {
  const code = normalizeLanguageCode(lang)
  return (
    <TranslateProvider lang={code}>
      <div lang={code} dir={localeDirection(code)} className={className}>{children}</div>
    </TranslateProvider>
  )
}
