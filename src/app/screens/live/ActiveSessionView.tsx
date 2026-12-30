// Port of MainActivity.kt ActiveSessionView (L1025-L2617): the full-screen live conversation —
// header (clock, case, turn badge, panel entry points, pause menu, close), KMLE strips, wrap-up
// nudge, degraded frame, beta scene cards, coaching banners, transcript / opening scaffold,
// guided cue, live checklist and the input surface (tools row, mic bar, composer, finish) — plus
// its modal layers (English-first dialog, Analyzing screen, End sheet, panels, hint picker).
//
// Panels specified by LIVE_PANELS.md / KOREAN_CPX.md / SET plug in through [LivePanelSlots];
// this screen decides only when their entry points show and what state they receive.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  AssistChip, Button, CircularProgressIndicator, DropdownMenu, DropdownMenuItem, FloatingActionButton, IconButton,
  LiveStatus, MicButton, ModalBottomSheet, OutlinedButton, OutlinedTextField, Slider, Switch, TextButton, useKeyboardVisible,
} from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { useReducedMotion, scrollBehavior } from '@/ui/theme/Motion'
import { useSaveable } from '@/ui/theme/saveable'
import { useT } from '@/i18n'
import { useFlow } from '@/state/useFlow'
import type { MainViewModel } from '@/state/MainViewModel'
import { Coach } from '@/domain/analysis/Coach'
import { DemoTour } from '@/domain/analysis/DemoTour'
import { GuidedCueEngine } from '@/domain/analysis/GuidedCueEngine'
import { InvestigationResults, type ClinicalResult, type InvestigationEvent } from '@/domain/analysis/InvestigationResults'
import { KmleCpx } from '@/domain/analysis/KmleCpx'
import { KMLE_SAMPLE_COPY, kmleSampleScript, nextKmleSampleLine } from '@/domain/analysis/KmleCpxSample'
import { SpScript } from '@/domain/analysis/SpScript'
import { SessionEndReason } from '@/domain/db/SessionRecovery'
import { SceneTransitionProtocol } from '@/domain/voice/SceneTransition'
import { MicrophoneState, VoiceConnectionState } from '@/domain/voice/VoiceClient'
import { activeSessionChecklistCoverage, checklistItemIsMet, type ActiveSessionState } from '@/domain/ui/MainViewModelModels'
import { StationChime } from '@/domain/ui/StationChime'
import { EnglishFirstIntroDialog, shouldShowEnglishFirstIntro } from '@/app/screens/onboarding/EnglishFirstIntroDialog'
import { InfoBanner } from '@/app/screens/onboarding/CoachDialogs'
import { JSONObject } from '@/lib/orgjson'
import { AnalyzingScreen, EndSessionSheet } from './AnalyzingScreen'
import {
  DemoModeBanner, GuidedCueCard, LiveChecklistCard, OpeningScaffoldCard, QuestionIdeaSheet, RelayFactCardView,
  ReturnToPreviousCharacterBar, SampleScenarioBadge, SampleScenarioControls, SceneTransitionChip, TurnStateBadge, useLatest,
} from './LiveCards'
import {
  KMLE_ANNOUNCEMENT_MS, KMLE_FINDING_MS, PARTNER_MODES, SEND_TURN_RECOVERY_MS, SPEECH_ACTIVE_LEVEL, TurnState, clockLine,
  continuationHint, deriveTurnState, elapsedSeconds, micBarCopy, modeLabels, stationSeconds, typingIndicatorText,
} from './liveModel'
import { useEnglishTts, type EnglishTts } from './tts'
import { useOpenBookAids, usePhrasebookAids, type SessionAidEnv } from '@/app/screens/livepanels/SessionAidsHost'
import { VoiceWaveform } from './VoiceWaveform'
import './live.css'

/** Sheets and dialogs owned by other UX docs; the live screen opens them with this state. */
export interface LivePanelSlots {
  FollowUpChartSheet?: (p: { caseJson: string; onDismiss: () => void }) => ReactNode
  InvestigationResultsSheet?: (p: {
    availableResults: readonly ClinicalResult[]; authoredEvents: readonly InvestigationEvent[]
    pendingEvents: readonly InvestigationEvent[]; revealedEvents: readonly InvestigationEvent[]
    onOrder: (eventId: string) => void; onViewResult: (eventId: string) => void; onDismiss: () => void
  }) => ReactNode
  InvestigationResultPrompt?: (p: { event: InvestigationEvent; onView: () => void }) => ReactNode
  TeamCommunicationBriefSheet?: (p: { caseJson: string; onDismiss: () => void }) => ReactNode
  PresentationSoapSheet?: (p: { caseJson: string; onDismiss: () => void }) => ReactNode
  KmleStationSheet?: (p: {
    caseJson: string; revealedManeuvers: readonly string[]; showFindings: boolean; showComplaint: boolean
    showChecklistHint: boolean; onDismiss: () => void
  }) => ReactNode
  AiResponseReportDialog?: (p: { aiResponse: string; surface: string; provider: string; model: string; onDismiss: () => void }) => ReactNode
}

/** A panel whose screen is not ported yet: says so plainly instead of pretending. */
function PanelNotPorted({ name, onDismiss }: { name: string; onDismiss: () => void }) {
  return (
    <ModalBottomSheet onDismissRequest={onDismiss} ariaLabel={name} className="live-sheet" dismissLabel="Close">
      <p className="type-title-medium" data-panel={name}>{name}</p>
      <p className="type-body-medium">This panel is not available in the PWA preview yet.</p>
    </ModalBottomSheet>
  )
}

