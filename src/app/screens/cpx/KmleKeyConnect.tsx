// PWA-ONLY layout (DRIFT_LOG 2026-12-26, ANDROID_ODDITIES CPX-KEY-1) of the key half of
// KmleOnboardingScreen.kt: the same key rules and copy, on a page of its own, with one-tap paste and
// a different page once the learner has been to AI Studio. Also opened from a result that could not
// be graded for want of a key. Korean-only copy.
import { useEffect, useRef, useState } from 'react'
import { Button, CircularProgressIndicator, HorizontalDivider, IconButton, OutlinedButton, OutlinedTextField, TextButton } from '@/ui/components'
import { useFlow } from '@/state/useFlow'
import type { MainViewModel } from '@/state/MainViewModel'
import { ProviderStatus } from '@/domain/api/ModelsFetcher'
import { UnlockSheet } from '@/domain/analysis/UnlockSheet'
import { Telemetry } from '@/domain/analysis/Telemetry'
import { ktIsBlank } from '@/lib/kt'
import { clearKeyReturn, isKeyReturnPending, markKeyLinkOpened } from '@/pwa/keyReturn'
import { useCpxPlatform } from './CpxPlatform'
import { AI_STUDIO_KEY_URL, KEY_GUIDE_URL_KO } from './KmleCpxHomeScreen'
import './cpx.css'

export const WEB_APP_ADDRESS = 'https://bedsideenglish.com/app/'

/** One Text with line breaks (KmleOnboardingScreen.kt:212-213). */
const KEY_STEPS = `AI 환자와 채점은 본인의 Gemini API 키로 작동합니다. Google AI Studio에서 무료 키를 만들면 비용 없이 쓸 수 있어요.
1. 아래 버튼으로 AI Studio를 열고 Google 계정으로 로그인
2. 'Create API key'로 키 만들기
3. 키를 복사해 아래에 붙여넣기`

const PASTE_PROBLEM = {
  unreadable: '복사한 내용을 읽지 못했어요. 아래 칸을 길게 눌러 직접 붙여넣어 주세요.',
  not_a_key: '복사된 내용이 키가 아니에요. AI Studio에서 키를 복사한 뒤 다시 눌러 주세요.',
} as const

/** Stricter than the typed check: a clipboard can hold a link or a message, which must not be sent anywhere. */
const looksLikeCopiedKey = (v: string): boolean => /^[A-Za-z0-9._-]+$/.test(v) && UnlockSheet.looksLikeGeminiKey(v)

export type KeyConnectEntry = 'kmle' | 'kmle_result' | 'kmle_home'

