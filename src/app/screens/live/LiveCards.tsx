// The smaller composables of the live screen (MainActivity.kt L2614-L3350): beta scene cards,
// sample-scenario framing, the turn-state badge, the opening scaffold, the live checklist, the
// question-idea sheet and the guided cue. Copy comes from the catalog via `useT()`.
import { useEffect, useRef, useState } from 'react'
import { Button, HorizontalDivider, LinearProgressIndicator, ModalBottomSheet, TextButton } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { useT } from '@/i18n'
import { GuidedFadeStage, type GuidedCue } from '@/domain/analysis/GuidedCueEngine'
import type { RescueHint } from '@/domain/analysis/PhaseTracker'
import type { SceneTransitionProposal } from '@/domain/voice/SceneTransition'
import { checklistItemQuote, type ChecklistItem, type RelayFactCard } from '@/domain/ui/MainViewModelModels'
import { checklistCorrectionLabel, checklistHeader, checklistRowLook, checklistRows, sceneIcon, turnStateBadge, type TurnState } from './liveModel'

// @android SceneTransitionChip
/** Beta scene-change proposal; the countdown mirrors the ViewModel's auto-decline timer. */
export function SceneTransitionChip({ proposal, timeoutMillis, reducedMotion, onAccept, onDismiss }: {
  proposal: SceneTransitionProposal; timeoutMillis: number; reducedMotion: boolean; onAccept: () => void; onDismiss: () => void
}) {
  const t = useT()
  const [left, setLeft] = useState(1)
  useEffect(() => {
    // Keyed on the proposal id: a replacement card restarts the bar.
    setLeft(1)
    const start = Date.now()
    const id = setInterval(() => {
      const k = Math.max(0, 1 - (Date.now() - start) / timeoutMillis)
      setLeft(k)
      if (k <= 0) clearInterval(id)
    }, reducedMotion ? 1000 : 100)
    return () => clearInterval(id)
  }, [proposal.id, timeoutMillis, reducedMotion])
  return (
    <section className="live-scene-card live-scene-card--proposal" data-proposal-id={proposal.id}>
      <p className="live-scene-card__title type-title-small">{`${sceneIcon(proposal.type)}  ${proposal.title}`}</p>
      {proposal.description.trim().length !== 0 && <p className="live-scene-card__desc type-body-small">{proposal.description}</p>}
      <div className="live-row">
        <Button onClick={onAccept}>{t("Let's go")}</Button>
        <TextButton onClick={onDismiss}>{t('Not now')}</TextButton>
      </div>
      <LinearProgressIndicator progress={left} ariaLabel={null} color="color-mix(in srgb, var(--color-on-tertiary-container) 50%, transparent)" trackColor="transparent" />
    </section>
  )
}

// @android RelayFactCardView
export function RelayFactCardView({ card, onReady, onDismiss }: { card: RelayFactCard; onReady: () => void; onDismiss: () => void }) {
  const t = useT()
  return (
    <section className="live-scene-card live-scene-card--relay">
      <p className="type-label-large live-bold">{t('📋 What you found out') + (card.place.trim().length === 0 ? '' : ` · ${card.place}`)}</p>
      <p className="type-label-small live-relay__sub">
        {card.awaitingReturn ? t('Take your time reading these — nobody is waiting on you yet.') : t("They weren't with you — tell them all of this in your own words.")}
      </p>
      {card.facts.map((fact) => <p key={fact} className="type-body-medium">{`• ${fact}`}</p>)}
      <div className="live-row live-row--end">
        {card.awaitingReturn
          ? <Button onClick={onReady}>{t("I'm back — tell them")}</Button>
          : <TextButton onClick={onDismiss}>{t('Done reporting')}</TextButton>}
      </div>
    </section>
  )
}

// @android ReturnToPreviousCharacterBar
export function ReturnToPreviousCharacterBar({ role, onReturn }: { role: string; onReturn: () => void }) {
  const t = useT()
  const who = role.trim() || t('someone else')
  return (
    <section className="live-scene-card live-scene-card--return">
      <p className="type-label-medium live-grow">{'🧑  ' + t("You're talking to {who}").replace('{who}', who)}</p>
      <TextButton onClick={onReturn}>{t('Go back')}</TextButton>
    </section>
  )
}

/** A translator whose listed keys come from [copy] (the Korean CPX sample, CPX-DEMO-1). */
function withCopy<F extends (key: string) => string>(t: F, copy: Readonly<Record<string, string>> | undefined): (key: string) => string {
  return copy == null ? t : (key: string) => copy[key] ?? t(key)
}

