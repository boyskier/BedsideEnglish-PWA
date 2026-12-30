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
//  - PWA-ONLY copy overrides (docs/ux/ANDROID_ODDITIES.md) sit in PWA_COPY_OVERRIDES (English) and
//    PWA_LOCALE_OVERRIDES (other languages); the bundled locale JSON stays untouched.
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
  // The web runs on any device and encrypts the key itself (SecretVault), not with Android.
  ['onboarding.v2.display_language_body', 'Choose the app language. Your device language is selected automatically at first.'],
  ['onboarding.v2.encrypted', 'Saved with encryption on this device only after verification.'],
])

/** The same two sentences in every bundled language whose Android copy names Android. */
export const PWA_LOCALE_OVERRIDES: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map([
  ['onboarding.v2.display_language_body', new Map([
    ['ar', 'اختر لغة التطبيق. يتم تحديد لغة جهازك تلقائياً في البدء.'],
    ['bn', 'অ্যাপের ভাষা বেছে নিন। প্রথমে আপনার ডিভাইসের ভাষা স্বয়ংক্রিয়ভাবে নির্বাচিত থাকে।'],
    ['de', 'Wählen Sie die App-Sprache. Die Gerätesprache wird zuerst automatisch gewählt.'],
    ['es', 'Elija el idioma de la app. El idioma de su dispositivo se selecciona automáticamente al inicio.'],
    ['fr', 'Choisissez la langue de l\'application. La langue de votre appareil est sélectionnée par défaut.'],
    ['hi', 'ऐप की भाषा चुनें। शुरुआत में आपके डिवाइस की भाषा स्वतः चुनी जाती है।'],
    ['id', 'Pilih bahasa aplikasi. Bahasa perangkat Anda terpilih secara otomatis pada awalnya.'],
    ['it', 'Scegli la lingua dell\'app. La lingua del dispositivo viene selezionata automaticamente all\'inizio.'],
    ['ja', 'アプリの表示言語を選択してください。初回は端末の言語が自動選択されます。'],
    ['ko', '앱에서 사용할 언어를 선택하세요. 처음에는 기기 언어가 자동으로 선택됩니다.'],
    ['pt', 'Escolha o idioma do app. O idioma do seu dispositivo é selecionado automaticamente no início.'],
    ['ru', 'Выберите язык приложения. По умолчанию используется язык вашего устройства.'],
    ['th', 'เลือกภาษาแอป ภาษาของอุปกรณ์จะถูกเลือกโดยอัตโนมัติในตอนแรก'],
    ['tl', 'Pumili ng wika ng app. Awtomatikong pinipili ang wika ng iyong device sa simula.'],
    ['tr', 'Uygulama dilini seçin. Başlangıçta cihaz diliniz otomatik seçilir.'],
    ['vi', 'Chọn ngôn ngữ ứng dụng. Ngôn ngữ thiết bị sẽ được chọn tự động ban đầu.'],
    ['zh', '选择应用语言。首次启动时将自动选用您的设备语言。'],
  ])],
  ['onboarding.v2.encrypted', new Map([
    ['es', 'Guardada con cifrado únicamente en este dispositivo tras la verificación.'],
    ['fr', 'Enregistrée de façon chiffrée sur cet appareil uniquement après vérification.'],
    ['hi', 'सत्यापन के बाद केवल इस डिवाइस पर एन्क्रिप्शन के साथ सहेजा जाता है।'],
    ['id', 'Disimpan dengan enkripsi hanya di perangkat ini setelah verifikasi.'],
    ['it', 'Cifrata su questo dispositivo solo dopo la verifica.'],
    ['ko', '인증 완료 후 이 기기에만 암호화되어 저장됩니다.'],
    ['pt', 'Salva com criptografia apenas neste dispositivo após verificação.'],
    ['ru', 'Сохраняется в зашифрованном виде только на этом устройстве после проверки.'],
    ['th', 'บันทึกด้วยการเข้ารหัสเฉพาะในอุปกรณ์นี้หลังการตรวจสอบ'],
    ['tl', 'Naka-encrypt sa device na ito lamang pagkatapos ma-verify.'],
    ['tr', 'Doğrulandıktan sonra yalnızca bu cihazda şifrelenerek saklanır.'],
    ['vi', 'Được mã hóa an toàn chỉ trên thiết bị này sau khi xác minh.'],
    ['zh', '验证成功后仅在本地设备上加密保存。'],
  ])],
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
 * key. Other languages: PWA override, that dictionary, then the English chain.
 */
export function translate(key: string, lang: string = 'en', store: I18nStore = I18n): string {
  const code = normalizeLanguageCode(lang)
  const english = store.t(key, 'en')
  if (code !== 'en') {
    const localOverride = PWA_LOCALE_OVERRIDES.get(key)?.get(code)
    if (localOverride !== undefined) return localOverride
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
