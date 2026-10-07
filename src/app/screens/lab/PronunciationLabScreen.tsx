// Port of PronunciationLabScreen.kt:62-490; docs/ux/LABS_DEBRIEF.md §§1.1,2.1-2.4,3.1.
import { useEffect, useState } from 'react'
import type { MainViewModel } from '@/state/MainViewModel'
import { useFlow } from '@/state/useFlow'
import type { ErrorItemEntity } from '@/domain/db/Entities'
import { PronunciationDrillBuilder } from '@/domain/analysis/PronunciationDrillBuilder'
import { PronunciationEvidencePolicy } from '@/domain/analysis/PronunciationEvidencePolicy'
import type { SpeakingJudgment } from '@/domain/analysis/SpeakingAttemptJudge'
import { localIsoFormat } from '@/domain/ui/DashboardAnalysis'
import { PerceptionDiscriminationQuiz, PronunciationAttemptPanel } from '@/app/screens/shared/PronunciationPracticeUi'
import { useEnglishTtsHandle } from '@/app/screens/shared/speechPractice'
import { useT } from '@/i18n'
import { Button, FilterChip, IconButton, LinearProgressIndicator } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { PronunciationLab, type Mastery } from './pronunciationModel'
import './lab.css'

export interface PronunciationLabScreenProps {
  viewModel: MainViewModel
  onNavigateToTab: (tab: number) => void
  setBackHandler?: (handler: (() => void) | null) => void
  now?: () => Date
}

// @android PronunciationLabScreen
export function PronunciationLabScreen({ viewModel, onNavigateToTab, setBackHandler, now = () => new Date() }: PronunciationLabScreenProps) {
  const items = PronunciationLab.pronunciationItems(useFlow(viewModel.errorItems))
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const selected = items.find((it) => it.key === selectedKey)
  useEffect(() => {
    setBackHandler?.(selected ? () => setSelectedKey(null) : null)
    return () => setBackHandler?.(null)
  }, [selectedKey, !!selected, setBackHandler])
  return selected
    ? <PronunciationPracticeDetail key={selected.key} viewModel={viewModel} item={selected} onBack={() => setSelectedKey(null)} />
    : <PronunciationLabHub key={selectedKey ?? 'hub'} items={items} onOpen={(it) => setSelectedKey(it.key)} onNavigateToTab={onNavigateToTab} now={now} />
}

// @android PronunciationLabHub
export function PronunciationLabHub({ items, onOpen, onNavigateToTab, now = () => new Date() }: {
  items: readonly ErrorItemEntity[]; onOpen: (item: ErrorItemEntity) => void; onNavigateToTab: (tab: number) => void; now?: () => Date
}) {
  const t = useT()
  // Compose remember { now }: refreshes when this hub is re-entered, never on a timer (LAB-3).
  const [nowIso] = useState(() => localIsoFormat(now()))
  const [filter, setFilter] = useState<string | null>(null)
  const patterns = PronunciationLab.patternsPresent(items)
  const activeFilter = filter != null && patterns.includes(filter) ? filter : null
  const shown = PronunciationLab.sorted(items, nowIso, activeFilter)
  const due = items.filter((it) => PronunciationLab.mastery(it, nowIso) === 'DUE').length
  const mastered = items.filter((it) => it.state === 'mastered').length
  const observed = items.filter((it) => it.state === 'observed').length
  return <section className="lab-screen lab-stack" data-testid="pronunciation-lab">
    <h1 className="type-display-medium lab-title">{t('nav.pron_lab')}</h1>
    {items.length === 0 ? <EmptyPronunciationLab onStart={() => onNavigateToTab(1)} /> : <>
      <div className="lab-stats">
        <StatTile label={t('pron_lab.total')} value={items.length} />
        <StatTile label={t('pron_lab.due')} value={due} color="var(--palette-danger-red-strong)" />
        <StatTile label={t('pron_lab.mastered')} value={mastered} color="var(--palette-success-green-strong)" />
      </div>
      {observed > 0 && <p className="type-label-medium lab-muted">{t('pron_lab.observed_hint').replace('{count}', String(observed))}</p>}
      {patterns.length > 1 && <div className="lab-chips" data-testid="pattern-chips">
        <FilterChip selected={activeFilter == null} label={t('pron_lab.filter_all')} onClick={() => setFilter(null)} />
        {patterns.map((pattern) => <FilterChip key={pattern} selected={activeFilter === pattern} label={PronunciationLab.patternLabel(pattern)} onClick={() => setFilter(pattern)} />)}
      </div>}
      <div className="lab-cards">{shown.map((item) => <PronunciationCard key={item.key} item={item} nowIso={nowIso} onClick={() => onOpen(item)} />)}</div>
    </>}
  </section>
}

