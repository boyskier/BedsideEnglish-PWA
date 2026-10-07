// Port of ui/screens/PracticeScreen.kt (`PracticeModeGrid`, `PracticeScreen`) — the Practice tab
// (PRACTICE.md): mode grid, mode header + tab row, and exactly one body branch per mode.
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { AlertDialog, Button, Card, CircularProgressIndicator, FilterChip, IconButton, ScrollableTabRow, TextButton } from '@/ui/components'
import { Icon, type MaterialIconName } from '@/ui/icons/Icon'
import { useT } from '@/i18n'
import { useFlow } from '@/state/useFlow'
import type { MainViewModel } from '@/state/MainViewModel'
import { ktIsBlank } from '@/lib/kt'
import type { JSONObject } from '@/lib/orgjson'
import { activeSessionState } from '@/domain/ui/MainViewModelModels'
import type { EverydayPhrase } from '@/domain/analysis/EverydayPhrasebook'
import { EncounterCaseSearchIndex } from '@/domain/analysis/EncounterCaseSearch'
import { InvestigationResults } from '@/domain/analysis/InvestigationResults'
import { ListeningDrillEngine, jsonObjectToDeepMap, listeningAttemptToAnalysisMap } from '@/domain/analysis/ListeningDrillEngine'
import { NursingScorecard, type NursingScorecardAttempt } from '@/domain/analysis/NursingScorecard'
import { NursingTrack } from '@/domain/analysis/NursingTrack'
import { PresentationBuilder } from '@/domain/analysis/PresentationBuilder'
import { mapGet, toAnalysisMap } from '@/domain/analysis/SessionMapper'
import { Telemetry } from '@/domain/analysis/Telemetry'
import { ExamMode } from '@/domain/analysis/ExamMode'
import type { Catalog as SurvivalCatalog, SurvivalAssets } from '@/domain/analysis/SurvivalComposer'
import { SurvivalComposer } from '@/domain/analysis/SurvivalComposer'
import { supportsSceneTransitions } from '@/domain/voice/SceneTransition'
import { withEncounterOptions } from '@/domain/ui/PracticeModeSelection'
import type { EncounterCaseTag } from '@/domain/ui/EncounterCaseTags'
import type { TranscriptFetcher } from '@/domain/utils/YoutubeImporter'
import { DemoIntroDialog } from '@/app/screens/onboarding/DemoDialogs'
import { EncounterBrowserControls } from './EncounterBrowser'
import { PracticeItemCard } from './PracticeItemCard'
import { CustomScenarioPanel, ExamPanel, FollowUpBriefingScreen, FreeTalkPanel, LoungePanel, TeachbackPanel } from './PracticePanels'
import { SurvivalPracticeSelector } from './SurvivalPracticeSelector'
import { usePracticeEmbeds } from './embeds'
import { loadSurvivalAssets, sceneTransitionMenuFor } from './survivalAssets'
import {
  BETA_PRACTICE_MODES, ENCOUNTER_SYSTEM_CATEGORIES, ENCOUNTER_SYSTEM_LABELS, FEATURED_PRACTICE_MODES,
  allPracticeTabs, estimatedSessionCost, formatCostUsd, listeningDrillCase, loadPracticeTab, lockedModeKeys,
  materializeCase, practiceCardContextLabel, practiceModeDescription, requestedPracticeTab, teamTasks,
  visiblePracticeCases, visiblePracticeTabs,
  type EncounterCaseFilterName, type EncounterDifficultyName, type PracticeCase, type PracticeTab, type PracticeTabKeyName,
} from './practiceModel'
import './practice.css'

type StartFn = (id: string, title: string, json: string) => void

/** BuildConfig flags (PRACTICE.md §8): nursing hidden and reports hidden by default. */
export const PRACTICE_BUILD_CONFIG = {
  NURSING_TRACK_ENABLED: String(import.meta.env?.VITE_NURSING_TRACK_ENABLED ?? '') === 'true',
  AI_REPORT_ENDPOINT: String(import.meta.env?.VITE_AI_REPORT_ENDPOINT ?? ''),
}

// @android PracticeModeGrid
export function PracticeModeGrid({ tabs, lockedKeys, onSelectMode, everydayOnly = false, estimatedSessionCostUsd = null }: {
  tabs: readonly PracticeTab[]
  lockedKeys: ReadonlySet<PracticeTabKeyName>
  onSelectMode: (key: PracticeTabKeyName) => void
  everydayOnly?: boolean
  estimatedSessionCostUsd?: [number, boolean] | null
}) {
  const t = useT()
  return (
    <div className="prac-grid" data-testid="practice-grid">
      <h1 className="prac-grid__title type-title-large prac-black">{t('Practice')}</h1>
      {estimatedSessionCostUsd != null && (
        <p className="prac-grid__full type-label-small prac-muted" data-testid="practice-cost">
          {t(estimatedSessionCostUsd[1] ? 'practice.cost_estimate_history' : 'practice.cost_estimate_typical')
            .replace('{cost}', formatCostUsd(estimatedSessionCostUsd[0]))}
        </p>
      )}
      {tabs.map((tab) => {
        const locked = lockedKeys.has(tab.key)
        const featured = FEATURED_PRACTICE_MODES.has(tab.key)
        return featured ? (
          <Card
            key={tab.key}
            color="primaryContainer"
            className="prac-tile prac-tile--featured prac-grid__full"
            onClick={() => onSelectMode(tab.key)}
            ariaLabel={undefined}
          >
            <span className="prac-tile__row" data-tile={tab.key}>
              <Icon name={tab.icon} contentDescription={null} size={28} tint="var(--color-on-primary-container)" />
              <span className="prac-stack prac-stack--2 prac-grow">
                <span className="prac-row prac-row--gap8 prac-row--center">
                  <span className="type-title-medium prac-bold">{tab.label}</span>
                  {BETA_PRACTICE_MODES.has(tab.key) && <span className="prac-beta type-label-small prac-bold">{t('Beta')}</span>}
                </span>
                <span className="type-body-small prac-tile__featured-desc">{t(practiceModeDescription(tab.key, everydayOnly))}</span>
              </span>
              <Icon name="ChevronRight" contentDescription={null} tint="var(--color-on-primary-container)" />
            </span>
          </Card>
        ) : (
          <Card
            key={tab.key}
            color="surface"
            className={['prac-tile', 'prac-tile--half', locked ? 'prac-tile--locked' : ''].filter(Boolean).join(' ')}
            onClick={() => onSelectMode(tab.key)}
          >
            <span className="prac-tile__col" data-tile={tab.key} data-locked={locked || undefined}>
              <span className="prac-tile__top">
                <Icon name={tab.icon} contentDescription={null} tint="var(--color-primary)" />
                {locked && <Icon name="Lock" contentDescription={t('Locked')} size={16} tint="var(--color-on-surface-variant)" />}
              </span>
              <span className="type-body-medium prac-bold">{locked ? `${tab.label} 🔒` : tab.label}</span>
              <span className="type-label-small prac-muted">{t(practiceModeDescription(tab.key, everydayOnly, locked))}</span>
            </span>
          </Card>
        )
      })}
    </div>
  )
}

