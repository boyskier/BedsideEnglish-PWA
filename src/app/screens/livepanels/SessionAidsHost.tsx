// The Open Book and Everyday Phrasebook wiring of MainActivity.kt ActiveSessionView (L1090-L1240
// state + mic hold, L1577-L1649 dialog and sheets, L2195-L2212 HUD strip, L2335-L2359 chips),
// LIVE_PANELS.md §1, §3, §6. One hook per answer sheet; ActiveSessionView places the pieces.
//
// Per-case `rememberSaveable(activeSession.caseId)` flags use the live screen's saveable key, so
// they survive a reload of the tab and reset with the session (§8).
import { useEffect, useMemo, type ReactNode } from 'react'
import { useFlow } from '@/state/useFlow'
import { useSaveable } from '@/ui/theme/saveable'
import type { MainViewModel } from '@/state/MainViewModel'
import { EverydayPhrasebook } from '@/domain/analysis/EverydayPhrasebook'
import { MyPhrasebook } from '@/domain/analysis/MyPhrasebook'
import { ClosingLevel, OpenBookEngine, OpenBookLevel } from '@/domain/analysis/OpenBookEngine'
import { checklistItemIsMet, type ActiveSessionState } from '@/domain/ui/MainViewModelModels'
import { ktIsBlank } from '@/lib/kt'
import { PhrasebookChip, PhrasebookSheet } from '@/app/screens/review/EverydayPhrasebookUi'
import { OpenBookBriefingDialog, OpenBookChip, OpenBookHudStrip, OpenBookPhrasesChip, OpenBookSheet } from './OpenBookSheet'

export interface SessionAidEnv {
  viewModel: MainViewModel
  activeSession: ActiveSessionState
  /** The live screen's per-session saveable key (`live:<caseId>:<createdAt>:<name>`). */
  keyOf: (name: string) => string
  /** `voiceBackend !in setOf("demo", "mock")` */
  usesLiveMic: boolean
  /** `voiceBackend == "demo"` */
  isSampleScenario: boolean
  isImeVisible: boolean
  micMuted: boolean
  tts: { ready: boolean; speak(text: string): void }
  /** "Put it in the message box": `textInput = phrase; showTypedInput = true` (never sends). */
  onUsePhrase: (phrase: string) => void
}

export interface SessionAidPieces {
  /** Modal layers (pre-visit dialog, sheet). */
  layers: ReactNode
  /** First child of the composer surface. */
  hud: ReactNode
  /** Composer chip-row entries, after "Stuck? Question idea". */
  chips: ReactNode
}

