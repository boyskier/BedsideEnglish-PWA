// ui/screens/KmleOnboardingScreen.kt: first run for the Korean CPX track (S48), in Korean. It says
// what the CPX practice does, and connects a free Gemini key (verified before it is saved) or
// starts without one — study sheets and the offline demo patient work either way.
// KOREAN_CPX.md §2.8. Korean-only copy.
// PWA-ONLY (ANDROID_ODDITIES CPX-KEY-1): Android's one long page is two here, the introduction with
// both ways to start always in view, then the key page (KmleKeyConnect).
import { useCallback, useEffect, useState } from 'react'
import { Button, OutlinedButton } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import type { MainViewModel } from '@/state/MainViewModel'
import { Telemetry } from '@/domain/analysis/Telemetry'
import { useCpxPlatform } from './CpxPlatform'
import { KmleKeyConnect } from './KmleKeyConnect'
import './cpx.css'
import { CpxEntryNotice } from '@/pwa/cpxEntry'
import { clearKeyReturn, isKeyReturnPending } from '@/pwa/keyReturn'
import { OriginMoveArrivalNotice } from '@/pwa/originMove/OriginMoveBanner'

const FEATURES = [
  '국시 48개 임상표현 전부 + 보충 스테이션, 1,100개가 넘는 증례',
  '2026년 국시 형식 문제지 · 종료 2분 전 알림 · 실전 모의고사',
  '친구와 역할극을 녹음하면 AI가 채점 (친구용 환자 대본 제공)',
  '놓친 항목, 모범 멘트, 실제 진찰 소견까지 보여 주는 결과표',
  '무료 · 광고 없음 · 기록은 이 기기에만 저장',
]

// @android KmleOnboardingScreen
export function KmleOnboardingScreen({ viewModel: vm, setBackHandler }: {
  viewModel: MainViewModel
  /** Back on the key page returns to the introduction. */
  setBackHandler?: (handler: (() => void) | null) => void
}) {
  const platform = useCpxPlatform()
  const [connecting, setConnecting] = useState(() => isKeyReturnPending(platform.now()))
  const backToIntro = useCallback(() => { clearKeyReturn(); setConnecting(false) }, [])
  useEffect(() => {
    setBackHandler?.(connecting ? backToIntro : null)
    return () => setBackHandler?.(null)
  }, [connecting, backToIntro, setBackHandler])
  useEffect(() => {
    if (!connecting) Telemetry.track('setup_step_viewed', { step: 'intro', entry: 'kmle' })
  }, [connecting])

  const startDemo = () => {
    clearKeyReturn()
    vm.completeOnboardingWithDemo('ko')
    Telemetry.track('setup_completed', { method: 'demo', entry: 'kmle' })
  }

  if (connecting) return <KmleKeyConnect viewModel={vm} entry="kmle" nativeLanguage="ko" onBack={backToIntro} onDemo={startDemo} />

  // Making and copying a key is hardest on an iPhone, so the sample comes first there.
  const demoFirst = platform.isIos()
  const Demo = demoFirst ? Button : OutlinedButton
  const Connect = demoFirst ? OutlinedButton : Button
  const demo = <Demo key="demo" fullWidth onClick={startDemo}>키 없이 먼저 둘러보기 (공부하기·체험 환자)</Demo>
  const connect = <Connect key="connect" fullWidth onClick={() => setConnecting(true)}>AI 환자와 시작 (무료 키 연결)</Connect>

  return (
    <div className="cpx-onboarding cpx-onboarding--intro" data-testid="cpx-onboarding">
      <CpxEntryNotice />
      {/* PWA-ONLY (DRIFT_LOG 2026-12-05): only on the new address, for history left at the old one. */}
      <OriginMoveArrivalNotice language="ko" />
      <Icon name="MedicalServices" contentDescription={null} size={48} tint="var(--color-primary)" />
      <h1 className="type-headline-medium cpx-black">CPX, 혼자서도 친구와도</h1>
      <p className="type-body-large">
        국시 실기 진료문항을 그대로 연습합니다. 문제지를 읽고 한국어 표준화 환자와 12분 동안 진료하면, 체크리스트·환자-의사 관계(PPI)·의학 내용으로 바로 채점해 드려요.
      </p>
      <section className="cpx-onboarding__features cpx-col cpx-gap-6">
        {FEATURES.map((it) => <p key={it} className="type-body-medium" data-testid="cpx-onboarding-feature">{`• ${it}`}</p>)}
      </section>
      <div className="cpx-onboarding__actions" data-testid="cpx-onboarding-actions">
        {demoFirst ? [demo, connect] : [connect, demo]}
      </div>
    </div>
  )
}