// @android EmptyPronunciationLab
function EmptyPronunciationLab({ onStart }: { onStart: () => void }) {
  const t = useT()
  return <div className="lab-empty">
    <Icon name="RecordVoiceOver" size={56} contentDescription={null} />
    <h2 className="type-title-medium">{t('pron_lab.empty_title')}</h2>
    <p className="type-body-medium">{t('pron_lab.empty_body')}</p>
    <Button onClick={onStart}>{t('Start a session')}</Button>
  </div>
}

// @android StatTile
function StatTile({ label, value, color }: { label: string; value: number; color?: string }) {
  return <div className="lab-stat"><strong className="type-headline-small" style={{ color }}>{value}</strong><span className="type-label-small">{label}</span></div>
}

function masteryLabel(mastery: Mastery, t: ReturnType<typeof useT>): [string, string] {
  switch (mastery) {
    case 'DUE': return [t('pron_lab.state.due'), 'var(--palette-danger-red-strong)']
    case 'LEARNING': return [t('pron_lab.state.learning'), 'var(--palette-accent-amber)']
    case 'OBSERVED': return [t('pron_lab.state.observed'), 'var(--color-on-surface-variant)']
    case 'DONE': return [t('pron_lab.state.mastered'), 'var(--palette-success-green-strong)']
  }
}

// @android PronunciationCard
function PronunciationCard({ item, nowIso, onClick }: { item: ErrorItemEntity; nowIso: string; onClick: () => void }) {
  const t = useT()
  const [label, color] = masteryLabel(PronunciationLab.mastery(item, nowIso), t)
  return <button type="button" className="lab-card" data-testid="pronunciation-card" onClick={onClick}>
    <div className="lab-card-heading"><div><strong className="type-title-medium">{item.corrected}</strong>
      {item.original.trim() !== '' && item.original.toLowerCase() !== item.corrected.toLowerCase() && <div className="type-body-small lab-muted">{item.original}</div>}
    </div><span className="lab-pattern type-label-small">{PronunciationLab.patternLabel(PronunciationEvidencePolicy.pattern(item.category))}</span></div>
    <div className="lab-progress"><LinearProgressIndicator progress={PronunciationLab.progress(item)} color={color} />
      <span className="type-label-small" style={{ color }}>{label}</span></div>
  </button>
}

// @android PronunciationPracticeDetail
export function PronunciationPracticeDetail({ viewModel, item, onBack }: { viewModel: MainViewModel; item: ErrorItemEntity; onBack: () => void }) {
  const t = useT()
  const tts = useEnglishTtsHandle()
  const stages = PronunciationDrillBuilder.build(item.corrected, item.category, item.domain)
  const [stageIndex, setStageIndex] = useState(0)
  const [passedEarCheck, setPassedEarCheck] = useState(false)
  const [verdict, setVerdict] = useState<SpeakingJudgment | null>(null)
  const [judgeAvailable] = useState(() => viewModel.isSpeakingJudgeAvailable())
  const stage = stages[stageIndex]
  const apply = () => {
    if (!verdict) return
    void viewModel.submitSrsAnswer(item, verdict.pass)
    onBack()
  }
  return <section className="lab-screen lab-stack" data-testid="pronunciation-detail">
    <header className="lab-header"><IconButton icon="ArrowBack" contentDescription={t('common.back')} onClick={onBack} /><h2 className="type-title-medium">{t('pron_lab.practice_title')}</h2></header>
    <div className="lab-target"><strong className="type-headline-medium">{item.corrected}</strong>{item.explanation.trim() !== '' && <p className="type-body-small lab-muted">{item.explanation}</p>}</div>
    {stage && <>
      <strong className="type-label-medium lab-primary">{stage.label} · {stageIndex + 1}/{stages.length}</strong>
      <div className="lab-stage"><strong className="type-title-small">"{stage.text}"</strong>
        {stage.instruction.trim() !== '' && <p className="type-body-small lab-muted">{stage.instruction}</p>}
        {stage.minimalPair && !passedEarCheck
          ? <PerceptionDiscriminationQuiz key={stageIndex} pair={stage.minimalPair} ttsReady={tts.ready} onSpeak={tts.speak} onPassed={() => setPassedEarCheck(true)} />
          : <PronunciationAttemptPanel key={stageIndex} targetText={stage.text} ttsReady={tts.ready} onSpeakTarget={() => tts.speak(stage.text)}
              judge={judgeAvailable ? (pcm) => viewModel.judgeSpeakingAttempt(stage.text, pcm, 16_000, item.explanation) : null}
              onVerdict={(result) => {
                if (result.pass && stageIndex < stages.length - 1) { setStageIndex(stageIndex + 1); setPassedEarCheck(false); setVerdict(null) }
                else setVerdict(result)
              }} />}
      </div>
    </>}
    {verdict && <Button className="lab-full" onClick={apply}>{t('pron.apply_result')} · {t(verdict.pass ? 'GOT IT' : 'STILL LEARNING')}</Button>}
  </section>
}
