// Port of ui/screens/SrsScreen.kt (REVIEW_SAYIT.md §1.1, §2.1-§2.9, §3-§6): the SRS Reviews tab —
// header + CSV export, Practice / All Mistakes segments, the flashcard drill with focus rounds,
// the speaking review (pronunciation cards) and transfer challenge (all other cards), and the
// All Mistakes browser.
import { useEffect, useMemo, useRef, useState } from 'react'
import { useT } from '@/i18n'
import { useFlow } from '@/state/useFlow'
import type { MainViewModel } from '@/state/MainViewModel'
import type { ErrorItemEntity } from '@/domain/db/Entities'
import { localIsoFormat } from '@/domain/ui/DashboardAnalysis'
import { ErrorTrackerStats } from '@/domain/analysis/ErrorTrackerStats'
import { PronunciationDrillBuilder } from '@/domain/analysis/PronunciationDrillBuilder'
import { TransferDrillEngine } from '@/domain/analysis/TransferDrillEngine'
import type { SpeakingJudgment } from '@/domain/analysis/SpeakingAttemptJudge'
import {
  AlertDialog, Button, Card, FilterChip, HorizontalDivider, LinearProgressIndicator, OutlinedButton,
  SingleChoiceSegmentedButtonRow, Surface, TextButton,
} from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { browserShareCardPlatform, type ShareCardPlatform } from '@/pwa/shareCard'
import { PerceptionDiscriminationQuiz, PronunciationAttemptPanel } from '@/app/screens/shared/PronunciationPracticeUi'
import { useEnglishTtsHandle, type EnglishTtsHandle } from '@/app/screens/shared/speechPractice'
import {
  MISTAKES_CSV_FILE_NAME, SRS_DAILY_CAP, buildMistakesCsv, dueSrsItems, graduatedThisWeek, isPronunciationCard,
  srsFocusCategories, srsFocusCategory, srsFocusCategoryLabel, srsRemainingDeck, trackedSrsItems,
} from './srsModel'
import './review.css'

type SrsMode = 'PRACTICE' | 'ALL_MISTAKES'

export type FileSharePlatform = Pick<ShareCardPlatform, 'canShareFiles' | 'share' | 'download'>

export interface SrsScreenProps {
  viewModel: MainViewModel
  onNavigateToTab?: (tab: number) => void
  onStartCase?: (id: string, title: string, json: string) => void
  /** The Android share chooser → Web Share with files, else a download (REVIEW_SAYIT.md §8). */
  sharePlatform?: FileSharePlatform
}

