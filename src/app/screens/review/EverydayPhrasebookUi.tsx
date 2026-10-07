// Port of ui/screens/EverydayPhrasebookUi.kt (REVIEW_SAYIT.md §1.3, §2.14-§2.20): the Everyday
// Phrasebook's four surfaces — the pre-start card, the in-session chip + staged sheet, the
// feedback recap, and the "keep this" button feeding the learner's own collection.
import { useState } from 'react'
import { useT } from '@/i18n'
import { AssistChip, Button, HorizontalDivider, IconButton, ModalBottomSheet, OutlinedButton, Surface, TextButton } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import {
  PhraseRegister, PhrasebookLevel, type EverydayPhrase, type PhrasebookAidsUsed, type PhrasebookCard,
} from '@/domain/analysis/EverydayPhrasebook'
import './review.css'

// @android PhrasebookChip
/** The in-session entry point next to "Stuck?", showing how far the sheet is open. */
export function PhrasebookChip({ level, usedCount, onClick }: { level: PhrasebookLevel; usedCount: number; onClick: () => void }) {
  const t = useT()
  let label = t('phrasebook.chip')
  if (level !== PhrasebookLevel.HIDDEN) label += ` · Lv.${PhrasebookLevel.step(level)}`
  if (usedCount > 0) label += `  ✓${usedCount}`
  return (
    <AssistChip
      className="pb-chip pb-tertiary"
      label={<span className="pb-label-11 pb-tertiary">{label}</span>}
      leadingIcon="RecordVoiceOver"
      onClick={onClick}
    />
  )
}

export interface PhrasebookSheetProps {
  card: PhrasebookCard
  level: PhrasebookLevel
  /** Live usage for the offered expressions, keyed by the sentence. */
  usage: ReadonlyMap<string, { isMet: boolean }>
  /** True while the microphone is held muted for the duration of the sheet. */
  micHeld: boolean
  /** False when the session has no live microphone at all (typed/demo). */
  micAvailable: boolean
  ttsReady: boolean
  /** Normalized-text membership in the learner's own phrasebook. */
  kept: (english: string) => boolean
  onReveal: (level: PhrasebookLevel) => void
  onReleaseMic: () => void
  onListen: (english: string) => void
  onUsePhrase: (english: string) => void
  onKeep: (phrase: EverydayPhrase) => void
  onDismiss: () => void
}

// @android PhrasebookSheet
/** The staged sheet: function → frame → sentence, one level per deliberate tap. */
export function PhrasebookSheet(p: PhrasebookSheetProps) {
  const t = useT()
  const { card, level } = p
  const scene = card.sceneEntries
  const bank = card.functionEntries
  const next = card.nextLevel(level)
  const bodyKey = {
    HIDDEN: 'phrasebook.intro', FUNCTION: 'phrasebook.level1.body', SKELETON: 'phrasebook.level2.body', SENTENCE: 'phrasebook.level3.body',
  }[level]
  const revealKey = next == null ? null : {
    HIDDEN: '', FUNCTION: 'phrasebook.reveal.function', SKELETON: 'phrasebook.reveal.skeleton', SENTENCE: 'phrasebook.reveal.sentence',
  }[next]
  const row = (phrase: EverydayPhrase) => (
    <PhraseRow
      key={phrase.id}
      phrase={phrase}
      level={level}
      used={p.usage.get(phrase.en)?.isMet === true}
      keptAlready={p.kept(phrase.en)}
      ttsReady={p.ttsReady}
      onListen={p.onListen}
      onUsePhrase={p.onUsePhrase}
      onKeep={p.onKeep}
    />
  )
  return (
    <ModalBottomSheet onDismissRequest={p.onDismiss} ariaLabel={t('phrasebook.title')} dismissLabel={t('openbook.close')}>
      <div className="pb-sheet" data-testid="phrasebook-sheet" data-level={level}>
        <div className="srs-row srs-row--8">
          <Icon name="RecordVoiceOver" contentDescription={null} size={20} tint="var(--color-tertiary)" />
          <h2 className="type-title-medium srs-bold">{t('phrasebook.title')}</h2>
        </div>
        {p.micHeld && p.micAvailable && (
          <div className="srs-row srs-row--8 srs-full-width" data-testid="mic-held">
            <Icon name="MicOff" contentDescription={null} size={14} tint="var(--color-error)" />
            <span className="type-label-small srs-error srs-grow">{t('openbook.timeout')}</span>
            <TextButton icon="Mic" onClick={p.onReleaseMic}><span className="pb-label-11">{t('openbook.unmute')}</span></TextButton>
          </div>
        )}
        <p className="type-body-small srs-muted" data-testid="level-body">{t(bodyKey)}</p>
        {level !== PhrasebookLevel.HIDDEN && (
          <>
            {scene.length > 0 && (
              <>
                <SectionLabel text={t('phrasebook.scene_label')} />
                {scene.map(row)}
              </>
            )}
            {bank.length > 0 && (
              <>
                {scene.length > 0 && <div className="pb-divider" data-testid="scene-divider"><HorizontalDivider /></div>}
                <SectionLabel text={t('phrasebook.bank_label')} />
                {bank.map(row)}
              </>
            )}
          </>
        )}
        {next != null && revealKey != null && (
          <Button fullWidth onClick={() => p.onReveal(next)}>{t(revealKey)}</Button>
        )}
        <OutlinedButton fullWidth onClick={p.onDismiss}>{t('openbook.close')}</OutlinedButton>
      </div>
    </ModalBottomSheet>
  )
}

