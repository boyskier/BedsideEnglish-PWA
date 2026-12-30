// Port of ui/screens/PracticeExperienceScreen.kt (ONBOARDING.md §2.1-§2.3). English-fixed copy
// (main-app `t`, uiLanguage "en"); the Korean CPX card is Korean verbatim.
import { useEffect, type ReactNode } from 'react'
import { Dialog, TextButton } from '@/ui/components'
import { Icon, type MaterialIconName } from '@/ui/icons/Icon'
import { useT } from '@/i18n'
import { PracticeExperience } from '@/domain/ui/PracticeExperience'
import { Telemetry } from '@/domain/analysis/Telemetry'
import { normalizeLanguageCode } from '@/domain/ui/I18n'
import { OriginMoveArrivalNotice } from '@/pwa/originMove/OriginMoveBanner'
import './onboarding.css'

interface ChoiceCopy {
  experience: PracticeExperience
  title: string
  badge: string | null
  description: string
  supporting: string
  icon: MaterialIconName
  prominent: boolean
}

function fullChoices(t: (k: string) => string): ChoiceCopy[] {
  return [
    {
      experience: 'ALL_FEATURES', title: t('Patient & everyday English'), badge: 'ALL FEATURES',
      description: 'Practice conversations with patients and caregivers, plus everyday speaking and listening. Includes every practice mode and feature.',
      supporting: 'Recommended for medical students, IMGs, doctors, and other healthcare professionals.',
      icon: 'HealthAndSafety', prominent: true,
    },
    {
      experience: 'EVERYDAY_ENGLISH', title: t('Everyday English only'), badge: null,
      description: 'Focus on real-life conversations, listening, and speaking. Patient-communication practice and related tools will be hidden.',
      supporting: 'Your learning history and saved reviews always remain available.',
      icon: 'RecordVoiceOver', prominent: false,
    },
    {
      // Written in Korean on purpose: this track exists only for Korean medical students.
      experience: 'KOREAN_CPX', title: '한국 의사국시 CPX (한국어)', badge: null,
      description: '한국어 표준화 환자와 CPX 스테이션을 연습합니다. 병력청취, 신체진찰, 환자교육, 환자-의사 관계와 진단·계획을 채점합니다.',
      supporting: '국시 실기를 준비하는 한국 의대생용입니다. 영어 연습 기능은 숨겨집니다.',
      icon: 'MedicalServices', prominent: false,
    },
  ]
}

function compactChoices(t: (k: string) => string): ChoiceCopy[] {
  return [
    {
      experience: 'ALL_FEATURES', title: t('Patient & everyday English'), badge: 'ALL FEATURES',
      description: 'Patient conversations, everyday English, and every feature.',
      supporting: 'Best for healthcare learners and professionals.', icon: 'HealthAndSafety', prominent: true,
    },
    {
      experience: 'EVERYDAY_ENGLISH', title: t('Everyday English only'), badge: null,
      description: 'Real-life speaking and listening without patient-communication tools.',
      supporting: 'History and saved reviews stay visible.', icon: 'RecordVoiceOver', prominent: false,
    },
    {
      experience: 'KOREAN_CPX', title: '한국 의사국시 CPX (한국어)', badge: null,
      description: '한국어 표준화 환자와 CPX 스테이션 연습, 의학 내용 채점.',
      supporting: '국시 실기를 준비하는 한국 의대생용입니다.', icon: 'MedicalServices', prominent: false,
    },
  ]
}

// @android PracticeExperienceScreen
export function PracticeExperienceScreen({ onSelect }: { onSelect: (experience: PracticeExperience) => void }) {
  const t = useT()
  // PWA-ONLY setup funnel (DRIFT_LOG 2026-12-26): the first screen, so leaving here can be counted.
  useEffect(() => { Telemetry.track('setup_step_viewed', { step: 'experience', entry: 'first_run' }) }, [])
  const korean = normalizeLanguageCode(globalThis.navigator?.language ?? 'en') === 'ko'
  return (
    <main className="onb-experience" lang="en">
      <div className="onb-experience__column">
        <div className="onb-experience__icon-tile" aria-hidden="true">
          <Icon name="RecordVoiceOver" contentDescription={null} size={30} />
        </div>
        <h1 className="onb-experience__heading type-headline-medium">What would you like to practice?</h1>
        <p className="onb-experience__body type-body-large">Choose what appears in the app. Your choice can be changed anytime in Settings.</p>
        {/* PWA-ONLY (ANDROID_ODDITIES ONB-KEY-1): the screen is English, so say the same in Korean on Korean devices. */}
        {korean && <p className="onb-experience__korean type-body-medium" lang="ko">어떤 연습을 할지 고르세요. 나중에 설정에서 바꿀 수 있어요.</p>}
        {/* PWA-ONLY (DRIFT_LOG 2026-12-05): only on the new address; before a track is chosen, so both languages. */}
        <OriginMoveArrivalNotice language="both" />
        <div className="onb-experience__cards">
          {fullChoices(t).map((c) => (
            <ExperienceChoiceCard key={c.experience} {...c} onClick={() => onSelect(c.experience)} />
          ))}
        </div>
        <p className="onb-experience__footnote type-label-medium">This only changes which features are shown. It never deletes your progress.</p>
      </div>
    </main>
  )
}

// @android PracticeExperiencePromptDialog
export function PracticeExperiencePromptDialog({ onSelect, onNotNow }: { onSelect: (experience: PracticeExperience) => void; onNotNow: () => void }) {
  const t = useT()
  return (
    <Dialog onDismissRequest={onNotNow} ariaLabelledBy="onb-prompt-title" className="onb-prompt">
      <div className="onb-prompt__column">
        <h2 id="onb-prompt-title" className="onb-prompt__title type-headline-small">{t('Personalize your practice')}</h2>
        <p className="onb-prompt__body type-body-medium">
          Choose whether you want all patient-communication and everyday features, or a simpler everyday-English experience.
        </p>
        <div className="onb-prompt__cards">
          {compactChoices(t).map((c) => (
            <ExperienceChoiceCard key={c.experience} {...c} compact onClick={() => onSelect(c.experience)} />
          ))}
        </div>
        <div className="onb-prompt__actions">
          <TextButton onClick={onNotNow}>{t('Not now')}</TextButton>
        </div>
      </div>
    </Dialog>
  )
}

// @android ExperienceChoiceCard
export function ExperienceChoiceCard({ title, badge, description, supporting, icon, prominent, compact = false, onClick }: {
  title: string; badge: string | null; description: string; supporting: string; icon: MaterialIconName
  prominent: boolean; compact?: boolean; onClick: () => void
}): ReactNode {
  const t = useT()
  return (
    <button
      type="button"
      className={['onb-choice', prominent ? 'onb-choice--prominent' : '', compact ? 'onb-choice--compact' : ''].filter(Boolean).join(' ')}
      data-prominent={String(prominent)}
      onClick={onClick}
    >
      <span className="onb-choice__row">
        <span className="onb-choice__icon" aria-hidden="true"><Icon name={icon} contentDescription={null} /></span>
        <span className="onb-choice__heading">
          <span className="onb-choice__title type-title-medium">{title}</span>
          {badge != null && <span className="onb-choice__badge type-label-small">{badge}</span>}
        </span>
        <Icon name="ChevronRight" contentDescription={`${t('Choose')} ${title}`} tint="var(--color-primary)" />
      </span>
      <span className="onb-choice__description type-body-medium">{description}</span>
      <span className="onb-choice__supporting type-body-small">{supporting}</span>
    </button>
  )
}
