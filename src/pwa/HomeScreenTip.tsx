// PWA-ONLY (DRIFT_LOG 2026-11-14): a compact, dismissible "Add to Home Screen" card for iPhone and
// iPad Safari, on the home screens only (Dashboard, Everyday dashboard, Korean CPX home). Never
// during onboarding or a live session. Eligibility: src/pwa/homeScreenTipEligibility.ts. The English
// experiences get English copy; the Korean CPX surface is Korean-only, so it gets Korean copy.
import { useEffect, useState } from 'react'
import { IconButton, TextButton } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { Telemetry } from '@/domain/analysis/Telemetry'
import { dismissHomeScreenTip, isHomeScreenTipEligible } from './homeScreenTipEligibility'
import './homeScreenTip.css'

export const HOME_SCREEN_TIP_COPY = {
  en: {
    title: 'Add Bedside English to your Home Screen',
    body: 'Opens full screen, one tap away.',
    show: 'Show me how',
    hide: 'Hide steps',
    dismiss: 'Dismiss',
    steps: [
      'Tap Share (the square with an arrow) in Safari’s toolbar. On newer iOS, tap ··· first.',
      'Choose “Add to Home Screen”.',
      'Open Bedside English from your Home Screen.',
    ],
    backup: 'Your practice history may not carry over to the Home Screen app. To be safe, back it up first: Settings › Backup & restore › Back up.',
  },
  ko: {
    title: '홈 화면에 추가해 두세요',
    body: '앱처럼 전체 화면으로, 한 번에 열려요.',
    show: '방법 보기',
    hide: '방법 접기',
    dismiss: '닫기',
    steps: [
      'Safari 도구 막대에서 공유 버튼(화살표가 있는 네모)을 누르세요. 최신 iOS에서는 ···를 먼저 누르세요.',
      '‘홈 화면에 추가’를 고르세요.',
      '이제 홈 화면 아이콘으로 여세요.',
    ],
    backup: '지금까지의 연습 기록은 홈 화면 앱으로 옮겨지지 않을 수 있어요. 먼저 백업해 두세요: 설정 › Backup & restore › Back up.',
  },
} as const

export type HomeScreenTipLanguage = keyof typeof HOME_SCREEN_TIP_COPY

/** Once per app load, however often the home screen remounts. */
let shownThisLoad = false
export function resetHomeScreenTipForTests(): void { shownThisLoad = false }

export function HomeScreenTip({ savedSessionCount, language = 'en', win = window }: {
  savedSessionCount: number
  language?: HomeScreenTipLanguage
  win?: Window
}) {
  const [dismissed, setDismissed] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const visible = !dismissed && isHomeScreenTipEligible(savedSessionCount, win)
  const copy = HOME_SCREEN_TIP_COPY[language]

  useEffect(() => {
    if (!visible || shownThisLoad) return
    shownThisLoad = true
    Telemetry.track('ios_home_screen_tip_shown', { has_sessions: savedSessionCount > 0 })
  }, [visible, savedSessionCount])

  if (!visible) return null
  return (
    <section className="home-screen-tip" data-testid="home-screen-tip" lang={language} aria-label={copy.title}>
      <div className="home-screen-tip__row">
        <Icon name="AddCircleOutline" contentDescription={null} tint="var(--color-on-primary-container)" />
        <div className="home-screen-tip__text">
          <span className="type-body-medium home-screen-tip__title">{copy.title}</span>
          <span className="type-label-small home-screen-tip__body">{copy.body}</span>
        </div>
        <TextButton aria-expanded={expanded} onClick={() => {
          if (!expanded) Telemetry.track('ios_home_screen_tip_expanded')
          setExpanded(!expanded)
        }}>{expanded ? copy.hide : copy.show}</TextButton>
        <IconButton icon="Close" contentDescription={copy.dismiss} onClick={() => {
          Telemetry.track('ios_home_screen_tip_dismissed', { after_expand: expanded })
          dismissHomeScreenTip(win)
          setDismissed(true)
        }} />
      </div>
      {expanded && (
        <div className="home-screen-tip__steps">
          <ol className="type-body-small">
            {copy.steps.map((step) => <li key={step}>{step}</li>)}
          </ol>
          {savedSessionCount > 0 && <p className="type-label-small home-screen-tip__backup" data-testid="home-screen-tip-backup">{copy.backup}</p>}
        </div>
      )}
    </section>
  )
}
