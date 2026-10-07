// Port of ui/screens/OpenBookSheet.kt (LIVE_PANELS.md §2.1-§2.9): Open Book — the staged answer
// sheet for an encounter. One level per deliberate tap, the checklist ticks itself off the live
// transcript, and the model sentences arrive last. The feedback badge (OpenBookUsedBadge, §2.10)
// lives in src/app/screens/shared/PracticeAids.tsx.
import { useEffect, useRef, useState } from 'react'
import { AlertDialog, AssistChip, Button, HorizontalDivider, IconButton, ModalBottomSheet, OutlinedButton, TextButton } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { useT } from '@/i18n'
import { useSaveable } from '@/ui/theme/saveable'
import {
  ClosingLevel, OpenBookEngine, OpenBookLevel, closingLineHasBlank, closingLinesFor, closingMoves,
  type ClosingLine, type OpenBookAsk, type OpenBookCard, type OpenBookClosing,
} from '@/domain/analysis/OpenBookEngine'
import { ktIsBlank } from '@/lib/kt'
import { OPEN_BOOK_LEVEL_SUFFIX, panelText } from './livePanelsCopy'
import './livepanels.css'

/** Live coverage for `card.mustAsk`, keyed by objective (`coverage[objective]?.isMet`). */
export type OpenBookCoverage = ReadonlyMap<string, { isMet: boolean }>

const hasSay = (ask: OpenBookAsk): boolean => ask.say != null && !ktIsBlank(ask.say)

/** OpenBookSheet.kt:83 — the chip label by level / briefed. */
export function openBookChipLabel(level: OpenBookLevel, briefed: boolean, t: (key: string) => string): string {
  if (level !== OpenBookLevel.HIDDEN) return t('openbook.chip') + OPEN_BOOK_LEVEL_SUFFIX + level.step
  return briefed ? t('Case notes') : t('openbook.chip')
}

// @android OpenBookChip
/** The entry point next to "Stuck? Question idea", showing help actually opened mid-visit. */
export function OpenBookChip({ level, briefed = false, onClick }: { level: OpenBookLevel; briefed?: boolean; onClick: () => void }) {
  const t = useT()
  return <AssistChip className="lp-chip" data-testid="open-book-chip" label={openBookChipLabel(level, briefed, t)} leadingIcon="MenuBook" onClick={onClick} />
}

// @android OpenBookPhrasesChip
/** A direct route to model wording, kept beside the case-notes entry point during a visit. */
export function OpenBookPhrasesChip({ onClick }: { onClick: () => void }) {
  const t = useT()
  return <AssistChip className="lp-chip" data-testid="open-book-phrases-chip" label={t('Phrases')} leadingIcon="VolumeUp" onClick={onClick} />
}

export interface OpenBookSheetProps {
  card: OpenBookCard
  level: OpenBookLevel
  /** How far the independent closing ladder is open. */
  closingLevel: ClosingLevel
  /** Live coverage for `card.mustAsk`, keyed by objective. Empty before the first turn. */
  coverage: OpenBookCoverage
  /** The level this learner needed the last time they practised this specialty, if any. */
  previousLevel: number | null
  /** True while the microphone is held muted for the duration of the sheet. */
  micHeld: boolean
  /** False when this session has no live microphone at all (typed/demo). */
  micAvailable: boolean
  /** The learner chose to review diagnosis/checklist before the visit. */
  briefed: boolean
  ttsReady: boolean
  onReveal: (level: OpenBookLevel) => void
  onRevealClosing: (level: ClosingLevel) => void
  onReleaseMic: () => void
  onListen: (text: string) => void
  onUsePhrase: (text: string) => void
  onDismiss: () => void
  initialPhrases?: boolean
}