// @android DemoModeBanner
export function DemoModeBanner({ copy }: { copy?: Readonly<Record<string, string>> } = {}) {
  const t = withCopy(useT(), copy)
  return (
    <div className="live-demo-banner" role="note">
      <Icon name="Info" contentDescription={null} size={16} />
      <span className="type-label-small live-bold">{t('demo.session_banner')}</span>
    </div>
  )
}

// @android SampleScenarioBadge
export function SampleScenarioBadge({ copy }: { copy?: Readonly<Record<string, string>> } = {}) {
  const t = withCopy(useT(), copy)
  return <span className="live-badge live-badge--sample">{t('demo.sample.badge')}</span>
}

// @android SampleScenarioControls
export function SampleScenarioControls({ nextLine, completedTurns, totalTurns, enabled, onNext, onFinish, copy }: {
  nextLine: string | null; completedTurns: number; totalTurns: number; enabled: boolean; onNext: () => void; onFinish: () => void
  /** Korean CPX stations replace the English sample copy (CPX-DEMO-1). */
  copy?: Readonly<Record<string, string>>
}) {
  const t = withCopy(useT(), copy)
  const completed = Math.min(Math.max(completedTurns, 0), Math.max(totalTurns, 0))
  const progress = totalTurns > 0 ? completed / totalTurns : 0
  return (
    <section className="live-sample-controls">
      <p className="type-body-medium live-bold">{t('demo.sample.controls_title')}</p>
      <p className="type-body-small live-muted">{t('demo.sample.controls_body')}</p>
      {totalTurns > 0 && (
        <>
          <p className="type-label-small live-muted">{t('demo.sample.progress').replace('{done}', String(completed)).replace('{total}', String(totalTurns))}</p>
          <LinearProgressIndicator progress={progress} ariaLabel={null} />
        </>
      )}
      <Button fullWidth icon={nextLine == null ? 'CheckCircle' : 'PlayArrow'} disabled={!enabled} onClick={nextLine == null ? onFinish : onNext}>
        {nextLine == null ? t('demo.sample.finish') : t('demo.sample.next_line')}
      </Button>
    </section>
  )
}

// @android TurnStateBadge
export function TurnStateBadge({ state, partnerIsPatient }: { state: TurnState; partnerIsPatient: boolean }) {
  const t = useT()
  const { text, tone } = turnStateBadge(state, partnerIsPatient, t)
  return <span className={`live-badge live-badge--${tone}`} data-turn-state={state}>{text}</span>
}

// @android OpeningScaffoldCard
export function OpeningScaffoldCard({ line, showEnglishFirstFraming, onHearIt, onHide }: {
  line: string; showEnglishFirstFraming: boolean; onHearIt: () => void; onHide: () => void
}) {
  const t = useT()
  return (
    <section className="live-opening-card">
      {showEnglishFirstFraming && (
        <>
          <p className="type-label-large live-bold live-on-primary-container">{t('coach.english_first.title')}</p>
          <p className="type-body-small live-muted">{t('coach.english_first.body1')}</p>
          <HorizontalDivider color="color-mix(in srgb, var(--color-primary) 20%, transparent)" className="live-opening-card__divider" />
        </>
      )}
      <p className="live-opening-card__badge">{'🧭 ' + t('coach.opening_scaffold.badge')}</p>
      <p className="type-body-medium live-opening-card__line">{`"${line}"`}</p>
      <p className="type-label-small live-muted">{t('coach.opening_scaffold.hint')}</p>
      <div className="live-row">
        <TextButton onClick={onHearIt}>{'🔊 ' + t('coach.opening_scaffold.hear_it_first')}</TextButton>
        <TextButton onClick={onHide}>{t('coach.opening_scaffold.hide')}</TextButton>
      </div>
    </section>
  )
}

// @android ChecklistRow
export function ChecklistRow({ item, expanded, onClick, onCorrect }: { item: ChecklistItem; expanded: boolean; onClick: () => void; onCorrect: () => void }) {
  const t = useT()
  const look = checklistRowLook(item, t)
  const quote = checklistItemQuote(item)
  return (
    <div className="live-checklist-row" data-tone={look.tone}>
      <button type="button" className="live-checklist-row__head" aria-expanded={expanded} onClick={onClick}>
        <span className={`live-checklist-row__bubble live-tone-bubble--${look.tone}`}>
          <Icon name={look.icon} contentDescription={look.stateLabel} size={look.iconSize} />
        </span>
        <span className="type-body-small live-grow">{item.objective}</span>
        <Icon name={expanded ? 'ExpandLess' : 'ExpandMore'} contentDescription={expanded ? t('Collapse') : t('Why?')} size={16} />
      </button>
      {expanded && (
        <div className="live-checklist-row__body">
          <p className={`type-label-small live-tone-text--${look.tone}`}>{look.stateLabel}</p>
          {quote.trim().length !== 0 && <p className="type-label-small live-italic live-muted">{`“${quote}”`}</p>}
          <TextButton onClick={onCorrect} className="live-compact-text-button">{checklistCorrectionLabel(item, t)}</TextButton>
        </div>
      )}
    </div>
  )
}

