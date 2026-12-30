import { PeAtlasLinks } from '@/app/screens/atlas/PeAtlasScreen'
// Port of ui/screens/FeedbackScreen.kt (FEEDBACK.md): the single post-session report. Section
// order, default expansion, banner queue, copy and thresholds follow the Kotlin source at d014394.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  AssistChip, Button, CircularProgressIndicator, FilterChip, HorizontalDivider, IconButton,
  LinearProgressIndicator, OutlinedButton, OutlinedTextField, Slider, TextButton, TopAppBar,
} from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { useT } from '@/i18n'
import { useFlow } from '@/state/useFlow'
import type { MainViewModel } from '@/state/MainViewModel'
import { JSONObject } from '@/lib/orgjson'
import { ktIsBlank, roundToInt } from '@/lib/kt'
import { Coach } from '@/domain/analysis/Coach'
import { FeedbackEngine } from '@/domain/analysis/FeedbackEngine'
import { FluencyMetrics } from '@/domain/analysis/FluencyMetrics'
import type { EverydayPhrase } from '@/domain/analysis/EverydayPhrasebook'
import { IntelligibilityOutcome } from '@/domain/analysis/IntelligibilityAssessment'
import { MutableStateFlow } from '@/state/flow'
import type { DeepClinicalReviewUiState } from '@/domain/ui/MainViewModelModels'
import { LearningRoadmap, type PracticePlanCard } from '@/domain/analysis/LearningRoadmap'
import { MisconceptionReview, misconceptionFindingKey, misconceptionFindingToJson, type MisconceptionFinding } from '@/domain/analysis/MisconceptionReview'
import { MyPhrasebook } from '@/domain/analysis/MyPhrasebook'
import { PronunciationEngine } from '@/domain/analysis/PronunciationEngine'
import { RedoEngine, type RedoTarget } from '@/domain/analysis/RedoEngine'
import { SessionFeeling, type ReflectionPromptReason } from '@/domain/analysis/SessionReflection'
import type { SpeakingJudgment } from '@/domain/analysis/SpeakingAttemptJudge'
import { Telemetry } from '@/domain/analysis/Telemetry'
import { formatSoapForDisplay } from '@/domain/ui/SoapNoteFormatter'
import { CorrectionDecision, type EvaluationResult, type SrsCorrection } from '@/domain/ui/MainViewModelModels'
import { InfoBanner } from '@/app/screens/onboarding/CoachDialogs'
import { AttemptPanel } from '@/app/screens/shared/AttemptPanel'
import { KeepExpressionButton, OpenBookUsedBadge, PhrasebookRecapCard } from '@/app/screens/shared/PracticeAids'
import { FeedbackAccordionCard, FeedbackSubBlock, useFeedbackExpansion, type FeedbackExpansionState } from './FeedbackLayout'
import { useClipLookups, useFeedbackPlatform } from './FeedbackPlatform'
import { NursingScorecardContent } from './NursingScorecardCard'
import { PlayableTranscript, SoapNoteText } from './TranscriptAudioUi'
import {
  CORRECTION_PREVIEW_COUNT, FeedbackSection, activeFeedbackBanner, clinicalHeadline, correctionTriageStats,
  correctionsHeadline, deliveryHeadline, evidenceConfidence, feedbackSections, format1, orderCorrectionsByImpact,
  overallScoreOf, overviewHeadline, parseBlindFeedbackObservations, parseChecklistResults, parseStringArray,
  practiceCtaSection, reflectHeadline, reflectionPlanFor, transcriptTurns, type BlindFeedbackObservation,
  type ChecklistFeedbackItem, type ShadowingFeedbackItem,
} from './feedbackModel'
import './feedback.css'

type Judge = ((target: string, pcm: Uint8Array) => Promise<SpeakingJudgment | null>) | null
interface Speech { ttsReady: boolean; speak: (text: string) => void }

export interface FeedbackScreenProps {
  viewModel: MainViewModel
  evaluation: EvaluationResult
  onNavigateBack: () => void
  onNavigateToDebrief: () => void
  onPresentToAttending?: (() => void) | null
  onOpenPhraseDrill?: ((phrases: EverydayPhrase[]) => void) | null
}