const REVEAL_KEY: Record<OpenBookLevel['name'], string> = {
  HIDDEN: '',
  SHORTLIST: 'openbook.reveal.shortlist',
  DIAGNOSIS: 'openbook.reveal.diagnosis',
  CHECKLIST: 'openbook.reveal.checklist',
  SCRIPT: 'openbook.reveal.script',
}
const CLOSING_REVEAL_KEY: Record<ClosingLevel['name'], string> = {
  HIDDEN: '',
  FRAME: 'openbook.closing.reveal.frame',
  SCRIPT: 'openbook.closing.reveal.script',
}

// @android OpenBookSheet
export function OpenBookSheet(p: OpenBookSheetProps) {
  const t = useT()
  const { card, level, closingLevel, coverage, briefed } = p
  const initialPhrases = p.initialPhrases ?? false
  // `rememberSaveable(initialPhrases) { mutableStateOf(initialPhrases) }`: re-keyed when the entry point changes.
  const [showingPhrases, setShowingPhrases] = useState(initialPhrases)
  useEffect(() => { setShowingPhrases(initialPhrases) }, [initialPhrases])
  // `LaunchedEffect(showingPhrases) { scrollState.scrollTo(0) }`
  const contentRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const scroller = contentRef.current?.closest('.md-sheet')
    if (scroller) scroller.scrollTop = 0
  }, [showingPhrases])
  // A pre-visit preview already revealed the case context: a briefed session reads at CHECKLIST.
  const visibleLevel = OpenBookEngine.displayedLevel(level, briefed)
  const anySay = card.mustAsk.some(hasSay)
  const title = showingPhrases ? t('Phrases') : briefed && level === OpenBookLevel.HIDDEN ? t('Case notes') : panelText(t, 'openbook.title')
  const met = (ask: OpenBookAsk) => coverage.get(ask.objective)?.isMet === true
  const next = card.nextLevel(visibleLevel)
  const closing = card.closing != null && card.closing.lines.length > 0 ? card.closing : null
  const nextClosing = card.nextClosingLevel(closingLevel)
  const row = (ask: OpenBookAsk, showScript: boolean) => (
    <MustAskRow key={ask.objective} ask={ask} met={met(ask)} showScript={showScript} ttsReady={p.ttsReady}
      onListen={p.onListen} onUsePhrase={p.onUsePhrase} useLabel={t('openbook.use_phrase')} />
  )
  return (
    // The visible "Close and keep talking" button is the dismiss control (no extra hidden one).
    <ModalBottomSheet onDismissRequest={p.onDismiss} ariaLabel={title} className="lp-sheet">
      <div ref={contentRef} className="lp-openbook" data-testid="open-book-sheet" data-view={showingPhrases ? 'phrases' : 'notes'} data-visible-level={visibleLevel.name}>
        <div className="lp-row">
          <Icon name="MenuBook" contentDescription={null} size={20} className="lp-secondary-icon" />
          <h2 className="type-title-medium lp-bold lp-grow" data-testid="open-book-title">{title}</h2>
          {briefed && anySay && (
            <TextButton onClick={() => setShowingPhrases((v) => !v)}>
              <span className="lp-text-11">{t(showingPhrases ? 'Case notes' : 'Open phrases')}</span>
            </TextButton>
          )}
        </div>

        {p.micHeld && p.micAvailable && (
          <div className="lp-row lp-row--gap6 lp-full" data-testid="open-book-timeout">
            <Icon name="MicOff" contentDescription={null} size={14} className="lp-error" />
            <span className="type-label-small lp-error lp-grow">{t('openbook.timeout')}</span>
            <TextButton icon="Mic" onClick={p.onReleaseMic}><span className="lp-text-11">{t('openbook.unmute')}</span></TextButton>
          </div>
        )}

        {!showingPhrases && visibleLevel === OpenBookLevel.HIDDEN && (
          <>
            <p className="type-body-medium lp-muted">{t('openbook.intro')}</p>
            {p.previousLevel != null && (
              <p className="type-body-small lp-note-previous lp-full" data-testid="open-book-previous">
                {t('openbook.previous').replace('%d', String(p.previousLevel))}
              </p>
            )}
          </>
        )}

        {!showingPhrases && visibleLevel.step >= OpenBookLevel.SHORTLIST.step && visibleLevel.step < OpenBookLevel.DIAGNOSIS.step && (
          <>
            <LevelHeader step={1} title={t('openbook.level1.title')} />
            <p className="type-body-small lp-muted">{t('openbook.level1.body')}</p>
            {card.shortlist.map((candidate) => (
              <p key={candidate} className="type-body-medium lp-candidate lp-full" data-testid="open-book-candidate">{`◇  ${candidate}`}</p>
            ))}
          </>
        )}

        {!showingPhrases && visibleLevel.step >= OpenBookLevel.DIAGNOSIS.step && (
          <>
            <LevelHeader step={2} title={t('openbook.level2.title')} />
            <div className="lp-diagnosis lp-full" data-testid="open-book-diagnosis">
              <p className="type-title-small lp-bold">{card.diagnosis}</p>
              {card.oneLiner != null && <p className="type-body-small lp-muted">{card.oneLiner}</p>}
            </div>
          </>
        )}

        {(showingPhrases || !briefed) && visibleLevel.step >= OpenBookLevel.CHECKLIST.step && card.mustAsk.length > 0 && (
          showingPhrases ? (
            <>
              <h3 className="type-title-small lp-semibold">{t('Useful wording for this conversation')}</h3>
              <p className="type-body-small lp-muted">{t('Use these as a starting point. You can say them as written or make them your own.')}</p>
              {card.mustAsk.filter(hasSay).map((ask) => row(ask, true))}
            </>
          ) : (
            <>
              <LevelHeader step={3} title={t('openbook.level3.title')} />
              <p className="type-body-small lp-muted">{t('openbook.level3.body')}</p>
              {card.mustAsk.map((ask) => row(ask, visibleLevel.step >= OpenBookLevel.SCRIPT.step))}
              {card.redFlags.length > 0 && (
                <div className="lp-red-flags lp-full" data-testid="open-book-red-flags">
                  <div className="lp-row lp-row--gap6">
                    <Icon name="Warning" contentDescription={null} size={14} className="lp-error" />
                    <span className="type-label-small lp-bold lp-error">{t('openbook.red_flags')}</span>
                  </div>
                  {card.redFlags.map((flag) => <p key={flag} className="type-body-small">{`• ${flag}`}</p>)}
                </div>
              )}
            </>
          )
        )}

        {/* A card whose case shipped no must-ask list stops at the diagnosis; say so. */}
        {!showingPhrases && !briefed && visibleLevel.step >= OpenBookLevel.DIAGNOSIS.step && card.mustAsk.length === 0 && (
          <p className="type-body-small lp-muted" data-testid="open-book-no-checklist">{t('openbook.no_checklist')}</p>
        )}

        <div className="lp-spacer-4" aria-hidden="true" />

        {!showingPhrases && !briefed && next != null && (
          <Button fullWidth data-testid="open-book-reveal" onClick={() => p.onReveal(next)}>{t(REVEAL_KEY[next.name])}</Button>
        )}

        {!showingPhrases && !briefed && closing != null && (
          <>
            <div className="lp-divider"><HorizontalDivider /></div>
            <ClosingSection closing={closing} closingLevel={closingLevel} ttsReady={p.ttsReady} onListen={p.onListen} onUsePhrase={p.onUsePhrase} />
            {nextClosing != null && (
              <Button fullWidth data-testid="open-book-reveal-closing" onClick={() => p.onRevealClosing(nextClosing)}>{t(CLOSING_REVEAL_KEY[nextClosing.name])}</Button>
            )}
          </>
        )}

        <OutlinedButton fullWidth onClick={p.onDismiss}>{t('openbook.close')}</OutlinedButton>
        <p className="type-label-small lp-muted" data-testid="open-book-disclaimer">{t('openbook.disclaimer')}</p>
      </div>
    </ModalBottomSheet>
  )
}