// @android PhraseRow
/** One expression at the current level; a used line keeps its place and gains a tick. */
function PhraseRow({ phrase, level, used, keptAlready, ttsReady, onListen, onUsePhrase, onKeep }: {
  phrase: EverydayPhrase; level: PhrasebookLevel; used: boolean; keptAlready: boolean; ttsReady: boolean
  onListen: (en: string) => void; onUsePhrase: (en: string) => void; onKeep: (phrase: EverydayPhrase) => void
}) {
  const t = useT()
  const step = PhrasebookLevel.step(level)
  const heading = phrase.function.trim() !== '' ? phrase.function : (phrase.gloss ?? '').trim() !== '' ? phrase.gloss! : phrase.en
  return (
    <Surface
      color={`color-mix(in srgb, var(--color-surface-variant) ${used ? 30 : 60}%, transparent)`}
      shape={12}
      className="pb-row"
    >
      <div className="pb-row-inner srs-stack srs-stack--2" data-testid="phrase-row" data-used={String(used)}>
        <div className="pb-row-top">
          <Icon
            name={used ? 'CheckCircle' : 'RadioButtonUnchecked'}
            contentDescription={null}
            size={16}
            tint={used ? 'var(--color-primary)' : 'var(--color-on-surface-variant)'}
          />
          <div className="srs-grow srs-stack srs-stack--2">
            <span className="type-label-large srs-semibold">{heading}</span>
            {phrase.gloss != null && phrase.function.trim() !== '' && <span className="type-body-small srs-muted">{phrase.gloss}</span>}
          </div>
          {phrase.register != null && <RegisterBadge register={phrase.register} />}
        </div>
        {step >= PhrasebookLevel.step('SKELETON') && step < PhrasebookLevel.step('SENTENCE') && (
          <span className="type-body-medium srs-secondary" data-testid="phrase-skeleton">{`“${phrase.skeleton}”`}</span>
        )}
        {step >= PhrasebookLevel.step('SENTENCE') && (
          <>
            <div className="srs-row srs-full-width">
              <span className="type-body-medium srs-primary srs-grow pb-medium" data-testid="phrase-sentence">{`“${phrase.en}”`}</span>
              {ttsReady && <IconButton icon="VolumeUp" iconSize={18} contentDescription={t('phrasebook.listen')} tint="var(--color-primary)" onClick={() => onListen(phrase.en)} />}
            </div>
            {phrase.why != null && <span className="type-label-small srs-muted">{phrase.why}</span>}
            <div className="pb-actions">
              <KeepExpressionButton kept={keptAlready} onKeep={() => onKeep(phrase)} />
              <TextButton onClick={() => onUsePhrase(phrase.en)}><span className="pb-label-11">{t('openbook.use_phrase')}</span></TextButton>
            </div>
          </>
        )}
      </div>
    </Surface>
  )
}

// @android ScenePhrasesCard
/**
 * The pre-start card: collapsed by default; expanding shows only what each expression does, and
 * the English costs one more tap.
 */
export function ScenePhrasesCard({ phrases, ttsReady, onListen, onOpened }: {
  phrases: readonly EverydayPhrase[]; ttsReady: boolean; onListen: (english: string) => void; onOpened: () => void
}) {
  const t = useT()
  const [expanded, setExpanded] = useState(false)
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set())
  if (phrases.length === 0) return null
  return (
    <Surface color="surface" shape={16} border={{ width: 1, color: 'var(--color-outline-variant)' }} className="pb-card srs-full-width">
      <div className="srs-stack srs-stack--8" data-testid="scene-phrases-card" data-expanded={String(expanded)}>
        <button
          type="button"
          className="pb-card-header"
          aria-expanded={expanded}
          onClick={() => {
            const next = !expanded
            setExpanded(next)
            if (next) onOpened()
          }}
        >
          <Icon name="RecordVoiceOver" contentDescription={null} size={18} tint="var(--color-tertiary)" />
          <span className="srs-grow srs-stack">
            <span className="type-title-small srs-bold">{t('phrasebook.preview.title')}</span>
            <span className="type-label-small srs-muted">{t('phrasebook.preview.body').replace('{n}', String(phrases.length))}</span>
          </span>
          <Icon
            name={expanded ? 'ExpandLess' : 'ExpandMore'}
            contentDescription={t(expanded ? 'phrasebook.preview.hide' : 'phrasebook.preview.show')}
            tint="var(--color-on-surface-variant)"
          />
        </button>
        {expanded && (
          <div className="srs-stack pb-gap6">
            <span className="type-label-small srs-muted">{t('phrasebook.preview.tap')}</span>
            {phrases.map((phrase) => {
              const open = revealed.has(phrase.en)
              const toggle = () => setRevealed((r) => {
                const n = new Set(r)
                if (open) n.delete(phrase.en)
                else n.add(phrase.en)
                return n
              })
              return (
                <Surface key={phrase.id} color="color-mix(in srgb, var(--color-surface-variant) 50%, transparent)" shape={10} className="srs-full-width">
                  <div className="pb-preview-row" data-testid="preview-phrase" data-open={String(open)}>
                    <button type="button" className="pb-card-header" aria-expanded={open} onClick={toggle}>
                      <span className="srs-grow srs-stack">
                        <span className="type-label-large srs-semibold">{phrase.function.trim() !== '' ? phrase.function : phrase.en}</span>
                        {phrase.gloss != null && phrase.function.trim() !== '' && <span className="type-body-small srs-muted">{phrase.gloss}</span>}
                      </span>
                      {phrase.register != null && <RegisterBadge register={phrase.register} />}
                    </button>
                    {open && (
                      <>
                        <div className="srs-row srs-full-width">
                          <span className="type-body-medium srs-primary srs-grow" data-testid="preview-sentence">{`“${phrase.en}”`}</span>
                          {ttsReady && <IconButton icon="VolumeUp" iconSize={16} contentDescription={t('phrasebook.listen')} tint="var(--color-primary)" onClick={() => onListen(phrase.en)} />}
                        </div>
                        {phrase.why != null && <span className="type-label-small srs-muted">{phrase.why}</span>}
                      </>
                    )}
                  </div>
                </Surface>
              )
            })}
          </div>
        )}
      </div>
    </Surface>
  )
}

