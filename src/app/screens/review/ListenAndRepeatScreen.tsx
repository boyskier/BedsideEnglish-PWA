// Port of ui/screens/ListenAndRepeatScreen.kt (REVIEW_SAYIT.md §1.2, §2.10-§2.12): "Say It" —
// four phrase banks (Clinical, Everyday, This session, My expressions), a topic list with
// per-topic progress, and a topic detail where each phrase is modelled by TTS, recorded, optionally
// AI-checked, and its kept takes replayed.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useT } from '@/i18n'
import { useFlow } from '@/state/useFlow'
import type { MainViewModel } from '@/state/MainViewModel'
import { Card, CircularProgressIndicator, FilterChip, AssistChip, Surface, TextButton } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { JSONObject } from '@/lib/orgjson'
import { isCancellation } from '@/domain/api/JvmExceptions'
import { EverydayPhrasebook, PhraseRegister, everydayPhrase, type EverydayPhrase } from '@/domain/analysis/EverydayPhrasebook'
import { MyPhrasebook } from '@/domain/analysis/MyPhrasebook'
import { SayItProgressTracker, type SayItPhraseProgress } from '@/domain/analysis/SayItProgressTracker'
import { PronunciationAttemptPanel } from '@/app/screens/shared/PronunciationPracticeUi'
import { useEnglishTtsHandle } from '@/app/screens/shared/speechPractice'
import { SavedTakesSection, useSavedTakePlayer } from './SayItTakesUi'
import './review.css'

/** One theme of high-frequency chunks. */
interface PhraseCategory {
  id: string
  name: string
  phrases: readonly EverydayPhrase[]
}

type PhraseSource = 'CLINICAL' | 'EVERYDAY' | 'SESSION' | 'MINE'
const PHRASE_SOURCES: readonly PhraseSource[] = ['CLINICAL', 'EVERYDAY', 'SESSION', 'MINE']
const SOURCE_LABEL_KEY: Record<PhraseSource, string> = {
  CLINICAL: 'sayit.source.clinical', EVERYDAY: 'sayit.source.everyday', SESSION: 'sayit.source.session', MINE: 'sayit.source.mine',
}

/** ListenAndRepeatScreen.kt:106 — grouped by category id → name → "session". */
function sessionPhraseCategories(phrases: readonly EverydayPhrase[]): PhraseCategory[] {
  const groups = new Map<string, EverydayPhrase[]>()
  for (const phrase of phrases) {
    const id = phrase.categoryId.trim() !== '' ? phrase.categoryId : phrase.categoryName.trim() !== '' ? phrase.categoryName : 'session'
    const list = groups.get(id)
    if (list) list.push(phrase)
    else groups.set(id, [phrase])
  }
  return [...groups.entries()].map(([id, entries]) => ({
    id,
    name: entries[0].categoryName.trim() !== '' ? entries[0].categoryName : 'This session',
    phrases: entries,
  }))
}

/** ListenAndRepeatScreen.kt:117 — the desktop-era `{categories: [{name, phrases: ["…"]}]}` shape. */
export function parseStringBank(json: string): PhraseCategory[] {
  const root = new JSONObject(json)
  const cats = root.optJSONArray('categories')
  if (cats == null) return []
  const out: PhraseCategory[] = []
  for (let i = 0; i < cats.length(); i++) {
    const obj = cats.optJSONObject(i)
    if (obj == null) continue
    const name = obj.optString('name', '').trim()
    const arr = obj.optJSONArray('phrases')
    const phrases: string[] = []
    if (arr != null) {
      for (let j = 0; j < arr.length(); j++) {
        const raw = arr.opt(j)
        if (raw == null || raw === JSONObject.NULL) continue
        const text = String(raw).trim()
        if (text.length > 0) phrases.push(text)
      }
    }
    if (name.length === 0 || phrases.length === 0) continue
    out.push({
      id: name,
      name,
      phrases: phrases.map((text) => everydayPhrase({
        en: text, function: '', gloss: null, register: null, why: null,
        skeleton: EverydayPhrasebook.skeletonFor(text), categoryId: name, categoryName: name,
      })),
    })
  }
  return out
}