/** PresentationSoapSheet.kt PresentationSoapNotes.fromCaseJson: non-null when either SOAP field exists. */
export function hasPresentationSoapNotes(caseJson: string): boolean {
  try {
    const root = new JSONObject(caseJson)
    return root.optString('presentation_ai_soap').trim().length !== 0 || root.optString('presentation_student_soap').trim().length !== 0
  } catch { return false }
}

/** `BuildConfig.AI_REPORT_ENDPOINT` — the maintainer's report endpoint (blank in public builds). */
export const AI_REPORT_ENDPOINT: string = (import.meta.env?.VITE_AI_REPORT_ENDPOINT as string | undefined) ?? ''

export interface ActiveSessionViewProps {
  viewModel: MainViewModel
  activeSession: ActiveSessionState
  /** Registers the Back handler (ShellController.setChildBackHandler). */
  registerBackHandler?: (handler: (() => void) | null) => void
  panels?: LivePanelSlots
  aiReportEndpoint?: string
  /** Test seam for speechSynthesis. */
  tts?: EnglishTts
}

// @android ActiveSessionView
export function ActiveSessionView({ viewModel: vm, activeSession, registerBackHandler, panels = {}, aiReportEndpoint = AI_REPORT_ENDPOINT, tts: ttsOverride }: ActiveSessionViewProps) {
  const t = useT()
  const s = activeSession
  const keyOf = (name: string) => `live:${s.caseId}:${s.createdAt}:${name}`
  const [textInput, setTextInput] = useState('')
  const [aiResponseToReport, setAiResponseToReport] = useState<string | null>(null)
  const [suggestedHintCategory, setSuggestedHintCategory] = useState('')
  const [showTypedInput, setShowTypedInput] = useSaveable(keyOf('showTypedInput'), false)
  const [showEndSheet, setShowEndSheet] = useSaveable(keyOf('showEndSheet'), false)
  const [showSessionMenu, setShowSessionMenu] = useSaveable(keyOf('showSessionMenu'), false)
  const [showFollowUpChart, setShowFollowUpChart] = useSaveable(keyOf('showFollowUpChart'), false)
  const [showInvestigationResults, setShowInvestigationResults] = useSaveable(keyOf('showInvestigationResults'), false)
  const [showTeamBrief, setShowTeamBrief] = useSaveable(keyOf('showTeamBrief'), false)
  const [showPresentationSoap, setShowPresentationSoap] = useSaveable(keyOf('showPresentationSoap'), false)
  const [earOnly, setEarOnly] = useSaveable(keyOf('earOnly'), false)
  const [revealedPatientTurn, setRevealedPatientTurn] = useSaveable(keyOf('revealedPatientTurn'), -1)
  const [expandedChecklistRow, setExpandedChecklistRow] = useSaveable<string | null>(keyOf('expandedChecklistRow'), null)
  const [checklistShowAll, setChecklistShowAll] = useSaveable(keyOf('checklistShowAll'), false)
  const [showHintPicker, setShowHintPicker] = useSaveable(keyOf('showHintPicker'), false)
  const [guidedHidden, setGuidedHidden] = useSaveable(keyOf('guidedHidden'), false)
  const [openingScaffoldDismissed, setOpeningScaffoldDismissed] = useSaveable(keyOf('openingScaffoldDismissed'), false)

  const voiceBackend = useFlow(vm.voiceBackend)
  const micMuted = useFlow(vm.micMuted)
  const micLevel = useFlow(vm.micLevel)
  const sceneTransition = useFlow(vm.sceneTransition)
  const sceneTransitionTimeoutMillis = useFlow(vm.sceneTransitionTimeoutMillis)
  const relayFactCard = useFlow(vm.relayFactCard)
  const sceneCharacter = useFlow(vm.sceneCharacter)
  const englishFirstIntroSeen = useFlow(vm.englishFirstIntroSeen)
  const playbackSpeed = useFlow(vm.playbackSpeed)
  const speedExperimental = useFlow(vm.playbackSpeedExperimental)
  const reducedMotion = useReducedMotion()
  const isImeVisible = useKeyboardVisible()

  const usesLiveMic = voiceBackend !== 'demo' && voiceBackend !== 'mock'
  const isSampleScenario = voiceBackend === 'demo'
  const turnState = deriveTurnState(s, micMuted)
  const isKmleSample = isSampleScenario && s.mode === KmleCpx.SESSION_MODE
  // CPX-DEMO-1: a Korean CPX station's sample is Korean, built from the station (KmleCpxSample).
  const sampleCopy = isKmleSample ? KMLE_SAMPLE_COPY : undefined
  const labels = modeLabels(s.mode, isSampleScenario, sampleCopy == null ? t : (key) => sampleCopy[key] ?? t(key))
  const authoredInvestigationEvents = useMemo(() => InvestigationResults.parseEvents(s.caseJson), [s.caseJson])
  const hasSoapNotes = useMemo(() => hasPresentationSoapNotes(s.caseJson), [s.caseJson])

  // Guided cue: coaching cases only, when Preferences leave it on.
  const guidedActive = useMemo(() => vm.live.guidedModeEnabled() && GuidedCueEngine.isCoachingCase(s.caseJson), [vm, s.caseJson])
  const defaultTts = useEnglishTts(true)
  const tts = ttsOverride ?? defaultTts
  // LIVEP: Open Book (encounter) and the Everyday Phrasebook (survival / lounge / listening) —
  // never both: the modes that have one have no card for the other (LIVE_PANELS.md §1).
  const aidEnv: SessionAidEnv = {
    viewModel: vm, activeSession: s, keyOf, usesLiveMic, isSampleScenario, isImeVisible, micMuted, tts,
    onUsePhrase: (phrase) => { setTextInput(phrase); setShowTypedInput(true) },
  }
  const openBookAids = useOpenBookAids(aidEnv)
  const phrasebookAids = usePhrasebookAids(aidEnv)
  const guidedCue = useMemo(() => (!guidedActive || guidedHidden ? null
    : GuidedCueEngine.nextCue(s.caseJson, activeSessionChecklistCoverage(s), (obj) => vm.live.guidedSuccessCount(obj))),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [guidedActive, guidedHidden, s.caseJson, s.checklist])

  // Sample scenario prepared learner lines.
  const completedSampleTurns = s.transcript.filter(([role]) => role === 'doctor').length
  const kmleSample = useMemo(() => (isKmleSample ? kmleSampleScript(s.caseJson) : null), [isKmleSample, s.caseJson])
  const nextSampleLine = kmleSample != null
    ? nextKmleSampleLine(s.caseJson, completedSampleTurns)
    : DemoTour.nextSampleLearnerLine(s.caseId, completedSampleTurns)
  const sampleLineCount = kmleSample != null ? kmleSample.doctor.length : DemoTour.sampleLearnerLineCount(s.caseId)

  // "No response? Send now" recovery: only after speech was heard, then 3.5 s of silence.
  const [heardSpeechThisTurn, setHeardSpeech] = useState(false)
  const [showSendTurnRecovery, setShowSendTurnRecovery] = useState(false)
  const speechActive = micLevel >= SPEECH_ACTIVE_LEVEL
  const latest = useLatest({ turnState, speechActive, heardSpeechThisTurn })
  useEffect(() => {
    if (turnState !== TurnState.YOUR_TURN || s.isManualTurnSending) {
      setHeardSpeech(false)
      setShowSendTurnRecovery(false)
    } else if (speechActive) {
      setHeardSpeech(true)
      setShowSendTurnRecovery(false)
    } else if (heardSpeechThisTurn) {
      const id = setTimeout(() => {
        const l = latest.current
        if (l.turnState === TurnState.YOUR_TURN && !l.speechActive && l.heardSpeechThisTurn) setShowSendTurnRecovery(true)
      }, SEND_TURN_RECOVERY_MS)
      return () => clearTimeout(id)
    }
    return undefined
  }, [turnState, speechActive, s.isManualTurnSending, heardSpeechThisTurn, latest])

  const submitTypedTurn = () => {
    if (textInput.trim().length !== 0 && vm.addLearnerTurn(textInput)) {
      setTextInput('')
      setSuggestedHintCategory('')
    }
  }

  // Back: the End sheet (non-sample); a no-op in a sample scenario and while analysing.
  const backState = useLatest({ finishing: s.isFinishing, sample: isSampleScenario })
  useEffect(() => {
    if (!registerBackHandler) return
    registerBackHandler(() => {
      if (backState.current.finishing || backState.current.sample) return
      setShowEndSheet(true)
    })
    return () => registerBackHandler(null)
  }, [registerBackHandler, backState, setShowEndSheet])

  // Clock (1 s tick), excluding user-pause time.
  const [elapsed, setElapsed] = useState(() => elapsedSeconds(s, Date.now()))
  useEffect(() => {
    setElapsed(elapsedSeconds(s, Date.now()))
    const id = setInterval(() => setElapsed(elapsedSeconds(s, Date.now())), 1_000)
    return () => clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.createdAt, s.pausedAtMillis, s.totalPausedMillis])
  const station = useMemo(() => stationSeconds(s.mode, s.caseJson), [s.mode, s.caseJson])

  // Korean CPX station: announcements, problem sheet, authored findings.
  const isKmle = s.mode === KmleCpx.SESSION_MODE
  const kmleSession = useMemo(() => (isKmle ? KmleCpx.sessionCase(s.caseJson) : null), [isKmle, s.caseJson])
  const isMockStation = isKmle && KmleCpx.mockExamId(s.caseJson).length !== 0
  const storedKmlePrefs = useMemo(() => vm.live.storedKmlePrefs(), [vm])
  const kmlePrefs = isMockStation ? { strictTimer: true, showFindings: false, showComplaint: false, showChecklistHint: false } : storedKmlePrefs
  const [showKmleSheet, setShowKmleSheet] = useSaveable(keyOf('showKmleSheet'), isMockStation)
  const [kmleAnnouncement, setKmleAnnouncement] = useState<string | null>(null)
  const kmleFlags = useRef({ warned: false, timeUp: false })
  useEffect(() => { kmleFlags.current = { warned: false, timeUp: false } }, [s.createdAt])
  useEffect(() => {
    if (!isKmle || station <= 0 || !s.isActive || s.isFinishing) return
    if (!kmleFlags.current.warned && elapsed >= station - 120 && elapsed < station) {
      kmleFlags.current.warned = true
      setKmleAnnouncement('종료 2분 전입니다. 진료를 마무리하세요.')
      void StationChime.play(false)
    }
    if (!kmleFlags.current.timeUp && elapsed >= station) {
      kmleFlags.current.timeUp = true
      void StationChime.play(true)
      if (kmlePrefs.strictTimer) {
        setKmleAnnouncement('시험 종료. 채점을 시작합니다.')
        vm.finishSession()
      } else {
        setKmleAnnouncement('시험 종료 시간입니다. 실제 시험에서는 여기서 바로 나가야 합니다.')
      }
    }
  }, [isKmle, elapsed, station, s.isActive, s.isFinishing, kmlePrefs.strictTimer, vm])
  useEffect(() => {
    if (kmleAnnouncement == null) return
    const id = setTimeout(() => setKmleAnnouncement(null), KMLE_ANNOUNCEMENT_MS)
    return () => clearTimeout(id)
  }, [kmleAnnouncement])
  const latestManeuver = s.revealedExamManeuvers[s.revealedExamManeuvers.length - 1] ?? null
  const latestExamFinding = useMemo(() => {
    const script = kmleSession?.script
    if (latestManeuver == null || script == null) return null
    return SpScript.findingsFor(script, [latestManeuver])[0] ?? null
  }, [latestManeuver, kmleSession])
  const [visibleExamFinding, setVisibleExamFinding] = useState(latestExamFinding)
  useEffect(() => {
    setVisibleExamFinding(latestExamFinding)
    if (latestExamFinding == null) return
    const id = setTimeout(() => setVisibleExamFinding(null), KMLE_FINDING_MS)
    return () => clearTimeout(id)
  }, [latestExamFinding])

  // Transcript autoscroll to the last transcript item (jump under reduced motion or with the keyboard up).
  const lastItemRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (s.transcript.length === 0) return
    lastItemRef.current?.scrollIntoView?.({ block: 'end', behavior: reducedMotion || isImeVisible ? 'auto' : scrollBehavior(false) })
  }, [s.transcript.length, isImeVisible, reducedMotion])

  // One-time coaching banners (marked seen on first display).
  const [wasSessionTipSeen] = useState(() => vm.isCoachPrimerSeen(Coach.KEY_SESSION_TIP))
  const [showSessionTip, setShowSessionTip] = useState(() => !isSampleScenario && !wasSessionTipSeen)
  useEffect(() => {
    if (!isSampleScenario && !wasSessionTipSeen) vm.markCoachPrimerSeen(Coach.KEY_SESSION_TIP)
  }, [isSampleScenario, wasSessionTipSeen, vm])
  const [wasSpeakOptionalSeen] = useState(() => vm.isCoachPrimerSeen(Coach.KEY_FIRST_LIVE_SPEAK_OPTIONAL))
  const [showSpeakOptional, setShowSpeakOptional] = useState(() => usesLiveMic && !wasSpeakOptionalSeen)
  useEffect(() => {
    if (usesLiveMic && !wasSpeakOptionalSeen) vm.markCoachPrimerSeen(Coach.KEY_FIRST_LIVE_SPEAK_OPTIONAL)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const [wasOpeningScaffoldSeen] = useState(() => vm.isCoachPrimerSeen(Coach.KEY_OPENING_SCAFFOLD))
  const showOpeningScaffold = usesLiveMic && s.mode === 'encounter' && s.transcript.length === 0 && !wasOpeningScaffoldSeen && !openingScaffoldDismissed
  useEffect(() => {
    if (!isSampleScenario && s.transcript.length !== 0) {
      vm.markCoachPrimerSeen(Coach.KEY_OPENING_SCAFFOLD)
      if (!vm.englishFirstIntroSeen.value) vm.markEnglishFirstIntroSeen()
    }
  }, [s.transcript.length === 0, isSampleScenario, vm]) // eslint-disable-line react-hooks/exhaustive-deps

  const menuAnchor = useRef<HTMLButtonElement>(null)
  // A Korean CPX station is Korean-only, screen-reader announcements included (CPX-DEMO-1).
  const announceT = s.mode === KmleCpx.SESSION_MODE ? (key: string) => KMLE_LIVE_ANNOUNCEMENTS[key] ?? t(key) : t
  const statusAnnouncement = turnState === TurnState.PAUSED ? announceT('Connection lost — your transcript is safe')
    : turnState === TurnState.FAILED ? announceT('Voice connection unavailable — your transcript is safe')
      : turnState === TurnState.CONNECTING ? announceT('Connecting to patient…')
        : turnState === TurnState.PATIENT_SPEAKING ? turnStateText(turnState, s.mode, announceT) : s.error

  // ── modal layers, in Android order ──────────────────────────────────────────────────────────
  const englishFirst = shouldShowEnglishFirstIntro({ mode: s.mode, isSampleScenario, englishFirstIntroSeen, showOpeningScaffold })
    ? <EnglishFirstIntroDialog onDismiss={() => vm.markEnglishFirstIntroSeen()} /> : null

  if (s.isFinishing) {
    return (
      <div className="live-root" data-live="analyzing">
        {englishFirst}
        <AnalyzingScreen
          activeSession={s}
          onRetry={() => vm.finishSession()}
          onContinueInBackground={() => vm.continueAnalysisInBackground()}
          onSkipKeepTranscript={() => vm.cancelSession(SessionEndReason.KEPT_UNANALYZED)}
        />
      </div>
    )
  }

  const partnerTurn = ([role]: readonly [string, string]) => role !== 'doctor' && role !== SceneTransitionProtocol.NARRATOR_ROLE
  const micEnabled = s.voiceConnectionState === VoiceConnectionState.READY && s.microphoneState === MicrophoneState.AVAILABLE
  const [micLabel, micSub] = micBarCopy(turnState, t)
  const degraded = turnState === TurnState.PAUSED || turnState === TurnState.FAILED
  const clock = clockLine(s.mode, elapsed, station, t)
  const reportEnabled = !isSampleScenario && aiReportEndpoint.trim().length !== 0

  return (
    <div className="live-root" data-live="conversation" data-ime={isImeVisible ? 'visible' : 'hidden'} data-kmle={isKmle ? 'true' : undefined}>
      {englishFirst}
      <LiveStatus status={statusAnnouncement ?? null} />
      {showEndSheet && (
        <EndSessionSheet
          onDismiss={() => setShowEndSheet(false)}
          onFinishAndAnalyze={() => { setShowEndSheet(false); vm.finishSession() }}
          onKeepTalking={() => setShowEndSheet(false)}
          onDiscard={() => { setShowEndSheet(false); vm.cancelSession(SessionEndReason.DISCARDED) }}
        />
      )}
      {showFollowUpChart && (panels.FollowUpChartSheet?.({ caseJson: s.caseJson, onDismiss: () => setShowFollowUpChart(false) })
        ?? <PanelNotPorted name="FollowUpChartSheet" onDismiss={() => setShowFollowUpChart(false)} />)}
      {showInvestigationResults && (panels.InvestigationResultsSheet?.({
        availableResults: s.availableResults, authoredEvents: authoredInvestigationEvents, pendingEvents: s.pendingInvestigationEvents,
        revealedEvents: s.revealedInvestigationEvents, onOrder: (id) => vm.orderInvestigation(id), onViewResult: (id) => vm.revealInvestigationResult(id),
        onDismiss: () => setShowInvestigationResults(false),
      }) ?? <PanelNotPorted name="InvestigationResultsSheet" onDismiss={() => setShowInvestigationResults(false)} />)}
      {showTeamBrief && (panels.TeamCommunicationBriefSheet?.({ caseJson: s.caseJson, onDismiss: () => setShowTeamBrief(false) })
        ?? <PanelNotPorted name="TeamCommunicationBriefSheet" onDismiss={() => setShowTeamBrief(false)} />)}
      {showKmleSheet && kmleSession != null && (panels.KmleStationSheet?.({
        caseJson: s.caseJson, revealedManeuvers: s.revealedExamManeuvers, showFindings: kmlePrefs.showFindings,
        showComplaint: kmlePrefs.showComplaint, showChecklistHint: kmlePrefs.showChecklistHint, onDismiss: () => setShowKmleSheet(false),
      }) ?? <PanelNotPorted name="KmleStationSheet" onDismiss={() => setShowKmleSheet(false)} />)}
      {showPresentationSoap && hasSoapNotes && (panels.PresentationSoapSheet?.({ caseJson: s.caseJson, onDismiss: () => setShowPresentationSoap(false) })
        ?? <PanelNotPorted name="PresentationSoapSheet" onDismiss={() => setShowPresentationSoap(false)} />)}
      {openBookAids.layers}
      {phrasebookAids.layers}
      {showHintPicker && (
        <QuestionIdeaSheet
          options={s.phaseHintOptions}
          onDismiss={() => setShowHintPicker(false)}
          onPick={(hint) => {
            setShowHintPicker(false)
            setTextInput(hint.question)
            setSuggestedHintCategory(hint.category)
            setShowTypedInput(true)
            vm.recordLearningEvent('continuation_hint', { reason: hint.reason, domain: hint.domainKey })
          }}
        />
      )}

      {isSampleScenario && !isImeVisible && <DemoModeBanner copy={sampleCopy} />}

      <header className={['live-header', isImeVisible ? 'live-header--compact' : ''].join(' ')}>
        <div className="live-header__row">
          <div className="live-header__titles">
            <p className={['type-label-small', 'live-black', clock.alert ? 'live-clock--alert' : 'live-clock'].join(' ')} data-testid="live-clock">{clock.text}</p>
            <h1 className={['type-title-medium', 'live-bold', 'live-case-name', isImeVisible ? 'live-lines-1' : 'live-lines-2'].join(' ')}>{s.caseName}</h1>
          </div>
          <div className="live-header__actions">
            {isSampleScenario ? <SampleScenarioBadge copy={sampleCopy} /> : <TurnStateBadge state={turnState} partnerIsPatient={!PARTNER_MODES.has(s.mode)} />}
            {kmleSession != null && (
              <TextButton icon="Description" className="live-on-primary live-bold" onClick={() => setShowKmleSheet(true)}>
                {s.revealedExamManeuvers.length === 0 || !kmlePrefs.showFindings ? '문제' : `문제·소견 ${s.revealedExamManeuvers.length}`}
              </TextButton>
            )}
            {s.mode === 'follow_up' && <IconButton icon="Description" contentDescription={t('Chart review')} tint="var(--palette-light-surface)" onClick={() => setShowFollowUpChart(true)} />}
            {(authoredInvestigationEvents.length > 0 || s.availableResults.length > 0 || s.pendingInvestigationEvents.length > 0 || s.revealedInvestigationEvents.length > 0) && (
              <IconButton icon="Science" contentDescription={t('Tests & results')} tint="var(--palette-light-surface)" onClick={() => setShowInvestigationResults(true)} />
            )}
            {(s.mode === 'team_communication' || s.mode === 'nursing') && (
              <IconButton icon="Description" contentDescription={t('Team handoff brief')} tint="var(--palette-light-surface)" onClick={() => setShowTeamBrief(true)} />
            )}
            {s.mode === 'presentation' && hasSoapNotes && (
              <TextButton icon="Description" className="live-on-primary live-bold" onClick={() => setShowPresentationSoap(true)}>{t('SOAP')}</TextButton>
            )}
            {!isSampleScenario && (
              <span className="live-menu-anchor">
                <IconButton ref={menuAnchor} icon="MoreVert" contentDescription={t('More session controls')} tint="var(--palette-light-surface)" onClick={() => setShowSessionMenu(true)} />
                <DropdownMenu expanded={showSessionMenu} onDismissRequest={() => setShowSessionMenu(false)} anchorRef={menuAnchor} ariaLabel={t('More session controls')}>
                  <DropdownMenuItem
                    text={t(s.voiceConnectionState === VoiceConnectionState.USER_PAUSED ? 'Resume session' : 'Pause session')}
                    leadingIcon={s.voiceConnectionState === VoiceConnectionState.USER_PAUSED ? 'PlayArrow' : 'Pause'}
                    enabled={!s.isSessionControlBusy}
                    onClick={() => { setShowSessionMenu(false); vm.toggleSessionPaused() }}
                  />
                </DropdownMenu>
              </span>
            )}
            {!isSampleScenario && <IconButton icon="Close" contentDescription={t('End session')} tint="var(--palette-light-surface)" onClick={() => setShowEndSheet(true)} />}
          </div>
        </div>
        {!isSampleScenario && s.status.trim().length !== 0 && !isImeVisible && !degraded && (
          <p className="type-label-small live-status-line" data-testid="live-status">{s.status}</p>
        )}
      </header>

      {kmleAnnouncement != null && <div className="live-kmle-announcement type-body-medium live-bold" role="status">{kmleAnnouncement}</div>}
      {visibleExamFinding != null && kmleSession != null && kmlePrefs.showFindings && (
        <button type="button" className="live-kmle-finding" onClick={() => setShowKmleSheet(true)}>
          <span className="type-label-large live-bold">{`진찰 소견 · ${kmleSession.maneuverKo(visibleExamFinding.maneuver)}` + (SpScript.painful(visibleExamFinding) ? ' (통증 있음)' : '')}</span>
          <span className="type-body-small">{visibleExamFinding.finding}</span>
        </button>
      )}

      {!isSampleScenario && s.wrapUpSuggested && !degraded && (
        <button type="button" className="live-wrapup" onClick={() => setShowEndSheet(true)}>
          <Icon name="CheckCircle" contentDescription={null} size={18} />
          <span className="type-body-small live-grow">{t("Good moment to wrap up — finish when you're ready, or keep going.")}</span>
          <span className="type-label-large live-bold">{t('End')}</span>
        </button>
      )}

      {degraded ? (
        <section className="live-degraded" data-testid="degraded-frame">
          <p className="live-bold">{turnState === TurnState.PAUSED ? t('Connection lost — your transcript is safe') : t('Voice connection unavailable — your transcript is safe')}</p>
          <p className="type-body-small">{s.error ?? s.status}</p>
          <TextButton onClick={() => vm.finishSession()}>{t('✓ End here & analyze what I have')}</TextButton>
        </section>
      ) : s.error != null ? (
        <p className="live-error-strip type-body-small" role="alert">{s.error}</p>
      ) : null}

      {s.pendingInvestigationEvents[0] != null && (() => {
        const event = s.pendingInvestigationEvents[0]
        const onView = () => { vm.revealInvestigationResult(event.id); setShowInvestigationResults(true) }
        return panels.InvestigationResultPrompt?.({ event, onView }) ?? (
          <div className="live-investigation-prompt" data-event-id={event.id}>
            <span className="type-body-small live-grow">{event.availabilityMessage || event.title}</span>
            <TextButton onClick={onView}>{event.title}</TextButton>
          </div>
        )
      })()}

      {sceneTransition != null && (
        <SceneTransitionChip proposal={sceneTransition} timeoutMillis={sceneTransitionTimeoutMillis} reducedMotion={reducedMotion}
          onAccept={() => vm.acceptSceneTransition()} onDismiss={() => vm.dismissSceneTransition()} />
      )}
      {relayFactCard != null && <RelayFactCardView card={relayFactCard} onReady={() => vm.startRelayReport()} onDismiss={() => vm.dismissRelayFactCard()} />}
      {sceneCharacter != null && <ReturnToPreviousCharacterBar role={sceneCharacter} onReturn={() => vm.returnToPreviousCharacter()} />}

      {showSpeakOptional && !isImeVisible && (
        <InfoBanner className="live-banner" text={t('early.speak_optional_tip')} onDismiss={() => setShowSpeakOptional(false)} />
      )}
      {showSessionTip && !showOpeningScaffold && !isImeVisible && (
        <InfoBanner className="live-banner" text={t(Coach.firstSessionTipKey(voiceBackend === 'demo' || voiceBackend === 'mock'))} onDismiss={() => setShowSessionTip(false)} />
      )}

      <div className="live-conversation">
        {showOpeningScaffold ? (
          <div className="live-opening">
            <p className="type-body-medium live-waiting">{t('coach.opening_scaffold.waiting')}</p>
            <OpeningScaffoldCard
              line={Coach.openingScaffoldLine(s.caseName, t)}
              showEnglishFirstFraming={!englishFirstIntroSeen}
              onHearIt={() => tts.speak(Coach.openingScaffoldLine(s.caseName, t))}
              onHide={() => {
                vm.markCoachPrimerSeen(Coach.KEY_OPENING_SCAFFOLD)
                if (!englishFirstIntroSeen) vm.markEnglishFirstIntroSeen()
                setOpeningScaffoldDismissed(true)
              }}
            />
          </div>
        ) : (
          <div className="live-transcript" role="log">
            {s.transcript.map(([role, text], index) => {
              const isLast = index === s.transcript.length - 1
              if (role === SceneTransitionProtocol.NARRATOR_ROLE) {
                return <div key={index} ref={isLast ? lastItemRef : undefined} className="live-narrator type-label-medium" data-role="narrator">{text}</div>
              }
              const isDoctor = role === 'doctor'
              const visibleText = !isDoctor && earOnly && revealedPatientTurn !== index ? t('🔊 Audio-only turn — listen before revealing') : text
              return (
                <div key={index} ref={isLast ? lastItemRef : undefined} className={['live-bubble-row', isDoctor ? 'live-bubble-row--learner' : 'live-bubble-row--partner'].join(' ')}>
                  <div className={['live-bubble', isDoctor ? 'live-bubble--learner' : 'live-bubble--partner'].join(' ')} data-role={isDoctor ? 'learner' : 'partner'}>
                    <p className="type-label-small live-bold live-bubble__label">{isDoctor ? labels[0] : labels[1]}</p>
                    <p className="type-body-medium live-bubble__text">{visibleText}</p>
                    {!isDoctor && reportEnabled && (
                      <TextButton icon="Flag" className="live-report" onClick={() => setAiResponseToReport(text)}>{t('ai_report.action')}</TextButton>
                    )}
                  </div>
                </div>
              )
            })}
            {s.isAILoading && (
              <div className="live-bubble-row live-bubble-row--partner" data-testid="typing-indicator">
                <div className="live-typing">
                  <CircularProgressIndicator size={16} strokeWidth={2} ariaLabel={null} />
                  <span className="type-body-medium">{s.mode === KmleCpx.SESSION_MODE ? `${labels[1]}가 대답하는 중…` : typingIndicatorText(labels[1], t)}</span>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {!isSampleScenario && guidedCue != null && !isImeVisible && (
        <GuidedCueCard cue={guidedCue} ttsReady={tts.ready} onListen={() => tts.speak(guidedCue.modelPhrase)} onHide={() => setGuidedHidden(true)} />
      )}

      {!isSampleScenario && s.checklist.length > 0 && !isImeVisible && (
        <LiveChecklistCard
          checklist={s.checklist}
          showAll={checklistShowAll}
          onToggleShowAll={() => setChecklistShowAll((v) => !v)}
          expandedObjective={expandedChecklistRow}
          onRowClick={(objective) => setExpandedChecklistRow((cur) => (cur === objective ? null : objective))}
          onCorrect={(objective) => vm.cycleChecklistOverride(objective)}
        />
      )}

      <section className="live-input">
        {openBookAids.hud}
        {!isSampleScenario && !isImeVisible && (s.mode === 'survival' || s.mode === 'listening' || s.mode === 'lounge') && (
          <>
            <div className="live-row live-row--between">
              <span className="live-row"><Icon name="Headphones" contentDescription={null} size={18} /><span>{t('Ear-only practice')}</span></span>
              <Switch checked={earOnly} ariaLabel={t('Ear-only practice')} onCheckedChange={(on) => { setEarOnly(on); if (!on) setRevealedPatientTurn(-1) }} />
            </div>
            {earOnly && s.transcript.some(partnerTurn) && (
              <TextButton onClick={() => {
                let last = -1
                s.transcript.forEach((turn, i) => { if (partnerTurn(turn)) last = i })
                setRevealedPatientTurn(last)
                vm.recordLearningEvent('transcript_reveal', { scope: 'last_line' })
              }}>{t('Reveal last line')}</TextButton>
            )}
          </>
        )}

        {!isSampleScenario && !isImeVisible && (
          <div className="live-tools" data-testid="tools-row">
            <span className="live-row live-speed">
              <Icon name="Speed" contentDescription={t('Playback speed')} size={16} />
              <span className="live-speed__value">{`${formatSpeed(playbackSpeed)}x`}</span>
              <Slider value={playbackSpeed} valueRange={[0.5, 2.5]} steps={7} ariaLabel={t('Playback speed')} valueText={`${formatSpeed(playbackSpeed)}x`}
                className="live-speed__slider" onValueChange={(raw) => vm.setPlaybackSpeed(Math.round(raw * 100) / 100)} />
              {speedExperimental && <span className="live-speed__experimental">{t('experimental')}</span>}
            </span>
            {s.mode !== 'survival' && s.mode !== KmleCpx.SESSION_MODE && (
              <AssistChip
                className="live-hint-chip"
                label={t('Stuck? Question idea')}
                leadingIcon="Lightbulb"
                onClick={() => {
                  if (s.phaseHintOptions.length > 0) {
                    setShowHintPicker(true)
                  } else {
                    const hint = continuationHint(s.mode, s.phaseHint, s.phaseHintCategory, t)
                    setTextInput(hint.text)
                    setSuggestedHintCategory(hint.category)
                    setShowTypedInput(true)
                    vm.recordLearningEvent('continuation_hint')
                  }
                }}
              />
            )}
            {openBookAids.chips}
            {phrasebookAids.chips}
          </div>
        )}

        {usesLiveMic && !isImeVisible && (
          <>
            <div className="live-mic-bar" data-turn-state={turnState}
              data-animations={turnState === TurnState.YOUR_TURN && !reducedMotion ? 'micPulseScale micPulseAlpha' : undefined}>
              <MicButton enabled={micEnabled} muted={micMuted} listening={turnState === TurnState.YOUR_TURN} onToggleMute={() => vm.toggleMicMuted()} t={t} />
              <div className="live-mic-bar__status">
                <p className={['type-body-medium', 'live-bold', turnState === TurnState.MUTED ? 'live-danger-text' : ''].join(' ')} data-testid="mic-label">{micLabel}</p>
                {turnState === TurnState.YOUR_TURN
                  ? <VoiceWaveform level={micLevel} active reducedMotion={reducedMotion} color="var(--palette-danger-red-strong)" className="live-mic-bar__wave" />
                  : <p className="type-label-small live-muted" data-testid="mic-sub">{micSub}</p>}
              </div>
              <button type="button" className="live-end-pill" onClick={() => setShowEndSheet(true)}>{'■ ' + t('End')}</button>
            </div>
            {s.voiceConnectionState === VoiceConnectionState.USER_PAUSED && (
              <Button fullWidth icon="PlayArrow" disabled={s.isSessionControlBusy} onClick={() => vm.toggleSessionPaused()}>{t('Resume session')}</Button>
            )}
            {showSendTurnRecovery && (
              <OutlinedButton fullWidth icon="Send"
                disabled={!(micEnabled && !micMuted && !s.isAILoading && !s.isManualTurnSending)}
                onClick={() => { setShowSendTurnRecovery(false); setHeardSpeech(false); vm.finishCurrentLearnerTurn() }}>
                {t('No response? Send now')}
              </OutlinedButton>
            )}
            <TextButton onClick={() => setShowTypedInput((v) => !v)}>{showTypedInput ? t('Hide typing') : '⌨ ' + t('Type instead')}</TextButton>
          </>
        )}

        {isSampleScenario && (
          <SampleScenarioControls
            nextLine={nextSampleLine}
            completedTurns={completedSampleTurns}
            totalTurns={sampleLineCount}
            enabled={s.voiceConnectionState === VoiceConnectionState.READY && !s.isAILoading}
            onNext={() => { if (nextSampleLine != null) vm.addLearnerTurn(nextSampleLine) }}
            onFinish={() => vm.finishSession()}
            copy={sampleCopy}
          />
        )}

        {!isSampleScenario && (showTypedInput || !usesLiveMic) && (
          <>
            {suggestedHintCategory.trim().length !== 0 && (
              <p className="live-hint-caption" data-testid="hint-caption">
                <Icon name="Lightbulb" contentDescription={null} size={14} />
                <span>{t('Question idea') + ' · ' + t(suggestedHintCategory)}</span>
              </p>
            )}
            <form className="live-composer" onSubmit={(e) => { e.preventDefault(); submitTypedTurn() }}>
              <OutlinedTextField
                value={textInput}
                onValueChange={(v) => { setTextInput(v); if (v.trim().length === 0) setSuggestedHintCategory('') }}
                placeholder={labels[2]}
                singleLine
                enterKeyHint="send"
                className="live-composer__field"
              />
              <FloatingActionButton icon="Send" contentDescription={t('Send')} className="live-composer__send" onClick={submitTypedTurn} />
            </form>
          </>
        )}

        {!isSampleScenario && !usesLiveMic && !isImeVisible && (
          <Button fullWidth onClick={() => setShowEndSheet(true)} className="live-finish">
            <span>{labels[3]}</span>
            <Icon name="CheckCircle" contentDescription={t('Submit Case')} />
          </Button>
        )}
      </section>

      {aiResponseToReport != null && aiReportEndpoint.trim().length !== 0 && panels.AiResponseReportDialog?.({
        aiResponse: aiResponseToReport, surface: 'live_patient_response', provider: voiceBackend,
        model: vm.getVoiceModelForBackend(voiceBackend), onDismiss: () => setAiResponseToReport(null),
      })}
    </div>
  )
}

const KMLE_LIVE_ANNOUNCEMENTS: Readonly<Record<string, string>> = {
  'Connection lost — your transcript is safe': '연결이 끊겼어요. 대화 기록은 안전해요.',
  'Voice connection unavailable — your transcript is safe': '음성 연결을 쓸 수 없어요. 대화 기록은 안전해요.',
  'Connecting to patient…': '환자와 연결하는 중…',
  'Patient speaking': '환자가 말하는 중',
}

function turnStateText(state: TurnState, mode: string, t: (k: string) => string): string {
  return state === TurnState.PATIENT_SPEAKING ? t(PARTNER_MODES.has(mode) ? 'Partner speaking' : 'Patient speaking') : ''
}

/** `((speed * 100).roundToInt() / 100f)` printed as a Kotlin Float ("1.0", "1.25"). */
export function formatSpeed(speed: number): string {
  const v = Math.round(speed * 100) / 100
  return Number.isInteger(v) ? v.toFixed(1) : String(v)
}

/** Whether a checklist row is met (re-exported for tests of the live card). */
export const isChecklistRowMet = checklistItemIsMet
