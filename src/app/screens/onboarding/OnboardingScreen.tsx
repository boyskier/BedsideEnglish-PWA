// Port of ui/screens/OnboardingScreen.kt (ONBOARDING.md §2.4-§2.14, §3, §3.1, §3.2, §7, §8).
//
// Three steps (Welcome, Preview, Connect) under a fixed header/footer. The wizard renders in its
// own temporary display language (never persisted; RTL only for Arabic) while the main app stays
// English. API-key drafts live in component memory only (never storage, URL or the step
// checkpoint); the verified key is persisted by MainViewModel.completeOnboardingWithGeminiKey.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  Button, CircularProgressIndicator, DropdownMenu, DropdownMenuItem, IconButton, InlineDisclosure,
  LinearProgressIndicator, OutlinedButton, OutlinedTextField, TextButton, Collapse,
} from '@/ui/components'
import { Icon, type MaterialIconName } from '@/ui/icons/Icon'
import { useSaveable } from '@/ui/theme/saveable'
import { TranslateProvider, localeDirection, useT } from '@/i18n'
import { useFlow } from '@/state/useFlow'
import type { MainViewModel } from '@/state/MainViewModel'
import type { ShellController } from '@/app/shell/ShellController'
import { normalizeLanguageCode } from '@/domain/ui/I18n'
import { UnlockSheet } from '@/domain/analysis/UnlockSheet'
import { DemoTour } from '@/domain/analysis/DemoTour'
import { PronunciationEngine } from '@/domain/analysis/PronunciationEngine'
import { ProviderStatus } from '@/domain/api/ModelsFetcher'
import { IllegalArgumentException } from '@/domain/api/JvmExceptions'
import { Telemetry } from '@/domain/analysis/Telemetry'
import { useOnboardingPlatform } from './OnboardingPlatform'
import { OriginMoveArrivalNotice } from '@/pwa/originMove/OriginMoveBanner'
import { KEY_GUIDE_URL_EN, KEY_GUIDE_URL_KO } from '@/app/screens/cpx/KmleCpxHomeScreen'
import { clearKeyReturn, isKeyReturnPending, markKeyLinkOpened } from '@/pwa/keyReturn'
import { KeyReturnCard, connectExtraCopy, looksLikeCopiedKey, type PasteProblem } from './KeyReturnCard'
import './onboarding.css'

/** OnboardingScreen.kt:117 */
export const GEMINI_API_KEY_URL = 'https://aistudio.google.com/apikey'
const TOTAL_STEPS = 3

// PWA-ONLY setup funnel (DRIFT_LOG 2026-11-14): fixed names and enum values only — never the key,
// its length or any typed text. Android's OnboardingScreen.kt sends the same events.
const SETUP_STEP_NAMES = ['welcome', 'preview', 'connect'] as const
type SetupEntry = 'first_run' | 'connect_only'
type SetupKeyVia = 'paste' | 'type'
const SETUP_CHECK_RESULT: Partial<Record<ProviderStatus, string>> = {
  [ProviderStatus.VERIFIED]: 'verified',
  [ProviderStatus.INVALID_KEY]: 'invalid_key',
  [ProviderStatus.ERROR]: 'error',
}

interface OnboardingLanguage { code: string; label: string }

/** OnboardingScreen.kt:129 `onboardingLanguages` (native-language picker; ODDITY ONB-4: all 18). */
export const onboardingLanguages: readonly OnboardingLanguage[] = [
  { code: 'ko', label: '한국어' }, { code: 'en', label: 'English' }, { code: 'es', label: 'Español' },
  { code: 'zh', label: '中文' }, { code: 'ar', label: 'العربية' }, { code: 'hi', label: 'हिन्दी' },
  { code: 'pt', label: 'Português' }, { code: 'tl', label: 'Filipino' }, { code: 'id', label: 'Bahasa Indonesia' },
  { code: 'ja', label: '日本語' }, { code: 'vi', label: 'Tiếng Việt' }, { code: 'fr', label: 'Français' },
  { code: 'de', label: 'Deutsch' }, { code: 'ru', label: 'Русский' }, { code: 'bn', label: 'বাংলা' },
  { code: 'it', label: 'Italiano' }, { code: 'th', label: 'ไทย' }, { code: 'tr', label: 'Türkçe' },
]

/** OnboardingScreen.kt:152 `onboardingDisplayLanguages` (ODDITY ONB-3: every bundled locale). */
export const onboardingDisplayLanguages: readonly OnboardingLanguage[] = onboardingLanguages

/** OnboardingScreen.kt:175 — the device language when the picker offers it; English on connect-only routes. */
export function onboardingInitialDisplayLanguage(deviceLanguage: string, startAtConnect: boolean): string {
  if (startAtConnect) return 'en'
  const code = normalizeLanguageCode(deviceLanguage)
  return onboardingDisplayLanguages.some((it) => it.code === code) ? code : 'en'
}

function deviceLanguage(): string {
  return globalThis.navigator?.language ?? 'en'
}

export interface OnboardingScreenProps {
  viewModel: MainViewModel
  /** Registers the wizard's Back with the router (BackHandler enabled only for step > 0). */
  shell?: ShellController
  onComplete: () => void
  startAtConnect?: boolean
  onDismiss?: () => void
}

// @android OnboardingScreen
export function OnboardingScreen(props: OnboardingScreenProps) {
  const platform = useOnboardingPlatform()
  // This value belongs only to the wizard. The main app is intentionally English-only.
  const [tempUiLanguage, setTempUiLanguage] = useSaveable<string>(
    `onboarding:display-language:${props.startAtConnect ? 'connect' : 'first-run'}`,
    () => onboardingInitialDisplayLanguage(deviceLanguage(), props.startAtConnect ?? false),
  )
  const dir = localeDirection(tempUiLanguage)
  return (
    <TranslateProvider lang={tempUiLanguage} loader={platform.localeLoader}>
      <div className="onb-wizard" lang={normalizeLanguageCode(tempUiLanguage)} dir={dir} data-display-language={tempUiLanguage}>
        <OnboardingWizard {...props} tempUiLanguage={tempUiLanguage} setTempUiLanguage={setTempUiLanguage} rtl={dir === 'rtl'} />
      </div>
    </TranslateProvider>
  )
}

