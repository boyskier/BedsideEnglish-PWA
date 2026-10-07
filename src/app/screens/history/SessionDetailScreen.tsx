// Port of HistoryScreen.kt SessionDetailScreen and its private blocks (HISTORY_IMPORT_COST.md
// §2.5-§2.9): a full read-only replay of a stored session built from the row alone
// (toEvaluationResult / parsedHistoryCorrections), with resumable correction triage routed through
// the session-scoped History triage (MainViewModel.beginHistoryTriage …). Self-assessment and SOAP
// are read-only here. The detail is a snapshot taken when opened (ODDITY HIST-11).
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Button, HorizontalDivider, IconButton, OutlinedButton, TextButton, TopAppBar } from '@/ui/components'
import { useT } from '@/i18n'
import { useFlow } from '@/state/useFlow'
import type { MainViewModel } from '@/state/MainViewModel'
import { ktIsBlank, roundToInt } from '@/lib/kt'
import { JSONObject } from '@/lib/orgjson'
import { EverydayPhrasebook, type EverydayPhrase } from '@/domain/analysis/EverydayPhrasebook'
import { PresentationBuilder } from '@/domain/analysis/PresentationBuilder'
import { toAnalysisMap } from '@/domain/analysis/SessionMapper'
import { Telemetry } from '@/domain/analysis/Telemetry'
import type { SessionEntity } from '@/domain/db/Entities'
import { ShareCardImage } from '@/domain/export/ShareCardImage'
import { ShareReport } from '@/domain/export/ShareReport'
import { formatSoapForDisplay } from '@/domain/ui/SoapNoteFormatter'
import { CorrectionDecision, correctionDecisionOf, type EvaluationResult } from '@/domain/ui/MainViewModelModels'
import { parsedHistoryCorrections, toEvaluationResult, type HistoryCorrectionRecord } from '@/domain/ui/SessionEvaluationMapper'
import { useSaveable } from '@/ui/theme/saveable'
import { PhrasebookRecapCard } from '@/app/screens/shared/PracticeAids'
import {
  ChecklistContent, FluencyContent, IntelligibilityContent, MisconceptionReviewBlock, ScoresContent, SelfDeltaRow,
  ShadowingContent, SummaryFeedbackContent,
} from '@/app/screens/feedback/FeedbackScreen'
import { FeedbackAccordionCard, FeedbackSubBlock, type FeedbackExpansionState } from '@/app/screens/feedback/FeedbackLayout'
import { useFeedbackPlatform } from '@/app/screens/feedback/FeedbackPlatform'
import { NursingScorecardContent } from '@/app/screens/feedback/NursingScorecardCard'
import { PlayableTranscript, SoapNoteText } from '@/app/screens/feedback/TranscriptAudioUi'
import {
  CORRECTION_PREVIEW_COUNT, FeedbackSection, clinicalHeadline, correctionTriageStats, correctionsHeadline, decodeExpansion,
  defaultExpandedSections, deliveryHeadline, encodeExpansion, feedbackSections, orderCorrectionsByImpact, overviewHeadline,
  parseChecklistResults, parseStringArray, reflectHeadline, type CorrectionTriageStats, type ShadowingFeedbackItem,
} from '@/app/screens/feedback/feedbackModel'
import { buildSessionAttemptComparison, datePart, formatScoreDelta, formatStudentSoap, historyModeKey, parseStoredTranscript, type SessionAttemptComparison } from './historyModel'
import { useHistoryPlatform } from './HistoryPlatform'
import './history.css'

/** A built attending-presentation launch (PresentationBuilder.buildPresentationCase). */
export interface HistoryPresentationLaunch { id: string; title: string; json: string }

export interface SessionDetailScreenProps {
  session: SessionEntity
  allSessions: readonly SessionEntity[]
  viewModel: MainViewModel
  onClose: () => void
  onPresentToAttending: (launch: HistoryPresentationLaunch) => void
  onOpenPhraseDrill?: (phrases: EverydayPhrase[]) => void
}

