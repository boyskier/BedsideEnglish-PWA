// Port of ui/screens/EnglishFirstIntroDialog.kt (ONBOARDING.md §2.15) and its host condition
// (MainActivity.kt:1470-1476). Shown once, on the first non-sample Patient Encounter whose opening
// scaffold card is not showing; the CTA and any dismissal mark it seen.
import { AlertDialog, TextButton } from '@/ui/components'
import { useT } from '@/i18n'
import './onboarding.css'

/**
 * MainActivity.kt:1470 — the standalone English-first dialog shows only when the live opening
 * scaffold (which carries the same framing) will not. For the LIVE port's ActiveSessionView.
 */
export function shouldShowEnglishFirstIntro(s: { mode: string; isSampleScenario: boolean; englishFirstIntroSeen: boolean; showOpeningScaffold: boolean }): boolean {
  return s.mode === 'encounter' && !s.isSampleScenario && !s.englishFirstIntroSeen && !s.showOpeningScaffold
}

// @android EnglishFirstIntroDialog
export function EnglishFirstIntroDialog({ onDismiss }: { onDismiss: () => void }) {
  const t = useT()
  return (
    <AlertDialog
      onDismissRequest={onDismiss}
      icon="RecordVoiceOver"
      className="onb-english-first"
      title={t('coach.english_first.title')}
      text={
        <div className="onb-english-first__text">
          <p className="type-body-medium">{t('coach.english_first.body1')}</p>
          <p className="type-body-medium">{t('coach.english_first.body2')}</p>
          <p className="type-body-medium onb-english-first__emphasis">{t('coach.english_first.body3')}</p>
        </div>
      }
      confirmButton={<TextButton onClick={onDismiss}>{t('coach.english_first.cta')}</TextButton>}
    />
  )
}