export interface PracticeScreenProps {
  viewModel: MainViewModel
  onStartCase: StartFn
  onStartFollowUp: StartFn
  onStartSurvival: StartFn
  onStartTeachback: StartFn
  onStartInterview: StartFn
  onStartExam: StartFn
  requestedMode?: string | null
  requestedPhraseDrill?: readonly EverydayPhrase[]
  onRequestedModeConsumed?: () => void
  /** Registers the screen's own Back step with the shell (null releases it). */
  setBackHandler?: (handler: (() => void) | null) => void
  nursingTrackEnabled?: boolean
  aiReportEndpoint?: string
  /** Kotlin `Random.Default` (random situation, surprise topic, adaptive pick). */
  random?: () => number
  transcriptFetcher?: TranscriptFetcher
}

interface SearchResult { query: string; scores: ReadonlyMap<string, number> }
const EMPTY_SEARCH: SearchResult = { query: '', scores: new Map() }

// @android PracticeScreen
export function PracticeScreen({
  viewModel, onStartCase, onStartFollowUp, onStartSurvival, onStartTeachback, onStartInterview, onStartExam,
  requestedMode = null, requestedPhraseDrill = [], onRequestedModeConsumed = () => {}, setBackHandler,
  nursingTrackEnabled = PRACTICE_BUILD_CONFIG.NURSING_TRACK_ENABLED, aiReportEndpoint = PRACTICE_BUILD_CONFIG.AI_REPORT_ENDPOINT,
  random = Math.random, transcriptFetcher,
}: PracticeScreenProps) {
  const t = useT()
  const embeds = usePracticeEmbeds()
  const recentSessionCostSamples = useFlow(viewModel.recentSessionCostSamples)
  const practiceExperience = useFlow(viewModel.practiceExperience)
  const everydayOnly = practiceExperience === 'EVERYDAY_ENGLISH'
  const listeningAttempts = useFlow(viewModel.listeningAttempts)
  const completedSessions = useFlow(viewModel.sessions)
  const encounterCaseTags = useFlow(viewModel.encounterCaseTags)
  const voiceBackend = useFlow(viewModel.voiceBackend)
  const isVoiceModeMock = useFlow(viewModel.isVoiceModeMock)
  const analysisBackend = useFlow(viewModel.analysisBackend)

  const [selectedTabIndex, setSelectedTabIndex] = useState(0)
  const [showModeGrid, setShowModeGrid] = useState(true)
  const [lockedModeExplainer, setLockedModeExplainer] = useState<PracticeTabKeyName | null>(null)
  const [listeningDrillJsons, setListeningDrillJsons] = useState<JSONObject[]>([])
  const [adaptivePickMessage, setAdaptivePickMessage] = useState<string | null>(null)
  const [listeningLabCase, setListeningLabCase] = useState<PracticeCase | null>(null)
  const [sayItTopicOpen, setSayItTopicOpen] = useState(false)
  const [encounterResultsBriefingCase, setEncounterResultsBriefingCase] = useState<PracticeCase | null>(null)
  const [followUpBriefingCase, setFollowUpBriefingCase] = useState<PracticeCase | null>(null)
  const [teamBriefingCase, setTeamBriefingCase] = useState<PracticeCase | null>(null)
  const [nursingBriefingCase, setNursingBriefingCase] = useState<PracticeCase | null>(null)
  const [sayItStartsEveryday, setSayItStartsEveryday] = useState(false)
  const [sayItSessionPhrases, setSayItSessionPhrases] = useState<readonly EverydayPhrase[]>([])
  const [survival, setSurvival] = useState<{ catalog: SurvivalCatalog; assets: SurvivalAssets } | null>(null)
  const [selectedEncounterCategory, setSelectedEncounterCategory] = useState<string | null>(null)
  const [selectedEncounterSystem, setSelectedEncounterSystem] = useState<string | null>(null)
  const [selectedEncounterDifficulty, setSelectedEncounterDifficulty] = useState<EncounterDifficultyName>('ALL')
  const [selectedEncounterCaseFilter, setSelectedEncounterCaseFilter] = useState<EncounterCaseFilterName>('ALL')
  const [encounterSearchQuery, setEncounterSearchQuery] = useState('')
  const [selectedCommunicationTask, setSelectedCommunicationTask] = useState<string | null>(null)
  const [selectedNursingTask, setSelectedNursingTask] = useState<string | null>(null)
  const [selectedNursingPathway, setSelectedNursingPathway] = useState<string | null>(null)
  const [showNursingHelp, setShowNursingHelp] = useState(false)
  const [encounterAccentKey, setEncounterAccentKey] = useState('us')
  const [encounterStyleKey, setEncounterStyleKey] = useState('clear')
  const [showTeamCommunicationHelp, setShowTeamCommunicationHelp] = useState(false)
  const [showDemoIntro, setShowDemoIntro] = useState(false)
  const [contentReportCase, setContentReportCase] = useState<PracticeCase | null>(null)
  // One tap, one launch (ODDITY PRAC-6): a ref so a second tap in the same frame is ignored too.
  const caseLaunchInFlight = useRef(false)
  const [cases, setCases] = useState<PracticeCase[]>([])
  const [loadedKey, setLoadedKey] = useState<PracticeTabKeyName | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [encounterSearchIndex, setEncounterSearchIndex] = useState<EncounterCaseSearchIndex | null>(null)
  const [encounterSearchResult, setEncounterSearchResult] = useState<SearchResult>(EMPTY_SEARCH)
  const examKinds = ExamMode.KIND_LABELS
  const [examKindKey, setExamKindKey] = useState<string>([...examKinds.keys()][0])
  const [examScenarioIndex, setExamScenarioIndex] = useState(0)
  const mounted = useRef(true)
  useEffect(() => () => { mounted.current = false }, [])

  const isUnlocked = recentSessionCostSamples.length > 0
  const allTabs = useMemo(() => allPracticeTabs(t, everydayOnly, nursingTrackEnabled), [t, everydayOnly, nursingTrackEnabled])
  const tabs = useMemo(() => visiblePracticeTabs(allTabs, everydayOnly), [allTabs, everydayOnly])
  const lockedKeys = useMemo(() => lockedModeKeys(recentSessionCostSamples), [recentSessionCostSamples])
  const selectedTab = tabs[selectedTabIndex] ?? tabs[0]
  const tabsSignature = tabs.map((it) => it.key).join(',')

  // Nursing progress, rebuilt from stored sessions off the render path (PracticeScreen.kt:875-895).
  const [nursingAttempts, setNursingAttempts] = useState<NursingScorecardAttempt[]>([])
  useEffect(() => {
    if (!nursingTrackEnabled) return
    let cancelled = false
    const timer = setTimeout(() => {
      const attempts = completedSessions
        .filter((it) => it.mode === NursingTrack.SESSION_MODE && !ktIsBlank(it.caseId))
        .map((s) => ({
          caseId: s.caseId ?? '',
          createdAt: s.createdAt,
          scorecardJson: NursingScorecard.buildJson(s.rawCaseJson, s.rawEvalJson, NursingScorecard.transcriptPairs(s.rawTranscript)),
        }))
      if (!cancelled) setNursingAttempts(attempts)
    }, 0)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [completedSessions, nursingTrackEnabled])
  const nursingProgress = useMemo(() => NursingScorecard.progressByCase(nursingAttempts), [nursingAttempts])
  const recentOetEstimate = useMemo(() => NursingScorecard.recentOetEstimate(nursingAttempts), [nursingAttempts])

  const latestPresentationLaunch = useMemo(() => {
    const sorted = [...completedSessions].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
    for (const s of sorted) {
      const launch = PresentationBuilder.buildLaunch(toAnalysisMap(s))
      if (launch != null) return launch
    }
    return null
  }, [completedSessions])

  const estimatedCost = useMemo(
    () => estimatedSessionCost(viewModel, recentSessionCostSamples, voiceBackend, analysisBackend),
    [viewModel, recentSessionCostSamples, voiceBackend, analysisBackend])

  // Telemetry: each time Team Communication becomes the selected tab.
  useEffect(() => {
    if (selectedTab.key === 'TEAM_COMMUNICATION') {
      Telemetry.track('team_communication_exposed', { surface: 'practice', task: 'hub' })
    }
  }, [selectedTab.key])

  // requestedMode (Everyday Home tile, phrase drill): open that tab directly, consume once.
  useEffect(() => {
    const requestedKey = requestedPracticeTab(requestedMode)
    const requestedIndex = requestedKey != null ? tabs.findIndex((it) => it.key === requestedKey) : -1
    if (requestedIndex >= 0) {
      setSayItStartsEveryday(requestedMode === 'sayit_everyday' || requestedMode === 'sayit_session')
      setSayItSessionPhrases(requestedMode === 'sayit_session' ? requestedPhraseDrill : [])
      setSelectedTabIndex(requestedIndex)
      setShowModeGrid(false)
      onRequestedModeConsumed()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedMode, tabsSignature])

  useEffect(() => {
    if (selectedTabIndex >= tabs.length) setSelectedTabIndex(0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isUnlocked])

  // The tab loader (PracticeScreen.kt:1073-1302): clears other modes' state, then loads this one.
  useEffect(() => {
    const key = selectedTab.key
    if (key !== 'LISTENING') setListeningLabCase(null)
    if (key !== 'ENCOUNTER') setEncounterResultsBriefingCase(null)
    if (key !== 'FOLLOW_UP') setFollowUpBriefingCase(null)
    if (key !== 'TEAM_COMMUNICATION') setTeamBriefingCase(null)
    if (key !== 'NURSING') {
      setNursingBriefingCase(null)
      setSelectedNursingTask(null)
      setSelectedNursingPathway(null)
    }
    if (key !== 'ENCOUNTER') {
      setSelectedEncounterSystem(null)
      setSelectedEncounterCategory(null)
      setSelectedEncounterDifficulty('ALL')
      setSelectedEncounterCaseFilter('ALL')
      setEncounterSearchQuery('')
    }
    setIsLoading(true)
    let cancelled = false
    void (async () => {
      let loaded: PracticeCase[] = []
      try {
        if (key === 'SURVIVAL') {
          const assets = await loadSurvivalAssets(viewModel)
          const catalog = SurvivalComposer.catalog(assets)
          if (!cancelled) setSurvival({ catalog, assets })
        } else {
          const result = await loadPracticeTab(viewModel, key, t)
          loaded = result.cases
          if (key === 'LISTENING' && !cancelled) setListeningDrillJsons(result.listeningDrills)
        }
      } catch (e) {
        if (!cancelled) viewModel.handleUiException('loading practice cases', e)
      }
      if (cancelled) return
      setCases(loaded)
      setEncounterSearchIndex(null)
      setEncounterSearchResult(EMPTY_SEARCH)
      setLoadedKey(key)
      setIsLoading(false)
    })()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTab.key])

  // The search index is built lazily, only after the first non-blank Encounter query.
  const queryNonBlank = !ktIsBlank(encounterSearchQuery)
  useEffect(() => {
    if (selectedTab.key !== 'ENCOUNTER' || !queryNonBlank || encounterSearchIndex != null) return
    let cancelled = false
    const timer = setTimeout(() => {
      const index = new EncounterCaseSearchIndex(new Map(cases.map((c) => [c.id, {
        title: c.title, description: c.description, diagnosis: c.diagnosis, keywords: c.searchText,
        specialty: ENCOUNTER_SYSTEM_LABELS.get(c.system) ?? c.system,
      }])))
      if (!cancelled) setEncounterSearchIndex(index)
    }, 0)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [cases, selectedTab.key, queryNonBlank, encounterSearchIndex])

  // Scoring after a 120 ms debounce; blank query or leaving Encounter clears the result.
  useEffect(() => {
    if (selectedTab.key !== 'ENCOUNTER' || ktIsBlank(encounterSearchQuery)) {
      setEncounterSearchResult(EMPTY_SEARCH)
      return
    }
    const index = encounterSearchIndex
    if (index == null) return
    const query = encounterSearchQuery
    const timer = setTimeout(() => setEncounterSearchResult({ query, scores: index.scores(query) }), 120)
    return () => clearTimeout(timer)
  }, [encounterSearchIndex, encounterSearchQuery, selectedTab.key])

  // System back steps out one level (briefing/drill → list → grid) before the shell takes the
  // learner Home (ODDITY PRAC-10, LAB-10).
  const backStep = useRef<() => void>(() => {})
  backStep.current = () => {
    if (encounterResultsBriefingCase != null) setEncounterResultsBriefingCase(null)
    else if (followUpBriefingCase != null) setFollowUpBriefingCase(null)
    else if (teamBriefingCase != null) setTeamBriefingCase(null)
    else if (nursingBriefingCase != null) setNursingBriefingCase(null)
    else if (listeningLabCase != null) setListeningLabCase(null)
    else setShowModeGrid(true)
  }
  useEffect(() => {
    if (!setBackHandler) return
    setBackHandler(showModeGrid ? null : stableBack)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showModeGrid, setBackHandler])
  useEffect(() => () => setBackHandler?.(null), [setBackHandler])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stableBack = useMemo(() => () => backStep.current(), [])

  // Stable card callbacks so an unchanged card is not re-rendered (the list can hold 1,148 cases).
  const openCaseRef = useRef<(c: PracticeCase) => void>(() => {})
  const cardHandlers = useMemo<CardHandlers>(() => ({
    open: (c) => openCaseRef.current(c),
    toggleTag: (id, tag) => viewModel.toggleEncounterCaseTag(id, tag),
    report: (c) => setContentReportCase(c),
  }), [viewModel])

  const lockedDialog = lockedModeExplainer != null && (
    <AlertDialog
      onDismissRequest={() => setLockedModeExplainer(null)}
      confirmButton={<TextButton onClick={() => setLockedModeExplainer(null)}>{t('OK')}</TextButton>}
      title={`🔒 ${allTabs.find((it) => it.key === lockedModeExplainer)?.label ?? ''}`}
      text={t('Unlocks after your first scored encounter.')}
    />
  )

  if (showModeGrid) {
    return (
      <>
        <PracticeModeGrid
          tabs={tabs}
          lockedKeys={lockedKeys}
          estimatedSessionCostUsd={estimatedCost}
          everydayOnly={everydayOnly}
          onSelectMode={(key) => {
            if (lockedKeys.has(key)) {
              setLockedModeExplainer(key)
            } else {
              setSelectedTabIndex(Math.max(0, tabs.findIndex((it) => it.key === key)))
              setShowModeGrid(false)
            }
          }}
        />
        {lockedDialog}
      </>
    )
  }

  const key = selectedTab.key
  const loading = isLoading || loadedKey !== key
  const filterState = {
    tab: key,
    encounterCategory: selectedEncounterCategory,
    encounterSystem: selectedEncounterSystem,
    encounterDifficulty: selectedEncounterDifficulty,
    encounterCaseFilter: selectedEncounterCaseFilter,
    encounterSearchQuery,
    encounterSearchResult,
    communicationTask: selectedCommunicationTask,
    nursingTask: selectedNursingTask,
    nursingPathway: selectedNursingPathway,
  }
  const visibleCases = loading ? [] : visiblePracticeCases(cases, filterState, encounterCaseTags)
  const encounterSystems = new Set(key === 'ENCOUNTER' ? cases.map((it) => it.system).filter((it) => !ktIsBlank(it)) : [])
  const encounterCategories = ENCOUNTER_SYSTEM_CATEGORIES.filter(([, systems]) => systems.some((it) => encounterSystems.has(it)))

  const listeningDrillOpen = key === 'LISTENING' && listeningLabCase != null
  const sayItDrillOpen = key === 'SAYIT' && sayItTopicOpen
  const encounterResultsBriefingOpen = key === 'ENCOUNTER' && encounterResultsBriefingCase != null
  const followUpBriefingOpen = key === 'FOLLOW_UP' && followUpBriefingCase != null
  const teamBriefingOpen = key === 'TEAM_COMMUNICATION' && teamBriefingCase != null
  const nursingBriefingOpen = key === 'NURSING' && nursingBriefingCase != null
  const headerVisible = !listeningDrillOpen && !sayItDrillOpen && !encounterResultsBriefingOpen && !followUpBriefingOpen && !teamBriefingOpen && !nursingBriefingOpen

  const openCase = (c: PracticeCase) => {
    if (c.category === 'listening' && c.id === 'adaptive_pick') {
      const picked = ListeningDrillEngine.chooseAdaptiveDrill(
        listeningDrillJsons.map((it) => jsonObjectToDeepMap(it)),
        listeningAttempts.map((it) => listeningAttemptToAnalysisMap(it)),
        null,
        { random: { nextDouble: random, nextInt: (until) => Math.floor(random() * until) } },
      )
      const pickedId = picked != null ? mapGet(picked, 'id') : null
      const pickedIndex = listeningDrillJsons.findIndex((it) => it.optString('id') === pickedId)
      if (typeof pickedId === 'string' && pickedIndex >= 0) {
        setListeningLabCase(listeningDrillCase(listeningDrillJsons[pickedIndex], pickedIndex))
      } else {
        setAdaptivePickMessage(t('No listening drills are available.'))
      }
      return
    }
    if (caseLaunchInFlight.current) return
    caseLaunchInFlight.current = true
    void (async () => {
      try {
        const selected = await materializeCase(viewModel, c)
        if (!mounted.current) return
        if (selected.category === 'survival') onStartSurvival(selected.id, selected.title, selected.jsonContent)
        else if (selected.category === 'listening') setListeningLabCase(selected)
        else if (selected.category === 'teachback') onStartTeachback(selected.id, selected.title, selected.jsonContent)
        else if (selected.category === 'interview') onStartInterview(selected.id, selected.title, selected.jsonContent)
        else if (selected.category === 'follow_up') setFollowUpBriefingCase(selected)
        else if (key === 'TEAM_COMMUNICATION') setTeamBriefingCase(selected)
        else if (key === 'NURSING') setNursingBriefingCase(selected)
        else if (key === 'ENCOUNTER') {
          if (InvestigationResults.parseAvailableResults(selected.jsonContent).length > 0) setEncounterResultsBriefingCase(selected)
          else onStartCase(selected.id, selected.title, withEncounterOptions(selected.jsonContent, encounterAccentKey, encounterStyleKey))
        } else onStartCase(selected.id, selected.title, selected.jsonContent)
      } catch (e) {
        viewModel.handleUiException('opening the practice case', e)
      } finally {
        caseLaunchInFlight.current = false
      }
    })()
  }

  openCaseRef.current = openCase

  const body = (() => {
    if (loading) {
      return <div className="prac-loading" data-testid="practice-loading"><CircularProgressIndicator ariaLabel={t('Practice')} /></div>
    }
    if (key === 'SURVIVAL') {
      const catalog = survival?.catalog
      const frames = everydayOnly ? (catalog?.frames ?? []).filter((it) => it.category !== 'Hospital Hallway') : catalog?.frames ?? []
      return (
        <SurvivalPracticeSelector
          frames={frames}
          personas={catalog?.personas ?? []}
          roles={catalog?.roles ?? []}
          goals={catalog?.goals ?? []}
          twists={catalog?.twists ?? []}
          userStates={catalog?.userStates ?? []}
          rapidFireQuestions={catalog?.rapidFire ?? []}
          assets={survival?.assets ?? { open: (name: string) => { throw new Error(`Asset not available: ${name}`) } }}
          translate={t}
          advancedBeta
          sceneTransitionMenuFor={(category) => sceneTransitionMenuFor(viewModel, category)}
          sceneTransitionsUnsupported={!supportsSceneTransitions(voiceBackend, isVoiceModeMock, viewModel.getApiKeyForBackend(voiceBackend))}
          onStart={(id, title, caseJson, playbackSpeed) => {
            // MainViewModel.setPlaybackSpeed is owned by the live-session port; the case's own
            // `playback_speed` decides the starting pace either way (ODDITY PRAC-11).
            ;(viewModel as MainViewModel & { setPlaybackSpeed?: (speed: number) => void }).setPlaybackSpeed?.(playbackSpeed)
            onStartSurvival(id, title, caseJson)
          }}
          phrasePreviewForCase={(json) => viewModel.everydayPhrasePreview(json)}
          random={random}
        />
      )
    }
    if (key === 'LISTENING' && listeningLabCase != null) {
      const drill = listeningLabCase
      return (
        <embeds.ListeningLabScreen
          key={drill.id}
          viewModel={viewModel}
          activeSession={activeSessionState({ isActive: false, mode: 'listening', caseId: drill.id, caseName: drill.title, caseJson: drill.jsonContent })}
          onBack={() => setListeningLabCase(null)}
        />
      )
    }
    if (key === 'SAYIT') {
      return (
        <embeds.ListenAndRepeatScreen
          viewModel={viewModel}
          initialEveryday={sayItStartsEveryday}
          initialSessionPhrases={sayItSessionPhrases}
          onTopicOpenChanged={setSayItTopicOpen}
        />
      )
    }
    if (key === 'CUSTOM') return <CustomScenarioPanel viewModel={viewModel} onStartCase={onStartCase} />
    if (key === 'LOUNGE') return <LoungePanel viewModel={viewModel} onStartCase={onStartCase} transcriptFetcher={transcriptFetcher} />
    if (key === 'FREE_TALK') return <FreeTalkPanel viewModel={viewModel} onStartCase={onStartCase} random={random} />
    if (key === 'EXAM') {
      return (
        <ExamPanel
          examKindKey={examKindKey}
          onExamKindChange={(k) => { setExamKindKey(k); setExamScenarioIndex(0) }}
          examScenarioIndex={examScenarioIndex}
          onExamScenarioIndexChange={setExamScenarioIndex}
          onStartExam={onStartExam}
        />
      )
    }
    if (key === 'TEACHBACK') return <TeachbackPanel viewModel={viewModel} onStartTeachback={onStartTeachback} />
    if (key === 'ENCOUNTER' && encounterResultsBriefingCase != null) {
      const selected = encounterResultsBriefingCase
      return (
        <embeds.PreEncounterResultsScreen
          caseName={selected.title}
          results={InvestigationResults.parseAvailableResults(selected.jsonContent)}
          onBack={() => setEncounterResultsBriefingCase(null)}
          onStart={() => {
            setEncounterResultsBriefingCase(null)
            onStartCase(selected.id, selected.title, withEncounterOptions(selected.jsonContent, encounterAccentKey, encounterStyleKey))
          }}
        />
      )
    }
    if (key === 'FOLLOW_UP' && followUpBriefingCase != null) {
      const selected = followUpBriefingCase
      return (
        <FollowUpBriefingScreen
          practiceCase={selected}
          canStart={voiceBackend !== 'demo'}
          onBack={() => setFollowUpBriefingCase(null)}
          onStart={(focusedJson) => onStartFollowUp(selected.id, selected.title, focusedJson)}
        />
      )
    }
    if (key === 'TEAM_COMMUNICATION' && teamBriefingCase != null) {
      const selected = teamBriefingCase
      return (
        <embeds.TeamCommunicationBriefSheet
          caseJson={selected.jsonContent}
          canStart
          blockedReason={null}
          onDismiss={() => setTeamBriefingCase(null)}
          onStart={() => {
            Telemetry.track('team_communication_started', { surface: 'practice', task: selected.system })
            onStartCase(selected.id, selected.title, selected.jsonContent)
          }}
        />
      )
    }
    if (key === 'NURSING' && nursingBriefingCase != null) {
      const selected = nursingBriefingCase
      return (
        <embeds.TeamCommunicationBriefSheet
          caseJson={selected.jsonContent}
          canStart={voiceBackend !== 'demo'}
          blockedReason="Connect a voice backend in Settings to run this scenario."
          onDismiss={() => setNursingBriefingCase(null)}
          onStart={() => {
            Telemetry.track('nursing_started', { surface: 'practice', task: selected.system })
            onStartCase(selected.id, selected.title, selected.jsonContent)
          }}
        />
      )
    }
    if (voiceBackend === 'demo' && key === 'ENCOUNTER') {
      return (
        <div className="prac-demo-entry" data-testid="practice-demo-entry">
          <p className="type-body-large">{t('demo.sample.practice_entry')}</p>
          <Button onClick={() => setShowDemoIntro(true)}>{t('demo.sample.start')}</Button>
          {showDemoIntro && (
            <DemoIntroDialog
              completedIds={new Set(viewModel.getCompletedDemoCaseIds())}
              onCancel={() => setShowDemoIntro(false)}
              onStart={(caseId) => { setShowDemoIntro(false); viewModel.startDemoSession(caseId) }}
            />
          )}
        </div>
      )
    }
    return (
      <div className="prac-list" data-testid="practice-case-list">
        {key === 'ENCOUNTER' && (
          <EncounterBrowserControls
            query={encounterSearchQuery}
            onQueryChange={setEncounterSearchQuery}
            searchBusy={!ktIsBlank(encounterSearchQuery) && encounterSearchResult.query !== encounterSearchQuery}
            categories={encounterCategories}
            availableSystems={encounterSystems}
            selectedCategory={selectedEncounterCategory}
            selectedSystem={selectedEncounterSystem}
            selectedDifficulty={selectedEncounterDifficulty}
            selectedSavedFilter={selectedEncounterCaseFilter}
            selectedAccentKey={encounterAccentKey}
            selectedStyleKey={encounterStyleKey}
            visibleCount={visibleCases.length}
            totalCount={cases.length}
            onCategorySelected={(category) => { setSelectedEncounterCategory(category); setSelectedEncounterSystem(null) }}
            onSystemSelected={setSelectedEncounterSystem}
            onDifficultySelected={setSelectedEncounterDifficulty}
            onSavedFilterSelected={setSelectedEncounterCaseFilter}
            onAccentSelected={setEncounterAccentKey}
            onStyleSelected={setEncounterStyleKey}
            onReset={() => {
              setSelectedEncounterCategory(null)
              setSelectedEncounterSystem(null)
              setSelectedEncounterDifficulty('ALL')
              setSelectedEncounterCaseFilter('ALL')
              setEncounterAccentKey('us')
              setEncounterStyleKey('clear')
            }}
          />
        )}
        {key === 'TEAM_COMMUNICATION' && (
          <>
            <div className="prac-row prac-row--center" data-testid="team-header">
              <div className="prac-stack prac-grow">
                <span className="prac-bold">{t('Choose one team task')}</span>
                <span className="type-body-small prac-muted">{t('Handover, consult, read back an order, or transfer care.')}</span>
              </div>
              <IconButton icon="HelpOutline" contentDescription={t('What is this?')} onClick={() => setShowTeamCommunicationHelp(true)} />
            </div>
            {latestPresentationLaunch != null && (
              <Card
                color="primaryContainer"
                className="prac-present-card"
                onClick={() => {
                  Telemetry.track('team_communication_started', { surface: 'practice', task: 'attending_presentation' })
                  onStartCase(latestPresentationLaunch.id, latestPresentationLaunch.title, latestPresentationLaunch.caseJson)
                }}
              >
                <span className="prac-present-card__row" data-testid="present-latest">
                  <Icon name="RecordVoiceOver" contentDescription={null} tint="var(--color-primary)" />
                  <span className="prac-stack prac-stack--4 prac-grow">
                    <span className="prac-extrabold">{t('Present your latest patient')}</span>
                    <span className="type-body-medium">{latestPresentationLaunch.title}</span>
                    <span className="type-body-small">{t('The attending will probe omissions, reasoning, and your plan.')}</span>
                    <span className="type-label-large prac-bold prac-primary">{t('Start')}</span>
                  </span>
                  <Icon name="ChevronRight" contentDescription={t('Start')} tint="var(--color-primary)" />
                </span>
              </Card>
            )}
            {teamTasks(cases).length > 1 && (
              <div className="prac-flow prac-flow--8" data-testid="team-task-chips">
                <FilterChip selected={selectedCommunicationTask == null} onClick={() => setSelectedCommunicationTask(null)} label={t('All team tasks')} />
                {teamTasks(cases).map((task) => (
                  <FilterChip key={task} selected={selectedCommunicationTask === task} onClick={() => setSelectedCommunicationTask(task)} label={t(task)} />
                ))}
              </div>
            )}
          </>
        )}
        {key === 'NURSING' && <NursingHeader
          cases={cases}
          nursingProgress={nursingProgress}
          recentOetEstimate={recentOetEstimate}
          selectedPathway={selectedNursingPathway}
          selectedTask={selectedNursingTask}
          onPathway={(p) => { setSelectedNursingPathway(p); setSelectedNursingTask(null) }}
          onTask={setSelectedNursingTask}
          onHelp={() => setShowNursingHelp(true)}
        />}
        {key === 'ENCOUNTER' && visibleCases.length === 0 && !loading && (
          <div className="prac-empty" data-testid="encounter-empty">
            <Icon name="SearchOff" contentDescription={null} tint="var(--color-on-surface-variant)" />
            <span className="prac-bold">{t('No matching patient cases')}</span>
            <span className="type-body-small prac-muted">{t('Try another medical term or clear the filters.')}</span>
            {(!ktIsBlank(encounterSearchQuery) || selectedEncounterCategory != null || selectedEncounterSystem != null ||
              selectedEncounterDifficulty !== 'ALL' || selectedEncounterCaseFilter !== 'ALL') && (
              <TextButton onClick={() => {
                setEncounterSearchQuery('')
                setSelectedEncounterCategory(null)
                setSelectedEncounterSystem(null)
                setSelectedEncounterDifficulty('ALL')
                setSelectedEncounterCaseFilter('ALL')
              }}>{t('Clear filters')}</TextButton>
            )}
          </div>
        )}
        {visibleCases.map((c) => {
          const progress = key === 'NURSING' ? nursingProgress.get(c.id) : undefined
          const progressLine = progress != null ? '✓ ' + NursingScorecard.progressLabel(progress) + '\n' : ''
          return (
            <PracticeCaseRow
              key={c.id}
              practiceCase={c}
              description={progressLine + c.description}
              contextLabel={practiceCardContextLabel(key, c, encounterSearchQuery, t)}
              icon={key === 'ENCOUNTER' ? null : selectedTab.icon}
              encounterTags={key === 'ENCOUNTER' ? encounterCaseTags.get(c.id) ?? NO_TAGS : null}
              reportEnabled={!ktIsBlank(aiReportEndpoint) && (key === 'ENCOUNTER' || key === 'NURSING') && c.assetPath != null}
              handlers={cardHandlers}
            />
          )
        })}
      </div>
    )
  })()

  return (
    <div className="prac-screen" data-testid="practice-screen" data-mode={key}>
      {headerVisible && (
        <div className="prac-header" data-testid="practice-header">
          <div className="prac-header__row">
            <IconButton icon="ArrowBack" contentDescription={t('Back to modes')} autoMirrored onClick={() => setShowModeGrid(true)} />
            <span className="type-title-medium prac-bold">{selectedTab.label}</span>
          </div>
          <ScrollableTabRow
            className="prac-tab-row"
            ariaLabel={t('Practice')}
            tabs={tabs.map((it) => ({ label: it.label, icon: it.icon }))}
            selectedTabIndex={selectedTabIndex}
            onSelect={(index) => {
              const tab = tabs[index]
              if (lockedKeys.has(tab.key)) setLockedModeExplainer(tab.key)
              else setSelectedTabIndex(index)
            }}
          />
        </div>
      )}
      <div className="prac-body">{body}</div>
      {lockedDialog}
      {showTeamCommunicationHelp && (
        <AlertDialog
          onDismissRequest={() => setShowTeamCommunicationHelp(false)}
          confirmButton={<TextButton onClick={() => setShowTeamCommunicationHelp(false)}>{t('Got it')}</TextButton>}
          icon="Groups"
          title={t('What is Team Communication?')}
          text={t('Pick one real task you do with another clinician. You will practise its structure, urgency, clinical request, and closed-loop confirmation. Listening-only drills live in Listening Lab.')}
        />
      )}
      {showNursingHelp && (
        <AlertDialog
          onDismissRequest={() => setShowNursingHelp(false)}
          confirmButton={<TextButton onClick={() => setShowNursingHelp(false)}>{t('Got it')}</TextButton>}
          icon="MonitorHeart"
          title={t('What is the Nursing track?')}
          text={t("Spoken English for nurses heading abroad. OET role-plays are scored on the nine OET Speaking criteria with a practice grade estimate. Ward scenarios (US, UK, Australia) cover handover and escalation, patient teaching, bedside care and speaking up, each scored on a nursing rubric with your brief's tasks ticked off one by one. Job interviews practise the recruiter, manager and panel conversations that come before the job. Pick your goal at the top to see the scenarios for it.")}
        />
      )}
      {adaptivePickMessage != null && (
        <AlertDialog
          onDismissRequest={() => setAdaptivePickMessage(null)}
          confirmButton={<TextButton onClick={() => setAdaptivePickMessage(null)}>{t('OK')}</TextButton>}
          text={adaptivePickMessage}
        />
      )}
      {contentReportCase != null && !ktIsBlank(aiReportEndpoint) && (
        <embeds.ContentIssueReportDialog
          contentType={contentReportCase.category === 'nursing' ? 'nursing_case' : 'patient_case'}
          contentId={contentReportCase.id}
          contentTitle={contentReportCase.title}
          surface="practice_case_list"
          onDismiss={() => setContentReportCase(null)}
        />
      )}
    </div>
  )
}

interface CardHandlers {
  open: (c: PracticeCase) => void
  toggleTag: (caseId: string, tag: EncounterCaseTag) => void
  report: (c: PracticeCase) => void
}

const NO_TAGS: ReadonlySet<EncounterCaseTag> = new Set()

/** One list card; memoised so filtering or typing re-renders only the cards that changed. */
const PracticeCaseRow = memo(function PracticeCaseRow({ practiceCase, description, contextLabel, icon, encounterTags, reportEnabled, handlers }: {
  practiceCase: PracticeCase
  description: string
  contextLabel: string | null
  icon: MaterialIconName | null
  encounterTags: ReadonlySet<EncounterCaseTag> | null
  reportEnabled: boolean
  handlers: CardHandlers
}) {
  return (
    <PracticeItemCard
      title={practiceCase.title}
      description={description}
      contextLabel={contextLabel}
      icon={icon}
      encounterTags={encounterTags}
      onToggleEncounterTag={encounterTags != null ? (tag) => handlers.toggleTag(practiceCase.id, tag) : null}
      onReportContent={reportEnabled ? () => handlers.report(practiceCase) : null}
      onClick={() => handlers.open(practiceCase)}
    />
  )
})

/** The Nursing list header items (PracticeScreen.kt:2321-2400). */
function NursingHeader({ cases, nursingProgress, recentOetEstimate, selectedPathway, selectedTask, onPathway, onTask, onHelp }: {
  cases: readonly PracticeCase[]
  nursingProgress: ReadonlyMap<string, unknown>
  recentOetEstimate: number | null
  selectedPathway: string | null
  selectedTask: string | null
  onPathway: (p: string | null) => void
  onTask: (task: string | null) => void
  onHelp: () => void
}) {
  const t = useT()
  const done = [...nursingProgress.keys()].filter((id) => cases.some((it) => it.id === id)).length
  const pathways = NursingTrack.PATHWAYS.filter((p) => cases.some((it) => it.tags.includes(p)))
  const tasks = NursingTrack.orderedTaskFamilies(cases.filter((it) => selectedPathway == null || it.tags.includes(selectedPathway)).map((it) => it.system))
  return (
    <>
      <div className="prac-row prac-row--center" data-testid="nursing-header">
        <div className="prac-stack prac-grow">
          <span className="prac-bold">{t('Choose one nursing task')}</span>
          <span className="type-body-small prac-muted">{t('OET role-plays, handover, patient teaching, bedside care, speaking up, and job interviews.')}</span>
          {done > 0 && (
            <span className="type-label-medium prac-semibold prac-primary" data-testid="nursing-done">
              {t('Scenarios done: {done}/{total}').replace('{done}', String(done)).replace('{total}', String(cases.length)) +
                (recentOetEstimate != null
                  ? ' · ' + t('Recent OET estimate: {grade} ≈{score}').replace('{grade}', NursingScorecard.oetGrade(recentOetEstimate)).replace('{score}', String(recentOetEstimate))
                  : '')}
            </span>
          )}
        </div>
        <IconButton icon="HelpOutline" contentDescription={t('What is this?')} onClick={onHelp} />
      </div>
      {pathways.length > 1 && (
        <div className="prac-flow prac-flow--8" data-testid="nursing-goal-chips">
          <FilterChip selected={selectedPathway == null} onClick={() => onPathway(null)} label={t('All goals')} />
          {pathways.map((p) => (
            <FilterChip key={p} selected={selectedPathway === p} onClick={() => onPathway(p)} label={t(NursingTrack.pathwayLabel(p))} />
          ))}
        </div>
      )}
      {tasks.length > 1 && (
        <div className="prac-flow prac-flow--8" data-testid="nursing-family-chips">
          <FilterChip selected={selectedTask == null} onClick={() => onTask(null)} label={t('All nursing tasks')} />
          {tasks.map((task) => (
            <FilterChip key={task} selected={selectedTask === task} onClick={() => onTask(task)} label={t(task)} />
          ))}
        </div>
      )}
    </>
  )
}