// @android SrsScreen
export function SrsScreen({ viewModel, onNavigateToTab = () => {}, onStartCase = () => {}, sharePlatform = browserShareCardPlatform }: SrsScreenProps) {
  const t = useT()
  const errorItems = useFlow(viewModel.errorItems)
  // Plain `remember`: resets to Practice whenever the tab leaves composition (UX-SRS-003).
  const [mode, setMode] = useState<SrsMode>('PRACTICE')
  const [csvExportStatus, setCsvExportStatus] = useState<string | null>(null)
  const [speakingReviewMessage, setSpeakingReviewMessage] = useState<string | null>(null)
  // One build at a time (ODDITY SRS-7): a ref so a second tap in the same frame is also refused.
  const speakingReviewBuilding = useRef(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  const startSpeakingReview = () => {
    if (speakingReviewBuilding.current) return
    speakingReviewBuilding.current = true
    void (async () => {
      let review: [string, string, string] | null
      try {
        review = await viewModel.buildReviewSessionCase()
      } finally {
        speakingReviewBuilding.current = false
      }
      if (!mounted.current) return
      if (review == null) {
        setSpeakingReviewMessage(t("Not enough data yet — finish a few more practice sessions and I'll build a personalised drill from your specific mistakes."))
      } else {
        const [id, title, json] = review
        onStartCase(id, title, json)
      }
    })().catch((e: unknown) => viewModel.handleUiException('building your mistakes review', e))
  }

  const exportCsv = async () => {
    const csv = buildMistakesCsv(trackedSrsItems(errorItems))
    if (csv == null) {
      setCsvExportStatus(t('srs.export_anki_none'))
      return
    }
    const file = new File([csv], MISTAKES_CSV_FILE_NAME, { type: 'text/csv' })
    setCsvExportStatus(null)
    if (sharePlatform.canShareFiles([file])) {
      try {
        await sharePlatform.share({ files: [file], title: t('srs.export_csv_btn') })
      } catch (e) {
        // Closing the share sheet is not an error.
        if (!(e instanceof DOMException && e.name === 'AbortError')) sharePlatform.download(file)
      }
    } else {
      sharePlatform.download(file)
    }
  }

  return (
    <div className="srs-root" data-testid="srs-screen">
      <div className="srs-row srs-row--between">
        <h1 className="type-display-medium srs-extrabold srs-primary srs-grow">{t('nav.my_mistakes')}</h1>
        <OutlinedButton onClick={() => void exportCsv()}>{t('srs.export_csv_btn')}</OutlinedButton>
      </div>
      {csvExportStatus != null && <p className="type-body-small srs-muted srs-center-text" data-testid="csv-status">{csvExportStatus}</p>}
      <SingleChoiceSegmentedButtonRow<SrsMode>
        ariaLabel={t('nav.my_mistakes')}
        className="srs-full-width"
        segments={[{ value: 'PRACTICE', label: t('Practice') }, { value: 'ALL_MISTAKES', label: t('All Mistakes') }]}
        selected={mode}
        onSelect={setMode}
      />
      <div className="srs-body">
        {mode === 'PRACTICE'
          ? <PracticeFlashcards viewModel={viewModel} errorItems={errorItems} onSwitchToAllMistakes={() => setMode('ALL_MISTAKES')} onNavigateToTab={onNavigateToTab} onStartSpeakingReview={startSpeakingReview} />
          : <ErrorTrackerBrowser errorItems={errorItems} />}
      </div>
      {speakingReviewMessage != null && (
        <AlertDialog
          onDismissRequest={() => setSpeakingReviewMessage(null)}
          icon="RecordVoiceOver"
          title={t('Practice My Mistakes')}
          text={speakingReviewMessage}
          confirmButton={<TextButton onClick={() => setSpeakingReviewMessage(null)}>{t('OK')}</TextButton>}
        />
      )}
    </div>
  )
}

interface PracticeFlashcardsProps {
  viewModel: MainViewModel
  errorItems: readonly ErrorItemEntity[]
  onSwitchToAllMistakes: () => void
  onNavigateToTab: (tab: number) => void
  onStartSpeakingReview: () => void
}

// @android PracticeFlashcards
function PracticeFlashcards({ viewModel, errorItems, onSwitchToAllMistakes, onNavigateToTab, onStartSpeakingReview }: PracticeFlashcardsProps) {
  const t = useT()
  // `remember { now }`: captured once per Practice view (ODDITY SRS-6, KEEP).
  const [nowIso] = useState(() => localIsoFormat(viewModel.homeClock()))
  const allDueItems = useMemo(() => dueSrsItems(errorItems, nowIso), [errorItems, nowIso])
  const focusCategories = useMemo(() => srsFocusCategories(allDueItems), [allDueItems])
  const [categoryFocus, setCategoryFocus] = useState<string | null>(null)
  // A focus can go stale as cards graduate; fall back to the full deck.
  const activeFocus = categoryFocus != null && focusCategories.some(([c]) => c === categoryFocus) ? categoryFocus : null
  const focusedDue = useMemo(() => (activeFocus == null ? allDueItems : allDueItems.filter((it) => srsFocusCategory(it) === activeFocus)), [allDueItems, activeFocus])
  const [gradedKeys, setGradedKeys] = useState<ReadonlySet<string>>(new Set())
  const gradedRef = useRef(new Set<string>())
  const remainingDue = useMemo(() => srsRemainingDeck(focusedDue, gradedKeys), [focusedDue, gradedKeys])
  const dueItems = remainingDue.slice(0, SRS_DAILY_CAP)
  const deferredCount = remainingDue.length - dueItems.length
  const weeklyPronunciation = useMemo(() => viewModel.pronunciationWeeklyProgress(), [viewModel, errorItems])
  const [currentIndex, setCurrentIndex] = useState(0)
  const [isRevealed, setIsRevealed] = useState(false)

  const focusChip = (cat: string | null) => {
    setCategoryFocus(cat)
    setCurrentIndex(0)
    setIsRevealed(false)
  }

  let body
  if (dueItems.length === 0) {
    body = <ZeroDueBlock errorItems={errorItems} nowIso={nowIso} onSwitchToAllMistakes={onSwitchToAllMistakes} onNavigateToTab={onNavigateToTab} />
  } else {
    const safeIndex = currentIndex >= dueItems.length ? 0 : currentIndex
    if (currentIndex >= dueItems.length) queueMicrotask(() => setCurrentIndex(0))
    const item = dueItems[safeIndex]
    const grade = (pass: boolean) => {
      // Buttons vanish and the card leaves the deck in the same state change; a repeat tap that
      // lands before the re-render must not grade the card twice (UX-SRS-046).
      if (gradedRef.current.has(item.key)) return
      gradedRef.current.add(item.key)
      void viewModel.submitSrsAnswer(item, pass)
      setIsRevealed(false)
      setGradedKeys((g) => new Set([...g, item.key]))
      setCurrentIndex(safeIndex)
    }
    body = (
      <CardBlock
        key="deck"
        viewModel={viewModel}
        item={item}
        index={safeIndex}
        count={dueItems.length}
        isRevealed={isRevealed}
        onToggle={() => setIsRevealed((r) => !r)}
        onReveal={() => setIsRevealed(true)}
        onGrade={grade}
      />
    )
  }

  return (
    <div className="srs-scroll srs-stack srs-stack--16" data-testid="srs-practice">
      <p className="type-body-medium srs-dim60 srs-full-width">{t('Review your recorded grammatical slips and mispronunciations using spaced repetition.')}</p>
      <PersonalizedSpeakingReviewCard onStart={onStartSpeakingReview} />
      {weeklyPronunciation.attempts > 0 && (
        <p className="type-label-large srs-primary srs-full-width" data-testid="weekly-pronunciation">
          {`Pronunciation this week: ${weeklyPronunciation.passed}/${weeklyPronunciation.attempts} clear ` +
            `(${weeklyPronunciation.passRatePercent}%)` +
            (weeklyPronunciation.focusPattern != null ? ` · next focus: ${weeklyPronunciation.focusPattern.replaceAll('_', '/')}` : '')}
        </p>
      )}
      {deferredCount > 0 && (
        <p className="type-label-medium srs-dim60 srs-full-width" data-testid="daily-cap-hint">{t('srs.daily_cap_hint').replace('{count}', String(deferredCount))}</p>
      )}
      {focusCategories.length > 0 && (
        <div className="srs-chip-row" data-testid="focus-chips">
          <FilterChip selected={activeFocus == null} label={t('srs.focus_all')} onClick={() => focusChip(null)} />
          {focusCategories.map(([cat, count]) => (
            <FilterChip key={cat} selected={activeFocus === cat} label={`${srsFocusCategoryLabel(cat, t)} (${count})`} onClick={() => focusChip(cat)} />
          ))}
        </div>
      )}
      {body}
    </div>
  )
}

function ZeroDueBlock({ errorItems, nowIso, onSwitchToAllMistakes, onNavigateToTab }: {
  errorItems: readonly ErrorItemEntity[]; nowIso: string; onSwitchToAllMistakes: () => void; onNavigateToTab: (tab: number) => void
}) {
  const t = useT()
  const weekAgoIso = useMemo(() => {
    const [date, time] = nowIso.split('T')
    const [y, m, d] = date.split('-').map(Number)
    const [hh, mm, ss] = time.split(':').map(Number)
    return localIsoFormat(new Date(y, m - 1, d - 7, hh, mm, ss))
  }, [nowIso])
  const graduated = useMemo(() => graduatedThisWeek(errorItems, weekAgoIso), [errorItems, weekAgoIso])
  return (
    <div className="srs-zero" data-testid="zero-due">
      <div className="srs-stack srs-stack--12 srs-center">
        <Icon name="CheckCircle" contentDescription={t('Perfect')} size={64} tint="var(--color-primary)" />
        <h2 className="type-title-large srs-bold">{t('All caught up 🎉')}</h2>
        <p className="type-body-medium srs-center-text srs-dim50">
          {graduated > 0
            ? `${graduated} mistake${graduated === 1 ? '' : 's'} graduated this week.`
            : t('No clinical mistakes due for review. Practice some patient encounters to capture new feedback!')}
        </p>
        <div className="srs-row srs-row--8">
          <TextButton onClick={onSwitchToAllMistakes}>{t('All Mistakes')}</TextButton>
          <TextButton onClick={() => onNavigateToTab(1)}>{t('Start a session')}</TextButton>
        </div>
      </div>
    </div>
  )
}

export function CardBlock({ viewModel, item, index, count, isRevealed, onToggle, onReveal, onGrade }: {
  viewModel: MainViewModel; item: ErrorItemEntity; index: number; count: number; isRevealed: boolean
  onToggle: () => void; onReveal: () => void; onGrade: (pass: boolean) => void
}) {
  const t = useT()
  // Every due card has a spoken step, so the English voice exists whenever a card is due.
  const tts = useEnglishTtsHandle()
  const pronunciationCard = isPronunciationCard(item)
  return (
    <>
      <div className="srs-row srs-row--between srs-full-width">
        <span className="type-label-medium srs-bold srs-primary" data-testid="card-progress">{`${t('CARD')} ${index + 1} ${t('OF')} ${count}`}</span>
        <span className="type-label-medium srs-bold">{`${t('Streak:')} ${item.correctStreak}🔥`}</span>
      </div>
      <LinearProgressIndicator
        className="srs-progress"
        progress={(index + 1) / count}
        ariaLabel={`${t('CARD')} ${index + 1} ${t('OF')} ${count}`}
        color="var(--color-primary)"
        trackColor="var(--color-primary-container)"
      />
      <Card
        color={isRevealed ? 'primaryContainer' : 'surface'}
        shape={16}
        shadowElevation={4}
        className="srs-flashcard"
        onClick={onToggle}
        ariaLabel={isRevealed ? t('Answer') : t('Question')}
      >
        <span className="srs-flashcard__inner" data-testid="flashcard" data-revealed={String(isRevealed)}>
          {!isRevealed ? (
            <>
              <Icon name="HelpOutline" contentDescription={t('Question')} size={32} tint="var(--color-primary)" />
              <span className="srs-gap12" />
              <span className="type-label-large srs-bold srs-primary">{t('INCORRECT UTTERANCE')}</span>
              <span className="srs-gap16" />
              <span className="type-title-large srs-bold srs-center-text">{`"${item.original}"`}</span>
              <span className="srs-gap24" />
              <span className="type-label-small srs-dim40">{t('Tap Card to Reveal Correction')}</span>
            </>
          ) : (
            <>
              <Icon name="LocalLibrary" contentDescription={t('Answer')} size={32} tint="var(--color-secondary)" />
              <span className="srs-gap12" />
              <span className="type-label-large srs-bold srs-secondary">{t('SENIOR ATTENDING PHRASING')}</span>
              <span className="srs-gap16" />
              <span className="type-title-large srs-extrabold srs-secondary srs-center-text">{`"${item.corrected}"`}</span>
              {item.explanation.length > 0 && (
                <>
                  <span className="srs-gap16" />
                  <span className="type-body-medium srs-center-text srs-muted" data-testid="card-explanation">{item.explanation}</span>
                </>
              )}
            </>
          )}
        </span>
      </Card>
      {isRevealed && pronunciationCard && <SpeakingReviewPanel key={item.key} viewModel={viewModel} item={item} tts={tts} onApply={onGrade} />}
      {isRevealed && !pronunciationCard && <TransferChallengePanel key={item.key} viewModel={viewModel} item={item} tts={tts} onApply={onGrade} />}
      {isRevealed ? (
        <div className="srs-grade-row" data-testid="grade-row">
          <Button variant="danger" className="srs-grow" onClick={() => onGrade(false)}>{t('STILL LEARNING')}</Button>
          <Button className="srs-grow" onClick={() => onGrade(true)}>{t('GOT IT')}</Button>
        </div>
      ) : (
        <Button fullWidth onClick={onReveal}>{t('REVEAL CORRECT PHRASING')}</Button>
      )}
    </>
  )
}

function ApplyVerdictButton({ verdict, onApply }: { verdict: SpeakingJudgment; onApply: () => void }) {
  const t = useT()
  return (
    <Button fullWidth onClick={onApply}>
      {`${t('pron.apply_result')} · ${t(verdict.pass ? 'GOT IT' : 'STILL LEARNING')}`}
    </Button>
  )
}

/** SrsScreen.kt:567-666 — keyed on item.key so verdict and stage reset per card (UX-SRS-060). */
function SpeakingReviewPanel({ viewModel, item, tts, onApply }: { viewModel: MainViewModel; item: ErrorItemEntity; tts: EnglishTtsHandle; onApply: (pass: boolean) => void }) {
  const t = useT()
  const [verdict, setVerdict] = useState<SpeakingJudgment | null>(null)
  const drillStages = useMemo(() => PronunciationDrillBuilder.build(item.corrected, item.category, item.domain), [item.key, item.seenCount]) // eslint-disable-line react-hooks/exhaustive-deps
  const [drillStageIndex, setDrillStageIndex] = useState(0)
  const drillStage = drillStages[drillStageIndex] ?? null
  const [judgeAvailable] = useState(() => viewModel.isSpeakingJudgeAvailable())
  // remember(item.key, drillStageIndex)
  const [discriminationPassed, setDiscriminationPassed] = useState<ReadonlySet<number>>(new Set())
  return (
    <Surface color="color-mix(in srgb, var(--color-surface-variant) 50%, transparent)" shape={12} className="srs-panel" role="group">
      <div className="srs-stack srs-stack--8" data-testid="speaking-review">
        <span className="type-label-large srs-bold">{t('srs.speaking_review')}</span>
        {drillStage != null && (
          <>
            <span className="type-label-small srs-primary" data-testid="drill-stage">{`${drillStage.label} · ${drillStageIndex + 1}/${drillStages.length}`}</span>
            {drillStage.instruction.trim() !== '' && <span className="type-body-small srs-muted">{drillStage.instruction}</span>}
            {drillStage.minimalPair != null && !discriminationPassed.has(drillStageIndex) ? (
              <PerceptionDiscriminationQuiz
                pair={drillStage.minimalPair}
                ttsReady={tts.ready}
                onSpeak={(w) => tts.speak(w)}
                onPassed={() => setDiscriminationPassed((s) => new Set([...s, drillStageIndex]))}
              />
            ) : (
              <PronunciationAttemptPanel
                targetText={drillStage.text}
                ttsReady={tts.ready}
                onSpeakTarget={() => tts.speak(drillStage.text)}
                judge={judgeAvailable ? (pcm) => viewModel.judgeSpeakingAttempt(drillStage.text, pcm, undefined, item.explanation) : null}
                onVerdict={(result) => {
                  if (result.pass && drillStageIndex < drillStages.length - 1) {
                    setDrillStageIndex((i) => i + 1)
                    setVerdict(null)
                  } else {
                    setVerdict(result)
                  }
                }}
              />
            )}
          </>
        )}
        {verdict != null && <ApplyVerdictButton verdict={verdict} onApply={() => { const pass = verdict.pass; setVerdict(null); onApply(pass) }} />}
      </div>
    </Surface>
  )
}

/** SrsScreen.kt:672-749 — the transfer TTS speaks the scenario, not the target. */
function TransferChallengePanel({ viewModel, item, tts, onApply }: { viewModel: MainViewModel; item: ErrorItemEntity; tts: EnglishTtsHandle; onApply: (pass: boolean) => void }) {
  const t = useT()
  const transferPrompt = useMemo(
    () => TransferDrillEngine.buildTransferPrompt(item.corrected, item.domain, item.seenCount, item.category, item.patternId),
    [item.key, item.seenCount, item.patternId], // eslint-disable-line react-hooks/exhaustive-deps
  )
  const [verdict, setVerdict] = useState<SpeakingJudgment | null>(null)
  const [judgeAvailable] = useState(() => viewModel.isTransferJudgeAvailable())
  return (
    <Surface color="color-mix(in srgb, var(--color-surface-variant) 50%, transparent)" shape={12} className="srs-panel" role="group">
      <div className="srs-stack srs-stack--8" data-testid="transfer-challenge">
        <span className="type-label-large srs-bold">{t('srs.transfer_challenge')}</span>
        <span className="type-body-medium srs-semibold" data-testid="transfer-scenario">{transferPrompt.scenario}</span>
        <span className="type-body-small srs-muted">{`${t('srs.transfer_instruction')} "${transferPrompt.targetPhrase}"`}</span>
        <PronunciationAttemptPanel
          targetText={item.corrected}
          ttsReady={tts.ready}
          onSpeakTarget={() => tts.speak(transferPrompt.scenario)}
          judge={judgeAvailable ? (pcm) => viewModel.judgeTransferAttempt(transferPrompt.scenario, item.corrected, item.original, pcm) : null}
          onVerdict={setVerdict}
        />
        {verdict != null && <ApplyVerdictButton verdict={verdict} onApply={() => { const pass = verdict.pass; setVerdict(null); onApply(pass) }} />}
      </div>
    </Surface>
  )
}

// @android PersonalizedSpeakingReviewCard
function PersonalizedSpeakingReviewCard({ onStart }: { onStart: () => void }) {
  const t = useT()
  return (
    <Card color="primaryContainer" shape={16} className="srs-full-width">
      <div className="srs-review-card" data-testid="speaking-review-card">
        <Icon name="RecordVoiceOver" contentDescription={null} tint="var(--color-primary)" />
        <div className="srs-grow srs-stack">
          <h2 className="type-title-small srs-extrabold">{t('Practice My Mistakes')}</h2>
          <span className="srs-gap4" />
          <p className="type-body-small srs-on-primary-container">{t('Speak the corrections from your previous sessions in a short, personalised conversation.')}</p>
          <span className="srs-gap12" />
          <div><Button onClick={onStart}>{t('Speak through my mistakes')}</Button></div>
        </div>
      </div>
    </Card>
  )
}

// @android ErrorTrackerBrowser
function ErrorTrackerBrowser({ errorItems }: { errorItems: readonly ErrorItemEntity[] }) {
  const t = useT()
  const trackedItems = useMemo(() => trackedSrsItems(errorItems), [errorItems])
  const stats = useMemo(() => ErrorTrackerStats.stats(trackedItems), [trackedItems])
  const sortedItems = useMemo(() => ErrorTrackerStats.sortedForDisplay(trackedItems), [trackedItems])
  const dueNow = useMemo(() => sortedItems.filter((it) => ErrorTrackerStats.dueStr(it) === 'due now').length, [sortedItems])

  if (stats.total === 0) {
    return (
      <div className="srs-stack srs-stack--8" data-testid="browser-empty">
        <h2 className="type-title-medium srs-bold srs-primary">{t('error_tracker.no_mistakes')}</h2>
        <p className="type-body-small srs-dim60">{t('Finish a Patient Encounter and your tagged language errors will start showing up here, then graduate as you master them.')}</p>
      </div>
    )
  }
  const summary = `${stats.active} active · ${stats.mastered} mastered · ${dueNow} ${t('error_tracker.due_now')}` +
    (stats.leech > 0 ? ` · ⚠ ${stats.leech} stubborn` : '')
  return (
    <div className="srs-stack srs-stack--8 srs-browser" data-testid="browser">
      <h2 className="type-title-small srs-bold srs-primary" data-testid="browser-summary">{summary}</h2>
      <p className="type-body-small srs-dim60">{t('error_tracker.hint_text')}</p>
      <div className="srs-legend" data-testid="legend">
        <LegendEntry text={t('error_tracker.progress_dots_legend')} bold />
        <LegendEntry text={t('error_tracker.progress_correct')} />
        <LegendEntry text={t('error_tracker.progress_remaining')} />
        <LegendEntry text={t('error_tracker.progress_stubborn')} />
        <LegendEntry text={t('error_tracker.progress_mastered')} />
      </div>
      <HorizontalDivider />
      <ul className="srs-list" data-testid="mistake-list">
        {sortedItems.map((item) => <li key={item.key}><ErrorTrackerRow item={item} /></li>)}
      </ul>
    </div>
  )
}

// @android LegendEntry
function LegendEntry({ text, bold = false }: { text: string; bold?: boolean }) {
  return <span className={['type-label-small', 'srs-dim60', bold ? 'srs-bold' : ''].filter(Boolean).join(' ')}>{text}</span>
}

// @android ErrorTrackerRow
function ErrorTrackerRow({ item }: { item: ErrorItemEntity }) {
  const t = useT()
  const [expanded, setExpanded] = useState(false)
  const leech = ErrorTrackerStats.isLeech(item)
  const titleClass = leech ? 'srs-error' : item.state === 'mastered' ? 'srs-mastered' : 'srs-on-surface'
  const was = item.original.trim()
  const aim = item.corrected.trim()
  const why = item.explanation.trim()
  return (
    <Card shape={12} shadowElevation={1} className="srs-full-width srs-mistake" onClick={() => setExpanded((e) => !e)}>
      <span className="srs-mistake__inner" data-testid="mistake-row" data-key={item.key} aria-expanded={expanded}>
        <span className="srs-row srs-row--between">
          <span className="type-title-medium" data-testid="row-icon">{ErrorTrackerStats.stateIcon(item)}</span>
          <span className={`type-body-medium srs-semibold srs-grow srs-mistake__line ${titleClass}`} data-testid="row-line">{ErrorTrackerStats.mistakeLine(item)}</span>
          <span className="type-label-small srs-dim60" data-testid="row-category">{item.category.trim() === '' ? '—' : item.category}</span>
        </span>
        <span className="srs-row srs-row--between srs-mt6">
          <span className="type-body-small" data-testid="row-dots">{ErrorTrackerStats.progressDots(item)}</span>
          <span className="type-label-small srs-dim60" data-testid="row-repeats">{`${item.seenCount > 0 ? item.seenCount : 1} ${t('repeats')}`}</span>
          <span className="type-label-small srs-dim60" data-testid="row-due">{ErrorTrackerStats.dueStr(item)}</span>
        </span>
        {expanded && (
          <span className="srs-stack srs-stack--2 srs-mt8" data-testid="row-details">
            {was.length > 0 && <span className="type-body-small">{`${t('Was:')}  ${was}`}</span>}
            {aim.length > 0 && <span className="type-body-small">{`${t('Aim:')}  ${aim}`}</span>}
            {why.length > 0 && <span className="type-body-small">{`${t('Why:')}  ${why}`}</span>}
          </span>
        )}
      </span>
    </Card>
  )
}