// @android ClosingSection
/** The closing half of the sheet: the four moves a consultation ending has to make. */
function ClosingSection({ closing, closingLevel, ttsReady, onListen, onUsePhrase }: {
  closing: OpenBookClosing; closingLevel: ClosingLevel; ttsReady: boolean
  onListen: (text: string) => void; onUsePhrase: (text: string) => void
}) {
  const t = useT()
  return (
    <>
      <div className="lp-row" data-testid="closing-title">
        <span className="lp-closing-emoji">🩺</span>
        <h3 className="type-title-small lp-semibold">{t('openbook.closing.title')}</h3>
      </div>
      <p className="type-body-small lp-muted" data-testid="closing-body">
        {closingLevel === ClosingLevel.HIDDEN ? t('openbook.closing.intro') : t('openbook.closing.body')}
      </p>
      {closingLevel !== ClosingLevel.HIDDEN && closingMoves(closing).map((move, index) => (
        <div key={move.key} className="lp-move lp-full" data-testid="closing-move" data-move={move.key}>
          <div className="lp-row">
            <span className="lp-move-badge">{index + 1}</span>
            <span className="type-label-large lp-semibold" data-testid="closing-move-label">{panelText(t, `openbook.closing.move.${move.key}`)}</span>
          </div>
          <p className="type-body-small lp-muted" data-testid="closing-move-point">{panelText(t, `openbook.closing.point.${move.key}`)}</p>
          {closingLinesFor(closing, move).map((line, i) => (
            <ClosingLineRow key={i} line={line} showScript={closingLevel.step >= ClosingLevel.SCRIPT.step} ttsReady={ttsReady} onListen={onListen} onUsePhrase={onUsePhrase} />
          ))}
        </div>
      ))}
    </>
  )
}

