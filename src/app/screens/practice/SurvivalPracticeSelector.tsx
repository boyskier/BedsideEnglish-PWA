// PracticeScreen.kt:2639-3269 — the Survival English composer (PRACTICE.md §2.6).
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button, CircularProgressIndicator, Collapse, OutlinedButton, Slider, Surface, Switch } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { ktFloat } from '@/lib/kt'
import { JSONObject } from '@/lib/orgjson'
import { SurvivalComposer, type FrameSummary, type SurvivalAssets } from '@/domain/analysis/SurvivalComposer'
import { EverydayPhrasebook, type EverydayPhrase } from '@/domain/analysis/EverydayPhrasebook'
import {
  applyAdvancedBetaOptions, applySurvivalSessionOptions, rapidFireSurvivalFrame, type SurvivalSessionOptions,
} from '@/domain/ui/PracticeModeSelection'
import { ExposedDropdown } from './EncounterBrowser'
import { usePracticeEmbeds } from './embeds'
import { VOICE_ACCENTS, VOICE_GENDER_CHOICES, VOICE_SPEECH_STYLES } from './practiceModel'

/** PracticeScreen.kt:2643 */
export const SURVIVAL_DATING_CATEGORY = 'Dating & Romance'
/** PracticeScreen.kt:2673-2674 */
export const SURVIVAL_MENU_ROW_HEIGHT = 76
export const SURVIVAL_MENU_VISIBLE_ROWS = 4

type SMap = ReadonlyMap<string, unknown>

/** `List<List<FrameSummary>>.randomAcrossGroups()`: a group, then a row — uniform over content. */
export function randomAcrossGroups(groups: readonly (readonly FrameSummary[])[], random: () => number): FrameSummary | null {
  if (groups.length === 0) return null
  const group = groups[Math.floor(random() * groups.length)]
  if (group.length === 0) return null
  return group[Math.floor(random() * group.length)]
}

/** `(speed * 100).roundToInt() / 100f` printed as a Kotlin Float. */
export const formatPace = (speed: number): string => `${ktFloat(Math.round(speed * 100) / 100)}x`

export interface SurvivalPracticeSelectorProps {
  frames: readonly FrameSummary[]
  personas: readonly SMap[]
  roles: readonly SMap[]
  goals: readonly SMap[]
  twists: readonly SMap[]
  userStates: readonly SMap[]
  rapidFireQuestions: readonly string[]
  assets: SurvivalAssets
  translate: (key: string) => string
  onStart: (id: string, title: string, caseJson: string, playbackSpeed: number) => void
  advancedBeta?: boolean
  sceneTransitionMenuFor?: (category: string) => Promise<string>
  sceneTransitionsUnsupported?: boolean
  phrasePreviewForCase?: (caseJson: string) => Promise<EverydayPhrase[]>
  /** Kotlin `Random.Default` (tests pass a scripted source). */
  random?: () => number
}