function OnboardingWizard({
  viewModel, shell, onComplete, startAtConnect = false, onDismiss = onComplete, tempUiLanguage, setTempUiLanguage, rtl,
}: OnboardingScreenProps & { tempUiLanguage: string; setTempUiLanguage: (code: string) => void; rtl: boolean }) {
  const t = useT()
  const platform = useOnboardingPlatform()
  const currentL1 = useFlow(viewModel.nativeLanguage)
  const currentGeminiKey = useFlow(viewModel.geminiApiKey)
  const savedOnboardingStep = useFlow(viewModel.onboardingStep)
  const verificationMap = useFlow(viewModel.providerStatusMap)
  const practiceExperience = useFlow(viewModel.practiceExperience)
  const everydayOnly = practiceExperience === 'EVERYDAY_ENGLISH'
  const savedKeyPresent = currentGeminiKey.trim() !== ''

  // rememberSaveable(startAtConnect, currentGeminiKey) { … }: re-derived when either key changes.
  const initialStep = () => (startAtConnect ? 2 : savedKeyPresent && savedOnboardingStep === 1 ? 2 : savedOnboardingStep)
  const stepKey = `${startAtConnect}|${currentGeminiKey}`
  const [stepState, setStepState] = useState(() => ({ key: stepKey, step: initialStep(), prev: initialStep() }))
  if (stepState.key !== stepKey) setStepState({ key: stepKey, step: initialStep(), prev: initialStep() })
  const step = stepState.key === stepKey ? stepState.step : initialStep()
  const setStep = (next: number) => setStepState((s) => ({ key: s.key, step: next, prev: s.step }))

  const [tempL1, setTempL1] = useSaveable<string>(`onboarding:native-language:${startAtConnect ? 'connect' : 'first-run'}`, currentL1)
  // Secrets: remember, never rememberSaveable — the draft stays in this component's memory only.
  const [keyState, setKeyState] = useState({ savedKey: currentGeminiKey, draft: currentGeminiKey })
  if (keyState.savedKey !== currentGeminiKey) setKeyState({ savedKey: currentGeminiKey, draft: currentGeminiKey })
  const tempGeminiKey = keyState.savedKey === currentGeminiKey ? keyState.draft : currentGeminiKey
  const setTempGeminiKey = (draft: string) => setKeyState({ savedKey: currentGeminiKey, draft })
  const [submittedKey, setSubmittedKey] = useState<string | null>(null)
  const [showKey, setShowKey] = useSaveable<boolean>('onboarding:show-key', false)
  const [showFormatError, setShowFormatError] = useState(false)
  const [activationError, setActivationError] = useState(false)
  const [isFinishing, setIsFinishing] = useState(false)
  const completionGate = useRef(false)
  const entry: SetupEntry = startAtConnect ? 'connect_only' : 'first_run'
  // The submitted draft whose provider result has not been reported yet (one event per submit).
  const pendingCheck = useRef<{ key: string; via: SetupKeyVia } | null>(null)
  // PWA-ONLY (ANDROID_ODDITIES ONB-KEY-1): the learner has been to AI Studio, so the connect step
  // starts with one paste button. That button also finishes; the contract's own controls do not.
  const [returned, setReturned] = useState(() => isKeyReturnPending(Date.now()))
  const [pasteProblem, setPasteProblem] = useState<PasteProblem | null>(null)
  const finishWhenVerified = useRef<string | null>(null)
  const returnTracked = useRef(false)

  const normalizedKey = UnlockSheet.normalizePastedGeminiKey(tempGeminiKey)
  const verification = submittedKey === normalizedKey ? verificationMap.get('gemini') : undefined
  const isVerifying = verification?.status === ProviderStatus.VERIFYING
  const isVerified = verification?.status === ProviderStatus.VERIFIED
  const showSampleScenario = !savedKeyPresent && normalizedKey.trim() === ''
  const pageTitle = step === 0
    ? (everydayOnly ? 'Speak more confidently in real-life conversations' : t('onboarding.v2.welcome_title'))
    : step === 1
      ? (everydayOnly ? 'Try an everyday conversation' : t('onboarding.v2.preview_title'))
      : (everydayOnly ? 'Connect live AI conversations' : t('onboarding.v2.connect_title'))

  useEffect(() => {
    if (!startAtConnect) viewModel.updateOnboardingStep(step)
  }, [step, startAtConnect, viewModel])

  useEffect(() => {
    if (step === 2 && isKeyReturnPending(Date.now())) {
      returnTracked.current = true
      Telemetry.track('setup_step_viewed', { step: 'connect_returned', entry })
    } else {
      Telemetry.track('setup_step_viewed', { step: SETUP_STEP_NAMES[step] ?? 'connect', entry })
    }
  }, [step, entry])

  useEffect(() => {
    if (step !== 2) return
    const onVisible = () => {
      if (returnTracked.current || document.visibilityState !== 'visible' || !isKeyReturnPending(Date.now())) return
      returnTracked.current = true
      Telemetry.track('setup_step_viewed', { step: 'connect_returned', entry })
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [step, entry])

  // PWA-ONLY: each step starts at its top. Android gives every step its own scroll state; here the
  // page itself scrolls, so the next step would otherwise open part-way down.
  useLayoutEffect(() => { document.documentElement.scrollTop = 0 }, [step, returned])

  const verificationStatus = verification?.status
  useEffect(() => {
    const pending = pendingCheck.current
    if (pending === null || submittedKey !== pending.key || verificationStatus === undefined) return
    const result = SETUP_CHECK_RESULT[verificationStatus]
    if (result === undefined) return
    pendingCheck.current = null
    Telemetry.track('setup_key_check', { result, via: pending.via, entry })
  }, [verificationStatus, submittedKey, entry])

  function editKey(value: string) {
    setTempGeminiKey(value)
    setSubmittedKey(null)
    setShowFormatError(false)
    setActivationError(false)
    setPasteProblem(null)
    finishWhenVerified.current = null
    pendingCheck.current = null
    viewModel.clearProviderVerification('gemini')
  }

  function verifyDraft(draft: string = tempGeminiKey, via: SetupKeyVia = 'type') {
    if (completionGate.current) return
    const clean = UnlockSheet.normalizePastedGeminiKey(draft)
    setTempGeminiKey(clean)
    setActivationError(false)
    if (!UnlockSheet.looksLikeGeminiKey(clean)) {
      pendingCheck.current = null
      setSubmittedKey(null)
      setShowFormatError(true)
      viewModel.clearProviderVerification('gemini')
      Telemetry.track('setup_key_check', { result: 'format_error', via, entry })
      return
    }
    setShowFormatError(false)
    pendingCheck.current = { key: clean, via }
    setSubmittedKey(clean)
    viewModel.verifyProviderKey('gemini', clean)
  }

  function claimCompletion(): boolean {
    if (completionGate.current) return false
    completionGate.current = true
    setIsFinishing(true)
    return true
  }

  function releaseCompletion() {
    completionGate.current = false
    setIsFinishing(false)
  }

  function finishWithDemo() {
    if (!claimCompletion()) return
    try {
      viewModel.completeOnboardingWithDemo(tempL1)
      Telemetry.track('setup_completed', { method: 'demo', entry })
      if (everydayOnly) {
        viewModel.startEverydayDemoSession()
      } else {
        const completed = viewModel.getCompletedDemoCaseIds()
        viewModel.startDemoSession(DemoTour.getFirstUnseenDemoCaseId(completed))
      }
      onComplete()
    } catch (e) {
      releaseCompletion()
      throw e
    }
  }

  function finishWithVerifiedKey() {
    if (!isVerified || submittedKey !== normalizedKey) return
    if (!claimCompletion()) return
    try {
      viewModel.completeOnboardingWithGeminiKey(normalizedKey, tempL1)
      clearKeyReturn()
      Telemetry.track('setup_completed', { method: 'gemini_key', entry })
      onComplete()
    } catch (e) {
      if (!(e instanceof IllegalArgumentException)) throw e
      // A stale/racing result recovers in place rather than saving a key that was not the exact
      // verified draft.
      setActivationError(true)
      setSubmittedKey(null)
      viewModel.clearProviderVerification('gemini')
      releaseCompletion()
    }
  }

  // The one-tap paste saves the key as soon as Google accepts it (no second "Save key" tap).
  const finishRef = useRef(finishWithVerifiedKey)
  finishRef.current = finishWithVerifiedKey
  useEffect(() => {
    if (!isVerified || finishWhenVerified.current !== submittedKey) return
    finishWhenVerified.current = null
    finishRef.current()
  }, [isVerified, submittedKey])

  function openAiStudio() {
    Telemetry.track('setup_key_link_opened', { entry })
    markKeyLinkOpened(Date.now())
    platform.openExternal(GEMINI_API_KEY_URL)
    setReturned(true)
  }

  // navigator.clipboard.readText() runs inside the tap (iOS user-gesture rule).
  function pasteAndFinish() {
    platform.readClipboardText().then((text) => {
      const pasted = UnlockSheet.normalizePastedGeminiKey(text)
      editKey('')
      if (looksLikeCopiedKey(pasted)) {
        verifyDraft(pasted, 'paste')
        finishWhenVerified.current = pasted
        return
      }
      // Whatever else was on the clipboard is not shown, kept or sent.
      if (pasted.trim() !== '') Telemetry.track('setup_key_check', { result: 'format_error', via: 'paste', entry })
      setPasteProblem('not_a_key')
    }, () => setPasteProblem('unreadable'))
  }

  const goBack = () => {
    if (completionGate.current) return
    if (step === 2 && startAtConnect) onDismiss()
    else if (step > 0) setStep(step - 1)
  }
  // BackHandler(enabled = step > 0) { goBack() } — the browser Back / edge swipe via the router.
  const goBackRef = useRef(goBack)
  goBackRef.current = goBack
  const [stableBack] = useState(() => () => goBackRef.current())
  useEffect(() => {
    if (!shell) return
    shell.setChildBackHandler(step > 0 ? stableBack : null)
    return () => shell.setChildBackHandler(null)
  }, [shell, step, stableBack])

  const forward = step >= stepState.prev
  const readingDirection = rtl ? -1 : 1
  const slideFrom = (forward ? 1 : -1) * readingDirection > 0 ? 'right' : 'left'

  let footer: ReactNode
  if (step === 0) {
    footer = (
      <OnboardingFooter
        primaryLabel={savedKeyPresent ? t('onboarding.v2.continue_gemini') : t('onboarding.v2.see_how')}
        primaryIcon={savedKeyPresent ? 'Key' : 'PlayArrow'}
        onPrimary={() => { if (!completionGate.current) setStep(savedKeyPresent ? 2 : 1) }}
        secondaryLabel={savedKeyPresent ? null : t('onboarding.v2.have_key')}
        onSecondary={() => { if (!completionGate.current) setStep(2) }}
        primaryEnabled={!isFinishing}
        secondaryEnabled={!isFinishing}
        helper={everydayOnly ? 'Try a prepared everyday conversation, or connect Gemini for live voice practice' : t('onboarding.v2.welcome_helper')}
      />
    )
  } else if (step === 1) {
    footer = (
      <OnboardingFooter
        primaryLabel={everydayOnly ? 'Try an everyday demo · about 3 min' : t('onboarding.v2.start_demo')}
        primaryIcon="PlayArrow"
        onPrimary={finishWithDemo}
        secondaryLabel={t('onboarding.v2.skip_demo')}
        onSecondary={() => { if (!completionGate.current) setStep(2) }}
        primaryEnabled={!isFinishing}
        secondaryEnabled={!isFinishing}
        helper={everydayOnly ? 'Prepared everyday conversation · not AI · no microphone required' : t('onboarding.v2.demo_helper')}
      />
    )
  } else {
    const status = verification?.status
    footer = (
      <OnboardingFooter
        primaryLabel={isVerifying ? t('onboarding.v2.verifying')
          : isVerified ? t('onboarding.v2.finish_live')
            : status === ProviderStatus.INVALID_KEY || status === ProviderStatus.ERROR ? t('onboarding.v2.retry')
              : t('onboarding.v2.verify')}
        primaryIcon={isVerifying ? null : isVerified ? 'CheckCircle'
          : status === ProviderStatus.INVALID_KEY || status === ProviderStatus.ERROR ? 'Refresh' : 'Key'}
        showProgress={isVerifying}
        primaryEnabled={!isFinishing && !isVerifying && (isVerified || normalizedKey.trim() !== '')}
        onPrimary={() => { if (isVerified) finishWithVerifiedKey(); else verifyDraft() }}
        secondaryLabel={showSampleScenario ? t('onboarding.v2.use_demo') : null}
        onSecondary={finishWithDemo}
        secondaryEnabled={!isFinishing}
      />
    )
  }

  return (
    <div className="onb-wizard__frame">
      <OnboardingHeader step={step} canGoBack={step > 0} onBack={goBack} />
      {/* AnimatedContent with paneTitle; the title is also announced on every step/title change. */}
      <section
        key={step}
        className="onb-page"
        aria-label={pageTitle}
        data-step={step}
        data-slide-from={slideFrom}
      >
        {step === 0 ? (
          <WelcomeStep
            everydayOnly={everydayOnly}
            selectedLanguage={tempL1}
            onSelectLanguage={setTempL1}
            selectedDisplayLanguage={tempUiLanguage}
            onSelectDisplayLanguage={setTempUiLanguage}
          />
        ) : step === 1 ? (
          <ProductPreviewStep everydayOnly={everydayOnly} />
        ) : (
          <ConnectGeminiStep
            everydayOnly={everydayOnly}
            apiKey={tempGeminiKey}
            showKey={showKey}
            showFormatError={showFormatError}
            activationError={activationError}
            verificationStatus={verification?.status ?? null}
            onKeyChange={editKey}
            onToggleKeyVisibility={() => setShowKey((v) => !v)}
            onSubmit={() => verifyDraft()}
            onOpenAiStudio={openAiStudio}
            language={normalizeLanguageCode(tempUiLanguage)}
            returned={returned}
            isIos={platform.isIos()}
            pasteProblem={pasteProblem}
            onPasteAndFinish={pasteAndFinish}
            keyGuide={normalizeLanguageCode(tempUiLanguage) === 'ko'
              ? { label: '키 발급 가이드 보기', url: KEY_GUIDE_URL_KO }
              : { label: 'Step-by-step key guide', url: KEY_GUIDE_URL_EN }}
            onOpenKeyGuide={(url) => platform.openExternal(url)}
            onPaste={() => {
              // A denied read leaves the draft unchanged; anything that is not a key only fills the
              // field and is not sent to Google. PWA-ONLY: both now say what to do next.
              platform.readClipboardText().then((text) => {
                const pasted = UnlockSheet.normalizePastedGeminiKey(text)
                editKey(pasted)
                if (looksLikeCopiedKey(pasted)) verifyDraft(pasted, 'paste')
                else {
                  if (pasted.trim() !== '') Telemetry.track('setup_key_check', { result: 'format_error', via: 'paste', entry })
                  setPasteProblem('not_a_key')
                }
              }, () => setPasteProblem('unreadable'))
            }}
          />
        )}
      </section>
      <p className="visually-hidden" role="status" aria-live="polite" data-testid="onb-announcer">{pageTitle}</p>
      {footer}
    </div>
  )
}

// @android OnboardingHeader
function OnboardingHeader({ step, canGoBack, onBack }: { step: number; canGoBack: boolean; onBack: () => void }) {
  const t = useT()
  return (
    <header className="onb-header">
      <div className="onb-header__row">
        <div className="onb-header__lead">
          {canGoBack ? (
            <IconButton icon="ArrowBack" contentDescription={t('onboarding.v2.back')} onClick={onBack} autoMirrored />
          ) : (
            <span className="onb-header__logo" data-testid="onb-logo" aria-hidden="true">
              <Icon name="Hearing" contentDescription={null} size={20} />
            </span>
          )}
        </div>
        <p className="onb-header__progress type-label-large">
          {t('onboarding.v2.progress').replace('{step}', String(step + 1)).replace('{total}', String(TOTAL_STEPS))}
        </p>
        <span className="onb-header__spacer" aria-hidden="true" />
      </div>
      <LinearProgressIndicator progress={(step + 1) / TOTAL_STEPS} ariaLabel={null} trackColor="var(--color-primary-container)" className="onb-header__bar" />
    </header>
  )
}

// @android WelcomeStep
function WelcomeStep({ everydayOnly, selectedLanguage, onSelectLanguage, selectedDisplayLanguage, onSelectDisplayLanguage }: {
  everydayOnly: boolean; selectedLanguage: string; onSelectLanguage: (code: string) => void
  selectedDisplayLanguage: string; onSelectDisplayLanguage: (code: string) => void
}) {
  const t = useT()
  const [valueDetailsExpanded, setValueDetailsExpanded] = useSaveable<boolean>('onboarding:value-details', false)
  const chips = everydayOnly
    ? ['Real-life conversation', 'Listening', 'Speaking confidence', 'Pronunciation']
    : ['OSCE', 'OET', t('onboarding.v2.residency_chip'), t('onboarding.v2.clinical_work')]
  return (
    <div className="onb-step onb-step--centered" data-testid="onb-welcome">
      <p className="onb-eyebrow type-label-large">{everydayOnly ? 'EVERYDAY ENGLISH, PRACTICED OUT LOUD' : t('onboarding.v2.eyebrow')}</p>
      <h1 className="onb-title-large type-headline-medium">
        {everydayOnly ? 'Speak more confidently in real-life conversations' : t('onboarding.v2.welcome_title')}
      </h1>
      <p className="onb-body type-body-large">
        {everydayOnly ? 'Practise everyday situations with a conversation partner, then improve the English you used.' : t('onboarding.v2.welcome_body')}
      </p>
      <p className="onb-trust-pill type-label-medium" data-testid="onb-trust-pill">
        <Icon name="Lock" contentDescription={null} size={16} tint="var(--color-primary)" />
        <span>{t('onboarding.v2.welcome_trust')}</span>
      </p>
      {/* PWA-ONLY (DRIFT_LOG 2026-12-05): only on the new address, for history left at the old one. */}
      <OriginMoveArrivalNotice language="en" />
      <ul className="onb-chips">
        {chips.map((label) => <li key={label} className="onb-chip type-label-medium">{label}</li>)}
      </ul>
      <div className={['onb-values', valueDetailsExpanded ? 'onb-values--expanded' : ''].join(' ')}>
        <ValueRow
          icon="RecordVoiceOver"
          title={everydayOnly ? t('A conversation partner who responds') : t('onboarding.v2.value_voice_title')}
          body={everydayOnly ? 'Speak naturally and follow the reply, like a real conversation.' : t('onboarding.v2.value_voice_body')}
          showBody={valueDetailsExpanded}
        />
        <ValueRow
          icon="FactCheck"
          title={everydayOnly ? t('Clear, practical language feedback') : t('onboarding.v2.value_feedback_title')}
          body={everydayOnly ? 'See fluency signals and a clearer, more natural way to express each idea.' : t('onboarding.v2.value_feedback_body')}
          showBody={valueDetailsExpanded}
        />
        <ValueRow icon="School" title={t('onboarding.v2.value_repeat_title')} body={t('onboarding.v2.value_repeat_body')} showBody={valueDetailsExpanded} />
      </div>
      <DetailToggle expanded={valueDetailsExpanded} onToggle={() => setValueDetailsExpanded((v) => !v)} className="onb-detail-toggle--start" />
      {!everydayOnly && <WhyNotChatGptCard />}
      <DisplayLanguageCard selectedLanguage={selectedDisplayLanguage} onSelectLanguage={onSelectDisplayLanguage} />
      <NativeLanguageCard selectedLanguage={selectedLanguage} onSelectLanguage={onSelectLanguage} />
    </div>
  )
}

function DetailToggle({ expanded, onToggle, className }: { expanded: boolean; onToggle: () => void; className?: string }) {
  const t = useT()
  return (
    <TextButton className={['onb-detail-toggle', className ?? ''].join(' ')} aria-expanded={expanded} trailingIcon={expanded ? 'ExpandLess' : 'ExpandMore'} onClick={onToggle}>
      {expanded ? t('onboarding.v2.less_detail') : t('onboarding.v2.more_detail')}
    </TextButton>
  )
}

// @android DisplayLanguageCard
function DisplayLanguageCard({ selectedLanguage, onSelectLanguage }: { selectedLanguage: string; onSelectLanguage: (code: string) => void }) {
  const t = useT()
  const selected = onboardingDisplayLanguages.find((it) => it.code === selectedLanguage) ?? onboardingDisplayLanguages.find((it) => it.code === 'en')!
  return (
    <div className="onb-card" data-testid="onb-display-language">
      <h2 className="onb-card__title type-title-small">{t('onboarding.v2.display_language_title')}</h2>
      <p className="onb-card__body type-body-small">{t('onboarding.v2.display_language_body')}</p>
      <LanguagePicker languages={onboardingDisplayLanguages} selectedCode={selectedLanguage} selectedLabel={selected.label}
        menuLabel={t('onboarding.v2.display_language_title')} onSelect={onSelectLanguage} />
    </div>
  )
}

function LanguagePicker({ languages, selectedCode, selectedLabel, menuLabel, onSelect }: {
  languages: readonly OnboardingLanguage[]; selectedCode: string; selectedLabel: string; menuLabel: string; onSelect: (code: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const anchorRef = useRef<HTMLButtonElement>(null)
  return (
    <div className="onb-picker">
      <OutlinedButton ref={anchorRef} fullWidth className="onb-picker__button" trailingIcon="ExpandMore" aria-haspopup="menu" aria-expanded={expanded} onClick={() => setExpanded(true)}>
        <span lang={selectedCode} className="onb-picker__label">{selectedLabel}</span>
      </OutlinedButton>
      <DropdownMenu expanded={expanded} onDismissRequest={() => setExpanded(false)} anchorRef={anchorRef} ariaLabel={menuLabel} className="onb-picker__menu">
        {languages.map((language) => (
          <DropdownMenuItem
            key={language.code}
            text={<span lang={language.code} data-code={language.code} data-selected={String(language.code === selectedCode)}>{language.label}</span>}
            leadingIcon={language.code === selectedCode ? 'Check' : undefined}
            onClick={() => { setExpanded(false); onSelect(language.code) }}
          />
        ))}
      </DropdownMenu>
    </div>
  )
}

// @android WhyNotChatGptCard
function WhyNotChatGptCard() {
  const t = useT()
  const [expanded, setExpanded] = useSaveable<boolean>('onboarding:why-not-chatgpt', false)
  return (
    <div className="onb-why" data-testid="onb-why-card">
      <button type="button" className="onb-why__header" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
        <span className="onb-why__title type-title-small">{t('onboarding.v2.why_not_chatgpt_title')}</span>
        <Icon name={expanded ? 'ExpandLess' : 'ExpandMore'} contentDescription={null} />
      </button>
      <Collapse open={expanded}>
        <div className="onb-why__body" data-testid="onb-why-body">
          <p className="type-body-medium">{t('onboarding.v2.why_not_chatgpt_body')}</p>
          <ul className="onb-why__points">
            {['onboarding.v2.why_not_chatgpt_point1', 'onboarding.v2.why_not_chatgpt_point2', 'onboarding.v2.why_not_chatgpt_point3'].map((key) => (
              <li key={key} className="onb-why__point"><span className="onb-why__bullet" aria-hidden="true">•  </span><span className="type-body-medium">{t(key)}</span></li>
            ))}
          </ul>
        </div>
      </Collapse>
    </div>
  )
}

// @android NativeLanguageCard
function NativeLanguageCard({ selectedLanguage, onSelectLanguage }: { selectedLanguage: string; onSelectLanguage: (code: string) => void }) {
  const t = useT()
  const selected = onboardingLanguages.find((it) => it.code === selectedLanguage) ?? onboardingLanguages.find((it) => it.code === 'en')!
  return (
    <div className="onb-card" data-testid="onb-native-language">
      <div className="onb-card__row">
        <Icon name="AutoAwesome" contentDescription={null} tint="var(--color-primary)" />
        <div>
          <h2 className="onb-card__title type-title-small">{t('onboarding.v2.native_title')}</h2>
          <p className="onb-card__body type-body-small">{t('onboarding.v2.native_body')}</p>
        </div>
      </div>
      <LanguagePicker languages={onboardingLanguages} selectedCode={selectedLanguage} selectedLabel={selected.label}
        menuLabel={t('onboarding.v2.native_title')} onSelect={onSelectLanguage} />
      {PronunciationEngine.l1Name(selectedLanguage) !== 'unknown' && (
        <p className="onb-card__hint type-body-small" data-testid="onb-pronunciation-hint">
          <Icon name="Hearing" contentDescription={null} size={18} tint="var(--color-primary)" />
          <span>{t('onboarding.v2.pronunciation_hint')}</span>
        </p>
      )}
    </div>
  )
}

// @android ProductPreviewStep
function ProductPreviewStep({ everydayOnly }: { everydayOnly: boolean }) {
  const t = useT()
  const [loopDetailsExpanded, setLoopDetailsExpanded] = useSaveable<boolean>('onboarding:loop-details', false)
  return (
    <div className="onb-step" data-testid="onb-preview">
      <h1 className="onb-title type-headline-small">{everydayOnly ? 'Try an everyday conversation' : t('onboarding.v2.preview_title')}</h1>
      <p className="onb-body type-body-large">
        {everydayOnly
          ? 'Follow a prepared real-life exchange to see the learning flow. This sample is not AI and does not use your microphone.'
          : t('onboarding.v2.preview_body')}
      </p>
      <ol className="onb-loop">
        <PracticeLoopRow number="1" icon="GraphicEq" title={t('onboarding.v2.loop_speak_title')}
          body={everydayOnly ? 'Respond naturally in a travel, service, social, or daily-life situation.' : t('onboarding.v2.loop_speak_body')}
          showBody={loopDetailsExpanded} />
        <PracticeLoopRow number="2" icon="RecordVoiceOver"
          title={everydayOnly ? t('Your conversation partner responds') : t('onboarding.v2.loop_patient_title')}
          body={everydayOnly ? 'With live voice, the other person responds to what you actually say.' : t('onboarding.v2.loop_patient_body')}
          showBody={loopDetailsExpanded} />
        <PracticeLoopRow number="3" icon="EditNote" title={t('onboarding.v2.loop_improve_title')}
          body={everydayOnly ? 'Review one useful language improvement while the conversation is still fresh.' : t('onboarding.v2.loop_improve_body')}
          showBody={loopDetailsExpanded} showConnector={false} />
      </ol>
      <DetailToggle expanded={loopDetailsExpanded} onToggle={() => setLoopDetailsExpanded((v) => !v)} />
      <FeedbackPreviewCard everydayOnly={everydayOnly} />
      <p className="onb-footnote type-label-small" data-testid="onb-simulation-note">
        <Icon name="Info" contentDescription={null} size={15} tint="var(--color-on-surface-variant)" />
        <span>{everydayOnly ? 'Practice simulation only. Avoid entering private or identifying information.' : t('onboarding.v2.simulation_note')}</span>
      </p>
    </div>
  )
}

// @android PracticeLoopRow
function PracticeLoopRow({ number, icon, title, body, showBody = true, showConnector = true }: {
  number: string; icon: MaterialIconName; title: string; body: string; showBody?: boolean; showConnector?: boolean
}) {
  return (
    <li className="onb-loop-row" data-connector={String(showConnector)}>
      <div className="onb-loop-row__rail">
        <span className="onb-loop-row__number type-label-large">{number}</span>
        {showConnector && <span className={['onb-loop-row__connector', showBody ? 'onb-loop-row__connector--tall' : ''].join(' ')} aria-hidden="true" />}
      </div>
      <div className="onb-loop-row__text">
        <p className="onb-loop-row__title type-title-small">
          <Icon name={icon} contentDescription={null} size={19} tint="var(--color-primary)" />
          <span>{title}</span>
        </p>
        <Collapse open={showBody}><p className="onb-loop-row__body type-body-medium">{body}</p></Collapse>
      </div>
    </li>
  )
}

// @android FeedbackPreviewCard
function FeedbackPreviewCard({ everydayOnly }: { everydayOnly: boolean }) {
  const t = useT()
  return (
    <div className="onb-preview-card" data-testid="onb-preview-card">
      <p className="onb-preview-card__title type-label-large">{t('onboarding.v2.preview_card_title')}</p>
      <SpeechBubble
        label={everydayOnly ? t('CONVERSATION PARTNER') : t('onboarding.v2.patient_label')}
        text={everydayOnly ? 'The next train leaves from platform six in about ten minutes.' : t('onboarding.v2.patient_sample')}
        learner={false}
      />
      <SpeechBubble label={t('onboarding.v2.you_label')} text={everydayOnly ? 'Where platform six?' : t('onboarding.v2.you_sample')} learner />
      <div className="onb-coach-box" data-testid="onb-coach-box">
        <p className="onb-coach-box__label type-label-large">
          <Icon name="AutoAwesome" contentDescription={null} size={18} tint="var(--color-primary)" />
          <span>{t('onboarding.v2.coach_label')}</span>
        </p>
        <p className="type-body-medium">{everydayOnly ? 'Try: “Could you tell me where platform six is?”' : t('onboarding.v2.coach_sample')}</p>
      </div>
      <ul className="onb-metrics">
        <PreviewMetric label={everydayOnly ? 'Listening & response' : t('onboarding.v2.metric_clinical')} />
        <PreviewMetric label={t('onboarding.v2.metric_fluency')} />
        <PreviewMetric label={t('onboarding.v2.metric_corrections')} />
      </ul>
    </div>
  )
}

// @android SpeechBubble
function SpeechBubble({ label, text, learner }: { label: string; text: string; learner: boolean }) {
  return (
    <div className={['onb-bubble-row', learner ? 'onb-bubble-row--learner' : ''].join(' ')} data-learner={String(learner)}>
      <div className="onb-bubble">
        <p className="onb-bubble__label type-label-small">{label}</p>
        <p className="type-body-medium">{text}</p>
      </div>
    </div>
  )
}

// @android PreviewMetric
function PreviewMetric({ label }: { label: string }) {
  return (
    <li className="onb-metric type-label-small">
      <Icon name="Check" contentDescription={null} size={15} tint="var(--color-primary)" />
      <span>{label}</span>
    </li>
  )
}

// @android ConnectGeminiStep
function ConnectGeminiStep({
  everydayOnly, apiKey, showKey, showFormatError, activationError, verificationStatus, onKeyChange, onToggleKeyVisibility,
  onSubmit, onOpenAiStudio, keyGuide, onOpenKeyGuide, onPaste, language, returned, isIos, pasteProblem, onPasteAndFinish,
}: {
  everydayOnly: boolean; apiKey: string; showKey: boolean; showFormatError: boolean; activationError: boolean
  verificationStatus: ProviderStatus | null; onKeyChange: (v: string) => void; onToggleKeyVisibility: () => void
  onSubmit: () => void; onOpenAiStudio: () => void; onPaste: () => void
  /** PWA-ONLY (ONB-KEY-1). */
  language: string; returned: boolean; isIos: boolean; pasteProblem: PasteProblem | null; onPasteAndFinish: () => void
  /** PWA-ONLY secondary link to our screenshot guide; Korean when the temporary display language is ko. */
  keyGuide: { label: string; url: string }; onOpenKeyGuide: (url: string) => void
}) {
  const t = useT()
  const extra = connectExtraCopy(language, t)
  return (
    <div className="onb-step" data-testid="onb-connect" data-returned={returned}>
      {returned && (
        <KeyReturnCard copy={extra} isIos={isIos} problem={pasteProblem} status={activationError ? ProviderStatus.ERROR : verificationStatus} onPaste={onPasteAndFinish} />
      )}
      <p className="onb-recommended type-label-small" data-order="recommended">{t('onboarding.v2.recommended')}</p>
      <h1 className="onb-title type-headline-small" data-order="title">{everydayOnly ? 'Connect live AI conversations' : t('onboarding.v2.connect_title')}</h1>
      <p className="onb-body type-body-large" data-order="body">
        {everydayOnly
          ? 'No coding is needed. Get one Gemini API key—your personal connection code—from Google, paste it here, and we\'ll check it for you.'
          : t('onboarding.v2.connect_body')}
      </p>
      <div data-order="api-key-disclosure">
        <InlineDisclosure title={t('onboarding.v2.api_key_title')} dense saveKey="onboarding:api-key">
          <p className="type-body-small">{t('onboarding.v2.api_key_body')}</p>
          <p className="type-body-small onb-bold">{t('onboarding.v2.not_password')}</p>
        </InlineDisclosure>
      </div>
      <h2 className="onb-setup-title type-title-medium" data-order="setup-title">{t('onboarding.v2.setup_title')}</h2>
      <SetupInstruction number="1" text={t('onboarding.v2.setup_sign_in')} />
      <div data-order="open-ai-studio">
        <OutlinedButton fullWidth shape={12} className="onb-ai-studio" onClick={onOpenAiStudio}>
          <Icon name="OpenInNew" contentDescription={null} size={19} />
          <span className="onb-bold">{t('onboarding.v2.open_ai_studio')}</span>
        </OutlinedButton>
      </div>
      <p className="onb-external-note type-body-small" data-order="external-note">{t('onboarding.v2.external_note')}</p>
      {extra.noCard && <p className="onb-no-card type-body-medium" data-testid="onb-no-card">{extra.noCard}</p>}
      <div className="onb-key-guide">
        <TextButton data-testid="onb-key-guide" onClick={() => onOpenKeyGuide(keyGuide.url)}>{keyGuide.label}</TextButton>
      </div>
      <SetupInstruction number="2" text={t('onboarding.v2.setup_copy')} />
      <SetupInstruction number="3" text={t('onboarding.v2.setup_paste')} />
      <div data-order="key-field">
        <OutlinedTextField
          value={apiKey}
          onValueChange={onKeyChange}
          label={t('onboarding.v2.key_label')}
          placeholder={t('onboarding.v2.key_placeholder')}
          singleLine
          type={showKey ? 'text' : 'password'}
          isError={showFormatError || verificationStatus === ProviderStatus.INVALID_KEY || activationError}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="done"
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onSubmit() } }}
          trailing={
            <IconButton
              icon={showKey ? 'VisibilityOff' : 'Visibility'}
              contentDescription={showKey ? t('onboarding.v2.hide_key') : t('onboarding.v2.show_key')}
              onClick={onToggleKeyVisibility}
            />
          }
          supportingText={showFormatError ? t('onboarding.v2.format_error') : undefined}
        />
      </div>
      <div className="onb-paste-row" data-order="paste">
        <OutlinedButton fullWidth shape={12} onClick={onPaste}>
          <Icon name="ContentPaste" contentDescription={null} size={18} />
          <span className="onb-bold">{t('onboarding.v2.paste')}</span>
        </OutlinedButton>
      </div>
      {!returned && pasteProblem && <p className="onb-paste-problem type-body-small" role="alert">{extra.problem[pasteProblem]}</p>}
      <div data-order="status-card">
        <VerificationStatusCard verificationStatus={verificationStatus} activationError={activationError} />
      </div>
      <div className="onb-trust-box" data-order="trust-box" data-testid="onb-trust-box">
        <p className="onb-trust-box__summary type-body-small">
          <Icon name="Lock" contentDescription={null} size={18} tint="var(--color-primary)" />
          <span>{t('onboarding.v2.trust_summary')}</span>
        </p>
        <InlineDisclosure title={t('onboarding.v2.trust_more')} dense saveKey="onboarding:trust-more">
          <TrustRow icon="CloudOff" text={t('onboarding.v2.no_collection')} />
          <TrustRow icon="Lock" text={t('onboarding.v2.encrypted')} />
          <TrustRow icon="FactCheck" text={t('onboarding.v2.billing')} />
          <TrustRow icon="AutoAwesome" text={t('onboarding.v2.free_tier_reassure')} />
          <p className="onb-why-key type-label-large">{t('onboarding.v2.why_key')}</p>
          <p className="onb-trust-row__text type-body-small">{t('onboarding.v2.why_key_body')}</p>
        </InlineDisclosure>
      </div>
    </div>
  )
}

// @android SetupInstruction
function SetupInstruction({ number, text }: { number: string; text: string }) {
  return (
    <p className="onb-instruction" data-order={`instruction-${number}`}>
      <span className="onb-instruction__number type-label-large" aria-hidden="true">{number}</span>
      <span className="type-body-medium">{text}</span>
    </p>
  )
}

// @android VerificationStatusCard
function VerificationStatusCard({ verificationStatus, activationError }: { verificationStatus: ProviderStatus | null; activationError: boolean }) {
  const t = useT()
  const status = activationError ? ProviderStatus.ERROR : verificationStatus
  let card: { icon: MaterialIconName | null; title: string; body: string } | null = null
  switch (status) {
    case ProviderStatus.VERIFYING: card = { icon: null, title: t('onboarding.v2.verifying'), body: t('onboarding.v2.verifying_body') }; break
    case ProviderStatus.VERIFIED: card = { icon: 'CheckCircle', title: t('onboarding.v2.verified_title'), body: t('onboarding.v2.verified_body') }; break
    case ProviderStatus.INVALID_KEY: card = { icon: 'Info', title: t('onboarding.v2.invalid_title'), body: t('onboarding.v2.invalid_body') }; break
    case ProviderStatus.ERROR: card = { icon: 'Info', title: t('onboarding.v2.network_title'), body: t('onboarding.v2.network_body') }; break
    default: card = null
  }
  // The live region stays mounted so screen readers announce each status change politely.
  return (
    <div className="onb-status-region" role="status" aria-live="polite" data-testid="onb-status-region">
      <Collapse open={card != null}>
        {card && (
          <div className={`onb-status onb-status--${String(status).toLowerCase()}`} data-status={status}>
            {status === ProviderStatus.VERIFYING
              ? <CircularProgressIndicator size={22} strokeWidth={2} color="currentColor" ariaLabel={null} />
              : card.icon && <Icon name={card.icon} contentDescription={null} size={22} />}
            <div>
              <p className="onb-status__title type-label-large">{card.title}</p>
              <p className="type-body-small">{card.body}</p>
            </div>
          </div>
        )}
      </Collapse>
    </div>
  )
}

// @android TrustRow
function TrustRow({ icon, text }: { icon: MaterialIconName; text: string }) {
  return (
    <p className="onb-trust-row">
      <Icon name={icon} contentDescription={null} size={18} tint="var(--color-primary)" />
      <span className="onb-trust-row__text type-body-small">{text}</span>
    </p>
  )
}

// @android ValueRow
function ValueRow({ icon, title, body, showBody = true }: { icon: MaterialIconName; title: string; body: string; showBody?: boolean }) {
  return (
    <div className="onb-value-row">
      <span className="onb-value-row__tile" aria-hidden="true"><Icon name={icon} contentDescription={null} size={22} tint="var(--color-primary)" /></span>
      <div className="onb-value-row__text">
        <p className="onb-value-row__title type-title-small">{title}</p>
        <Collapse open={showBody}><p className="onb-value-row__body type-body-medium">{body}</p></Collapse>
      </div>
    </div>
  )
}

// @android OnboardingFooter
function OnboardingFooter({
  primaryLabel, primaryIcon, onPrimary, secondaryLabel, onSecondary, primaryEnabled = true, secondaryEnabled = true,
  showProgress = false, helper = null,
}: {
  primaryLabel: string; primaryIcon: MaterialIconName | null; onPrimary: () => void; secondaryLabel: string | null
  onSecondary: () => void; primaryEnabled?: boolean; secondaryEnabled?: boolean; showProgress?: boolean; helper?: string | null
}) {
  return (
    <footer className="onb-footer" data-testid="onb-footer">
      <Button fullWidth shape={14} className="onb-footer__primary" disabled={!primaryEnabled} aria-busy={showProgress || undefined} onClick={onPrimary}
        data-icon={showProgress ? 'progress' : primaryIcon ?? 'none'}>
        {showProgress
          ? <CircularProgressIndicator size={20} strokeWidth={2} color="var(--color-on-primary)" ariaLabel={null} />
          : primaryIcon && <Icon name={primaryIcon} contentDescription={null} size={20} />}
        <span className="onb-footer__label type-title-small">{primaryLabel}</span>
      </Button>
      {helper != null && <p className="onb-footer__helper type-body-small">{helper}</p>}
      {secondaryLabel != null && (
        <TextButton fullWidth className="onb-footer__secondary" disabled={!secondaryEnabled} onClick={onSecondary}>{secondaryLabel}</TextButton>
      )}
    </footer>
  )
}