// @android ClosingLineRow
/**
 * One line of the closing script and, where the case has one, the chart sentence it came from.
 * The chart line is always labelled as something not to say, never offered to the typing box and
 * never spoken by the TTS.
 */
function ClosingLineRow({ line, showScript, ttsReady, onListen, onUsePhrase }: {
  line: ClosingLine; showScript: boolean; ttsReady: boolean; onListen: (text: string) => void; onUsePhrase: (text: string) => void
}) {
  const t = useT()
  return (
    <div className="lp-stack lp-stack--4" data-testid="closing-line">
      {line.point != null && <p className="type-body-small lp-on-surface">{`→ ${line.point}`}</p>}
      {line.chartNote != null && (
        <div className="lp-chart-note lp-full" data-testid="closing-chart-note">
          <span className="type-label-small lp-bold lp-error">{t('openbook.closing.chart_label')}</span>
          <span className="type-body-small">{line.chartNote}</span>
        </div>
      )}
      {showScript && (
        <>
          <div className="lp-row lp-row--gap4 lp-full">
            <span className="type-body-medium lp-say lp-grow" data-testid="closing-say">{`“${line.say}”`}</span>
            {ttsReady && <IconButton icon="VolumeUp" iconSize={18} contentDescription={t('phrasebook.listen')} tint="var(--color-primary)" onClick={() => onListen(line.say)} />}
          </div>
          {/* A frame line still has a blank in it; only complete sentences are offered. */}
          {!closingLineHasBlank(line) && (
            <div className="lp-row lp-row--end">
              <TextButton onClick={() => onUsePhrase(line.say)}><span className="lp-text-11">{t('openbook.use_phrase')}</span></TextButton>
            </div>
          )}
        </>
      )}
    </div>
  )
}

// @android LevelHeader
function LevelHeader({ step, title }: { step: number; title: string }) {
  return (
    <div className="lp-row" data-testid="level-header" data-step={step}>
      <span className="lp-level-badge">{step}</span>
      <h3 className="type-title-small lp-semibold">{title}</h3>
    </div>
  )
}