async function loadPhraseCategories(viewModel: MainViewModel, source: PhraseSource, sessionPhrases: readonly EverydayPhrase[]): Promise<PhraseCategory[]> {
  try {
    switch (source) {
      case 'CLINICAL': return parseStringBank(await viewModel.loadAsset('foundations_phrases.json'))
      case 'EVERYDAY': return (await viewModel.everydayPhraseBank()).map((c) => ({ id: c.id, name: c.name, phrases: c.phrases }))
      case 'SESSION': return sessionPhraseCategories(sessionPhrases)
      case 'MINE': {
        const mine = MyPhrasebook.asCategory(viewModel.myPhrasebook.value)
        return mine == null ? [] : [{ id: mine.id, name: mine.name, phrases: mine.phrases }]
      }
    }
  } catch (e) {
    if (isCancellation(e)) throw e
    return []
  }
}

// @android PhraseProgressLine
/** Done / one more / say again — the three states look different. */
export function PhraseProgressLine({ progress }: { progress: SayItPhraseProgress | null | undefined }) {
  const t = useT()
  if (progress == null || progress.attempts === 0) return null
  let text: string
  let cls: string
  if (progress.mastered) {
    text = `✓ ${t('sayit.status_done')}`
    cls = 'srs-primary'
  } else if (progress.consecutivePasses > 0) {
    text = `✓ ${progress.consecutivePasses}/${SayItProgressTracker.PASS_TO_MASTER}  ·  ${t('sayit.status_one_more')}`
    cls = 'srs-primary'
  } else {
    const focus = progress.focusWords.length > 0 ? progress.focusWords.join(', ') : null
    text = `↻ ${t('sayit.status_retry')}` + (focus != null ? `  ·  ${focus}` : '')
    cls = 'srs-secondary'
  }
  return <span className={`type-label-small ${cls}`} data-testid="phrase-progress">{text}</span>
}

export interface ListenAndRepeatScreenProps {
  viewModel: MainViewModel
  initialEveryday?: boolean
  initialSessionPhrases?: readonly EverydayPhrase[]
  /** Lets the host drop its own header/tab strip while a topic is open. */
  onTopicOpenChanged?: (open: boolean) => void
}

