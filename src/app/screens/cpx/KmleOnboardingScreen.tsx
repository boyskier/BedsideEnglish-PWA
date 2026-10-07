// ui/screens/KmleOnboardingScreen.kt: first run for the Korean CPX track (S48), in Korean. It says
// what the CPX practice does, and connects a free Gemini key (verified before it is saved) or
// starts without one — study sheets and the offline demo patient work either way.
// KOREAN_CPX.md §2.8. Korean-only copy.
import { useEffect, useState } from 'react'
import { Button, CircularProgressIndicator, HorizontalDivider, OutlinedButton, OutlinedTextField, TextButton } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { useFlow } from '@/state/useFlow'
import type { MainViewModel } from '@/state/MainViewModel'
import { ProviderStatus } from '@/domain/api/ModelsFetcher'
import { UnlockSheet } from '@/domain/analysis/UnlockSheet'
import { ktIsBlank } from '@/lib/kt'
import { useCpxPlatform } from './CpxPlatform'
import { AI_STUDIO_KEY_URL } from './KmleCpxHomeScreen'
import './cpx.css'

const FEATURES = [
  '국시 48개 임상표현 전부 + 보충 스테이션, 1,100개가 넘는 증례',
  '2026년 국시 형식 문제지 · 종료 2분 전 알림 · 실전 모의고사',
  '친구와 역할극을 녹음하면 AI가 채점 (친구용 환자 대본 제공)',
  '놓친 항목, 모범 멘트, 실제 진찰 소견까지 보여 주는 결과표',
  '무료 · 광고 없음 · 기록은 이 기기에만 저장',
]

/** One Text with line breaks (KmleOnboardingScreen.kt:212-213). */
const KEY_STEPS = `AI 환자와 채점은 본인의 Gemini API 키로 작동합니다. Google AI Studio에서 무료 키를 만들면 비용 없이 쓸 수 있어요.
1. 아래 버튼으로 AI Studio를 열고 Google 계정으로 로그인
2. 'Create API key'로 키 만들기
3. 키를 복사해 아래에 붙여넣기`

// @android KmleOnboardingScreen
export function KmleOnboardingScreen({ viewModel: vm }: { viewModel: MainViewModel }) {
  const platform = useCpxPlatform()
  const statuses = useFlow(vm.providerStatusMap)
  const [draft, setDraft] = useState('')
  const [submitted, setSubmitted] = useState<string | null>(null)
  const [formatError, setFormatError] = useState(false)
  const gemini = statuses.get('gemini')
  const status = gemini?.status ?? null
  const verified = submitted != null && status === ProviderStatus.VERIFIED

  const verify = () => {
    const clean = UnlockSheet.normalizePastedGeminiKey(draft)
    setDraft(clean)
    if (!UnlockSheet.looksLikeGeminiKey(clean)) {
      setFormatError(true)
      setSubmitted(null)
      vm.clearProviderVerification('gemini')
      return
    }
    setFormatError(false)
    setSubmitted(clean)
    vm.verifyProviderKey('gemini', clean)
  }

  useEffect(() => {
    if (verified && submitted != null) {
      // runCatching: a key that is no longer the verified one is simply not saved.
      try { vm.completeOnboardingWithGeminiKey(submitted, 'ko') } catch { /* stays on this screen */ }
    }
  }, [verified, submitted, vm])

  const verifying = submitted != null && status === ProviderStatus.VERIFYING
  const failed = submitted != null && status != null && status !== ProviderStatus.VERIFIED && status !== ProviderStatus.VERIFYING

  return (
    <div className="cpx-onboarding" data-testid="cpx-onboarding">
      <Icon name="MedicalServices" contentDescription={null} size={48} tint="var(--color-primary)" />
      <h1 className="type-headline-medium cpx-black">CPX, 혼자서도 친구와도</h1>
      <p className="type-body-large">
        국시 실기 진료문항을 그대로 연습합니다. 문제지를 읽고 한국어 표준화 환자와 12분 동안 진료하면, 체크리스트·환자-의사 관계(PPI)·의학 내용으로 바로 채점해 드려요.
      </p>
      <section className="cpx-onboarding__features cpx-col cpx-gap-6">
        {FEATURES.map((it) => <p key={it} className="type-body-medium" data-testid="cpx-onboarding-feature">{`• ${it}`}</p>)}
      </section>

      <h2 className="type-title-medium cpx-black">시작하기</h2>
      <p className="type-body-medium cpx-pre-line">{KEY_STEPS}</p>
      <div>
        <OutlinedButton onClick={() => platform.openExternal(AI_STUDIO_KEY_URL)}>무료 키 만들기 (AI Studio)</OutlinedButton>
      </div>
      <OutlinedTextField
        value={draft}
        onValueChange={(it) => {
          setDraft(it)
          setSubmitted(null)
          setFormatError(false)
          vm.clearProviderVerification('gemini')
        }}
        label="Gemini API 키"
        singleLine
        isError={formatError || (submitted != null && status === ProviderStatus.INVALID_KEY)}
        enterKeyHint="done"
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
      />
      {formatError ? (
        <p className="type-body-small cpx-error" role="alert">Gemini 키 형식이 아니에요. 'AIza'로 시작하는 키를 붙여넣어 주세요.</p>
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
      <Button fullWidth disabled={ktIsBlank(draft) || status === ProviderStatus.VERIFYING} onClick={verify}>키 확인하고 시작</Button>
      <p className="type-label-small cpx-muted">무료 등급에서는 Google이 대화 내용을 서비스 개선에 쓸 수 있어요. 실제 환자 정보나 개인 정보는 말하지 마세요.</p>
      <HorizontalDivider />
      <div className="cpx-row cpx-center-x">
        <TextButton onClick={() => vm.completeOnboardingWithDemo('ko')}>키 없이 먼저 둘러보기 (공부하기·체험 환자)</TextButton>
      </div>
    </div>
  )
}