// @android MustAskRow
/** One "must ask" row. Ticked rows stay in place, struck through, rather than disappearing. */
function MustAskRow({ ask, met, showScript, ttsReady, onListen, onUsePhrase, useLabel }: {
  ask: OpenBookAsk; met: boolean; showScript: boolean; ttsReady: boolean
  onListen: (text: string) => void; onUsePhrase: (text: string) => void; useLabel: string
}) {
  const t = useT()
  const say = ask.say
  return (
    <div className={['lp-ask', 'lp-full', met ? 'lp-ask--met' : ''].filter(Boolean).join(' ')} data-testid="must-ask-row" data-met={String(met)}>
      <div className="lp-row lp-row--top">
        <Icon name={met ? 'CheckCircle' : 'RadioButtonUnchecked'} contentDescription={null} size={16} className={met ? 'lp-icon-primary' : 'lp-icon-muted'} />
        <span className="type-body-medium lp-ask__objective">{ask.objective}</span>
      </div>
      {showScript && say != null && !ktIsBlank(say) && (
        <>
          <div className="lp-row lp-row--gap4 lp-full">
            <span className="type-body-medium lp-say lp-grow" data-testid="must-ask-say">{`“${say}”`}</span>
            {ttsReady && <IconButton icon="VolumeUp" iconSize={18} contentDescription={t('phrasebook.listen')} tint="var(--color-primary)" onClick={() => onListen(say)} />}
          </div>
          {/* Deliberately secondary to reading it aloud: a small text button. */}
          <div className="lp-row lp-row--end">
            <TextButton onClick={() => onUsePhrase(say)}><span className="lp-text-11">{useLabel}</span></TextButton>
          </div>
        </>
      )}
    </div>
  )
}

// @android OpenBookHudStrip
/** The pinned one-line progress readout that stays above the composer once the sheet is closed. */
export function OpenBookHudStrip({ card, coverage, closingLevel, onOpen, onUnpin }: {
  card: OpenBookCard; coverage: OpenBookCoverage; closingLevel: ClosingLevel; onOpen: () => void; onUnpin: () => void
}) {
  const t = useT()
  const isMet = (ask: OpenBookAsk) => coverage.get(ask.objective)?.isMet === true
  const met = card.mustAsk.filter(isMet).length
  const nextAsk = card.mustAsk.find((ask) => !isMet(ask)) ?? null
  const allDone = card.mustAsk.length > 0 && nextAsk == null
  const text = nextAsk != null ? t('openbook.hud.next').replace('%s', nextAsk.objective)
    : closingLevel !== ClosingLevel.HIDDEN ? t('openbook.hud.closing_open')
      // Every row ticked: stop reporting the history and point at the closing.
      : card.mustAsk.length > 0 ? t('openbook.hud.closing_next')
        : t('openbook.chip')
  return (
    <div className={['lp-hud', allDone ? 'lp-hud--done' : ''].filter(Boolean).join(' ')} data-testid="open-book-hud" data-all-done={String(allDone)}>
      <button type="button" className="lp-hud__body" onClick={onOpen}>
        <Icon name="MenuBook" contentDescription={null} size={14} className="lp-secondary-icon" />
        {card.mustAsk.length > 0 && <span className="type-label-medium lp-bold" data-testid="open-book-hud-count">{`${met}/${card.mustAsk.length}`}</span>}
        <span className="type-label-medium lp-hud__text" data-testid="open-book-hud-text">{text}</span>
      </button>
      <IconButton icon="Close" iconSize={14} contentDescription={t('openbook.hud.unpin')} tint="var(--color-on-surface-variant)" className="lp-hud__close" onClick={onUnpin} />
    </div>
  )
}

// @android OpenBookBriefingDialog
/**
 * The pre-visit choice: go in cold, or read the diagnosis and its question checklist before the
 * microphone opens. Outside taps and Back do nothing in either stage, and there is no way back from
 * the preview to the choice.
 */