// @android FeedbackScreen
export function FeedbackScreen({ viewModel: vm, evaluation, onNavigateBack, onNavigateToDebrief, onPresentToAttending, onOpenPhraseDrill }: FeedbackScreenProps) {
  const t = useT()
  const platform = useFeedbackPlatform()
  const everyday = evaluation.analysisDomain.toLowerCase() === 'everyday'
  const sections = useMemo(() => feedbackSections(everyday), [everyday])
  const transcript = useFlow(vm.lastCompletedTranscript)
  const openBookAids = useFlow(vm.lastCompletedOpenBookAids)
  const phrasebookAids = useFlow(vm.lastCompletedPhrasebookAids)
  const presentationLaunch = useFlow(vm.lastCompletedPresentationLaunch)
  const examManeuvers = useFlow(vm.lastCompletedExamManeuvers)
  const analysisBackend = useFlow(vm.analysisBackend)
  const audioClips = useFlow(vm.lastCompletedAudioClips)
  const correctionDecisions = useFlow(vm.correctionDecisions)
  const sessionReflection = useFlow(vm.sessionReflection)
  const voiceBackend = useFlow(vm.voiceBackend)
  const acceptedCorrections = useMemo(
    () => evaluation.corrections.filter((c) => correctionDecisions.get(c.decisionKey()) === CorrectionDecision.ACCEPTED),
    [evaluation, correctionDecisions])
  const expansion = useFeedbackExpansion(`${everyday}`)

  useEffect(() => { vm.prepareSessionReflection() }, [vm, evaluation])
  useEffect(() => { if (sessionReflection.autoPromptReason != null) expansion.expand(FeedbackSection.REFLECT) }, [sessionReflection.autoPromptReason]) // eslint-disable-line react-hooks/exhaustive-deps

  const [csvExportStatus, setCsvExportStatus] = useState<string | null>(null)
  const [selfAssessmentSaved, setSelfAssessmentSaved] = useState(false)
  // Hoisted beside `selfAssessmentSaved` (ODDITY FB-7): collapsing/scrolling keeps them.
  const [selfValues, setSelfValues] = useState<ReadonlyMap<string, number>>(new Map())
  const [selfDelta, setSelfDelta] = useState<ReadonlyMap<string, number>>(new Map())
  const [soapSaved, setSoapSaved] = useState(false)
  const [showAiReportDialog, setShowAiReportDialog] = useState(false)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    setSelfAssessmentSaved(false); setSelfValues(new Map()); setSelfDelta(new Map()); setSoapSaved(false); setShowAiReportDialog(false)
  }, [evaluation])
  useEffect(() => { if (!copied) return; const id = setTimeout(() => setCopied(false), 2000); return () => clearTimeout(id) }, [copied])

  const checklistItems = useMemo(() => parseChecklistResults(evaluation.checklistResultsJson), [evaluation.checklistResultsJson])
  const empathyMarkers = useMemo(() => parseStringArray(evaluation.empathyMarkersJson), [evaluation.empathyMarkersJson])
  const shadowingItems: ShadowingFeedbackItem[] = useMemo(
    () => acceptedCorrections.slice(0, 5).map((c) => ({ original: c.original, target: c.corrected, focus: c.explanation })), [acceptedCorrections])
  const cardCount = acceptedCorrections.length
  const practicePlan = useMemo(() => evaluation.evaluationLocked ? [] : LearningRoadmap.buildPostSessionPracticePlan({
    everyday,
    correctionCount: evaluation.corrections.length,
    communicationFluency: evaluation.fluencyScore,
    wpm: evaluation.fluencyMetrics?.wordsPerMinute ?? (evaluation.wpm > 0 ? evaluation.wpm : null),
    fillerDensity: evaluation.fluencyMetrics?.fillerDensity ?? evaluation.fillerRate,
    medicalAccuracy: everyday ? null : evaluation.medicalAccuracy,
    clinicalReasoning: everyday ? null : evaluation.clinicalReasoning,
    professionalism: everyday ? null : evaluation.professionalism,
    naturalness: everyday ? evaluation.grammarScore : null,
    interaction: everyday ? evaluation.medicalAccuracy : null,
    comprehensionRepair: everyday ? evaluation.clinicalReasoning : null,
    caseName: evaluation.caseName,
  }), [evaluation, everyday])

  const tts = platform.useTts()
  const speech: Speech = { ttsReady: tts.ready, speak: (text) => tts.speak(text) }
  const judgeAvailable = useMemo(() => vm.isSpeakingJudgeAvailable(), [vm, evaluation]) // eslint-disable-line react-hooks/exhaustive-deps
  const judgeAttempt: Judge = judgeAvailable ? (target, pcm) => vm.judgeSpeakingAttempt(target, pcm) : null
  const redoTargets = useMemo(() => evaluation.evaluationLocked ? [] : RedoEngine.selectRedoTargets(
    acceptedCorrections.map((c) => ({ original: c.original, corrected: c.corrected, explanation: c.explanation, category: c.category }))),
  [evaluation, acceptedCorrections])
  const redoJudge = judgeAvailable
    ? (target: RedoTarget, pcm: Uint8Array) => vm.judgeRedoAttempt(target.corrected, target.original, pcm, 16_000, target.explanation)
    : null

  const isLiveSession = !['demo', 'mock'].includes(voiceBackend)
  const presentationShown = presentationLaunch != null && onPresentToAttending != null
  useEffect(() => {
    if (presentationShown) Telemetry.track('team_communication_exposed', { surface: 'feedback', task: 'attending_presentation' })
  }, [presentationLaunch?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // One banner per visit, decided once; dismissing never promotes the next (FL:86, FS:272).
  const [bannerForThisVisit] = useState(() => activeFeedbackBanner(
    !vm.isCoachPrimerSeen(Coach.KEY_FEEDBACK_EXPLAINER),
    isLiveSession && !evaluation.evaluationLocked && !vm.isCoachPrimerSeen(Coach.KEY_FIRST_COST_PRIMER),
    isLiveSession && !vm.isCoachPrimerSeen(Coach.KEY_REMINDER_OPTIN)))
  const [bannerDismissed, setBannerDismissed] = useState(false)
  const [reminderScheduled, setReminderScheduled] = useState(false)
  const activeBanner = bannerDismissed ? null : bannerForThisVisit
  useEffect(() => {
    if (bannerForThisVisit === 'EXPLAINER') vm.markCoachPrimerSeen(Coach.KEY_FEEDBACK_EXPLAINER)
    else if (bannerForThisVisit === 'COST_PRIMER') vm.markCoachPrimerSeen(Coach.KEY_FIRST_COST_PRIMER)
  }, [bannerForThisVisit, vm])
  const dismissReminderOptin = () => { vm.markCoachPrimerSeen(Coach.KEY_REMINDER_OPTIN); setBannerDismissed(true) }
  const onReminderOptIn = async () => {
    const granted = await platform.requestReminderPermission()
    // ~20 hours out lands the nudge around the same time next day (FS:299).
    if (!granted || !platform.scheduleReminder(20 * 60 * 60 * 1000, t('early.reminder_notification_title'), t('early.reminder_notification_body'), vm.feedbackSettings())) {
      dismissReminderOptin()
      return
    }
    vm.markCoachPrimerSeen(Coach.KEY_REMINDER_OPTIN)
    vm.setPracticeReminderEnabled(true)
    setReminderScheduled(true)
    setBannerDismissed(true)
  }

  const triageStats = useMemo(() => correctionTriageStats(evaluation.corrections, correctionDecisions), [evaluation, correctionDecisions])
  const expandLabel = t('feedback.section_expand')
  const collapseLabel = t('feedback.section_collapse')

  const headlineOf = (section: FeedbackSection): string => {
    switch (section) {
      case FeedbackSection.OVERVIEW: return overviewHeadline(evaluation, everyday, t)
      case FeedbackSection.FIX: return correctionsHeadline(triageStats, evaluation.evaluationLocked, t)
      case FeedbackSection.DELIVERY: return deliveryHeadline(evaluation.fluencyMetrics, evaluation.intelligibility)
      case FeedbackSection.REFLECT: return reflectHeadline(practicePlan.length, selfAssessmentSaved, t)
      case FeedbackSection.TRANSCRIPT: return t('feedback.headline_transcript').replace('{n}', String(transcript.length))
      default: return clinicalHeadline(checklistItems, soapSaved, t)
    }
  }

  const exportCsv = async () => {
    const file = await vm.exportLastSessionCsv()
    if (file == null) { setCsvExportStatus('No cards were available to export.'); return }
    try { await platform.shareCsv(file) } catch { /* share sheet dismissed */ }
    setCsvExportStatus('CSV file ready.')
  }

  const bodyOf = (section: FeedbackSection): ReactNode => {
    switch (section) {
      case FeedbackSection.OVERVIEW:
        return (
          <>
            {!evaluation.evaluationLocked && <NursingScorecardContent scorecardJson={evaluation.nursingScorecardJson} />}
            <SummaryFeedbackContent evaluation={evaluation} everyday={everyday} cardCount={cardCount} acceptedCorrections={acceptedCorrections} />
            <HorizontalDivider />
            <ScoresContent evaluation={evaluation} everyday={everyday} />
          </>
        )
      case FeedbackSection.FIX:
        return (
          <FixGroupContent vm={vm} evaluation={evaluation} everyday={everyday} cardCount={cardCount} exportStatus={csvExportStatus}
            speech={speech} shadowingItems={shadowingItems} judgeAttempt={judgeAttempt} redoTargets={redoTargets} redoJudge={redoJudge}
            expandLabel={expandLabel} collapseLabel={collapseLabel}
            onRedoResult={(target, pass) => vm.applySpokenRedoResult(target.original, target.corrected, target.category, pass)}
            onExportCsv={() => { void exportCsv() }} />
        )
      case FeedbackSection.DELIVERY:
        return (
          <>
            <FluencyContent evaluation={evaluation} />
            <HorizontalDivider />
            <IntelligibilityContent evaluation={evaluation} everyday={everyday} speech={speech} judgeAttempt={judgeAttempt} />
          </>
        )
      case FeedbackSection.REFLECT:
        return (
          <>
            {!evaluation.evaluationLocked && (
              <SessionReflectionBlock promptReason={sessionReflection.autoPromptReason} selectedFeeling={sessionReflection.selectedFeeling}
                practicePlan={practicePlan} onSelectFeeling={(f) => vm.submitSessionFeeling(f)} onSelectSection={(s) => expansion.expand(s)}
                onPracticeNow={onNavigateToDebrief} expandLabel={expandLabel} collapseLabel={collapseLabel} />
            )}
            <NextPracticeContent locked={evaluation.evaluationLocked} practicePlan={practicePlan} onSelectSection={(s) => expansion.expand(s)} onPracticeNow={onNavigateToDebrief} />
            <SelfAssessmentBlock vm={vm} evaluation={evaluation} everyday={everyday} saved={selfAssessmentSaved} onSavedChange={setSelfAssessmentSaved}
              values={selfValues} onValuesChange={setSelfValues} delta={selfDelta} onDeltaChange={setSelfDelta} expandLabel={expandLabel} collapseLabel={collapseLabel} />
          </>
        )
      case FeedbackSection.TRANSCRIPT:
        return <TranscriptContent transcript={transcript} audioClips={audioClips} onCopied={() => setCopied(true)} />
      default:
        return (
          <>
            <MisconceptionReviewBlock vm={vm} evaluation={evaluation} allowDeepReview />
            <ChecklistContent evaluation={evaluation} checklistItems={checklistItems} empathyMarkers={empathyMarkers} />
            <PeAtlasLinks maneuvers={examManeuvers} lang="en" title={t('Physical exam techniques in this case')} />
            <SoapBlock vm={vm} evaluation={evaluation} saved={soapSaved} onSavedChange={setSoapSaved} expandLabel={expandLabel} collapseLabel={collapseLabel} />
          </>
        )
    }
  }

  const reportVisible = platform.aiReportEndpoint.trim() !== '' && !evaluation.evaluationLocked && !ktIsBlank(evaluation.summaryFeedback)

  return (
    <div className="fb-root" data-testid="feedback-screen">
      <TopAppBar
        title={t('Session Feedback')}
        navigationIcon={<IconButton icon="ArrowBack" contentDescription={t('Back')} autoMirrored onClick={onNavigateBack} />}
      />
      <main className="fb-list">
        {!ktIsBlank(evaluation.caseName) && <h1 className="type-title-large fb-bold fb-case-name" data-testid="case-name">{evaluation.caseName}</h1>}
        {presentationShown && (
          <section className="fb-attending" aria-label={t('Start attending presentation')}>
            <p className="type-title-medium fb-extrabold">
              {presentationLaunch.plannedContinuation ? t('Continue the full clinical loop') : t('Next step: present this patient')}
            </p>
            <p className="type-body-medium">{t('Give a focused 60-90 second presentation. The attending already has the patient ground truth and will probe omissions, reasoning, and your plan.')}</p>
            <Button fullWidth icon="RecordVoiceOver" onClick={() => {
              Telemetry.track('team_communication_started', { surface: 'feedback', task: 'attending_presentation' })
              onPresentToAttending?.()
            }}>{t('Start attending presentation')}</Button>
          </section>
        )}
        <OpenBookUsedBadge aids={openBookAids} />
        <PhrasebookRecapCard aids={phrasebookAids} onOpenDrill={phrasebookAids != null && phrasebookAids.unused.length > 0 ? onOpenPhraseDrill : null} />
        {reportVisible && <OutlinedButton fullWidth icon="Flag" onClick={() => setShowAiReportDialog(true)}>{t('ai_report.feedback_action')}</OutlinedButton>}
        <div data-testid="banner-slot">
          {reminderScheduled
            ? <InfoBanner text={t('early.reminder_scheduled')} onDismiss={() => setReminderScheduled(false)} />
            : activeBanner === 'EXPLAINER' ? <InfoBanner text={t(Coach.FEEDBACK_EXPLAINER_KEY)} onDismiss={() => setBannerDismissed(true)} />
              : activeBanner === 'COST_PRIMER' ? <InfoBanner text={t('early.cost_primer')} onDismiss={() => setBannerDismissed(true)} />
                : activeBanner === 'REMINDER_OPTIN' ? <ReminderOptInCard title={t('early.reminder_title')} body={t('early.reminder_body')}
                  optInLabel={t('early.reminder_optin')} declineLabel={t('early.reminder_decline')} onOptIn={() => { void onReminderOptIn() }} onDecline={dismissReminderOptin} />
                  : null}
        </div>
        {sections.map((section) => (
          <FeedbackAccordionCard key={section.name} title={t(section.labelKey)} headline={headlineOf(section)}
            expanded={expansion.isExpanded(section)} onToggle={() => expansion.toggle(section)} expandLabel={expandLabel} collapseLabel={collapseLabel}>
            {bodyOf(section)}
          </FeedbackAccordionCard>
        ))}
        {!evaluation.evaluationLocked && (
          <Button fullWidth onClick={onNavigateToDebrief}>{everyday ? t('Practice with the English Coach') : t('Practice with the Speaking Tutor')}</Button>
        )}
        <OutlinedButton fullWidth onClick={onNavigateBack}>{t('Exit feedback')}</OutlinedButton>
      </main>
      {copied && <div className="fb-toast type-body-medium" role="status">{t('feedback.transcript_copied')}</div>}
      {platform.aiReportEndpoint.trim() !== '' && showAiReportDialog && platform.renderAiReportDialog?.({
        aiResponse: evaluation.summaryFeedback, surface: 'feedback_summary', provider: analysisBackend, model: vm.getModelForBackend(analysisBackend),
      }, () => setShowAiReportDialog(false))}
    </div>
  )
}

// @android TranscriptContent
function TranscriptContent({ transcript, audioClips, onCopied }: {
  transcript: readonly (readonly [string, string])[]; audioClips: ReadonlyMap<number, { path: string; durationMs: number }>; onCopied: () => void
}) {
  const t = useT()
  return (
    <>
      <p className="type-body-small fb-muted">{t('feedback.transcript_saved_note')}</p>
      <p className="fb-note-box type-body-small">{t('feedback.audio_saved_note')}</p>
      {transcript.length === 0
        ? <p>{t('feedback.no_transcript')}</p>
        : <PlayableTranscript turns={transcriptTurns(transcript, audioClips)} onCopied={onCopied} />}
    </>
  )
}

// @android LockedFeedbackPanel
function LockedFeedbackPanel({ message }: { message: string }) {
  const t = useT()
  return (
    <div className="fb-locked" data-testid="locked-panel">
      <Icon name="Lock" contentDescription={null} tint="var(--color-primary)" />
      <div className="fb-col fb-gap-4">
        <span className="fb-bold">{t('AI feedback is locked')}</span>
        <span className="type-body-small fb-muted">{message}</span>
      </div>
    </div>
  )
}

// @android evidenceConfidenceBadgeStyle
/** (background, foreground, icon-text) — colour is never the only signal. */
function evidenceConfidenceBadgeStyle(reliability: string, t: (k: string) => string): [string, string, string] {
  switch (reliability.toUpperCase()) {
    case 'LOW': return ['var(--palette-danger-container)', 'var(--palette-danger-red-strong)', `⚠ ${t('feedback.evidence_confidence_low')}`]
    case 'MEDIUM': return ['var(--literal-feedback-evidence-medium-container)', 'var(--literal-feedback-evidence-medium-content)', `~ ${t('feedback.evidence_confidence_medium')}`]
    default: return ['var(--literal-feedback-evidence-high-container)', 'var(--palette-success-green-strong)', `✓ ${t('feedback.evidence_confidence_high')}`]
  }
}

// @android SummaryFeedbackContent
export function SummaryFeedbackContent({ evaluation, everyday, cardCount, acceptedCorrections }: {
  evaluation: EvaluationResult; everyday: boolean; cardCount: number; acceptedCorrections: readonly SrsCorrection[]
}) {
  const t = useT()
  const first = acceptedCorrections[0]
  let hero: ReactNode
  if (evaluation.evaluationLocked) {
    hero = <AssistChip label={t('demo.locked_title')} leadingIcon="Lock" onClick={() => {}} />
  } else {
    const badge = evaluation.reliabilityBadge
    const confidence = evidenceConfidence(evaluation)
    const rawWords = badge?.get('user_word_count')
    const wordCount = typeof rawWords === 'number' ? Math.trunc(rawWords) : evaluation.fluencyMetrics?.userWordCount ?? evaluation.wordCount
    const [bg, fg, text] = evidenceConfidenceBadgeStyle(confidence, t)
    hero = (
      <>
        <div className="fb-row fb-between">
          <span className="type-label-small fb-bold fb-primary">{t('OVERALL')}</span>
          <span className="fb-badge type-label-small fb-bold" style={{ background: bg, color: fg }} data-testid="evidence-badge">{`${text} · ${wordCount} words`}</span>
        </div>
        <div className="fb-row fb-gap-6 fb-bottom">
          <span className="fb-overall" data-testid="overall-score">{overallScoreOf(evaluation, everyday)}</span>
          <span className="type-body-medium fb-muted fb-lines-1 fb-pb-4">{`/ 100${ktIsBlank(evaluation.caseName) ? '' : ` · ${evaluation.caseName}`}`}</span>
        </div>
      </>
    )
  }
  return (
    <>
      {hero}
      <p className="type-body-large" data-testid="summary">{ktIsBlank(evaluation.summaryFeedback) ? t('feedback.no_summary') : evaluation.summaryFeedback}</p>
      {first != null && (
        <div className="fb-fix-first" data-testid="fix-first">
          <span className="fb-bold fb-fix-first__label">{t('★ FIX THIS FIRST')}</span>
          <span className="type-body-small fb-fix-first__body">{ktIsBlank(first.explanation) ? `Say it like this: "${first.corrected}"` : first.explanation}</span>
        </div>
      )}
      {!evaluation.evaluationLocked && cardCount > 0 && (
        <p className="type-body-small fb-muted">{t('feedback.cards_generated').replace('{n}', String(cardCount))}</p>
      )}
    </>
  )
}

// @android SessionReflectionBlock
function SessionReflectionBlock({ promptReason, selectedFeeling, practicePlan, onSelectFeeling, onSelectSection, onPracticeNow, expandLabel, collapseLabel }: {
  promptReason: ReflectionPromptReason | null; selectedFeeling: SessionFeeling | null; practicePlan: readonly PracticePlanCard[]
  onSelectFeeling: (f: SessionFeeling) => void; onSelectSection: (s: FeedbackSection) => void; onPracticeNow: () => void
  expandLabel: string; collapseLabel: string
}) {
  const t = useT()
  const [expanded, setExpanded] = useState(false)
  useEffect(() => { if (promptReason != null) setExpanded(true) }, [promptReason])
  const labels: [SessionFeeling, string][] = [
    [SessionFeeling.STUCK, t('reflection.feeling_stuck')],
    [SessionFeeling.EFFORTFUL, t('reflection.feeling_effortful')],
    [SessionFeeling.COMFORTABLE, t('reflection.feeling_comfortable')],
  ]
  const feelingLabel = selectedFeeling == null ? t('reflection.optional') : labels.find(([f]) => f.name === selectedFeeling.name)![1]
  const question = promptReason == null ? t('reflection.question_general')
    : promptReason.name === 'RETRY' ? t('reflection.question_retry')
      : promptReason.name === 'NEW_MODE' ? t('reflection.question_new_mode') : t('reflection.question_shift')
  const recommendation = selectedFeeling == null ? null : reflectionPlanFor(selectedFeeling, practicePlan)
  return (
    <FeedbackSubBlock title={t('reflection.title')} headline={feelingLabel} expanded={expanded} onToggle={() => setExpanded(!expanded)} expandLabel={expandLabel} collapseLabel={collapseLabel}>
      <p className="fb-semibold">{question}</p>
      <p className="type-body-small fb-muted">{t('reflection.local_note')}</p>
      {labels.map(([feeling, label]) => (
        <FilterChip key={feeling.name} className="fb-full" selected={selectedFeeling?.name === feeling.name} label={label}
          leadingIcon={selectedFeeling?.name === feeling.name ? 'CheckCircle' : undefined} onClick={() => onSelectFeeling(feeling)} />
      ))}
      {recommendation != null && (
        <div className="fb-next-step" data-testid="next-step">
          <span className="fb-bold">{t('reflection.next_step')}</span>
          <span className="fb-semibold">{recommendation.title}</span>
          <span className="type-body-small fb-muted">{recommendation.target}</span>
          <Button fullWidth onClick={() => { const s = practiceCtaSection(recommendation.cta); if (s != null) onSelectSection(s); else onPracticeNow() }}>{recommendation.cta}</Button>
        </div>
      )}
    </FeedbackSubBlock>
  )
}

// @android NextPracticeContent
function NextPracticeContent({ locked, practicePlan, onSelectSection, onPracticeNow }: {
  locked: boolean; practicePlan: readonly PracticePlanCard[]; onSelectSection: (s: FeedbackSection) => void; onPracticeNow: () => void
}) {
  const t = useT()
  const [showAllPlans, setShowAllPlans] = useState(false)
  // The empty-plan text is unreachable (plan pads to ≥ 3 cards) and not ported (ODDITY FB-5).
  const visible = showAllPlans ? practicePlan : practicePlan.slice(0, 2)
  return (
    <>
      <p className="fb-semibold">{t('feedback.next_practice_tab')}</p>
      {locked ? <LockedFeedbackPanel message={t('demo.locked_next')} /> : (
        <>
          {visible.map((card, i) => (
            <button key={i} type="button" className="fb-plan-card" data-testid="plan-card"
              onClick={() => { const s = practiceCtaSection(card.cta); if (s != null) onSelectSection(s); else onPracticeNow() }}>
              <span className="fb-bold">{card.title}</span>
              <span className="type-body-small">{card.target}</span>
              <span className="type-body-small fb-muted">{card.reason}</span>
              <span className="type-label-medium fb-primary fb-medium">{`→ ${card.cta}`}</span>
            </button>
          ))}
          {practicePlan.length > visible.length
            ? <TextButton onClick={() => setShowAllPlans(true)}>{t('feedback.show_more_plans').replace('{n}', String(practicePlan.length - visible.length))}</TextButton>
            : showAllPlans && practicePlan.length > 2 ? <TextButton onClick={() => setShowAllPlans(false)}>{t('feedback.show_fewer')}</TextButton> : null}
        </>
      )}
    </>
  )
}

// @android ScoresContent
export function ScoresContent({ evaluation, everyday }: { evaluation: EvaluationResult; everyday: boolean }) {
  const t = useT()
  if (evaluation.evaluationLocked) return <LockedFeedbackPanel message={t(everyday ? 'demo.locked_scores_everyday' : 'demo.locked_scores')} />
  const rows = (items: [string, number][]) => items.map(([label, score]) => <ScoreMetric key={label} label={t(label)} score={score} />)
  let body: ReactNode
  if (everyday) {
    body = rows([['Naturalness', evaluation.grammarScore], ['Interaction', evaluation.medicalAccuracy], ['Comprehension & Repair', evaluation.clinicalReasoning], ['Fluency', evaluation.fluencyScore]])
  } else {
    const nursing = evaluation.nursingScorecardJson.includes('"framework"')
    body = (
      <>
        <p className="type-label-medium fb-bold fb-primary">{t('How you communicated in English')}</p>
        {rows([['Grammar & Expression', evaluation.grammarScore], ['Fluency', evaluation.fluencyScore], ['Rapport & Professionalism', evaluation.professionalism]])}
        <HorizontalDivider className="fb-divider-v4" />
        {nursing ? (
          <>
            <p className="type-label-medium fb-bold fb-primary">{t('How you did the nursing task')}</p>
            {rows([['Accuracy of what you conveyed', evaluation.medicalAccuracy], ['Nursing judgement & structure', evaluation.clinicalReasoning]])}
          </>
        ) : (
          <>
            <p className="type-label-medium fb-muted">{t('Clinical realism — context only, not your English grade')}</p>
            {rows([['Medical Accuracy', evaluation.medicalAccuracy], ['Clinical Reasoning', evaluation.clinicalReasoning]])}
          </>
        )}
      </>
    )
  }
  // Same source order as the Overview badge and headline (ODDITY FB-4).
  const level = evaluation.reliabilityBadge?.get('confidence')
  const confidenceLevel = (typeof level === 'string' ? level : evaluation.reliability).toUpperCase()
  const evidence = confidenceLevel === 'HIGH' ? t('feedback.evidence_confidence_high') : confidenceLevel === 'LOW' ? t('feedback.evidence_confidence_low') : t('feedback.evidence_confidence_medium')
  return (
    <>
      {body}
      <p className="type-label-medium fb-muted" data-testid="evidence-line">{`${t('Evidence confidence')}: ${evidence}`}</p>
    </>
  )
}

// @android ScoreMetric
function ScoreMetric({ label, score }: { label: string; score: number }) {
  return (
    <div className="fb-col fb-gap-4" data-testid="score-metric">
      <div className="fb-row fb-between"><span>{label}</span><span className="fb-bold">{`${roundToInt(score)}/100`}</span></div>
      <LinearProgressIndicator progress={Math.min(100, Math.max(0, score)) / 100} ariaLabel={label} />
    </div>
  )
}

interface SelfMetric { key: string; label: string }

// @android SelfAssessmentBlock
function SelfAssessmentBlock(props: {
  vm: MainViewModel; evaluation: EvaluationResult; everyday: boolean; saved: boolean; onSavedChange: (v: boolean) => void
  values: ReadonlyMap<string, number>; onValuesChange: (v: ReadonlyMap<string, number>) => void
  delta: ReadonlyMap<string, number>; onDeltaChange: (d: ReadonlyMap<string, number>) => void; expandLabel: string; collapseLabel: string
}) {
  const t = useT()
  const [expanded, setExpanded] = useState(false)
  return (
    <FeedbackSubBlock title={t('feedback.self_assessment_tab')} headline={props.saved ? t('feedback.headline_self_done') : t('feedback.optional_now')}
      expanded={expanded} onToggle={() => setExpanded(!expanded)} expandLabel={props.expandLabel} collapseLabel={props.collapseLabel}>
      <SelfAssessmentContent {...props} />
    </FeedbackSubBlock>
  )
}

// @android SelfAssessmentContent
function SelfAssessmentContent({ vm, evaluation, everyday, saved, onSavedChange, values, onValuesChange, delta, onDeltaChange }: {
  vm: MainViewModel; evaluation: EvaluationResult; everyday: boolean; saved: boolean; onSavedChange: (v: boolean) => void
  values: ReadonlyMap<string, number>; onValuesChange: (v: ReadonlyMap<string, number>) => void
  delta: ReadonlyMap<string, number>; onDeltaChange: (d: ReadonlyMap<string, number>) => void
}) {
  const t = useT()
  const metrics: SelfMetric[] = everyday
    ? [{ key: 'naturalness', label: t('Naturalness') }, { key: 'interaction', label: t('Interaction') }, { key: 'comprehension_repair', label: t('Comprehension & Repair') }, { key: 'fluency', label: t('Fluency') }]
    : [{ key: 'grammar', label: t('Grammar') }, { key: 'medical_accuracy', label: t('Medical Accuracy') }, { key: 'clinical_reasoning', label: t('Clinical Reasoning') }, { key: 'professionalism', label: t('Professionalism') }, { key: 'communication_fluency', label: t('Fluency') }]
  const aiScores = new Map<string, number>(everyday
    ? [['naturalness', evaluation.grammarScore], ['interaction', evaluation.medicalAccuracy], ['comprehension_repair', evaluation.clinicalReasoning], ['fluency', evaluation.fluencyScore]]
    : [['grammar', evaluation.grammarScore], ['medical_accuracy', evaluation.medicalAccuracy], ['clinical_reasoning', evaluation.clinicalReasoning], ['professionalism', evaluation.professionalism], ['communication_fluency', evaluation.fluencyScore]])
  const valueOf = (key: string) => values.get(key) ?? 50
  return (
    <>
      <p className="fb-semibold">{t('feedback.self_assessment_q')}</p>
      <p className="type-body-small fb-muted">{t("Rate each dimension from 0 (needs work) to 100 (excellent), then compare with the AI's scores.")}</p>
      {evaluation.evaluationLocked && <p className="type-body-small fb-muted">{t('Your ratings can still be saved; an AI comparison is unavailable for this session.')}</p>}
      {metrics.map((m) => (
        <div key={m.key} className="fb-col">
          <div className="fb-row fb-between"><span>{m.label}</span><span className="fb-bold">{roundToInt(valueOf(m.key))}</span></div>
          <Slider value={valueOf(m.key)} valueRange={[0, 100]} steps={99} ariaLabel={m.label}
            onValueChange={(v) => { onValuesChange(new Map(values).set(m.key, v)); onSavedChange(false) }} />
        </div>
      ))}
      <Button fullWidth onClick={() => {
        const selfScores = new Map(metrics.map((m) => [m.key, valueOf(m.key)] as const))
        vm.saveSelfAssessment(selfScores, everyday)
        onDeltaChange(evaluation.evaluationLocked ? new Map() : FeedbackEngine.computeSelfDelta(aiScores, selfScores))
        onSavedChange(true)
      }}>{t('feedback.submit_self_assessment')}</Button>
      {saved && <p className="fb-primary">{t('Self-assessment saved.')}</p>}
      {saved && delta.size > 0 && (
        <>
          <HorizontalDivider />
          <p className="fb-bold">{t('You vs. the AI')}</p>
          <p className="type-body-small fb-muted">{t('A positive gap means the AI scored you higher than you scored yourself.')}</p>
          {[...delta].map(([key, d]) => (
            <SelfDeltaRow key={key} label={metrics.find((m) => m.key === key)?.label ?? key} ai={aiScores.get(key) ?? 0} self={valueOf(key)} delta={d} />
          ))}
        </>
      )}
    </>
  )
}

// @android SelfDeltaRow
export function SelfDeltaRow({ label, ai, self, delta }: { label: string; ai: number; self: number; delta: number }) {
  const gapColor = Math.abs(delta) < 5 ? 'var(--color-primary)' : delta > 0 ? 'var(--color-tertiary)' : 'var(--color-error)'
  return (
    <div className="fb-delta-row" data-testid="delta-row">
      <span className="fb-grow">{label}</span>
      <span className="type-body-small fb-muted">{`you ${roundToInt(self)} · AI ${roundToInt(ai)}`}</span>
      <span className="fb-bold fb-ml-10" style={{ color: gapColor }} data-testid="delta-value">{`${delta > 0 ? '+' : ''}${roundToInt(delta)}`}</span>
    </div>
  )
}

// @android FixGroupContent
function FixGroupContent({ vm, evaluation, everyday, cardCount, exportStatus, speech, shadowingItems, judgeAttempt, redoTargets, redoJudge, expandLabel, collapseLabel, onRedoResult, onExportCsv }: {
  vm: MainViewModel; evaluation: EvaluationResult; everyday: boolean; cardCount: number; exportStatus: string | null; speech: Speech
  shadowingItems: ShadowingFeedbackItem[]; judgeAttempt: Judge; redoTargets: RedoTarget[]
  redoJudge: ((target: RedoTarget, pcm: Uint8Array) => Promise<SpeakingJudgment | null>) | null
  expandLabel: string; collapseLabel: string; onRedoResult: (target: RedoTarget, pass: boolean) => void; onExportCsv: () => void
}) {
  const t = useT()
  const [shadowingExpanded, setShadowingExpanded] = useState(false)
  if (evaluation.evaluationLocked) return <LockedFeedbackPanel message={t('demo.locked_corrections')} />
  return (
    <>
      <CorrectionsContent vm={vm} evaluation={evaluation} speech={speech} />
      {redoTargets.length > 0 && <SpokenRedoPanel targets={redoTargets} speech={speech} redoJudge={redoJudge} onRedoResult={onRedoResult} />}
      {shadowingItems.length > 0 && (
        <FeedbackSubBlock title={t('feedback.shadowing_tab')} headline={t('feedback.headline_shadowing').replace('{n}', String(shadowingItems.length))}
          expanded={shadowingExpanded} onToggle={() => setShadowingExpanded(!shadowingExpanded)} expandLabel={expandLabel} collapseLabel={collapseLabel}>
          <ShadowingContent evaluation={evaluation} everyday={everyday} items={shadowingItems} speech={speech} judgeAttempt={judgeAttempt} />
        </FeedbackSubBlock>
      )}
      {cardCount > 0 && <OutlinedButton fullWidth icon="Share" onClick={onExportCsv}>{`${t('feedback.export_csv')} (${cardCount})`}</OutlinedButton>}
      {exportStatus != null && <p className="type-body-small fb-primary" data-testid="export-status">{exportStatus}</p>}
    </>
  )
}

// @android CorrectionsContent
function CorrectionsContent({ vm, evaluation, speech }: { vm: MainViewModel; evaluation: EvaluationResult; speech: Speech }) {
  const t = useT()
  const platform = useFeedbackPlatform()
  useClipLookups(platform)
  const decisions = useFlow(vm.correctionDecisions)
  const predictions = useFlow(vm.correctionPredictions)
  const myPhrasebook = useFlow(vm.myPhrasebook)
  const audioClips = useFlow(vm.lastCompletedAudioClips)
  const pronunciationAnalysisEnabled = useFlow(vm.pronunciationAnalysisEnabled)
  const nativeLanguage = useFlow(vm.nativeLanguage)
  const stats = correctionTriageStats(evaluation.corrections, decisions)
  const ordered = useMemo(() => orderCorrectionsByImpact(evaluation.corrections), [evaluation])
  const [showAll, setShowAll] = useState(false)
  const visible = showAll ? ordered : ordered.slice(0, CORRECTION_PREVIEW_COUNT)
  const player = useRef<ReturnType<typeof platform.createPlayer> | null>(null)
  const stopTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [playing, setPlaying] = useState<number | null>(null)
  useEffect(() => () => { if (stopTimer.current) clearTimeout(stopTimer.current); player.current?.pause() }, [])

  const stopPlayback = () => {
    if (stopTimer.current) clearTimeout(stopTimer.current)
    stopTimer.current = null
    player.current?.pause()
    setPlaying(null)
  }
  const playClip = (index: number, url: string, c: SrsCorrection) => {
    if (playing === index) { stopPlayback(); return }
    if (stopTimer.current) clearTimeout(stopTimer.current)
    const p = player.current ??= platform.createPlayer()
    p.pause()
    p.onended = () => setPlaying(null)
    p.onerror = () => setPlaying(null)
    p.src = url
    const startMs = c.audioStartMs ?? 0
    if (startMs > 0) p.currentTime = startMs / 1000
    setPlaying(index)
    p.play().then(() => {
      const endMs = c.audioEndMs
      if (endMs != null && endMs > startMs) {
        stopTimer.current = setTimeout(() => { player.current?.pause(); setPlaying((cur) => (cur === index ? null : cur)) }, endMs - startMs)
      }
    }, () => setPlaying(null))
  }

  const hasPronunciation = evaluation.corrections.some((c) => c.category.toLowerCase().startsWith('pronunciation'))
  return (
    <>
      {!pronunciationAnalysisEnabled && !hasPronunciation && PronunciationEngine.l1Name(nativeLanguage) !== 'unknown' && (
        <p className="fb-tertiary-box type-body-small" data-testid="pron-hint">{t('feedback.pronunciation_discovery_hint')}</p>
      )}
      {evaluation.corrections.length > 0 && (
        <>
          <p className="type-title-medium fb-bold">{t('feedback.review_lesson_title')}</p>
          <p className="type-body-small fb-muted">{t('feedback.correction_auto_note')}</p>
          <LinearProgressIndicator progress={stats.reviewed / Math.max(stats.total, 1)} ariaLabel={t('feedback.review_lesson_title')} />
          <p className="type-label-small fb-muted">{t('feedback.review_lesson_progress').replace('{done}', String(stats.reviewed)).replace('{total}', String(stats.total))}</p>
          {stats.pendingBulkAcceptable > 1 && (
            <OutlinedButton fullWidth icon="CheckCircle" onClick={() => vm.acceptAllHighConfidenceCorrections()}>
              {t('feedback.save_all_high_confidence').replace('{count}', String(stats.pendingBulkAcceptable))}
            </OutlinedButton>
          )}
        </>
      )}
      {evaluation.corrections.length === 0 ? <p>{t('feedback.no_corrections')}</p> : (
        <>
          {visible.map((c, index) => {
            const decision = decisions.get(c.decisionKey()) ?? CorrectionDecision.PENDING
            const prediction = predictions.get(c.decisionKey())
            const revealed = decision !== CorrectionDecision.PENDING || prediction != null
            const pronunciation = c.category.toLowerCase().includes('pronunciation')
            const clip = c.turnIndex != null ? audioClips.get(c.turnIndex) : undefined
            const clipUrl = clip != null ? platform.resolveClip(clip.path) : null
            const statusKey = decision === CorrectionDecision.ACCEPTED ? 'feedback.correction_saved'
              : decision === CorrectionDecision.NOT_ERROR ? 'feedback.correction_marked_not_error'
                : decision === CorrectionDecision.STT_ERROR ? 'feedback.correction_marked_stt'
                  : decision === CorrectionDecision.STYLE_ONLY ? 'feedback.correction_marked_style' : 'feedback.correction_candidate_note'
            return (
              <article key={c.decisionKey()} className="fb-correction" data-testid="correction-card">
                <p className="type-label-small" data-testid="correction-header">{`#${index + 1} · ${revealed ? c.category : t('feedback.review_spot_issue')}`}</p>
                <p className={revealed ? 'fb-original fb-original--revealed' : 'fb-original fb-semibold'} data-testid="correction-original">
                  {!revealed && pronunciation ? t('feedback.review_listen_first') : c.original}
                </p>
                {!revealed ? (
                  <>
                    <p className="type-body-small fb-muted">{t('feedback.review_predict_prompt')}</p>
                    <div className="fb-row fb-gap-8 fb-equal">
                      <Button onClick={() => vm.predictCorrection(c, true)}>{t('feedback.review_predict_error')}</Button>
                      <OutlinedButton onClick={() => vm.predictCorrection(c, false)}>{t('feedback.review_predict_okay')}</OutlinedButton>
                    </div>
                    <TextButton onClick={() => vm.decideCorrection(c, CorrectionDecision.STT_ERROR)}>{t('feedback.correction_stt_error')}</TextButton>
                  </>
                ) : (
                  <>
                    {prediction != null && (
                      <p className="type-label-small fb-primary">{prediction === 'error' ? t('feedback.review_prediction_error') : t('feedback.review_prediction_okay')}</p>
                    )}
                    <div className="fb-row">
                      <span className="fb-grow fb-bold fb-success" data-testid="correction-corrected">{c.corrected}</span>
                      <KeepExpressionButton kept={MyPhrasebook.contains(myPhrasebook, c.corrected)}
                        onKeep={() => vm.addToMyPhrasebook(c.corrected, c.original, c.explanation, evaluation.caseName)} />
                    </div>
                    <p className="type-label-small fb-muted">{c.feedbackType === 'style' ? t('feedback.correction_type_style') : t('feedback.correction_type_error')}</p>
                    {!ktIsBlank(c.explanation) && <p className="type-body-small">{c.explanation}</p>}
                    {!ktIsBlank(c.patternId) && <p className="type-label-small fb-muted">{t('feedback.review_rule').replace('{value}', c.patternId)}</p>}
                    {!ktIsBlank(c.l1Hypothesis) && <p className="type-label-small fb-muted">{t('feedback.correction_l1_hypothesis').replace('{value}', c.l1Hypothesis)}</p>}
                    <p className="type-label-small fb-muted">{t('feedback.correction_confidence').replace('{value}', `${roundToInt(c.confidence * 100)}%`)}</p>
                  </>
                )}
                {revealed && decision === CorrectionDecision.PENDING ? (
                  <>
                    <p className="type-body-small fb-semibold">{t('feedback.review_final_decision')}</p>
                    <div className="fb-row fb-gap-8 fb-equal">
                      <Button onClick={() => vm.decideCorrection(c, CorrectionDecision.ACCEPTED)}>{t('feedback.correction_save')}</Button>
                      <OutlinedButton onClick={() => vm.decideCorrection(c, CorrectionDecision.NOT_ERROR)}>{t('feedback.correction_not_error')}</OutlinedButton>
                    </div>
                    <div className="fb-row fb-gap-8 fb-equal">
                      <OutlinedButton onClick={() => vm.decideCorrection(c, CorrectionDecision.STT_ERROR)}>{t('feedback.correction_stt_error')}</OutlinedButton>
                      <OutlinedButton onClick={() => vm.decideCorrection(c, CorrectionDecision.STYLE_ONLY)}>{t('feedback.correction_style_only')}</OutlinedButton>
                    </div>
                  </>
                ) : decision !== CorrectionDecision.PENDING ? (
                  <>
                    <p className="fb-bold fb-primary" data-testid="correction-status">{t(statusKey)}</p>
                    <TextButton onClick={() => vm.resetCorrectionDecision(c)}>{t('feedback.correction_change_decision')}</TextButton>
                  </>
                ) : null}
                {pronunciation && (
                  <>
                    <div className="fb-row fb-gap-8 fb-wrap">
                      <OutlinedButton icon={playing === index ? 'Stop' : 'PlayArrow'} disabled={clipUrl == null}
                        onClick={() => { if (playing === index) stopPlayback(); else if (clipUrl != null) playClip(index, clipUrl, c) }}>
                        {c.audioStartMs != null && c.audioEndMs != null ? t('pron.listen_target_clip') : t('pron.listen_mine')}
                      </OutlinedButton>
                      <OutlinedButton icon="PlayArrow" disabled={!speech.ttsReady} onClick={() => speech.speak(c.corrected)}>{t('pron.listen_correct')}</OutlinedButton>
                    </div>
                    {clipUrl == null && <p className="type-label-small fb-muted">{t('pron.no_clip')}</p>}
                  </>
                )}
              </article>
            )
          })}
          {ordered.length > visible.length
            ? <TextButton fullWidth onClick={() => setShowAll(true)}>{t('feedback.show_more_corrections').replace('{n}', String(ordered.length - visible.length))}</TextButton>
            : showAll && ordered.length > CORRECTION_PREVIEW_COUNT ? <TextButton fullWidth onClick={() => setShowAll(false)}>{t('feedback.show_fewer')}</TextButton> : null}
        </>
      )}
    </>
  )
}

// @android SpokenRedoPanel
function SpokenRedoPanel({ targets, speech, redoJudge, onRedoResult }: {
  targets: RedoTarget[]; speech: Speech; redoJudge: ((target: RedoTarget, pcm: Uint8Array) => Promise<SpeakingJudgment | null>) | null
  onRedoResult: (target: RedoTarget, pass: boolean) => void
}) {
  const t = useT()
  const [done, setDone] = useState<ReadonlySet<number>>(new Set())
  const [verdicts, setVerdicts] = useState<ReadonlyMap<string, SpeakingJudgment>>(new Map())
  const finish = (index: number, target: RedoTarget, pass: boolean) => {
    onRedoResult(target, pass)
    setDone((d) => new Set(d).add(index))
  }
  return (
    <section className="fb-redo" data-testid="redo-panel">
      <div className="fb-row fb-between">
        <span className="type-title-small fb-bold">{'🎤 ' + t('redo.title')}</span>
        <span className="type-label-medium fb-bold fb-primary" data-testid="redo-counter">{`${done.size}/${targets.length}`}</span>
      </div>
      <p className="type-body-small fb-muted">{t('redo.subtitle')}</p>
      {targets.map((target, index) => {
        const isDone = done.has(index)
        const verdict = verdicts.get(target.corrected)
        return (
          <div key={target.corrected} className="fb-redo-target" data-testid="redo-target">
            <p className={`type-label-small fb-pre-wrap ${isDone ? 'fb-success' : 'fb-muted'}`}>{`#${index + 1} · ${target.category}` + (isDone ? '  ✓' : '')}</p>
            <p className="type-body-small fb-original--revealed">{target.original}</p>
            <p className="fb-bold fb-success">{target.corrected}</p>
            {!isDone && (
              <>
                <AttemptPanel targetText={target.corrected} ttsReady={speech.ttsReady} onSpeakTarget={() => speech.speak(target.corrected)}
                  judge={redoJudge == null ? null : (pcm) => redoJudge(target, pcm)}
                  onVerdict={(v) => setVerdicts((m) => new Map(m).set(target.corrected, v))} />
                {redoJudge != null ? (
                  verdict != null && <Button fullWidth onClick={() => finish(index, target, verdict.pass)}>{`${t('pron.apply_result')} · ${t(verdict.pass ? 'GOT IT' : 'STILL LEARNING')}`}</Button>
                ) : (
                  <div className="fb-row fb-gap-8">
                    <OutlinedButton onClick={() => finish(index, target, false)}>{t('STILL LEARNING')}</OutlinedButton>
                    <Button onClick={() => finish(index, target, true)}>{t('GOT IT')}</Button>
                  </div>
                )}
              </>
            )}
          </div>
        )
      })}
    </section>
  )
}

// @android ChecklistContent
export function ChecklistContent({ evaluation, checklistItems, empathyMarkers }: { evaluation: EvaluationResult; checklistItems: ChecklistFeedbackItem[]; empathyMarkers: string[] }) {
  const t = useT()
  if (evaluation.evaluationLocked) return <LockedFeedbackPanel message={evaluation.isTypedDemo ? t('demo.locked_checklist') : t('Unanalyzed')} />
  const applicable = checklistItems.filter((it) => it.status !== 'not_applicable')
  const required = applicable.filter((it) => it.required)
  const completeness = evaluation.historyCompleteness <= 1.0 ? evaluation.historyCompleteness * 100 : evaluation.historyCompleteness
  let followUp: JSONObject
  try { followUp = new JSONObject(evaluation.followUpFeedbackJson) } catch { followUp = new JSONObject() }
  const isFollowUp = followUp.optBoolean('is_follow_up')
  const fu = followUp.optDouble('follow_up_completeness', NaN)
  const shared = followUp.optJSONObject('shared_plan') ?? new JSONObject()
  const planRows: [string, string][] = [
    ['Next step', shared.optString('next_step').trim()],
    ['Monitoring / follow-up', shared.optString('monitoring_interval').trim()],
    ['Safety net', shared.optString('safety_net').trim()],
    ['Understanding check', shared.optString('understanding_check').trim()],
  ]
  return (
    <>
      <p data-testid="checklist-summary">{`${t('Passed')} ${applicable.filter((it) => it.passed).length}/${applicable.length} · ${t('Required')} ${required.filter((it) => it.passed).length}/${required.length}`}</p>
      {isFollowUp
        ? Number.isFinite(fu) && <p>{`${t('Follow-up completeness:')} ${roundToInt(fu <= 1.0 ? fu * 100 : fu)}%`}</p>
        : (
          <>
            <p>{`${t('History completeness:')} ${roundToInt(completeness)}%`}</p>
            <p>{`${t('ICE elicited:')} ${evaluation.iceElicited ? t('Yes') : t('No')}`}</p>
          </>
        )}
      {checklistItems.length === 0 ? <p>{t('feedback.no_checklist')}</p> : checklistItems.map((item, i) => {
        const na = item.status === 'not_applicable'
        return (
          <div key={i} className={`fb-check ${na ? 'fb-check--na' : item.passed ? 'fb-check--pass' : 'fb-check--fail'}`} data-testid="checklist-item">
            <p className="fb-bold">{`${na ? '—' : item.passed ? '✓' : '✗'} ${item.item}` + (item.required ? ` · ${t('Required')}` : '')}</p>
            <p className="type-body-small">{na
              ? `${t('Not applicable:')} ${ktIsBlank(item.evidence) ? t('Not applicable to this visit.') : item.evidence}`
              : `${t('Evidence:')} ${ktIsBlank(item.evidence) ? t('No supporting quote returned.') : item.evidence}`}</p>
          </div>
        )
      })}
      {empathyMarkers.length > 0 && (
        <>
          <HorizontalDivider />
          <p className="fb-bold">{t('Empathy markers')}</p>
          {empathyMarkers.map((m) => <p key={m} className="type-body-small">{`• ${m}`}</p>)}
        </>
      )}
      {isFollowUp && (
        <>
          <HorizontalDivider />
          <p className="fb-bold">{t('Agreed shared plan')}</p>
          {planRows.map(([label, value]) => (
            <p key={label} className={`type-body-small ${value === '' ? 'fb-error' : ''}`} data-testid="shared-plan-row">{`${t(label)}: ${value === '' ? t('Not demonstrated in this encounter') : value}`}</p>
          ))}
        </>
      )}
    </>
  )
}

// @android FluencyContent
export function FluencyContent({ evaluation }: { evaluation: EvaluationResult }) {
  const t = useT()
  const fm = evaluation.fluencyMetrics
  if (fm == null) return <p>{t('feedback.no_fluency')}</p>
  return (
    <>
      <p className="type-title-large fb-bold">{FluencyMetrics.fluencyGrade(fm)[0]}</p>
      <OfflineMetric label={t('WPM')} value={fm.wordsPerMinute != null ? String(roundToInt(fm.wordsPerMinute)) : '—'} />
      <OfflineMetric label={t('Filler density')} value={`${format1(fm.fillerDensity)}%`} />
      <OfflineMetric label={t('Words')} value={String(fm.userWordCount)} />
      <OfflineMetric label={t('Turns')} value={String(fm.userTurnCount)} />
      <OfflineMetric label={t('Average words / turn')} value={format1(fm.avgTurnLength)} />
      <OfflineMetric label={t('Your share of the talk')} value={`${roundToInt(fm.talkTimeRatio * 100)}%`} />
      <p className="type-body-small fb-muted">{`You're ${fm.confidenceBand}. ` + t('These are deterministic measurements from your real words.')}</p>
    </>
  )
}

// @android OfflineMetric
function OfflineMetric({ label, value }: { label: string; value: string }) {
  return <div className="fb-row fb-between" data-testid="offline-metric"><span>{label}</span><span className="fb-bold">{value}</span></div>
}

function outcomeText(o: IntelligibilityOutcome, t: (k: string) => string): string {
  switch (o) {
    case 'COMFORTABLE': return t('pron.outcome_comfortable')
    case 'EFFORTFUL': return t('pron.outcome_effortful')
    case 'CRITICAL_MISMATCH': return t('pron.outcome_critical')
    default: return t('pron.outcome_unassessable')
  }
}

/** Kotlin `"$value"` of an intelligibility map value (numbers as stored). */
const str = (v: unknown): string => (v == null ? '' : String(v))

// @android IntelligibilityContent
export function IntelligibilityContent({ evaluation, everyday, speech, judgeAttempt }: { evaluation: EvaluationResult; everyday: boolean; speech: Speech; judgeAttempt: Judge }) {
  const t = useT()
  const data = evaluation.intelligibility
  if (data == null) return <p>{t('feedback.no_intelligibility')}</p>
  const coachingRaw = data.get('coaching')
  const coaching = Array.isArray(coachingRaw) ? coachingRaw.map(String) : []
  let blind: ReactNode = null
  if (data.get('acoustic_measured') === true) {
    const rawOutcome = data.get('acoustic_outcome')
    const outcome = IntelligibilityOutcome.fromWireName(rawOutcome == null ? null : String(rawOutcome))
    const attention = parseBlindFeedbackObservations(data.get('blind_observations')).filter((o) => o.outcome !== 'COMFORTABLE').slice(0, 5)
    const tone = outcome === 'COMFORTABLE' ? 'fb-blind--ok' : outcome === 'CRITICAL_MISMATCH' ? 'fb-blind--critical' : 'fb-blind--other'
    blind = (
      <>
        <div className={`fb-blind ${tone}`} data-testid="blind-box" data-outcome={outcome}>
          <p className="fb-bold">{t('feedback.blind_audio_title')}</p>
          <p className="type-title-medium">{outcomeText(outcome, t)}</p>
          <OfflineMetric label={t('feedback.blind_audio_turns')} value={`${str(data.get('blind_understood_turns') ?? 0)}/${str(data.get('blind_total_turns') ?? 0)}`} />
          <p className="type-body-small">{str(data.get('acoustic_principle'))}</p>
        </div>
        {attention.length > 0 && (
          <>
            <HorizontalDivider />
            <p className="fb-bold">{t('feedback.blind_audio_review')}</p>
            <p className="type-body-small fb-muted">{t('feedback.blind_audio_review_hint')}</p>
            {attention.map((o) => <BlindObservationCard key={o.turnIndex} observation={o} speech={speech} judgeAttempt={judgeAttempt} />)}
          </>
        )}
        <HorizontalDivider />
        <p className="fb-bold">{t('feedback.transcript_clarity_title')}</p>
      </>
    )
  }
  const score = data.get('score')
  return (
    <>
      <p className="fb-bold">{everyday ? t('feedback.intelligibility_header_everyday') : t('feedback.intelligibility_header')}</p>
      {blind}
      <p className="type-title-large fb-bold" data-testid="clarity-grade">{`${str(data.get('grade') ?? '')} (${score == null ? '?' : str(score)}/10)`}</p>
      <p className="type-body-small">{str(data.get('principle'))}</p>
      {([['Avg words / turn', 'avg_words_per_turn'], ['Long turns', 'long_turn_count'], ['Repair phrases', 'repair_phrase_count']] as const).map(([label, key]) =>
        data.get(key) != null ? <OfflineMetric key={key} label={t(label)} value={str(data.get(key))} /> : null)}
      {!everyday && data.get('signpost_count') != null && <OfflineMetric label={t('Signposts')} value={str(data.get('signpost_count'))} />}
      {!everyday && data.get('jargon_density') != null && <OfflineMetric label={t('Jargon density')} value={`${str(data.get('jargon_density'))}%`} />}
      {coaching.length > 0 && (
        <>
          <HorizontalDivider />
          <p className="fb-bold">{t('feedback.coach_focus')}</p>
          {coaching.map((c) => <p key={c} className="type-body-small">{`• ${c}`}</p>)}
        </>
      )}
    </>
  )
}

// @android BlindObservationCard
function BlindObservationCard({ observation, speech, judgeAttempt }: { observation: BlindFeedbackObservation; speech: Speech; judgeAttempt: Judge }) {
  const t = useT()
  const critical = observation.outcome === 'CRITICAL_MISMATCH'
  return (
    <div className={`fb-observation ${critical ? 'fb-observation--critical' : ''}`} data-testid="blind-observation">
      <p className="fb-bold">{outcomeText(observation.outcome, t)}</p>
      <p className="type-label-small">{t('pron.intended_label')}</p>
      <p>{observation.intended}</p>
      <p className="type-label-small">{t('pron.heard_label')}</p>
      <p className="fb-semibold">{`“${observation.heard}”`}</p>
      {observation.criticalDifferences.length > 0 ? (
        <>
          <p className="type-label-medium fb-error fb-bold">{t('pron.critical_difference')}</p>
          {observation.criticalDifferences.map((d, i) => <p key={i} className="type-body-small">{`• ${d.expected} → ${d.heard ?? t('pron.not_heard')}`}</p>)}
        </>
      ) : observation.uncertainWords.length > 0 ? (
        <p className="type-body-small">{`${t('pron.focus_words')} ${observation.uncertainWords.join(', ')}`}</p>
      ) : null}
      <p className="type-body-small fb-muted">{t('feedback.blind_audio_retry')}</p>
      <AttemptPanel targetText={observation.intended} ttsReady={speech.ttsReady} onSpeakTarget={() => speech.speak(observation.intended)}
        judge={judgeAttempt == null ? null : (pcm) => judgeAttempt(observation.intended, pcm)} />
    </div>
  )
}

/** History renders the block without a ViewModel (no deep-review requests). */
const NO_DEEP_REVIEW = new MutableStateFlow<DeepClinicalReviewUiState | null>(null)

// @android MisconceptionReviewBlock
export function MisconceptionReviewBlock({ vm, evaluation, allowDeepReview }: { vm: MainViewModel | null; evaluation: EvaluationResult; allowDeepReview: boolean }) {
  const t = useT()
  const findings = useMemo(() => MisconceptionReview.parseJson(evaluation.misconceptionReviewJson), [evaluation.misconceptionReviewJson])
  const state = useFlow(vm?.deepClinicalReviewState ?? NO_DEEP_REVIEW)
  const [expanded, setExpanded] = useState(findings.length > 0)
  return (
    <FeedbackSubBlock title={t('feedback.misconception_title')}
      headline={findings.length === 0 ? t('feedback.misconception_none') : t('feedback.misconception_count').replace('{n}', String(findings.length))}
      expanded={expanded} onToggle={() => setExpanded(!expanded)} expandLabel={t('Expand')} collapseLabel={t('Collapse')}>
      {findings.length === 0
        ? <p className="type-body-small fb-muted">{t('feedback.misconception_empty_explainer')}</p>
        : (
          <>
            <p className="type-body-small fb-muted">{t('feedback.misconception_grounded_note')}</p>
            {findings.map((f, i) => (
              <div key={misconceptionFindingKey(f)}>
                {i > 0 && <HorizontalDivider />}
                <MisconceptionFindingCard finding={f}
                  loading={state?.loadingKey === misconceptionFindingKey(f)}
                  error={state != null && state.errorKey === misconceptionFindingKey(f) ? state.errorMessage : null}
                  allowDeepReview={allowDeepReview && vm != null}
                  onDeepReview={() => vm?.requestDeepClinicalReview(misconceptionFindingToJson(f).toString())}
                  onClearError={() => vm?.clearDeepClinicalReviewError()} />
              </div>
            ))}
          </>
        )}
    </FeedbackSubBlock>
  )
}

// @android MisconceptionFindingCard
function MisconceptionFindingCard({ finding, loading, error, allowDeepReview, onDeepReview, onClearError }: {
  finding: MisconceptionFinding; loading: boolean; error: string | null; allowDeepReview: boolean; onDeepReview: () => void; onClearError: () => void
}) {
  const t = useT()
  return (
    <div className="fb-col fb-gap-8 fb-py-8" data-testid="misconception-card">
      <div className="fb-row fb-between">
        <span className="fb-bold">{t('feedback.misconception_topic').replace('{topic}', ktIsBlank(finding.topic) ? finding.classification.replaceAll('_', ' ') : finding.topic)}</span>
        <AssistChip label={t(`feedback.severity_${finding.severity}`)} onClick={() => {}} />
      </div>
      <p className="fb-semibold">{t('feedback.shadowing_you_said')}</p>
      <p>{`“${finding.learnerClaim}”`}</p>
      <p className="fb-semibold">{t('feedback.correct_concept')}</p>
      <p>{finding.correctConcept}</p>
      {finding.whyInThisPatient.length > 0 && (
        <>
          <p className="fb-semibold">{t('feedback.why_this_patient')}</p>
          {finding.whyInThisPatient.map((w) => <p key={w}>{`• ${w}`}</p>)}
        </>
      )}
      {!ktIsBlank(finding.reasoningRepair) && (<><p className="fb-semibold">{t('feedback.reasoning_repair')}</p><p>{finding.reasoningRepair}</p></>)}
      <p className="type-label-small fb-muted">{t('feedback.score_impact').replace('{scores}', finding.scoreImpact.map((s) => s.replaceAll('_', ' ')).join(', '))}</p>
      {!ktIsBlank(finding.deepReviewJson) ? <DeepClinicalReviewContent rawJson={finding.deepReviewJson} /> : allowDeepReview ? (
        <Button disabled={loading} onClick={onDeepReview}>
          <span className="fb-row fb-gap-8">
            {loading && <CircularProgressIndicator size={18} strokeWidth={2} ariaLabel={null} />}
            {loading ? t('feedback.deep_review_loading') : t('feedback.deep_review_action')}
          </span>
        </Button>
      ) : null}
      {error != null && error.trim() !== '' && (
        <>
          <p className="fb-error type-body-small" role="alert">{error}</p>
          <TextButton onClick={onClearError}>{t('Dismiss')}</TextButton>
        </>
      )}
    </div>
  )
}

// @android DeepClinicalReviewContent
function DeepClinicalReviewContent({ rawJson }: { rawJson: string }) {
  const t = useT()
  const [answerVisible, setAnswerVisible] = useState(false)
  let root: JSONObject
  try { root = new JSONObject(rawJson) } catch { return null }
  const reasoning = parseStringArray(root.optJSONArray('patient_specific_reasoning')?.toString() ?? '[]')
  const boundaries = parseStringArray(root.optJSONArray('boundaries_and_exceptions')?.toString() ?? '[]')
  const hook = root.optString('memory_hook')
  const note = root.optString('uncertainty_note')
  return (
    <div className="fb-deep-review" data-testid="deep-review">
      <p className="fb-bold">{t('feedback.deep_review_title')}</p>
      <p>{root.optString('explanation')}</p>
      {reasoning.length > 0 && (<><p className="fb-semibold">{t('feedback.patient_reasoning')}</p>{reasoning.map((r) => <p key={r}>{`• ${r}`}</p>)}</>)}
      <p className="fb-semibold">{t('feedback.general_rule')}</p>
      <p>{root.optString('general_rule')}</p>
      {!ktIsBlank(hook) && (<><p className="fb-semibold">{t('feedback.memory_hook')}</p><p>{hook}</p></>)}
      {boundaries.length > 0 && (<><p className="fb-semibold">{t('feedback.boundaries')}</p>{boundaries.map((b) => <p key={b}>{`• ${b}`}</p>)}</>)}
      <HorizontalDivider />
      <p className="fb-semibold">{t('feedback.check_understanding')}</p>
      <p>{root.optString('check_question')}</p>
      <TextButton onClick={() => setAnswerVisible(!answerVisible)}>{answerVisible ? t('feedback.hide_answer') : t('feedback.show_answer')}</TextButton>
      {answerVisible && <p data-testid="deep-answer">{root.optString('check_answer')}</p>}
      {!ktIsBlank(note) && <p className="type-body-small fb-muted">{note}</p>}
    </div>
  )
}

// @android SoapBlock
function SoapBlock({ vm, evaluation, saved, onSavedChange, expandLabel, collapseLabel }: {
  vm: MainViewModel; evaluation: EvaluationResult; saved: boolean; onSavedChange: (v: boolean) => void; expandLabel: string; collapseLabel: string
}) {
  const t = useT()
  const [expanded, setExpanded] = useState(false)
  return (
    <FeedbackSubBlock title={t('feedback.soap_tab')} headline={saved ? t('feedback.headline_soap_written') : t('feedback.optional_now')}
      expanded={expanded} onToggle={() => setExpanded(!expanded)} expandLabel={expandLabel} collapseLabel={collapseLabel}>
      <SoapContent vm={vm} evaluation={evaluation} saved={saved} onSavedChange={onSavedChange} />
    </FeedbackSubBlock>
  )
}

// @android SoapContent
function SoapContent({ vm, evaluation, saved, onSavedChange }: { vm: MainViewModel; evaluation: EvaluationResult; saved: boolean; onSavedChange: (v: boolean) => void }) {
  const t = useT()
  const [fields, setFields] = useState({ subjective: '', objective: '', assessment: '', plan: '' })
  const anyFilled = Object.values(fields).some((v) => !ktIsBlank(v))
  const set = (k: keyof typeof fields) => (v: string) => { setFields((f) => ({ ...f, [k]: v })); onSavedChange(false) }
  const display = formatSoapForDisplay(evaluation.soapNote)
  return (
    <>
      <p className="fb-bold">{t('feedback.soap_yours')}</p>
      <p className="type-body-small fb-muted">{t('Write your own SOAP note, then compare it against the AI and reference notes below.')}</p>
      <SoapField label={t('Subjective (S)')} value={fields.subjective} onChange={set('subjective')} />
      <SoapField label={t('Objective (O)')} value={fields.objective} onChange={set('objective')} />
      <SoapField label={t('Assessment (A)')} value={fields.assessment} onChange={set('assessment')} />
      <SoapField label={t('Plan (P)')} value={fields.plan} onChange={set('plan')} />
      <OutlinedButton fullWidth disabled={!anyFilled} onClick={() => {
        const json = new JSONObject().put('subjective', fields.subjective.trim()).put('objective', fields.objective.trim())
          .put('assessment', fields.assessment.trim()).put('plan', fields.plan.trim()).toString()
        vm.saveStudentSoapNote(json)
        onSavedChange(true)
      }}>{t('Save my SOAP note')}</OutlinedButton>
      {saved && <p className="fb-primary">{t('SOAP note saved.')}</p>}
      <HorizontalDivider />
      {evaluation.evaluationLocked ? <LockedFeedbackPanel message={t('demo.locked_soap')} /> : (
        <>
          <p className="fb-bold">{t('AI-generated SOAP')}</p>
          <SoapNoteText note={ktIsBlank(display) ? t('feedback.no_soap') : display} />
          <p className="type-body-small fb-muted">{t('feedback.soap_not_elicited_legend')}</p>
          <HorizontalDivider />
          <p className="fb-bold">{t('feedback.soap_reference')}</p>
          <p className="fb-pre-wrap" data-testid="reference-soap">{ktIsBlank(evaluation.referenceSoap) ? t('feedback.soap_na') : evaluation.referenceSoap}</p>
        </>
      )}
    </>
  )
}

// @android SoapField
function SoapField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return <OutlinedTextField label={label} value={value} onValueChange={onChange} singleLine={false} minLines={2} className="fb-full" />
}

