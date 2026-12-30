// PWA-ONLY origin move entry points (DRIFT_LOG 2026-12-05):
//  - OriginMoveBanner: on the OLD address only, above the app, when the build enables the
//    announcement (VITE_ORIGIN_MOVE_BANNER=1). After a move it says where the data went.
//  - OriginMoveArrivalNotice: on the NEW address only, inside onboarding, for learners who
//    arrive with history left behind at the old address.
import { useState } from 'react'
import { IconButton, TextButton } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { Telemetry } from '@/domain/analysis/Telemetry'
import { MOVE_COPY } from './originMoveCopy'
import { defaultMoveOrigins, moveUrl, originRole, type MoveLanguage, type MoveOrigins } from './originMoveProtocol'
import { isOriginMoveBannerSnoozed, isOriginMoveDone, originMoveBannerEnabled, snoozeOriginMoveBanner } from './originMoveState'
import './originMove.css'

const BASE = import.meta.env?.BASE_URL ?? '/'

export function OriginMoveBanner({ language, base = BASE, origins = defaultMoveOrigins(), enabled = originMoveBannerEnabled(), win = window }: {
  language: MoveLanguage
  base?: string
  origins?: MoveOrigins
  enabled?: boolean
  win?: Window
}) {
  const [hidden, setHidden] = useState(() => isOriginMoveBannerSnoozed(win))
  if (!enabled || hidden || originRole(win.location.origin, origins) !== 'old') return null
  const copy = MOVE_COPY[language]
  const moved = isOriginMoveDone(win)
  return (
    <aside className="origin-move-banner" lang={language} data-testid="origin-move-banner" aria-label={moved ? copy.bannerMovedTitle : copy.bannerTitle}>
      <Icon name={moved ? 'CheckCircle' : 'OpenInNew'} contentDescription={null} tint="var(--color-on-primary-container)" />
      <div className="origin-move-banner__text">
        <span className="type-body-medium origin-move-banner__title">{moved ? copy.bannerMovedTitle : copy.bannerTitle}</span>
        <span className="type-label-small origin-move-banner__body">{moved ? copy.bannerMovedBody : copy.bannerBody}</span>
      </div>
      {moved
        ? <TextButton onClick={() => win.location.assign(`${origins.to}${base}`)} data-testid="origin-move-banner-open">{copy.bannerMovedAction}</TextButton>
        : <TextButton onClick={() => {
          Telemetry.track('origin_move_banner_clicked', { lang: language })
          win.location.assign(moveUrl(origins.from, base, 'send', language))
        }} data-testid="origin-move-banner-action">{copy.bannerAction}</TextButton>}
      <IconButton icon="Close" contentDescription={copy.bannerDismiss} onClick={() => { snoozeOriginMoveBanner(win); setHidden(true) }} />
    </aside>
  )
}

/** `both` = the practice chooser, shown before the learner picks the English or Korean CPX track. */
export function OriginMoveArrivalNotice({ language, base = BASE, origins = defaultMoveOrigins(), win = window }: {
  language: MoveLanguage | 'both'
  base?: string
  origins?: MoveOrigins
  win?: Window
}) {
  if (originRole(win.location.origin, origins) !== 'new') return null
  const languages: MoveLanguage[] = language === 'both' ? ['en', 'ko'] : [language]
  return (
    <div className="origin-move-notice type-body-small" data-testid="origin-move-notice">
      {languages.map((lang) => (
        <p key={lang} lang={lang}>
          <span>{MOVE_COPY[lang].noticeText}</span>{' '}
          <a href={moveUrl(origins.to, base, 'arrive', lang)} onClick={() => Telemetry.track('origin_move_notice_clicked', { lang })}>{MOVE_COPY[lang].noticeAction}</a>
        </p>
      ))}
    </div>
  )
}