export function OpenBookBriefingDialog({ card, onStart, stateKey }: {
  card: OpenBookCard; onStart: (reviewedPreview: boolean) => void
  /** Scope of the two `rememberSaveable` stage flags (the live screen passes its per-session key). */
  stateKey?: string
}) {
  const t = useT()
  const scope = stateKey ?? `openbook-briefing:${card.caseId}`
  const [reviewingPreview, setReviewingPreview] = useSaveable(`${scope}:reviewingPreview`, false)
  const [showingSampleQuestions, setShowingSampleQuestions] = useSaveable(`${scope}:showingSampleQuestions`, false)
  const sampleQuestions = card.mustAsk.filter(hasSay).map((ask) => [ask.objective, ask.say as string] as const)
  const noDismiss = () => { /* onDismissRequest = {} */ }

  if (!reviewingPreview) {
    return (
      <AlertDialog
        onDismissRequest={noDismiss}
        dismissOnBackPress={false}
        dismissOnClickOutside={false}
        icon="MenuBook"
        title={t('How would you like to begin?')}
        text={(
          <div className="lp-dialog" data-testid="briefing-choice">
            <p className="type-body-medium">{t('Choose how much context you want before the conversation starts.')}</p>
            <div>
              <p className="lp-bold">{t('Go in Cold')}</p>
              <p className="type-body-small lp-muted">{t('Start the conversation with no case preview.')}</p>
            </div>
            <div>
              <p className="lp-bold">{t('Review First')}</p>
              <p className="type-body-small lp-muted">{t('Read the case notes before you begin.')}</p>
            </div>
          </div>
        )}
        confirmButton={<Button onClick={() => onStart(false)}>{t('Go in Cold')}</Button>}
        dismissButton={<TextButton onClick={() => setReviewingPreview(true)}>{t('Review First')}</TextButton>}
      />
    )
  }

  return (
    <AlertDialog
      // Starting a live session stays an explicit action: the microphone must not turn on while
      // someone is reading the preview.
      onDismissRequest={noDismiss}
      dismissOnBackPress={false}
      dismissOnClickOutside={false}
      icon="MenuBook"
      title={t(showingSampleQuestions ? 'Sample questions' : 'Case notes')}
      text={(
        <div className="lp-dialog lp-dialog--preview" data-testid="briefing-preview" data-view={showingSampleQuestions ? 'samples' : 'notes'}>
          {showingSampleQuestions ? (
            <>
              <p className="type-body-small lp-muted">{t('Use these as a starting point. You can say them as written or make them your own.')}</p>
              {sampleQuestions.length === 0 ? (
                <p className="type-body-small lp-muted">{t("This case has no sample questions yet. Start when you're ready.")}</p>
              ) : sampleQuestions.map(([objective, question]) => (
                <div key={objective} className="lp-sample lp-full" data-testid="briefing-sample">
                  <span className="type-label-medium lp-semibold lp-on-surface">{objective}</span>
                  <span className="type-body-medium lp-primary">{`“${question}”`}</span>
                </div>
              ))}
            </>
          ) : (
            <>
              <p className="type-body-small lp-muted">{t('Take a moment to read the note. Open sample questions if you want wording before you start.')}</p>
              <div className="lp-diagnosis lp-diagnosis--dialog lp-full" data-testid="briefing-diagnosis">
                <p className="type-title-small lp-bold">{card.diagnosis}</p>
                {card.oneLiner != null && <p className="type-body-small lp-muted">{card.oneLiner}</p>}
              </div>
              {card.mustAsk.length > 0 && (
                <>
                  <p className="type-label-large lp-semibold lp-on-surface">{t('openbook.brief.ask')}</p>
                  {card.mustAsk.map((ask) => <p key={ask.objective} className="type-body-small lp-on-surface" data-testid="briefing-ask">{`• ${ask.objective}`}</p>)}
                </>
              )}
            </>
          )}
          <p className="type-label-small lp-muted">{t('openbook.disclaimer')}</p>
        </div>
      )}
      confirmButton={<Button onClick={() => onStart(true)}>{t('Start conversation')}</Button>}
      dismissButton={(
        <TextButton onClick={() => setShowingSampleQuestions((v) => !v)}>
          {t(showingSampleQuestions ? 'Back to case notes' : 'Open sample questions')}
        </TextButton>
      )}
    />
  )
}
