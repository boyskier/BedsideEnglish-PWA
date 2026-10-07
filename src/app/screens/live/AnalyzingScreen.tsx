// MainActivity.kt L3351-L3487: the Analyzing wait screen (S19) and the End-session sheet (S18).
import { Button, Card, CircularProgressIndicator, ModalBottomSheet, OutlinedButton, TextButton } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { useT } from '@/i18n'
import { FeedbackAnalysisStage, type ActiveSessionState } from '@/domain/ui/MainViewModelModels'

// @android AnalyzingStepRow
export function AnalyzingStepRow({ label, done, inProgress = false }: { label: string; done: boolean; inProgress?: boolean }) {
  const t = useT()
  const state = done ? 'done' : inProgress ? 'in-progress' : 'pending'
  return (
    <li className="live-step" data-step-state={state}>
      {done ? <span className="live-step__done"><Icon name="CheckCircle" contentDescription={t('Done')} size={17} /></span>
        : inProgress ? <CircularProgressIndicator size={15} strokeWidth={2} ariaLabel={null} />
          : <span className="live-muted"><Icon name="RadioButtonUnchecked" contentDescription={t('Pending')} size={17} /></span>}
      <span className="type-body-small">{label}</span>
    </li>
  )
}

// @android AnalyzingScreen
/** Replaces the live view while finishing; Back is a no-op here (the host consumes it). */
export function AnalyzingScreen({ activeSession, onRetry, onContinueInBackground, onSkipKeepTranscript }: {
  activeSession: ActiveSessionState; onRetry: () => void; onContinueInBackground: () => void; onSkipKeepTranscript: () => void
}) {
  const t = useT()
  const hasError = activeSession.error != null
  const stage = activeSession.analysisStage
  return (
    <main className="live-analyzing" aria-live="polite">
      <p className="live-analyzing__emoji" aria-hidden="true">{hasError ? '⚠️' : '🧠'}</p>
      <h1 className="type-headline-small live-extrabold live-center">{hasError ? t("Couldn't finish analyzing") : t('Analyzing your conversation')}</h1>
      <p className="type-label-small live-muted live-center">{hasError ? activeSession.error ?? '' : t('Usually under a minute; longer conversations may take more time')}</p>
      <Card className="live-analyzing__steps">
        <ul className="live-steps">
          <AnalyzingStepRow label={t('Transcript saved to your device')} done />
          <AnalyzingStepRow label={t('Fluency metrics computed')} done />
          <AnalyzingStepRow label={t('Scoring & corrections…')}
            done={!hasError && stage === FeedbackAnalysisStage.BUILDING_CARDS}
            inProgress={!hasError && stage === FeedbackAnalysisStage.SCORING} />
          <AnalyzingStepRow label={t('Saving your results')} done={false}
            inProgress={!hasError && stage === FeedbackAnalysisStage.BUILDING_CARDS} />
        </ul>
      </Card>
      <p className="type-label-small live-muted live-center">{t("You can't lose this session — if the app closes, it resumes from the saved transcript in History.")}</p>
      {hasError && <Button onClick={onRetry}>{t('Retry analysis')}</Button>}
      {!hasError && (
        <>
          <OutlinedButton fullWidth onClick={onContinueInBackground}>{t('Continue in background')}</OutlinedButton>
          <p className="type-label-small live-muted live-center">{t("We'll notify you when feedback is ready. You can review it later in History.")}</p>
        </>
      )}
      <TextButton onClick={onSkipKeepTranscript} className="live-text-12">{t('Skip analysis (keep transcript)')}</TextButton>
    </main>
  )
}

// @android EndSessionSheet
/** The single exit affordance: analyze (primary), keep talking, or the quiet discard. */
export function EndSessionSheet({ onDismiss, onFinishAndAnalyze, onKeepTalking, onDiscard }: {
  onDismiss: () => void; onFinishAndAnalyze: () => void; onKeepTalking: () => void; onDiscard: () => void
}) {
  const t = useT()
  return (
    <ModalBottomSheet onDismissRequest={onDismiss} ariaLabel={t('Finish and get your feedback')} className="live-sheet live-sheet--end">
      <p className="live-end__eyebrow">{t('END SESSION?')}</p>
      <h2 className="type-title-large live-extrabold">{t('Finish and get your feedback')}</h2>
      <p className="type-body-small live-muted">{t('Your conversation will be analyzed — scores, corrections, and SRS cards take ~20 seconds to generate.')}</p>
      <Button fullWidth onClick={onFinishAndAnalyze}>{'✓ ' + t('Finish & analyze')}</Button>
      <OutlinedButton fullWidth onClick={onKeepTalking}>{t('Keep talking')}</OutlinedButton>
      <TextButton fullWidth onClick={onDiscard} className="live-end__discard">{t('Discard without analyzing')}</TextButton>
    </ModalBottomSheet>
  )
}