// @android ListenAndRepeatScreen
export function ListenAndRepeatScreen({ viewModel, initialEveryday = false, initialSessionPhrases = NO_SESSION_PHRASES, onTopicOpenChanged = NO_OP }: ListenAndRepeatScreenProps) {
  const t = useT()
  const [source, setSource] = useState<PhraseSource>(() =>
    initialSessionPhrases.length > 0 ? 'SESSION' : initialEveryday ? 'EVERYDAY' : 'CLINICAL')
  const [categories, setCategories] = useState<PhraseCategory[] | null>(null)
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null)
  const progress = useFlow(viewModel.sayItProgress)
  const takes = useFlow(viewModel.sayItTakes)
  const mine = useFlow(viewModel.myPhrasebook)

  // Keyed on `mine` too, so an expression kept elsewhere appears without leaving the tab. The
  // previous list stays on screen until the new one is ready.
  useEffect(() => {
    let cancelled = false
    setSelectedIndex(null)
    void loadPhraseCategories(viewModel, source, initialSessionPhrases).then((loaded) => { if (!cancelled) setCategories(loaded) })
    return () => { cancelled = true }
  }, [viewModel, source, mine, initialSessionPhrases])

  const tts = useEnglishTtsHandle()
  const load = useCallback((path: string) => viewModel.loadLearnerAudio(path), [viewModel])
  const takePlayer = useSavedTakePlayer(load)
  const resolve = useCallback((path: string) => viewModel.resolveLearnerAudio(path), [viewModel])
  const [judgeAvailable] = useState(() => viewModel.isSpeakingJudgeAvailable())

  const selected = categories != null && selectedIndex != null ? categories[selectedIndex] ?? null : null
  const topicOpen = selected != null
  useEffect(() => {
    if (categories == null) return
    onTopicOpenChanged(topicOpen)
    return () => onTopicOpenChanged(false)
  }, [topicOpen, categories == null]) // eslint-disable-line react-hooks/exhaustive-deps

  if (categories == null) {
    return <div className="sayit-center" data-testid="sayit-loading"><CircularProgressIndicator ariaLabel={null} /></div>
  }

  if (selected == null) {
    return (
      <div className="sayit-list" data-testid="sayit-topics">
        <div className="srs-stack pb-gap4">
          <h2 className="type-title-large srs-primary sayit-black">{t('sayit.title')}</h2>
          <p className="type-body-small srs-muted" data-testid="sayit-intro">{source === 'CLINICAL' ? t('sayit.intro') : t('sayit.intro_everyday')}</p>
          {!judgeAvailable && <p className="type-label-small srs-muted" data-testid="sayit-no-judge">{t('sayit.no_judge')}</p>}
        </div>
        <div className="srs-row srs-row--8 sayit-sources" role="group" aria-label={t('sayit.title')}>
          {PHRASE_SOURCES.filter((it) => it !== 'SESSION' || initialSessionPhrases.length > 0).map((option) => (
            <FilterChip key={option} selected={source === option} label={t(SOURCE_LABEL_KEY[option])} onClick={() => setSource(option)} />
          ))}
        </div>
        {categories.length === 0 && (
          <p className="type-body-small srs-muted" data-testid="sayit-empty">{source === 'MINE' ? t('sayit.mine_empty') : t('sayit.bank_empty')}</p>
        )}
        {categories.map((category, index) => {
          const states = category.phrases.map((phrase) => progress.get(SayItProgressTracker.phraseId(category.name, phrase.en)))
          const completed = states.filter((it) => it?.mastered === true).length
          const started = states.filter((it) => it != null && it.attempts > 0 && !it.mastered).length
          let stats = t('sayit.phrase_count').replace('{n}', String(category.phrases.length))
          stats += `  ·  ${completed}/${category.phrases.length} ✓`
          if (started > 0) stats += `  ·  ${t('sayit.in_progress').replace('{n}', String(started))}`
          return (
            <Card key={`${category.id}-${index}`} color="surface" className="srs-full-width" onClick={() => setSelectedIndex(index)}>
              <span className="sayit-topic" data-testid="sayit-topic">
                <Icon name="Hearing" contentDescription={null} size={22} tint="var(--color-primary)" />
                <span className="srs-grow srs-stack">
                  <span className="type-body-medium srs-bold">{category.name}</span>
                  <span className="type-label-small srs-muted" data-testid="sayit-topic-stats">{stats}</span>
                </span>
                <Icon name="ChevronRight" contentDescription={null} tint="var(--color-on-surface-variant)" />
              </span>
            </Card>
          )
        })}
      </div>
    )
  }

  return (
    <TopicDetail
      key={`${selected.id}|${selectedIndex}`}
      viewModel={viewModel}
      topic={selected}
      progress={progress}
      takes={takes}
      tts={tts}
      judgeAvailable={judgeAvailable}
      takePlayer={takePlayer}
      resolve={resolve}
      onBack={() => setSelectedIndex(null)}
    />
  )
}