// @android SurvivalPracticeSelector
export function SurvivalPracticeSelector({
  frames, personas, roles, goals, twists, userStates, rapidFireQuestions, assets, translate, onStart,
  advancedBeta = false, sceneTransitionMenuFor = async () => '', sceneTransitionsUnsupported = false,
  phrasePreviewForCase = async () => [], random = Math.random,
}: SurvivalPracticeSelectorProps) {
  const { ScenePhrasesCard } = usePracticeEmbeds()
  const framesById = useMemo(() => new Map(frames.map((it) => [it.id, it])), [frames])
  const allCategories = useMemo(() => [...new Set(frames.map((it) => it.category).filter((it) => it.trim().length > 0))].sort(), [frames])
  const [selectedCategory, setSelectedCategory] = useState('')
  const filteredOptions = useMemo(
    () => (selectedCategory.trim().length === 0 ? frames : frames.filter((it) => it.category === selectedCategory)),
    [frames, selectedCategory])
  const filteredContentGroups = useMemo(() => {
    const groups = new Map<string, FrameSummary[]>()
    for (const f of filteredOptions) {
      const g = groups.get(f.contentKey)
      if (g) g.push(f)
      else groups.set(f.contentKey, [f])
    }
    return [...groups.values()]
  }, [filteredOptions])
  const [selectedId, setSelectedId] = useState(() => randomAcrossGroups(filteredContentGroups, random)?.id ?? '')
  const [surpriseMode, setSurpriseMode] = useState(false)
  const [rapidFire, setRapidFire] = useState(false)
  const [earOnly, setEarOnly] = useState(true)
  const [accentKey, setAccentKey] = useState('us')
  const [styleKey, setStyleKey] = useState('clear')
  const [voiceGenderKey, setVoiceGenderKey] = useState('')
  const [playbackSpeed, setPlaybackSpeed] = useState(1.0)
  const [startError, setStartError] = useState<string | null>(null)
  const [isStarting, setIsStarting] = useState(false)
  const [advancedExpanded, setAdvancedExpanded] = useState(false)
  const mounted = useRef(true)
  useEffect(() => () => { mounted.current = false }, [])

  // LaunchedEffect(filteredOptions): a category that hides the current pick draws a new one.
  useEffect(() => {
    if (!filteredOptions.some((it) => it.id === selectedId)) {
      setSelectedId(randomAcrossGroups(filteredContentGroups, random)?.id ?? '')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filteredOptions])

  const selectedFrame = useMemo(() => {
    const visibleId = filteredOptions.some((it) => it.id === selectedId) ? selectedId : filteredOptions[0]?.id
    return visibleId != null ? framesById.get(visibleId) ?? null : null
  }, [filteredOptions, framesById, selectedId])

  const [phrasePreview, setPhrasePreview] = useState<EverydayPhrase[]>([])
  const phrasePreviewOpened = useRef(false)
  useEffect(() => {
    phrasePreviewOpened.current = false
    let cancelled = false
    void (async () => {
      let sourceJson = ''
      if (!(surpriseMode || rapidFire || selectedFrame == null)) {
        const situation = SurvivalComposer.loadSituation(assets, selectedFrame.id)
        sourceJson = situation != null ? new JSONObject(situation).toString() : ''
      }
      const preview = await phrasePreviewForCase(sourceJson)
      if (!cancelled) setPhrasePreview(preview)
    })().catch(() => { if (!cancelled) setPhrasePreview([]) })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedFrame?.id, surpriseMode, rapidFire])

  const selectedAccent = VOICE_ACCENTS.find((it) => it.key === accentKey) ?? VOICE_ACCENTS[0]
  const selectedStyle = VOICE_SPEECH_STYLES.find((it) => it.key === styleKey) ?? VOICE_SPEECH_STYLES[0]
  const isDatingScenario = !rapidFire && selectedFrame?.category === SURVIVAL_DATING_CATEGORY
  const selectedGender = VOICE_GENDER_CHOICES.find((it) => it.key === voiceGenderKey) ?? VOICE_GENDER_CHOICES[0]
  const canStart = rapidFire ? rapidFireQuestions.length > 0 : selectedFrame != null

  const advancedSummary = [
    rapidFire ? translate('Reaction sprint') : null,
    surpriseMode ? translate('Surprise me') : null,
    earOnly ? translate('Ear-only') : null,
    selectedAccent.label,
    selectedStyle.label,
    formatPace(playbackSpeed),
  ].filter((it): it is string => it != null).join(' · ')

  const start = () => {
    setStartError(null)
    setIsStarting(true)
    const selectedFrameId = selectedFrame?.id ?? null
    const options: SurvivalSessionOptions = {
      surpriseMode, rapidFire, earOnly, accent: accentKey, speechStyle: styleKey, playbackSpeed,
      voiceGenderPreference: isDatingScenario ? voiceGenderKey : '',
    }
    const previewOpened = phrasePreviewOpened.current
    void (async () => {
      try {
        let frame: SMap
        if (options.rapidFire) {
          frame = rapidFireSurvivalFrame(shuffled(rapidFireQuestions, random))
        } else {
          if (selectedFrameId == null) throw new Error('Required value was null.')
          const loaded = SurvivalComposer.loadSituation(assets, selectedFrameId)
          if (loaded == null) throw new Error(`Could not load Survival situation ${selectedFrameId}`)
          frame = loaded
        }
        const realization = options.rapidFire
          ? SurvivalComposer.composeSurvivalSituation(frame)
          : SurvivalComposer.composeNovelSurvivalSituation(frame, personas, roles, goals, twists, userStates)
        const composed = applySurvivalSessionOptions(realization, options)
        let finalCase: SMap = composed
        if (advancedBeta) {
          const menu = await sceneTransitionMenuFor(composed.get('category') == null ? '' : String(composed.get('category')))
          finalCase = applyAdvancedBetaOptions(composed, () => menu)
        }
        const idRaw = finalCase.get('id') == null ? '' : String(finalCase.get('id'))
        const titleRaw = finalCase.get('title') == null ? '' : String(finalCase.get('title'))
        const id = idRaw.trim().length === 0 ? 'survival_practice' : idRaw
        const title = titleRaw.trim().length === 0 ? 'Survival English' : titleRaw
        const rawCase = new JSONObject(new Map(finalCase)).toString()
        const persisted = previewOpened ? EverydayPhrasebook.markPreviewed(rawCase) : rawCase
        onStart(id, title, persisted, options.playbackSpeed)
      } catch (e) {
        const message = e instanceof Error && e.message !== '' ? e.message : null
        if (mounted.current) setStartError(message ?? translate('Could not compose this Survival scenario.'))
      }
      if (mounted.current) setIsStarting(false)
    })()
  }

  const briefText = rapidFire
    ? translate('The first prompt arrives immediately. Respond naturally and keep moving.')
    : surpriseMode
      ? translate('The situation is hidden. Listen to the opening line and work it out in real time.')
      : selectedFrame?.publicBrief ?? translate('No Survival situations are available.')

  return (
    <div className="prac-panel prac-stack prac-stack--12" data-testid="survival-panel">
      <h2 className="type-title-large prac-bold prac-primary">{translate('Survival English')}</h2>
      {/* advancedBeta is always true on the Survival tab (ODDITY PRAC-5): only the beta wording ships. */}
      <p className="type-body-small prac-muted">
        {translate('Your conversation can move somewhere else, skip ahead in time, hand you to a different person, or send you off alone to fetch information and report back. You choose whether each change happens.')}
      </p>
      {advancedBeta && sceneTransitionsUnsupported && (
        <Surface color="errorContainer" shape={8} className="prac-notice">
          <p className="type-body-small" data-testid="scene-transition-notice">
            {translate('Scene changes need the Gemini voice backend. With the current voice setting this runs as an ordinary Survival session — switch the voice backend to Gemini in Preferences to try them.')}
          </p>
        </Surface>
      )}
      <ExposedDropdown
        label={translate('Category')}
        selectedLabel={selectedCategory.trim().length === 0 ? translate('All categories') : selectedCategory}
        options={[{ value: '', label: translate('All categories') }, ...allCategories.map((c) => ({ value: c, label: c }))]}
        onSelect={setSelectedCategory}
        testId="survival-category"
      />
      <SituationPicker
        label={translate('Situation')}
        value={rapidFire ? translate('Everyday Reaction Sprint') : selectedFrame?.title ?? ''}
        enabled={!rapidFire}
        options={filteredOptions}
        onSelect={setSelectedId}
      />
      <OutlinedButton
        className="prac-full-width"
        disabled={filteredOptions.length === 0}
        onClick={() => {
          const picked = randomAcrossGroups(filteredContentGroups, random)
          if (picked) setSelectedId(picked.id)
          setRapidFire(false)
          setStartError(null)
        }}
      >
        <Icon name="Shuffle" contentDescription={null} />
        <span>{translate('Random situation')}</span>
      </OutlinedButton>
      <Surface color="secondaryContainer" shape={12} className="prac-brief-card">
        <p className="type-body-medium" data-testid="survival-brief">{briefText}</p>
      </Surface>
      <ScenePhrasesCard phrases={phrasePreview} onOpened={() => { phrasePreviewOpened.current = true }} />
      {startError != null && <p className="type-body-small prac-error" role="alert">{startError}</p>}
      <Button className="prac-full-width prac-start-52" disabled={!canStart || isStarting} onClick={start} aria-busy={isStarting || undefined}>
        {isStarting
          ? <CircularProgressIndicator size={24} strokeWidth={2} ariaLabel={translate('Start Survival Scenario')} />
          : <span className="type-title-medium prac-bold">{rapidFire ? translate('Start Reaction Sprint') : translate('Start Survival Scenario')}</span>}
      </Button>
      <Surface color="surfaceVariant" shape={16} className="prac-advanced">
        <button type="button" className="prac-advanced__header" aria-expanded={advancedExpanded} onClick={() => setAdvancedExpanded(!advancedExpanded)}>
          <span className="prac-stack prac-grow">
            <span className="type-title-small prac-bold">{translate('Advanced settings')}</span>
            <span className="type-body-small prac-muted" data-testid="survival-advanced-summary">{advancedSummary}</span>
          </span>
          <Icon name={advancedExpanded ? 'ExpandLess' : 'ExpandMore'} contentDescription={null} />
        </button>
        <Collapse open={advancedExpanded}>
          <div className="prac-stack prac-stack--12">
            <SurvivalToggleRow
              label={translate('Surprise me')}
              supportingText={translate('Hide the scene until the conversation has begun.')}
              checked={surpriseMode}
              enabled={!rapidFire}
              onCheckedChange={setSurpriseMode}
            />
            <SurvivalToggleRow
              label={translate('Rapid-fire reaction sprint')}
              supportingText={translate('React quickly to 12 short everyday prompts.')}
              checked={rapidFire}
              enabled={rapidFireQuestions.length > 0}
              onCheckedChange={(on) => { setRapidFire(on); if (on) setSurpriseMode(false) }}
            />
            <SurvivalToggleRow
              label={translate('Ear-only')}
              supportingText={translate("Keep the partner's words out of sight while you listen.")}
              checked={earOnly}
              enabled
              onCheckedChange={setEarOnly}
            />
            <ExposedDropdown
              label={translate('Accent')}
              selectedLabel={selectedAccent.label}
              options={VOICE_ACCENTS.map((it) => ({ value: it.key, label: it.label }))}
              onSelect={setAccentKey}
              testId="survival-accent"
            />
            <ExposedDropdown
              label={translate('Delivery style')}
              selectedLabel={selectedStyle.label}
              options={VOICE_SPEECH_STYLES.map((it) => ({ value: it.key, label: it.label }))}
              onSelect={setStyleKey}
              testId="survival-style"
            />
            {isDatingScenario && (
              <ExposedDropdown
                label={translate("Counterpart's voice")}
                selectedLabel={selectedGender.label}
                options={VOICE_GENDER_CHOICES.map((it) => ({ value: it.key, label: it.label }))}
                onSelect={setVoiceGenderKey}
                testId="survival-gender"
              />
            )}
            <span className="type-title-small" data-testid="survival-pace-label">{translate('Playback pace') + ': ' + formatPace(playbackSpeed)}</span>
            <Slider
              value={playbackSpeed}
              onValueChange={setPlaybackSpeed}
              valueRange={[0.5, 2.5]}
              steps={7}
              ariaLabel={translate('Playback pace')}
              valueText={formatPace(playbackSpeed)}
            />
          </div>
        </Collapse>
      </Surface>
    </div>
  )
}

/** Kotlin `shuffled()` (Fisher–Yates over the injected random source). */
function shuffled<T>(xs: readonly T[], random: () => number): T[] {
  const out = [...xs]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/**
 * The Situation field and its menu. "All categories" means 1,400+ rows, so the listbox is
 * virtualised: fixed 76 px rows, at most four visible (PRACTICE.md §8), only on-screen rows mounted.
 */
function SituationPicker({ label, value, enabled, options, onSelect }: {
  label: string; value: string; enabled: boolean; options: readonly FrameSummary[]; onSelect: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [scrollTop, setScrollTop] = useState(0)
  const anchor = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const expanded = open && enabled
  const height = SURVIVAL_MENU_ROW_HEIGHT * Math.min(Math.max(options.length, 1), SURVIVAL_MENU_VISIBLE_ROWS)
  const first = Math.max(0, Math.floor(scrollTop / SURVIVAL_MENU_ROW_HEIGHT) - 2)
  const last = Math.min(options.length, first + SURVIVAL_MENU_VISIBLE_ROWS + 4)
  useEffect(() => {
    if (!expanded) return
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (listRef.current?.contains(t) || anchor.current?.contains(t)) return
      setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [expanded])
  const rows: ReactNode[] = []
  for (let i = first; i < last; i++) {
    const option = options[i]
    rows.push(
      <button
        key={option.id}
        type="button"
        role="option"
        aria-selected={false}
        className="prac-situation-row"
        style={{ top: i * SURVIVAL_MENU_ROW_HEIGHT, height: SURVIVAL_MENU_ROW_HEIGHT }}
        onClick={() => { onSelect(option.id); setOpen(false); anchor.current?.focus() }}
      >
        <span className="prac-situation-row__title type-body-large">{option.title}</span>
        <span className="prac-situation-row__category type-label-small prac-muted">{option.category}</span>
      </button>,
    )
  }
  return (
    <div className={['prac-dropdown', enabled ? '' : 'prac-dropdown--disabled'].filter(Boolean).join(' ')} data-testid="survival-situation">
      <span className="prac-dropdown__label type-body-small">{label}</span>
      <button
        ref={anchor}
        type="button"
        className="prac-dropdown__field type-body-large"
        aria-label={`${label}: ${value}`}
        aria-haspopup="listbox"
        aria-expanded={expanded}
        disabled={!enabled}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false) }}
      >
        <span className="prac-dropdown__value">{value}</span>
        <Icon name={expanded ? 'ExpandLess' : 'ExpandMore'} contentDescription={null} />
      </button>
      {expanded && (
        <div
          ref={listRef}
          role="listbox"
          aria-label={label}
          className="md-menu prac-situation-menu"
          style={{ height }}
          data-rows={options.length}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          onKeyDown={(e) => { if (e.key === 'Escape') { setOpen(false); anchor.current?.focus() } }}
        >
          <div className="prac-situation-menu__track" style={{ height: options.length * SURVIVAL_MENU_ROW_HEIGHT }}>{rows}</div>
        </div>
      )}
    </div>
  )
}

// @android SurvivalToggleRow
export function SurvivalToggleRow({ label, supportingText, checked, enabled, onCheckedChange }: {
  label: string; supportingText: string; checked: boolean; enabled: boolean; onCheckedChange: (checked: boolean) => void
}) {
  return (
    <div className="prac-toggle-row">
      <span className="prac-stack prac-grow">
        <span className="type-title-small">{label}</span>
        <span className="type-body-small prac-muted">{supportingText}</span>
      </span>
      <Switch checked={checked} onCheckedChange={onCheckedChange} disabled={!enabled} ariaLabel={label} />
    </div>
  )
}
