// Port of ui/screens/DemoDialogs.kt (ONBOARDING.md §2.17-§2.18): the keyless sample-scenario
// picker and the post-demo A/B/C decision dialog. English-fixed (main-app `t`).
import { useId, useState } from 'react'
import { Button, Dialog, HorizontalDivider, OutlinedButton, RadioButton, TextButton } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { useT } from '@/i18n'
import { DemoTour, type DemoCaseInfo } from '@/domain/analysis/DemoTour'
import './onboarding.css'

// @android DemoIntroDialog
export function DemoIntroDialog({ completedIds, defaultCaseId = DemoTour.DEMO_CASES[0]?.id ?? 'chest_pain', onCancel, onStart }: {
  completedIds: ReadonlySet<string>; defaultCaseId?: string; onCancel: () => void; onStart: (caseId: string) => void
}) {
  const t = useT()
  const [selected, setSelected] = useState(defaultCaseId)
  const titleId = useId()
  return (
    <Dialog onDismissRequest={onCancel} ariaLabelledBy={titleId} className="onb-demo">
      <div className="onb-demo__header">
        <h2 id={titleId} className="onb-demo__title type-title-medium">{t('demo.intro.title')}</h2>
        <ul className="onb-demo__chips">
          {[t('demo.intro.chip_type'), t('demo.intro.chip_scripted'), t('demo.intro.chip_analysis')].map((chip) => (
            <li key={chip} className="onb-demo__chip type-label-small">{chip}</li>
          ))}
        </ul>
      </div>
      <div className="onb-demo__body">
        <p className="onb-demo__pick type-title-small">{t('demo.intro.pick_scenario')}</p>
        <p className="onb-demo__contract type-body-small">{t('demo.intro_tour_contract').replace('{total}', String(DemoTour.DEMO_CASES.length))}</p>
        <div className="onb-demo__cases" role="radiogroup" aria-label={t('demo.intro.pick_scenario')}>
          {DemoTour.DEMO_CASES.map((c) => (
            <DemoCaseCard key={c.id} demoCase={localizedDemoCase(c, t)} played={completedIds.has(c.id)} isSelected={selected === c.id} onClick={() => setSelected(c.id)} />
          ))}
        </div>
        <HorizontalDivider className="onb-demo__divider" />
        <p className="onb-demo__note type-body-small">{t('demo.intro.unlock_note')}</p>
      </div>
      <div className="onb-demo__footer">
        <TextButton onClick={onCancel}>{t('demo.intro.cancel')}</TextButton>
        <Button onClick={() => onStart(selected)}>{t('demo.intro.start')}</Button>
      </div>
    </Dialog>
  )
}

// @android localizedDemoCase
/** DemoDialogs.kt:132 — the visible copy comes from `demo.case.<id>.*`, not DEMO_CASES' English. */
export function localizedDemoCase(demoCase: DemoCaseInfo, t: (key: string) => string): DemoCaseInfo {
  return {
    ...demoCase,
    label: t(`demo.case.${demoCase.id}.label`),
    description: t(`demo.case.${demoCase.id}.description`),
    focus: t(`demo.case.${demoCase.id}.focus`),
  }
}

// @android DemoCaseCard
function DemoCaseCard({ demoCase, played, isSelected, onClick }: { demoCase: DemoCaseInfo; played: boolean; isSelected: boolean; onClick: () => void }) {
  const t = useT()
  const label = `${demoCase.emoji}  ${demoCase.label}` + (played ? `  ${t('demo.intro_played')}` : '')
  return (
    <div className={['onb-demo-case', isSelected ? 'onb-demo-case--selected' : ''].join(' ')} data-case={demoCase.id} data-selected={String(isSelected)} onClick={onClick}>
      <RadioButton
        name="demo-case"
        selected={isSelected}
        onSelect={onClick}
        label={<span className={['onb-demo-case__label', played ? 'onb-demo-case__label--played' : ''].join(' ')} data-played={String(played)}>{label}</span>}
      />
      <p className="onb-demo-case__description type-body-small">{demoCase.description}</p>
      <p className="onb-demo-case__focus type-label-small">{`${t('demo.intro.focus')}: ${demoCase.focus}`}</p>
    </div>
  )
}

// @android DemoNextDialog
export function DemoNextDialog({ tourComplete, doneCount, totalCount, everyday, onUnlockNow, onNextDemoPatient, onDecideLater }: {
  tourComplete: boolean; doneCount: number; totalCount: number; everyday: boolean
  onUnlockNow: () => void; onNextDemoPatient: (() => void) | null; onDecideLater: () => void
}) {
  const t = useT()
  const titleId = useId()
  const title = everyday ? t('Nice work — you completed an everyday conversation')
    : tourComplete ? t('demo_next.complete_title') : t('demo_next.title')
  const subtitle = everyday ? t('Try another prepared situation, or connect Gemini for live, open-ended voice practice.')
    : tourComplete ? t('demo_next.complete_subtitle').replace('{total}', String(totalCount))
      : t('demo_next.subtitle_progress').replace('{done}', String(doneCount)).replace('{total}', String(totalCount))
  const locked = everyday
    ? [t('Open-ended AI conversations'), t('Detailed everyday-English feedback'), t('Personal corrections and saved reviews'), t('Pronunciation and shadowing practice')]
    : [t('demo_next.unlock_voice'), t('demo_next.unlock_scores'), t('demo_next.unlock_corrections'), t('demo_next.unlock_soap'), t('demo_next.unlock_shadowing')]
  const statsHeader = t('demo_next.stats_header')
  return (
    <Dialog onDismissRequest={onDecideLater} ariaLabelledBy={titleId} className="onb-demo">
      <div className="onb-demo__header">
        <h2 id={titleId} className="onb-demo__title type-title-medium">{title}</h2>
        <p className="onb-demo__subtitle type-body-small">{subtitle}</p>
      </div>
      <div className="onb-demo__body onb-demo__body--next">
        <div className="onb-demo-stat">
          <p className="onb-demo-stat__header">
            <Icon name="CheckCircle" contentDescription={null} tint="var(--palette-success-green-strong)" />
            <span>{statsHeader.startsWith('✓ ') ? statsHeader.slice(2) : statsHeader}</span>
          </p>
          <p>{t('demo_next.stat_fallback')}</p>
        </div>
        <p className="onb-demo__unlocks-header">{everyday ? t('Connect live voice to unlock') : t('demo_next.unlocks_header')}</p>
        <ul className="onb-demo__unlocks">
          {locked.map((item) => (
            <li key={item} className="onb-demo__unlock type-body-small">
              <Icon name="LockOpen" contentDescription={null} size={16} />
              <span>{item}</span>
            </li>
          ))}
        </ul>
        <Button fullWidth className="onb-demo__cta" onClick={onUnlockNow}>{everyday ? t('Connect live voice') : t('demo_next.cta_unlock')}</Button>
        {/* PWA-ONLY (ANDROID_ODDITIES ONB-KEY-1): what connecting takes, before the tap. */}
        <p className="onb-demo__cost type-body-small">Uses a free key from Google. No credit card is needed.</p>
        {(everyday || !tourComplete) && onNextDemoPatient != null && (
          <OutlinedButton fullWidth className="onb-demo__next" onClick={onNextDemoPatient}>
            {everyday ? t('Try another everyday scenario') : t('demo_next.cta_next').replace('{n}', String(totalCount - doneCount))}
          </OutlinedButton>
        )}
        <TextButton fullWidth className="onb-demo__later" onClick={onDecideLater}>{t('demo_next.cta_later')}</TextButton>
      </div>
    </Dialog>
  )
}