/** rememberFeedbackExpansion(session.id): saveable per session id; a new id starts at {OVERVIEW}. */
function useHistoryExpansion(sessionId: number): FeedbackExpansionState {
  const [encoded, setEncoded] = useSaveable<string>(`hist:expansion:${sessionId}`, () => encodeExpansion(defaultExpandedSections()))
  return useMemo(() => {
    const expanded = decodeExpansion(encoded)
    const write = (next: Set<string>) => setEncoded([...next].join(','))
    return {
      isExpanded: (s) => expanded.has(s.name),
      toggle: (s) => { const n = new Set(expanded); if (n.has(s.name)) n.delete(s.name); else n.add(s.name); write(n) },
      expand: (s) => { const n = new Set(expanded); n.add(s.name); write(n) },
    }
  }, [encoded, setEncoded])
}

// @android SessionDetailScreen
export function SessionDetailScreen({ session, allSessions, viewModel: vm, onClose, onPresentToAttending, onOpenPhraseDrill = () => {} }: SessionDetailScreenProps) {
  const t = useT()
  const historyPlatform = useHistoryPlatform()
  const feedbackPlatform = useFeedbackPlatform()

  const comparison = useMemo(() => buildSessionAttemptComparison(session, allSessions), [session.id, allSessions]) // eslint-disable-line react-hooks/exhaustive-deps
  const evaluation = useMemo(() => toEvaluationResult(session), [session.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const historyCorrections = useMemo(() => parsedHistoryCorrections(session), [session.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const everyday = evaluation.analysisDomain.toLowerCase() === 'everyday'
  const phrasebookAids = useMemo(() => EverydayPhrasebook.aidsFromCaseJson(session.rawCaseJson), [session.id, session.rawCaseJson]) // eslint-disable-line react-hooks/exhaustive-deps

  // Session-scoped triage so findings left unreviewed can still reach the mistake tracker; ended on
  // the way out so no later action targets a stale row.
  const triage = useFlow(vm.historyTriage)
  useEffect(() => {
    vm.beginHistoryTriage(session.id, evaluation, historyCorrections)
    return () => vm.endHistoryTriage()
  }, [session.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const triageEnabled = triage?.sessionId === session.id
  // Falls back to what was persisted for the frame before beginHistoryTriage lands.
  const decisions: ReadonlyMap<string, CorrectionDecision> = triageEnabled && triage != null
    ? triage.decisions
    : new Map(historyCorrections.map((it) => [it.correction.decisionKey(), correctionDecisionOf(it.decision)] as const))
  const triageStats = correctionTriageStats(historyCorrections.map((it) => it.correction), decisions)
  const acceptedCorrections = historyCorrections
    .filter((it) => decisions.get(it.correction.decisionKey()) === CorrectionDecision.ACCEPTED)
    .map((it) => it.correction)

  const checklistItems = useMemo(() => parseChecklistResults(evaluation.checklistResultsJson), [evaluation])
  const empathyMarkers = useMemo(() => parseStringArray(evaluation.empathyMarkersJson), [evaluation])
  const shadowingItems: ShadowingFeedbackItem[] = acceptedCorrections.slice(0, 5).map((c) => ({ original: c.original, target: c.corrected, focus: c.explanation }))
  const sections = useMemo(() => feedbackSections(everyday), [everyday])
  const expansion = useHistoryExpansion(session.id)
  const hasSelfScores = [session.selfGrammar, session.selfMedicalAccuracy, session.selfClinicalReasoning, session.selfProfessionalism, session.selfFluency].some((it) => it > 0.0)

  // The shared English voice; re-record judging is stateless, so it stays wired for older sessions.
  const tts = feedbackPlatform.useTts()
  const speech = { ttsReady: tts.ready, speak: (text: string) => tts.speak(text) }
  const judgeAvailable = useMemo(() => vm.isSpeakingJudgeAvailable(), [vm])
  const judgeAttempt = judgeAvailable ? (target: string, pcm: Uint8Array) => vm.judgeSpeakingAttempt(target, pcm) : null

  const parsedTurns = useMemo(() => parseStoredTranscript(session.rawTranscript), [session.rawTranscript])
  const soapWritten = !ktIsBlank(session.studentSoapNote)
  const expandLabel = t('feedback.section_expand')
  const collapseLabel = t('feedback.section_collapse')
  const [shadowingExpanded, setShadowingExpanded] = useSaveable<boolean>(`hist:shadowing:${session.id}`, false)
  const [soapExpanded, setSoapExpanded] = useSaveable<boolean>(`hist:soap:${session.id}`, false)
  const [copied, setCopied] = useState(false)
  useEffect(() => { if (!copied) return; const id = setTimeout(() => setCopied(false), 2000); return () => clearTimeout(id) }, [copied])

  const analysisMap = useMemo(() => toAnalysisMap(session), [session])
  const presentable = PresentationBuilder.isPresentable(analysisMap)

  const shareCard = async () => {
    // Rendering is the only part that can fail; the text card alone keeps the button working.
    let file: File | null
    try {
      file = await historyPlatform.renderPng((c) => ShareCardImage.renderSessionCard(c, analysisMap), `session_card_${session.id}.png`)
    } catch {
      file = null
    }
    await historyPlatform.share({ title: t('Share Practice Session'), text: ShareReport.buildShareCard(analysisMap), files: file != null ? [file] : undefined })
  }

  const exportDocx = async () => {
    const file = await vm.exportSessionDocx(session)
    if (file == null) return
    await historyPlatform.share({ title: t('Export DOCX'), files: [new File([file.bytes as BlobPart], file.name, { type: file.mimeType })] })
  }

  const presentCase = () => {
    Telemetry.track('team_communication_started', { surface: 'history', task: 'attending_presentation' })
    // Gated on isPresentable, so the null branch of buildPresentationCase is unreachable (ODDITY HIST-6).
    const presentationCase = PresentationBuilder.buildPresentationCase(analysisMap)
    if (presentationCase == null) { onClose(); return }
    const id = presentationCase.get('id')
    const name = presentationCase.get('patient_name')
    onPresentToAttending({
      id: id != null ? String(id) : 'attending_presentation',
      title: name != null ? String(name) : `Presenting ${session.caseName}`,
      json: new JSONObject(presentationCase).toString(),
    })
  }

  const headlineOf = (section: FeedbackSection): string => {
    switch (section) {
      case FeedbackSection.OVERVIEW: return overviewHeadline(evaluation, everyday, t)
      case FeedbackSection.FIX: return correctionsHeadline(triageStats, false, t)
      case FeedbackSection.DELIVERY: return deliveryHeadline(evaluation.fluencyMetrics, evaluation.intelligibility)
      case FeedbackSection.REFLECT: return reflectHeadline(0, hasSelfScores, t)
      case FeedbackSection.TRANSCRIPT: return t('feedback.headline_transcript').replace('{n}', String(parsedTurns.length))
      default: return clinicalHeadline(checklistItems, soapWritten, t)
    }
  }

  const bodyOf = (section: FeedbackSection): ReactNode => {
    switch (section) {
      case FeedbackSection.OVERVIEW:
        return (
          <>
            {!evaluation.evaluationLocked && <NursingScorecardContent scorecardJson={evaluation.nursingScorecardJson} />}
            <SummaryFeedbackContent evaluation={evaluation} everyday={everyday} cardCount={acceptedCorrections.length} acceptedCorrections={acceptedCorrections} />
            <HorizontalDivider />
            <ScoresContent evaluation={evaluation} everyday={everyday} />
            {comparison != null && <SessionComparisonSummary comparison={comparison} />}
          </>
        )
      case FeedbackSection.FIX:
        return (
          <>
            <HistoryCorrectionsContent vm={vm} records={historyCorrections} decisions={decisions} stats={triageStats}
              triageEnabled={triageEnabled} cardCount={acceptedCorrections.length} />
            {shadowingItems.length > 0 && (
              <FeedbackSubBlock title={t('feedback.shadowing_tab')} headline={t('feedback.headline_shadowing').replace('{n}', String(shadowingItems.length))}
                expanded={shadowingExpanded} onToggle={() => setShadowingExpanded(!shadowingExpanded)} expandLabel={expandLabel} collapseLabel={collapseLabel}>
                <ShadowingContent evaluation={evaluation} everyday={everyday} items={shadowingItems} speech={speech} judgeAttempt={judgeAttempt} />
              </FeedbackSubBlock>
            )}
          </>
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
        return <HistorySelfAssessmentContent session={session} everyday={everyday} hasSelfScores={hasSelfScores} />
      case FeedbackSection.TRANSCRIPT:
        return parsedTurns.length === 0
          ? <p data-testid="transcript-unparsed">{t('Transcript details could not be parsed.')}</p>
          : <PlayableTranscript turns={parsedTurns} onCopied={() => setCopied(true)} />
      default:
        return (
          <>
            <MisconceptionReviewBlock vm={null} evaluation={evaluation} allowDeepReview={false} />
            <ChecklistContent evaluation={evaluation} checklistItems={checklistItems} empathyMarkers={empathyMarkers} />
            <FeedbackSubBlock title={t('feedback.soap_tab')} headline={soapWritten ? t('feedback.headline_soap_written') : t('feedback.headline_soap_missing')}
              expanded={soapExpanded} onToggle={() => setSoapExpanded(!soapExpanded)} expandLabel={expandLabel} collapseLabel={collapseLabel}>
              <HistorySoapContent session={session} evaluation={evaluation} />
            </FeedbackSubBlock>
          </>
        )
    }
  }

  return (
    <div className="hist-detail fb-root" data-testid="session-detail">
      <TopAppBar
        title={<span className="hist-lines-1" data-testid="detail-title">{session.caseName}</span>}
        navigationIcon={<IconButton icon="ArrowBack" contentDescription={t('history.close')} autoMirrored onClick={onClose} />}
      />
      <main className="hist-detail-body">
        <p className="type-label-medium hist-muted" data-testid="detail-meta">{`${historyModeKey(session).toUpperCase()} · ${datePart(session.createdAt)}`}</p>
        <div className="hist-actions-row" data-testid="detail-actions">
          <OutlinedButton onClick={() => { void shareCard() }}>{t('history.share_card_btn')}</OutlinedButton>
          <OutlinedButton onClick={() => { void exportDocx() }}>{t('Export DOCX')}</OutlinedButton>
          {presentable && <OutlinedButton onClick={presentCase}>{t('history.present_case_btn')}</OutlinedButton>}
        </div>
        <PhrasebookRecapCard aids={phrasebookAids} onOpenDrill={phrasebookAids.unused.length > 0 ? onOpenPhraseDrill : null} />
        {sections.map((section) => (
          <FeedbackAccordionCard key={section.name} title={t(section.labelKey)} headline={headlineOf(section)}
            expanded={expansion.isExpanded(section)} onToggle={() => expansion.toggle(section)} expandLabel={expandLabel} collapseLabel={collapseLabel}>
            {bodyOf(section)}
          </FeedbackAccordionCard>
        ))}
      </main>
      {copied && <div className="fb-toast type-body-medium" role="status">{t('feedback.transcript_copied')}</div>}
    </div>
  )
}

const DECISION_LABEL: Record<CorrectionDecision, string> = {
  [CorrectionDecision.ACCEPTED]: 'feedback.correction_saved',
  [CorrectionDecision.NOT_ERROR]: 'feedback.correction_marked_not_error',
  [CorrectionDecision.STT_ERROR]: 'feedback.correction_marked_stt',
  [CorrectionDecision.STYLE_ONLY]: 'feedback.correction_marked_style',
  [CorrectionDecision.PENDING]: 'Not reviewed',
}

// @android HistoryCorrectionsContent
/**
 * Stored corrections: finished triage replays read-only, but anything still PENDING keeps its
 * decision buttons, routed through the History triage so the decision lands on *this* row.
 */
function HistoryCorrectionsContent({ vm, records, decisions, stats, triageEnabled, cardCount }: {
  vm: MainViewModel; records: readonly HistoryCorrectionRecord[]; decisions: ReadonlyMap<string, CorrectionDecision>
  stats: CorrectionTriageStats; triageEnabled: boolean; cardCount: number
}) {
  const t = useT()
  // rememberSaveable(records.size): reset when the record count changes.
  const [showAllState, setShowAllState] = useState({ size: records.length, showAll: false })
  const showAll = showAllState.size === records.length ? showAllState.showAll : false
  const setShowAll = (v: boolean) => setShowAllState({ size: records.length, showAll: v })
  const ordered = useMemo(() => {
    const byKey = new Map(records.map((r) => [r.correction.decisionKey(), r] as const))
    return orderCorrectionsByImpact(records.map((r) => r.correction)).map((c) => byKey.get(c.decisionKey())).filter((r): r is HistoryCorrectionRecord => r != null)
  }, [records])
  if (records.length === 0) return <p data-testid="no-corrections">{t('feedback.no_corrections')}</p>
  const visible = showAll ? ordered : ordered.slice(0, CORRECTION_PREVIEW_COUNT)

  return (
    <>
      {triageEnabled && stats.pending > 0 ? (
        <section className="hist-triage-banner" data-testid="triage-banner">
          <span className="hist-bold">{t('feedback.resume_triage')}</span>
          <span className="type-body-small">{t('feedback.resume_triage_hint').replace('{n}', String(stats.pending))}</span>
          {stats.pendingBulkAcceptable > 1 && (
            <OutlinedButton fullWidth onClick={() => vm.acceptAllHistoryHighConfidenceCorrections()}>
              {t('feedback.save_all_high_confidence').replace('{count}', String(stats.pendingBulkAcceptable))}
            </OutlinedButton>
          )}
        </section>
      ) : triageEnabled ? (
        <p className="type-body-small hist-muted" data-testid="triage-done">{t('feedback.triage_done')}</p>
      ) : null}

      {visible.map((record, index) => {
        const correction = record.correction
        const decision = decisions.get(correction.decisionKey()) ?? CorrectionDecision.PENDING
        return (
          <section key={correction.decisionKey()} className="hist-correction" data-testid="history-correction" data-decision={decision}>
            <span className="type-label-small">{`#${index + 1} · ${correction.category}`}</span>
            <span className="hist-danger-strong hist-strike" data-testid="correction-original">{correction.original}</span>
            <span className="hist-success-strong hist-bold" data-testid="correction-corrected">{correction.corrected}</span>
            {!ktIsBlank(correction.explanation) && <span className="type-body-small">{correction.explanation}</span>}
            {!ktIsBlank(correction.patternId) && <span className="type-label-small hist-muted">{`${t('Rule:')} ${correction.patternId}`}</span>}
            {!ktIsBlank(correction.l1Hypothesis) && (
              <span className="type-label-small hist-muted">{t('feedback.correction_l1_hypothesis').replace('{value}', correction.l1Hypothesis)}</span>
            )}
            <span className="type-label-small hist-muted">{t('feedback.correction_confidence').replace('{value}', `${roundToInt(correction.confidence * 100)}%`)}</span>
            <span className={`hist-bold ${decision === CorrectionDecision.ACCEPTED ? 'hist-success-strong' : 'hist-muted'}`} data-testid="decision-label">{t(DECISION_LABEL[decision])}</span>
            {record.learnerPrediction != null && (
              <span className="type-label-small hist-primary" data-testid="prediction">
                {record.learnerPrediction === 'error' ? t('feedback.review_prediction_error') : t('feedback.review_prediction_okay')}
              </span>
            )}
            {triageEnabled && decision === CorrectionDecision.PENDING ? (
              <>
                <div className="hist-row hist-gap-8 hist-equal">
                  <Button onClick={() => vm.decideHistoryCorrection(correction, CorrectionDecision.ACCEPTED)}>{t('feedback.correction_save')}</Button>
                  <OutlinedButton onClick={() => vm.decideHistoryCorrection(correction, CorrectionDecision.NOT_ERROR)}>{t('feedback.correction_not_error')}</OutlinedButton>
                </div>
                <div className="hist-row hist-gap-8 hist-equal">
                  <OutlinedButton onClick={() => vm.decideHistoryCorrection(correction, CorrectionDecision.STT_ERROR)}>{t('feedback.correction_stt_error')}</OutlinedButton>
                  <OutlinedButton onClick={() => vm.decideHistoryCorrection(correction, CorrectionDecision.STYLE_ONLY)}>{t('feedback.correction_style_only')}</OutlinedButton>
                </div>
              </>
            ) : triageEnabled ? (
              <TextButton onClick={() => vm.resetHistoryCorrectionDecision(correction)}>{t('feedback.correction_change_decision')}</TextButton>
            ) : null}
          </section>
        )
      })}
      {ordered.length > visible.length ? (
        <TextButton fullWidth onClick={() => setShowAll(true)}>{t('feedback.show_more_corrections').replace('{n}', String(ordered.length - visible.length))}</TextButton>
      ) : showAll && ordered.length > CORRECTION_PREVIEW_COUNT ? (
        <TextButton fullWidth onClick={() => setShowAll(false)}>{t('feedback.show_fewer')}</TextButton>
      ) : null}
      {cardCount > 0 && <p className="type-body-small hist-muted" data-testid="cards-generated">{t('feedback.cards_generated').replace('{n}', String(cardCount))}</p>}
    </>
  )
}

// @android HistorySelfAssessmentContent
/** Read-only self-vs-AI comparison from the self* columns (no sliders: saving targets lastSessionId). */
function HistorySelfAssessmentContent({ session, everyday, hasSelfScores }: { session: SessionEntity; everyday: boolean; hasSelfScores: boolean }) {
  const t = useT()
  if (!hasSelfScores) return <p data-testid="no-self-assessment">{t('No self-assessment was submitted for this session.')}</p>
  const rows: [string, number, number][] = everyday
    ? [
      ['Naturalness', session.selfGrammar, session.grammarScore],
      ['Interaction', session.selfMedicalAccuracy, session.medicalAccuracyScore],
      ['Comprehension & Repair', session.selfClinicalReasoning, session.clinicalReasoningScore],
      ['Fluency', session.selfFluency, session.fluencyScore],
    ]
    : [
      ['Grammar', session.selfGrammar, session.grammarScore],
      ['Medical Accuracy', session.selfMedicalAccuracy, session.medicalAccuracyScore],
      ['Clinical Reasoning', session.selfClinicalReasoning, session.clinicalReasoningScore],
      ['Professionalism', session.selfProfessionalism, session.professionalismScore],
      ['Fluency', session.selfFluency, session.fluencyScore],
    ]
  return (
    <>
      <p className="hist-bold">{t('You vs. the AI')}</p>
      <p className="type-body-small hist-muted">{t('A positive gap means the AI scored you higher than you scored yourself.')}</p>
      {rows.map(([label, self, ai]) => <SelfDeltaRow key={label} label={t(label)} ai={ai} self={self} delta={ai - self} />)}
    </>
  )
}

// @android HistorySoapContent
/** Read-only SOAP replay: the learner's saved note (if any), the AI SOAP and the reference SOAP. */
function HistorySoapContent({ session, evaluation }: { session: SessionEntity; evaluation: EvaluationResult }) {
  const t = useT()
  const studentSoap = ktIsBlank(session.studentSoapNote) ? null : session.studentSoapNote
  const aiSoap = formatSoapForDisplay(evaluation.soapNote)
  return (
    <>
      {studentSoap != null && (
        <>
          <p className="hist-bold" data-testid="soap-yours-title">{t('feedback.soap_yours')}</p>
          <p className="hist-pre-wrap" data-testid="soap-yours">{formatStudentSoap(studentSoap)}</p>
          <HorizontalDivider />
        </>
      )}
      <p className="hist-bold">{t('AI-generated SOAP')}</p>
      <div data-testid="soap-ai"><SoapNoteText note={ktIsBlank(aiSoap) ? t('feedback.no_soap') : aiSoap} /></div>
      <p className="type-body-small hist-muted">{t('feedback.soap_not_elicited_legend')}</p>
      <HorizontalDivider />
      <p className="hist-bold">{t('feedback.soap_reference')}</p>
      <p className="hist-pre-wrap" data-testid="soap-reference">{ktIsBlank(evaluation.referenceSoap) ? t('feedback.soap_na') : evaluation.referenceSoap}</p>
    </>
  )
}

// @android SessionComparisonSummary
function SessionComparisonSummary({ comparison }: { comparison: SessionAttemptComparison }) {
  const t = useT()
  return (
    <section className="hist-comparison" data-testid="same-case-progress">
      <span className="type-label-small hist-bold hist-on-secondary-container">{t('SAME CASE PROGRESS')}</span>
      <span className="type-body-medium hist-semibold" data-testid="attempt-line">{t('Attempt') + ` ${comparison.attemptNumber} / ${comparison.totalAttempts}`}</span>
      {comparison.previousCreatedAt == null ? (
        <span className="type-body-small" data-testid="first-attempt">{t('First scored attempt for this case.')}</span>
      ) : (
        <>
          <span className="type-body-small hist-medium" data-testid="overall-delta">
            {t('Overall vs. previous attempt') + ': ' + formatScoreDelta(comparison.overallDelta ?? 0.0) + ' · ' + datePart(comparison.previousCreatedAt)}
          </span>
          <span className="type-label-small hist-on-secondary-container hist-pre-wrap" data-testid="metric-deltas">
            {comparison.metricDeltas.map((d) => t(d.label) + ' ' + formatScoreDelta(d.delta)).join('  ·  ')}
          </span>
        </>
      )}
    </section>
  )
}