// @android LiveChecklistCard
export function LiveChecklistCard({ checklist, showAll, onToggleShowAll, expandedObjective, onRowClick, onCorrect }: {
  checklist: readonly ChecklistItem[]; showAll: boolean; onToggleShowAll: () => void; expandedObjective: string | null
  onRowClick: (objective: string) => void; onCorrect: (objective: string) => void
}) {
  const t = useT()
  const rows = checklistRows(checklist, showAll)
  return (
    <section className="live-checklist" aria-label={t('CHECKLIST COVERAGE')}>
      <div className="live-row live-row--between">
        <p className="type-label-small live-bold live-primary" data-testid="checklist-header">{checklistHeader(checklist, t)}</p>
        <button type="button" className="live-link type-label-small" onClick={onToggleShowAll}>{showAll ? t('Show less') : t('Show all')}</button>
      </div>
      <p className="type-label-small live-muted">{t('checklist.estimate_caption')}</p>
      {rows.map((item) => (
        <ChecklistRow key={item.objective} item={item} expanded={expandedObjective === item.objective}
          onClick={() => onRowClick(item.objective)} onCorrect={() => onCorrect(item.objective)} />
      ))}
    </section>
  )
}

// @android QuestionIdeaSheet
export function QuestionIdeaSheet({ options, onDismiss, onPick }: { options: readonly RescueHint[]; onDismiss: () => void; onPick: (hint: RescueHint) => void }) {
  const t = useT()
  return (
    <ModalBottomSheet onDismissRequest={onDismiss} ariaLabel={t('hint.picker.title')} className="live-sheet live-sheet--hints">
      <h2 className="type-title-medium live-bold">{t('hint.picker.title')}</h2>
      <p className="type-body-small live-muted">{t('hint.picker.subtitle')}</p>
      {options.map((hint) => {
        const reason = hint.reason === 'follow_up' ? t('hint.reason.follow_up') : hint.reason === 'catch_up' ? t('hint.reason.catch_up') : t('hint.reason.continue')
        const icon = hint.reason === 'follow_up' ? 'Link' : hint.reason === 'catch_up' ? 'History' : 'ArrowForward'
        return (
          <button key={`${hint.domainKey}:${hint.question}`} type="button" className="live-hint-option" data-reason={hint.reason} onClick={() => onPick(hint)}>
            <span className="live-row live-primary">
              <Icon name={icon} contentDescription={null} size={14} />
              <span className="type-label-small">{reason + ' · ' + hint.category}</span>
            </span>
            <span className="type-body-medium">{hint.question}</span>
          </button>
        )
      })}
    </ModalBottomSheet>
  )
}

// @android GuidedCueCard
export function GuidedCueCard({ cue, ttsReady, onListen, onHide }: { cue: GuidedCue; ttsReady: boolean; onListen: () => void; onHide: () => void }) {
  const t = useT()
  const stage = cue.stage
  const promptLabel = stage === GuidedFadeStage.FULL ? '💬 ' + t('guided.try_saying')
    : stage === GuidedFadeStage.CLOZE ? '✏️ ' + t('guided.fill_blank') : '🧭 ' + t('guided.your_turn')
  const supportDots = stage === GuidedFadeStage.FULL ? 3 : stage === GuidedFadeStage.CLOZE ? 2 : 1
  return (
    <section className="live-guided-card" data-stage={stage}>
      <div className="live-row live-row--between">
        <p className="type-label-small live-black live-primary">{t('guided.badge')}</p>
        <span className="live-guided-card__dots" aria-hidden="true">
          {[0, 1, 2].map((i) => <span key={i} className={i < supportDots ? 'live-dot live-dot--on' : 'live-dot'} />)}
        </span>
      </div>
      <p className="type-label-medium live-bold">{promptLabel}</p>
      <p className="type-title-small live-semibold">{stage === GuidedFadeStage.OBJECTIVE ? cue.displayPhrase : `"${cue.displayPhrase}"`}</p>
      <div className="live-row live-row--between">
        <TextButton onClick={onListen} disabled={!ttsReady}>{'🔊 ' + t('guided.listen')}</TextButton>
        <TextButton onClick={onHide}>{t('guided.hide')}</TextButton>
      </div>
    </section>
  )
}

/** Keeps a ref to the latest value (stale-closure-free timers). */
export function useLatest<T>(value: T) {
  const ref = useRef(value)
  ref.current = value
  return ref
}