// @android ShadowingContent
export function ShadowingContent({ evaluation, everyday, items, speech, judgeAttempt }: {
  evaluation: EvaluationResult; everyday: boolean; items: ShadowingFeedbackItem[]; speech: Speech; judgeAttempt: Judge
}) {
  const t = useT()
  if (evaluation.evaluationLocked) return <LockedFeedbackPanel message={t(everyday ? 'demo.locked_shadowing_everyday' : 'demo.locked_shadowing')} />
  return (
    <>
      <p className="type-body-small fb-pre-wrap">{t(everyday ? 'feedback.shadowing_intro_everyday' : 'feedback.shadowing_intro')}</p>
      {items.length === 0 ? <p className="fb-pre-wrap">{t('feedback.no_shadowing_material')}</p> : items.map((item, index) => (
        <div key={index} className="fb-shadow-item" data-testid="shadowing-item">
          <p className="type-label-small">{`#${index + 1}`}</p>
          {!ktIsBlank(item.original) && (<><p className="fb-bold">{t('feedback.shadowing_you_said')}</p><p className="fb-error">{item.original}</p></>)}
          <p className="fb-bold">{t('feedback.shadowing_ideal_version')}</p>
          <p className="fb-primary">{item.target}</p>
          {!ktIsBlank(item.focus) && <p className="type-body-small">{`${t('Focus:')} ${item.focus}`}</p>}
          <AttemptPanel targetText={item.target} ttsReady={speech.ttsReady} onSpeakTarget={() => speech.speak(item.target)}
            judge={judgeAttempt == null ? null : (pcm) => judgeAttempt(item.target, pcm)} />
          {!speech.ttsReady && <p className="type-label-small">{t('Preparing Android text-to-speech…')}</p>}
        </div>
      ))}
    </>
  )
}

// @android ReminderOptInCard
function ReminderOptInCard({ title, body, optInLabel, declineLabel, onOptIn, onDecline }: {
  title: string; body: string; optInLabel: string; declineLabel: string; onOptIn: () => void; onDecline: () => void
}) {
  return (
    <section className="fb-reminder" data-testid="reminder-card">
      <p className="type-title-small fb-bold">{title}</p>
      <p className="type-body-small">{body}</p>
      <div className="fb-row fb-gap-8 fb-equal">
        <Button onClick={onOptIn}>{optInLabel}</Button>
        <OutlinedButton onClick={onDecline}>{declineLabel}</OutlinedButton>
      </div>
    </section>
  )
}

export type { FeedbackExpansionState }