// @android PhrasebookRecapCard
/** Feedback recap: which offered expressions the learner produced; the rest go to Say It. */
export function PhrasebookRecapCard({ aids, onOpenDrill = null }: { aids: PhrasebookAidsUsed; onOpenDrill?: ((unused: EverydayPhrase[]) => void) | null }) {
  const t = useT()
  if (aids.offered.length === 0 && !aids.any) return null
  const unused = aids.unused
  return (
    <Surface color="color-mix(in srgb, var(--color-surface-variant) 50%, transparent)" shape={14} className="pb-recap srs-full-width">
      <div className="srs-stack pb-gap6" data-testid="phrasebook-recap">
        <h3 className="type-title-small srs-bold">{t('phrasebook.recap.title')}</h3>
        <p className="type-body-small srs-muted" data-testid="recap-summary">
          {aids.used.length === 0
            ? t('phrasebook.recap.none')
            : t('phrasebook.recap.used').replace('{n}', String(aids.used.length)).replace('{m}', String(aids.offered.length))}
        </p>
        {aids.used.map((line, i) => (
          <div key={i} className="srs-row pb-gap6" data-testid="recap-used">
            <Icon name="CheckCircle" contentDescription={null} size={14} tint="var(--color-primary)" />
            <span className="type-body-small">{`“${line}”`}</span>
          </div>
        ))}
        {onOpenDrill != null && unused.length > 0 && (
          <div><TextButton onClick={() => onOpenDrill(unused)}><span className="pb-label-12">{t('phrasebook.recap.drill')}</span></TextButton></div>
        )}
      </div>
    </Surface>
  )
}

// @android KeepExpressionButton
/** "Keep this" — shows its result in place once pressed. */
export function KeepExpressionButton({ kept, onKeep }: { kept: boolean; onKeep: () => void }) {
  const t = useT()
  if (kept) {
    return (
      <span className="pb-kept" data-testid="kept">
        <Icon name="CheckCircle" contentDescription={null} size={14} tint="var(--color-primary)" />
        <span className="type-label-small srs-primary">{t('phrasebook.kept')}</span>
      </span>
    )
  }
  return <TextButton icon="AddCircleOutline" onClick={onKeep}><span className="pb-label-11">{t('phrasebook.keep')}</span></TextButton>
}

const REGISTER_CLASS: Record<PhraseRegister, string> = { CASUAL: 'pb-badge--casual', NEUTRAL: 'pb-badge--neutral', POLITE: 'pb-badge--polite' }
const REGISTER_LABEL_KEY: Record<PhraseRegister, string> = {
  CASUAL: 'phrasebook.register.casual', NEUTRAL: 'phrasebook.register.neutral', POLITE: 'phrasebook.register.polite',
}

// @android RegisterBadge
/** casual → tertiary, neutral → secondary, polite → primary, on a 14% tinted pill. */
export function RegisterBadge({ register }: { register: PhraseRegister }) {
  const t = useT()
  return <span className={`pb-badge type-label-small ${REGISTER_CLASS[register]}`} data-testid="register-badge" data-register={PhraseRegister.key(register)}>{t(REGISTER_LABEL_KEY[register])}</span>
}

// @android SectionLabel
function SectionLabel({ text }: { text: string }) {
  return (
    <div className="srs-row pb-gap6" data-testid="section-label">
      <span className="pb-dot" aria-hidden="true" />
      <span className="type-label-medium srs-bold srs-muted">{text}</span>
    </div>
  )
}