export function KmleKeyConnect({ viewModel: vm, entry, nativeLanguage, onBack, onConnected, onDemo }: {
  viewModel: MainViewModel
  entry: KeyConnectEntry
  nativeLanguage: string
  onBack: () => void
  onConnected?: () => void
  /** First run only: go on without a key. */
  onDemo?: () => void
}) {
  const platform = useCpxPlatform()
  const statuses = useFlow(vm.providerStatusMap)
  const [returned, setReturned] = useState(() => isKeyReturnPending(platform.now()))
  const [draft, setDraft] = useState('')
  const [submitted, setSubmitted] = useState<string | null>(null)
  const [formatError, setFormatError] = useState(false)
  const [pasteProblem, setPasteProblem] = useState<keyof typeof PASTE_PROBLEM | null>(null)
  const [copied, setCopied] = useState<boolean | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const gemini = statuses.get('gemini')
  const status = gemini?.status ?? null
  const verified = submitted != null && status === ProviderStatus.VERIFIED
  const verifying = submitted != null && status === ProviderStatus.VERIFYING
  const failed = submitted != null && status != null && !verified && !verifying

  // Setup funnel (DRIFT_LOG 2026-11-14). Enum values only; never the key, typed or clipboard text.
  const pendingCheck = useRef<{ key: string; via: 'type' | 'paste' } | null>(null)
  const returnTracked = useRef(false)
  const trackReturn = useRef(() => {
    if (returnTracked.current) return
    returnTracked.current = true
    Telemetry.track('setup_step_viewed', { step: 'connect_returned', entry })
  })
  useEffect(() => {
    if (isKeyReturnPending(platform.now())) trackReturn.current()
    else Telemetry.track('setup_step_viewed', { step: 'connect', entry })
    const onVisible = () => {
      if (document.visibilityState === 'visible' && isKeyReturnPending(platform.now())) trackReturn.current()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [entry, platform])
  useEffect(() => { heading.current?.focus() }, [returned])
  useEffect(() => {
    const check = pendingCheck.current
    if (check === null || submitted !== check.key) return
    const result = status === ProviderStatus.VERIFIED ? 'verified'
      : status === ProviderStatus.INVALID_KEY ? 'invalid_key'
        : status === ProviderStatus.ERROR ? 'error' : null
    if (result === null) return
    pendingCheck.current = null
    Telemetry.track('setup_key_check', { result, via: check.via, entry })
  }, [status, submitted, entry])

  const edit = (value: string) => {
    setDraft(value)
    setSubmitted(null)
    setFormatError(false)
    setPasteProblem(null)
    pendingCheck.current = null
    vm.clearProviderVerification('gemini')
  }

  const verify = (raw: string, via: 'type' | 'paste') => {
    const clean = UnlockSheet.normalizePastedGeminiKey(raw)
    setPasteProblem(null)
    setDraft(clean)
    if (!UnlockSheet.looksLikeGeminiKey(clean)) {
      pendingCheck.current = null
      Telemetry.track('setup_key_check', { result: 'format_error', via, entry })
      setFormatError(true)
      setSubmitted(null)
      vm.clearProviderVerification('gemini')
      return
    }
    setFormatError(false)
    pendingCheck.current = { key: clean, via }
    setSubmitted(clean)
    vm.verifyProviderKey('gemini', clean)
  }

  const paste = () => {
    // The clipboard read starts inside the tap (iOS user-gesture rule).
    platform.readClipboardText().then((text) => {
      const clean = UnlockSheet.normalizePastedGeminiKey(text)
      if (looksLikeCopiedKey(clean)) { verify(clean, 'paste'); return }
      // Whatever else was on the clipboard is not shown, kept or sent.
      edit('')
      if (!ktIsBlank(clean)) Telemetry.track('setup_key_check', { result: 'format_error', via: 'paste', entry })
      setPasteProblem('not_a_key')
    }, () => { setPasteProblem('unreadable') })
  }

  useEffect(() => {
    if (!verified || submitted == null) return
    // runCatching: a key that is no longer the verified one is simply not saved.
    try {
      vm.completeOnboardingWithGeminiKey(submitted, nativeLanguage)
    } catch { return /* stays on this screen */ }
    clearKeyReturn()
    Telemetry.track('setup_completed', { method: 'gemini_key', entry })
    onConnected?.()
    // `onConnected` is a fresh closure on each render; the key is saved once per verification.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [verified, submitted, vm])

  const openAiStudio = () => {
    Telemetry.track('setup_key_link_opened', { entry })
    markKeyLinkOpened(platform.now())
    platform.openExternal(AI_STUDIO_KEY_URL)
    setReturned(true)
  }

  const guide = <TextButton data-testid="cpx-onboarding-key-guide" onClick={() => platform.openExternal(KEY_GUIDE_URL_KO)}>키 발급 가이드 보기</TextButton>
  const pasteLabel = '복사한 키 붙여넣고 시작'

  return (
    <div className="cpx-onboarding cpx-connect" data-testid="cpx-key-connect" data-returned={returned}>
      <div className="cpx-connect__back">
        <IconButton icon="ArrowBack" contentDescription="뒤로" onClick={() => { clearKeyReturn(); onBack() }} />
      </div>
      <h1 ref={heading} tabIndex={-1} className="type-headline-small cpx-black">{returned ? '키를 복사하셨나요?' : '무료 키로 시작하기'}</h1>
      {returned ? (
        <>
          <p className="type-body-large">AI Studio에서 키를 복사했다면 아래 버튼을 누르세요. 확인이 끝나면 바로 시작합니다.</p>
          <Button fullWidth disabled={verifying} onClick={paste}>{pasteLabel}</Button>
          {platform.isIos() && <p className="type-body-small cpx-muted">‘붙여넣기’ 확인이 뜨면 한 번 더 눌러 주세요.</p>}
        </>
      ) : (
        <>
          <p className="type-body-medium cpx-pre-line">{KEY_STEPS}</p>
          <p className="type-body-medium cpx-bold cpx-primary">카드 등록은 필요 없어요.</p>
          <Button fullWidth onClick={openAiStudio}>무료 키 만들기 (AI Studio)</Button>
          <div className="cpx-row cpx-center-x">{guide}</div>
          <HorizontalDivider />
          <h2 className="type-title-medium cpx-black">키가 이미 있다면</h2>
          <OutlinedButton fullWidth disabled={verifying} onClick={paste}>{pasteLabel}</OutlinedButton>
        </>
      )}
      {pasteProblem && <p className="type-body-small cpx-error" role="alert">{PASTE_PROBLEM[pasteProblem]}</p>}
      <OutlinedTextField
        value={draft}
        onValueChange={edit}
        label="Gemini API 키"
        singleLine
        isError={formatError || (submitted != null && status === ProviderStatus.INVALID_KEY)}
        enterKeyHint="done"
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
      />
      {formatError ? (
        <>
          <p className="type-body-small cpx-error" role="alert">Gemini 키 형식이 아니에요. 'AIza'로 시작하는 키를 붙여넣어 주세요.</p>
          <p className="type-body-small cpx-muted" data-testid="cpx-key-format-help">다른 글자로 시작하는 키도 쓸 수 있어요. 키가 중간에 잘리거나 빈칸이 섞이지 않았는지 확인해 주세요.</p>
        </>
      ) : verifying ? (
        <div className="cpx-row cpx-center cpx-gap-8" role="status">
          <CircularProgressIndicator size={16} strokeWidth={2} ariaLabel={null} />
          <span className="type-body-small">키를 확인하는 중…</span>
        </div>
      ) : failed ? (
        <p className="type-body-small cpx-error" role="alert">
          {gemini?.message != null && !ktIsBlank(gemini.message) ? gemini.message : '키를 확인하지 못했어요. 다시 확인해 주세요.'}
        </p>
      ) : null}
      <OutlinedButton fullWidth disabled={ktIsBlank(draft) || status === ProviderStatus.VERIFYING} onClick={() => verify(draft, 'type')}>키 확인하고 시작</OutlinedButton>
      {returned && (
        <div className="cpx-row cpx-wrap cpx-center-x">
          <TextButton onClick={openAiStudio}>AI Studio 다시 열기</TextButton>
          {guide}
        </div>
      )}
      {platform.isIos() && (
        <section className="cpx-onboarding__features cpx-col cpx-gap-6" data-testid="cpx-pc-help">
          <h2 className="type-title-small cpx-black">휴대폰에서 어렵다면 PC에서 하세요</h2>
          <p className="type-body-small">PC 브라우저에서 이 주소를 열면 키 만들기부터 연습까지 할 수 있어요. 연습 기록은 기기마다 따로 저장됩니다.</p>
          <p className="type-body-medium cpx-bold cpx-connect__address">{WEB_APP_ADDRESS}</p>
          <OutlinedButton onClick={() => { platform.copyText(WEB_APP_ADDRESS).then(() => setCopied(true), () => setCopied(false)) }}>주소 복사</OutlinedButton>
          <p className="type-body-small cpx-muted" role="status">{copied == null ? '' : copied ? '복사했어요. 나에게 보내 PC에서 열어 보세요.' : '복사하지 못했어요. 주소를 직접 입력해 주세요.'}</p>
        </section>
      )}
      <p className="type-label-small cpx-muted">무료 등급에서는 Google이 대화 내용을 서비스 개선에 쓸 수 있어요. 실제 환자 정보나 개인 정보는 말하지 마세요.</p>
      {onDemo && (
        <>
          <HorizontalDivider />
          <div className="cpx-row cpx-center-x"><TextButton onClick={onDemo}>키 없이 먼저 둘러보기 (공부하기·체험 환자)</TextButton></div>
        </>
      )}
    </div>
  )
}