/** Open Book: briefing dialog, chips, sheet, HUD strip and the microphone hold. */
export function useOpenBookAids(env: SessionAidEnv): SessionAidPieces {
  const { viewModel: vm, activeSession: s, keyOf, usesLiveMic, isSampleScenario, isImeVisible, micMuted, tts } = env
  const openBookCard = useFlow(vm.openBookCard)
  const openBookEnabled = useFlow(vm.openBookEnabled)
  const openBookLevel = useFlow(vm.openBookLevel)
  const openBookClosingLevel = useFlow(vm.openBookClosingLevel)
  const openBookMicPolicy = useFlow(vm.openBookMicPolicy)
  const openBookBriefed = useFlow(vm.openBookBriefed)
  const openBookBriefingPending = useFlow(vm.openBookBriefingPending)
  const openBookPreviousLevel = useFlow(vm.openBookPreviousLevel)
  const [showOpenBook, setShowOpenBook] = useSaveable(keyOf('showOpenBook'), false)
  const [openBookInitialPhrases, setOpenBookInitialPhrases] = useSaveable(keyOf('openBookInitialPhrases'), false)
  // Whether *this sheet* is what is holding the microphone muted. Without it, closing the sheet
  // would un-mute a learner who had deliberately muted themselves before opening it.
  const [openBookHeldMic, setOpenBookHeldMic] = useSaveable(keyOf('openBookHeldMic'), false)
  // Set once the learner has taken the microphone back by hand; from then on the sheet stops
  // managing the mic for the rest of the session.
  const [openBookMicUnmanaged, setOpenBookMicUnmanaged] = useSaveable(keyOf('openBookMicUnmanaged'), false)
  // The learner dismissed the pinned strip (per case; restored by any later open).
  const [openBookHudDismissed, setOpenBookHudDismissed] = useSaveable(keyOf('openBookHudDismissed'), false)

  const coverage = useMemo(
    () => new Map(s.openBookChecklist.map((it) => [it.objective, { isMet: checklistItemIsMet(it) }])),
    [s.openBookChecklist],
  )

  const closeOpenBook = () => {
    setShowOpenBook(false)
    setOpenBookInitialPhrases(false)
    if (openBookHeldMic) {
      vm.setMicMuted(false)
      setOpenBookHeldMic(false)
    }
  }
  /** Preserve a manual mute no matter which Open Book entry point was used. */
  const open = (phrases: boolean) => {
    setOpenBookInitialPhrases(phrases)
    if (OpenBookEngine.shouldLeaveMicUnmanaged(micMuted, openBookHeldMic)) setOpenBookMicUnmanaged(true)
    setShowOpenBook(true)
    setOpenBookHudDismissed(false)
  }

  // The microphone hold, re-applied whenever the sheet or its level changes rather than decided
  // once when it opens; judged on the level the sheet shows (ODDITY LIVEP-1).
  useEffect(() => {
    if (!usesLiveMic || openBookMicUnmanaged) return
    const hold = showOpenBook && OpenBookEngine.shouldHoldMic(
      openBookMicPolicy, OpenBookEngine.displayedLevel(openBookLevel, openBookBriefed), openBookClosingLevel)
    if (hold !== openBookHeldMic) {
      vm.setMicMuted(hold)
      setOpenBookHeldMic(hold)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showOpenBook, openBookLevel, openBookBriefed, openBookClosingLevel, openBookMicPolicy, usesLiveMic, openBookMicUnmanaged])

  if (openBookCard == null) return { layers: null, hud: null, chips: null }
  const card = openBookCard
  const anySay = card.mustAsk.some((it) => it.say != null && !ktIsBlank(it.say))

  const layers = (
    <>
      {/* The case preview holds the voice transport, so reading it can never be captured as speech. */}
      {openBookBriefingPending && !openBookBriefed && !isSampleScenario && (
        <OpenBookBriefingDialog card={card} stateKey={keyOf('openBookBriefing')} onStart={(reviewedPreview) => vm.resolveOpenBookBriefing(reviewedPreview)} />
      )}
      {showOpenBook && (
        <OpenBookSheet
          card={card}
          level={openBookLevel}
          closingLevel={openBookClosingLevel}
          coverage={coverage}
          previousLevel={openBookPreviousLevel}
          micHeld={openBookHeldMic}
          micAvailable={usesLiveMic}
          briefed={openBookBriefed}
          ttsReady={tts.ready}
          onReveal={(level) => vm.revealOpenBook(level)}
          onRevealClosing={(level) => vm.revealOpenBookClosing(level)}
          onReleaseMic={() => {
            vm.setMicMuted(false)
            setOpenBookHeldMic(false)
            setOpenBookMicUnmanaged(true)
          }}
          onListen={(text) => tts.speak(text)}
          onUsePhrase={(phrase) => {
            closeOpenBook()
            env.onUsePhrase(phrase)
          }}
          initialPhrases={openBookInitialPhrases}
          onDismiss={closeOpenBook}
        />
      )}
    </>
  )

  // Appears only once the sheet has been opened far enough to have something worth pinning.
  const hudVisible = !showOpenBook && !openBookHudDismissed && !isImeVisible &&
    (openBookBriefed || openBookLevel.step >= OpenBookLevel.CHECKLIST.step || openBookClosingLevel !== ClosingLevel.HIDDEN)
  const hud = hudVisible
    ? <OpenBookHudStrip card={card} coverage={coverage} closingLevel={openBookClosingLevel} onOpen={() => open(false)} onUnpin={() => setOpenBookHudDismissed(true)} />
    : null

  // Open Book sits beside "Stuck?": that one is for phrasing the next question, this one for
  // not knowing what the next question is. The preference hides only the mid-visit chip.
  const chips = openBookEnabled || openBookBriefed ? (
    <>
      <OpenBookChip level={openBookLevel} briefed={openBookBriefed} onClick={() => open(false)} />
      {openBookBriefed && anySay && <OpenBookPhrasesChip onClick={() => open(true)} />}
    </>
  ) : null

  return { layers, hud, chips }
}

/** Everyday Phrasebook in session: chip + staged sheet, sharing the Open Book mic policy. */
export function usePhrasebookAids(env: SessionAidEnv): SessionAidPieces {
  const { viewModel: vm, activeSession: s, keyOf, usesLiveMic, micMuted, tts } = env
  const phrasebookCard = useFlow(vm.phrasebookCard)
  const phrasebookLevel = useFlow(vm.phrasebookLevel)
  const myPhrasebook = useFlow(vm.myPhrasebook)
  const openBookMicPolicy = useFlow(vm.openBookMicPolicy)
  const [showPhrasebook, setShowPhrasebook] = useSaveable(keyOf('showPhrasebook'), false)
  const [phrasebookHeldMic, setPhrasebookHeldMic] = useSaveable(keyOf('phrasebookHeldMic'), false)
  const [phrasebookMicUnmanaged, setPhrasebookMicUnmanaged] = useSaveable(keyOf('phrasebookMicUnmanaged'), false)

  const usage = useMemo(
    () => new Map(s.phrasebookUsage.map((it) => [it.objective, { isMet: checklistItemIsMet(it) }])),
    [s.phrasebookUsage],
  )

  const closePhrasebook = () => {
    setShowPhrasebook(false)
    if (phrasebookHeldMic) {
      vm.setMicMuted(false)
      setPhrasebookHeldMic(false)
    }
  }
  const openPhrasebook = () => {
    if (OpenBookEngine.shouldLeaveMicUnmanaged(micMuted, phrasebookHeldMic)) setPhrasebookMicUnmanaged(true)
    setShowPhrasebook(true)
  }

  // The same hold for the everyday sheet; released at the sentence level, which is read aloud.
  useEffect(() => {
    if (!usesLiveMic || phrasebookMicUnmanaged) return
    const hold = showPhrasebook && EverydayPhrasebook.shouldHoldMic(openBookMicPolicy, phrasebookLevel)
    if (hold !== phrasebookHeldMic) {
      vm.setMicMuted(hold)
      setPhrasebookHeldMic(hold)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showPhrasebook, phrasebookLevel, openBookMicPolicy, usesLiveMic, phrasebookMicUnmanaged])

  if (phrasebookCard == null) return { layers: null, hud: null, chips: null }
  const card = phrasebookCard

  const layers = showPhrasebook ? (
    <PhrasebookSheet
      card={card}
      level={phrasebookLevel}
      usage={usage}
      micHeld={phrasebookHeldMic}
      micAvailable={usesLiveMic}
      ttsReady={tts.ready}
      kept={(english) => MyPhrasebook.contains(myPhrasebook, english)}
      onReveal={(level) => vm.revealPhrasebook(level)}
      onReleaseMic={() => {
        vm.setMicMuted(false)
        setPhrasebookHeldMic(false)
        setPhrasebookMicUnmanaged(true)
      }}
      onListen={(english) => tts.speak(english)}
      onUsePhrase={(phrase) => {
        closePhrasebook()
        env.onUsePhrase(phrase)
      }}
      onKeep={(phrase) => vm.addToMyPhrasebook(phrase.en, '', phrase.gloss ?? '', ktIsBlank(card.title) ? s.caseName : card.title)}
      onDismiss={closePhrasebook}
    />
  ) : null

  const chips = (
    <PhrasebookChip level={phrasebookLevel} usedCount={s.phrasebookUsage.filter((it) => checklistItemIsMet(it)).length} onClick={openPhrasebook} />
  )

  return { layers, hud: null, chips }
}