function TopicDetail({ viewModel, topic, progress, takes, tts, judgeAvailable, takePlayer, resolve, onBack }: {
  viewModel: MainViewModel
  topic: PhraseCategory
  progress: ReadonlyMap<string, SayItPhraseProgress>
  takes: ReadonlyMap<string, readonly import('@/domain/analysis/SayItTakeLog').SayItTake[]>
  tts: ReturnType<typeof useEnglishTtsHandle>
  judgeAvailable: boolean
  takePlayer: ReturnType<typeof useSavedTakePlayer>
  resolve: (path: string) => Promise<string | null>
  onBack: () => void
}) {
  const t = useT()
  // Ordered once per visit to this topic: a verdict must not slide the card away (UX-SRS-084).
  const orderedPhrases = useMemo(() =>
    topic.phrases.map((value, index) => ({ value, index }))
      .sort((a, b) =>
        (SayItProgressTracker.priority(progress.get(SayItProgressTracker.phraseId(topic.name, a.value.en)) ?? null) -
          SayItProgressTracker.priority(progress.get(SayItProgressTracker.phraseId(topic.name, b.value.en)) ?? null)) ||
        (a.index - b.index))
      .map((it) => it.value),
  [topic.name, topic.phrases]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="sayit-detail" data-testid="sayit-detail">
      <div className="sayit-back">
        <TextButton onClick={onBack}>
          <span className="srs-row pb-gap6">
            <Icon name="ArrowBack" contentDescription={t('sayit.back')} autoMirrored />
            <span>{t('sayit.back')}</span>
          </span>
        </TextButton>
      </div>
      <div className="sayit-phrases">
        <h2 className="type-title-medium srs-bold srs-primary" data-testid="sayit-topic-name">{topic.name}</h2>
        {orderedPhrases.map((phrase) => {
          const phraseId = SayItProgressTracker.phraseId(topic.name, phrase.en)
          const fnGloss = [phrase.function.trim() !== '' ? phrase.function : null, phrase.gloss != null && phrase.gloss.trim() !== '' ? phrase.gloss : null]
            .filter((it): it is string => it != null)
          return (
            <Surface key={phraseId} color="surface" shape={14} shadowElevation={1} className="srs-full-width">
              <div className="sayit-phrase" data-testid="sayit-phrase" data-phrase={phrase.en}>
                <span className="type-title-small srs-semibold">{`"${phrase.en}"`}</span>
                {fnGloss.length > 0 && <span className="type-body-small srs-muted" data-testid="sayit-function">{fnGloss.join(' · ')}</span>}
                <div className="srs-row srs-row--8">
                  {phrase.register != null && (
                    <AssistChip disabled label={t(`phrasebook.register.${PhraseRegister.key(phrase.register)}`)} data-testid="sayit-register" />
                  )}
                  {phrase.skeleton.trim() !== '' && phrase.skeleton !== phrase.en && (
                    <span className="type-label-small srs-secondary" data-testid="sayit-skeleton">{phrase.skeleton}</span>
                  )}
                </div>
                {phrase.why != null && phrase.why.trim() !== '' && <span className="type-label-small srs-muted" data-testid="sayit-why">{phrase.why}</span>}
                <PhraseProgressLine progress={progress.get(phraseId)} />
                <PronunciationAttemptPanel
                  targetText={phrase.en}
                  ttsReady={tts.ready}
                  onSpeakTarget={() => tts.speak(phrase.en)}
                  judge={judgeAvailable ? (pcm) => viewModel.judgeSpeakingAttempt(phrase.en, pcm) : null}
                  onVerdict={(judgment) => { void viewModel.recordSayItVerdict(topic.name, phrase.en, judgment) }}
                  onAttemptRecorded={(pcm) => { void viewModel.saveSayItTake(topic.name, phrase.en, pcm) }}
                />
                <SavedTakesSection
                  takes={takes.get(phraseId) ?? EMPTY_TAKES}
                  resolve={resolve}
                  player={takePlayer}
                  saveKey={phraseId}
                  onDelete={(take) => { void viewModel.deleteSayItTake(topic.name, phrase.en, take.path) }}
                />
              </div>
            </Surface>
          )
        })}
      </div>
    </div>
  )
}

const EMPTY_TAKES: readonly never[] = []
/** Stable defaults: a fresh `[]` per render would re-run the bank load on every render. */
const NO_SESSION_PHRASES: readonly EverydayPhrase[] = []
const NO_OP = () => {}
