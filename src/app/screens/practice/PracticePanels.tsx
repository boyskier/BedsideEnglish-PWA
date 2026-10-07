// The in-tab mode panels of ui/screens/PracticeScreen.kt: Follow-up briefing (§2.5), Free Talk
// (§2.11), Custom (§2.13), Lounge (§2.10), Exam (§2.8) and Teach-back (§2.9).
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, DropdownMenu, DropdownMenuItem, FilterChip, OutlinedButton, OutlinedTextField, Surface, TextButton } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { useT } from '@/i18n'
import { useFlow } from '@/state/useFlow'
import type { MainViewModel } from '@/state/MainViewModel'
import { JSONObject } from '@/lib/orgjson'
import { ktIsBlank, ktTrim } from '@/lib/kt'
import { ApiError } from '@/domain/api/ApiError'
import { EverydayPhrasebook, type EverydayPhrase } from '@/domain/analysis/EverydayPhrasebook'
import { ExamMode } from '@/domain/analysis/ExamMode'
import { FreeTalk } from '@/domain/analysis/FreeTalk'
import { PromptBuilder } from '@/domain/analysis/PromptBuilder'
import { Teachback, type TeachbackPersona } from '@/domain/analysis/Teachback'
import { customPracticeProfile } from '@/domain/ui/CustomPracticeProfile'
import { withFollowUpPracticeFocus } from '@/domain/ui/PracticeModeSelection'
import { YoutubeImporter, type TranscriptFetcher } from '@/domain/utils/YoutubeImporter'
import { ExposedDropdown } from './EncounterBrowser'
import { usePracticeEmbeds } from './embeds'
import type { PracticeCase } from './practiceModel'

type StartFn = (id: string, title: string, json: string) => void

/** `JSONObject.keys().forEach { map[key] = opt(key) }` — the scenario as the prompt builders read it. */
function scenarioMap(raw: JSONObject): Map<string, unknown> {
  const map = new Map<string, unknown>()
  for (const key of raw.keys()) map.set(key, raw.opt(key))
  return map
}

/**
 * `remember(scenario, phrasebookEnabled) { viewModel.everydayPhrasePreview(json) }` — the pre-start
 * phrases for a concrete scene (async here because the bank is a fetched asset).
 */
function usePhrasePreview(vm: MainViewModel, caseJson: string | null): EverydayPhrase[] {
  const phrasebookEnabled = useFlow(vm.phrasebookEnabled)
  const [preview, setPreview] = useState<EverydayPhrase[]>([])
  useEffect(() => {
    let cancelled = false
    vm.everydayPhrasePreview(caseJson ?? '').then((p) => { if (!cancelled) setPreview(p) }, () => { if (!cancelled) setPreview([]) })
    return () => { cancelled = true }
  }, [vm, caseJson, phrasebookEnabled])
  return preview
}

// ---- §2.5 Follow-up briefing -------------------------------------------------------------------

// @android FollowUpBriefingScreen
export function FollowUpBriefingScreen({ practiceCase, canStart, onBack, onStart }: {
  practiceCase: PracticeCase; canStart: boolean; onBack: () => void; onStart: (focusedJson: string) => void
}) {
  const t = useT()
  const { FollowUpChartCards, FollowUpEnglishPlanCard } = usePracticeEmbeds()
  const root = useMemo(() => new JSONObject(practiceCase.jsonContent), [practiceCase.jsonContent])
  const [showingSampleQuestions, setShowingSampleQuestions] = useState(false)
  const [sampleQuestionsOpened, setSampleQuestionsOpened] = useState(false)
  return (
    <div className="prac-list prac-list--12" data-testid="follow-up-briefing">
      <div><TextButton onClick={onBack}><Icon name="ArrowBack" contentDescription={null} /><span>{t('Back to follow-up cases')}</span></TextButton></div>
      <div>
        <h2 className="type-headline-small prac-extrabold">{t(showingSampleQuestions ? 'Sample questions' : 'Case notes')}</h2>
        <p className="prac-muted prac-mt4">
          {t(showingSampleQuestions
            ? 'Use these as a starting point. You can say them as written or make them your own.'
            : "Read what the clinician already knows. The patient's interval story, adherence, side effects, and concerns stay hidden until you ask.")}
        </p>
      </div>
      {showingSampleQuestions ? <FollowUpEnglishPlanCard root={root} /> : <FollowUpChartCards root={root} />}
      <TextButton
        className="prac-full-width"
        onClick={() => {
          const next = !showingSampleQuestions
          setShowingSampleQuestions(next)
          setSampleQuestionsOpened(sampleQuestionsOpened || next)
        }}
      >
        {t(showingSampleQuestions ? 'Back to case notes' : 'Open sample questions')}
      </TextButton>
      <Surface color="secondaryContainer" shape={12} className="prac-hidden-info">
        <Icon name="VisibilityOff" contentDescription={null} />
        <span className="prac-grow">{t("The patient's private interval information is deliberately hidden. Ask focused, nonjudgmental questions to uncover it.")}</span>
      </Surface>
      {!canStart && (
        <p className="prac-error" data-testid="follow-up-blocked">
          {t('Patient Follow-up needs a connected live voice provider. Add an API key in Settings to start this case.')}
        </p>
      )}
      <Button className="prac-full-width prac-min-52" disabled={!canStart} onClick={() => onStart(withFollowUpPracticeFocus(practiceCase.jsonContent, sampleQuestionsOpened))}>
        <Icon name="PlayArrow" contentDescription={null} />
        <span>{t('I have reviewed the chart — start follow-up')}</span>
      </Button>
    </div>
  )
}

// ---- §2.11 Free Talk ---------------------------------------------------------------------------

// @android FreeTalkPanel
export function FreeTalkPanel({ viewModel, onStartCase, random = Math.random }: { viewModel: MainViewModel; onStartCase: StartFn; random?: () => number }) {
  const t = useT()
  const { ScenePhrasesCard } = usePracticeEmbeds()
  const [scenario, setScenario] = useState<JSONObject | null>(null)
  const [topic, setTopic] = useState('')
  useEffect(() => {
    let cancelled = false
    viewModel.loadAsset('cases/lounge/free_talk.json').then((text) => {
      let parsed: JSONObject | null
      try { parsed = new JSONObject(text) } catch { parsed = null }
      if (!cancelled) setScenario(parsed)
    })
    return () => { cancelled = true }
  }, [viewModel])
  const suggestions = useMemo(() => {
    const array = scenario?.optJSONArray('topic_suggestions') ?? null
    if (array == null) return []
    const out: string[] = []
    for (let i = 0; i < array.length(); i++) {
      const s = ktTrim(array.optString(i))
      if (s.length > 0) out.push(s)
    }
    return out
  }, [scenario])
  const scenarioJson = scenario?.toString() ?? ''
  const preview = usePhrasePreview(viewModel, scenarioJson)
  const previewOpened = useRef(false)
  useEffect(() => { previewOpened.current = false }, [scenarioJson])

  const start = () => {
    const raw = scenario
    if (raw == null) return
    const chosenTopic = ktTrim(topic)
    const prompt = FreeTalk.buildPrompt(scenarioMap(raw), chosenTopic)
    const baseName = raw.optString('name', 'Free Talk')
    const caseName = chosenTopic.length === 0 ? baseName
      : `${baseName}: ` + (chosenTopic.length > 40 ? chosenTopic.slice(0, 40) + '…' : chosenTopic)
    const caseJson = new JSONObject(raw.toString())
    caseJson.put('persona_override', prompt)
    caseJson.put('case_name', caseName)
    caseJson.put(FreeTalk.TOPIC_FIELD, chosenTopic)
    const json = caseJson.toString()
    onStartCase(raw.optString('id', FreeTalk.CASE_ID), caseName, previewOpened.current ? EverydayPhrasebook.markPreviewed(json) : json)
  }

  return (
    <div className="prac-panel prac-stack prac-stack--12" data-testid="free-talk-panel">
      <h2 className="type-title-large prac-bold prac-primary">{t('tab.free_talk')}</h2>
      <p className="type-body-medium prac-muted">{t('Talk about anything you like. Your partner keeps every reply to one short line, so you do most of the talking.')}</p>
      <OutlinedTextField
        value={topic}
        onValueChange={(v) => setTopic(v.slice(0, 200))}
        singleLine
        label={t("Today's topic (optional)")}
        placeholder={t('e.g. What I did last weekend')}
      />
      {suggestions.length > 0 && (
        <>
          <span className="type-label-large">{t('Or pick one')}</span>
          <div className="prac-flow prac-flow--8 prac-flow--v4" data-testid="free-talk-suggestions">
            <FilterChip
              selected={false}
              label={'🎲 ' + t('Surprise me')}
              onClick={() => {
                const others = suggestions.filter((it) => it !== topic)
                setTopic(others.length === 0 ? topic : others[Math.floor(random() * others.length)])
              }}
            />
            {suggestions.map((s) => (
              <FilterChip key={s} selected={topic === s} label={s} onClick={() => setTopic(topic === s ? '' : s)} />
            ))}
          </div>
        </>
      )}
      <p className="type-body-small prac-muted">{t('Scored on grammar, how much you develop your answers, how long you can keep talking, and how well you follow along.')}</p>
      <ScenePhrasesCard phrases={preview} onOpened={() => { previewOpened.current = true }} />
      <Button className="prac-full-width" disabled={scenario == null} onClick={start}>{t('Start Free Talk')}</Button>
    </div>
  )
}

// ---- §2.13 Custom Scenario -----------------------------------------------------------------------

export function CustomScenarioPanel({ viewModel, onStartCase }: { viewModel: MainViewModel; onStartCase: StartFn }) {
  const t = useT()
  const [customName, setCustomName] = useState('')
  const [customPersona, setCustomPersona] = useState('')
  const [customCriteria, setCustomCriteria] = useState('')
  const [customDomain, setCustomDomain] = useState('clinical')
  const [evalTemplates, setEvalTemplates] = useState<string[]>([])
  const [selectedEvalTemplate, setSelectedEvalTemplate] = useState('diagnostic_clinical_english')
  const [savedMenuExpanded, setSavedMenuExpanded] = useState(false)
  const [savedProfiles, setSavedProfiles] = useState(() => viewModel.getSavedCustomProfiles())
  const savedAnchor = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    let cancelled = false
    viewModel.listAssets('eval').then((files) => {
      if (cancelled) return
      const templates = files.filter((it) => it.endsWith('.json')).map((it) => it.slice(0, -5)).sort()
      setEvalTemplates(templates)
      setSelectedEvalTemplate((current) => (!templates.includes(current) && templates.length > 0 ? templates[0] : current))
    })
    return () => { cancelled = true }
  }, [viewModel])
  return (
    <div className="prac-panel prac-stack prac-stack--16" data-testid="custom-panel">
      <h2 className="type-title-large prac-bold prac-primary">{t('Create Custom Case')}</h2>
      <OutlinedTextField value={customName} onValueChange={setCustomName} label={t('Scenario name')} />
      <OutlinedTextField
        value={customPersona}
        onValueChange={setCustomPersona}
        singleLine={false}
        minLines={4}
        className="prac-min-120"
        label={t('Persona / context')}
        placeholder={t('Describe who the AI should play and the situation, e.g. "You are a skeptical hospital administrator reviewing a budget request..."')}
      />
      <span className="type-label-large">{t('Evaluation domain')}</span>
      <div className="prac-flow prac-flow--8">
        {([['clinical', 'Clinical'], ['everyday', 'Everyday']] as const).map(([key, label]) => (
          <FilterChip
            key={key}
            selected={customDomain === key}
            label={t(label)}
            onClick={() => {
              setCustomDomain(key)
              setSelectedEvalTemplate(key === 'everyday' ? 'survival' : 'diagnostic_clinical_english')
            }}
          />
        ))}
      </div>
      <ExposedDropdown
        label={t('Eval template')}
        selectedLabel={selectedEvalTemplate}
        options={evalTemplates.map((it) => ({ value: it, label: it }))}
        onSelect={(template) => {
          setSelectedEvalTemplate(template)
          setCustomDomain(['survival', 'lounge', 'free_talk'].includes(template) ? 'everyday' : 'clinical')
        }}
        testId="custom-eval-template"
      />
      <OutlinedTextField
        value={customCriteria}
        onValueChange={setCustomCriteria}
        singleLine={false}
        minLines={3}
        className="prac-min-88"
        label={t('Custom eval criteria')}
        placeholder={t('What should the evaluator pay special attention to?')}
      />
      <div className="prac-row prac-row--gap8">
        <OutlinedButton
          disabled={ktIsBlank(customName) || ktIsBlank(customPersona)}
          onClick={() => {
            viewModel.saveCustomProfile(customPracticeProfile({
              name: ktTrim(customName), persona: ktTrim(customPersona), evalTemplate: selectedEvalTemplate,
              analysisDomain: customDomain, customCriteria: ktTrim(customCriteria),
            }))
            setSavedProfiles(viewModel.getSavedCustomProfiles())
          }}
        >
          {t('Save scenario')}
        </OutlinedButton>
        <div className="prac-menu-anchor">
          <OutlinedButton ref={savedAnchor} disabled={savedProfiles.length === 0} onClick={() => setSavedMenuExpanded(true)} aria-haspopup="menu">
            {t('Load saved scenario')}
          </OutlinedButton>
          <DropdownMenu expanded={savedMenuExpanded} onDismissRequest={() => setSavedMenuExpanded(false)} anchorRef={savedAnchor} ariaLabel={t('Load saved scenario')}>
            {savedProfiles.map((profile, i) => (
              <DropdownMenuItem
                key={i}
                text={profile.name}
                onClick={() => {
                  setCustomName(profile.name)
                  setCustomPersona(profile.persona)
                  setSelectedEvalTemplate(profile.evalTemplate)
                  setCustomDomain(profile.analysisDomain)
                  setCustomCriteria(profile.customCriteria)
                  setSavedMenuExpanded(false)
                }}
              />
            ))}
          </DropdownMenu>
        </div>
      </div>
      <Button
        className="prac-full-width"
        onClick={() => {
          const trimmed = ktTrim(customName)
          const name = trimmed.length === 0 ? 'Custom Case' : trimmed
          const caseJson = new JSONObject()
          caseJson.put('id', 'custom_case')
          caseJson.put('case_name', name)
          caseJson.put('analysis_domain', customDomain)
          caseJson.put('eval_template', selectedEvalTemplate)
          caseJson.put('custom_criteria_prose', ktTrim(customCriteria))
          caseJson.put('persona_override', PromptBuilder.buildCustomPrompt(ktTrim(customPersona)))
          onStartCase('custom_case', name, caseJson.toString())
        }}
      >
        {t('Start Custom Case')}
      </Button>
    </div>
  )
}

// ---- §2.10 Free English Lounge -------------------------------------------------------------------

interface LoungeScenario { name: string; description: string; scenarioType: string; raw: JSONObject }

export function LoungePanel({ viewModel, onStartCase, transcriptFetcher = YoutubeImporter.fetchTranscript }: {
  viewModel: MainViewModel; onStartCase: StartFn; transcriptFetcher?: TranscriptFetcher
}) {
  const t = useT()
  const { ScenePhrasesCard } = usePracticeEmbeds()
  const [loungeScenarios, setLoungeScenarios] = useState<LoungeScenario[]>([])
  const [loungeIndex, setLoungeIndex] = useState(0)
  const [loungeContext, setLoungeContext] = useState('')
  const [isFetchingTranscript, setIsFetchingTranscript] = useState(false)
  const [fetchError, setFetchError] = useState<string | null>(null)
  const mounted = useRef(true)
  useEffect(() => () => { mounted.current = false }, [])
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const files = (await viewModel.listAssets('cases/lounge')).filter((it) => it.endsWith('.json')).sort()
      const out: LoungeScenario[] = []
      for (const file of files) {
        try {
          const json = new JSONObject(await viewModel.loadAsset(`cases/lounge/${file}`))
          // Free Talk lives beside the lounge scenarios but has its own tab.
          if (json.optString('scenario_type') === FreeTalk.SCENARIO_TYPE) continue
          out.push({ name: json.optString('name', file.slice(0, -5)), description: json.optString('description', ''), scenarioType: json.optString('scenario_type', ''), raw: json })
        } catch {
          // unparseable scenario files are skipped
        }
      }
      if (!cancelled) setLoungeScenarios(out)
    })()
    return () => { cancelled = true }
  }, [viewModel])

  const selectedScenario = loungeScenarios[loungeIndex] ?? null
  const contextPlaceholder = (() => {
    switch (selectedScenario?.scenarioType) {
      case 'article': return t('Paste a YouTube link or article text here...')
      case 'debate': return t("Enter a controversial topic (e.g., 'Universal healthcare should be mandatory').")
      case 'casual': return t('I just went to a great Italian restaurant this weekend.')
      case 'conflict': return t('You are an ICU nurse who is angry because I (the resident) took too long to put in the orders.')
      default: return ''
    }
  })()
  const scenarioJson = selectedScenario?.raw.toString() ?? ''
  const preview = usePhrasePreview(viewModel, scenarioJson)
  const previewOpened = useRef(false)
  useEffect(() => { previewOpened.current = false }, [selectedScenario?.raw.optString('id', selectedScenario.name)])

  const fetchTranscript = () => {
    const videoId = YoutubeImporter.extractVideoId(ktTrim(loungeContext))
    if (videoId == null) {
      setFetchError(t('Please paste a valid YouTube URL in the text box first.'))
      return
    }
    setFetchError(null)
    setIsFetchingTranscript(true)
    void (async () => {
      try {
        const transcript = await transcriptFetcher(videoId, 'auto')
        if (mounted.current) setLoungeContext(transcript)
      } catch (e) {
        if (mounted.current) setFetchError(t('Could not fetch transcript:') + ' ' + ApiError.userMessage(e))
      } finally {
        if (mounted.current) setIsFetchingTranscript(false)
      }
    })()
  }

  return (
    <div className="prac-panel prac-stack prac-stack--12" data-testid="lounge-panel">
      <h2 className="type-title-large prac-bold prac-primary">{t('Free English Lounge')}</h2>
      <ExposedDropdown
        label={t('Scenario')}
        selectedLabel={selectedScenario?.name ?? ''}
        options={loungeScenarios.map((s, idx) => ({ value: idx, label: s.name }))}
        onSelect={(idx) => { setLoungeIndex(idx); setLoungeContext(''); setFetchError(null) }}
        testId="lounge-scenario"
      />
      {selectedScenario != null && !ktIsBlank(selectedScenario.description) && (
        <p className="type-body-small prac-muted">{selectedScenario.description}</p>
      )}
      {selectedScenario?.scenarioType === 'article' && (
        <div>
          <OutlinedButton disabled={isFetchingTranscript} onClick={fetchTranscript}>
            {isFetchingTranscript ? t('Fetching...') : t('Fetch YT Transcript')}
          </OutlinedButton>
        </div>
      )}
      <OutlinedTextField
        value={loungeContext}
        onValueChange={setLoungeContext}
        singleLine={false}
        minLines={6}
        className="prac-min-160"
        label={t('Context / Topic')}
        placeholder={contextPlaceholder}
      />
      {fetchError != null && <p className="type-body-small prac-error" role="alert">{fetchError}</p>}
      <ScenePhrasesCard phrases={preview} onOpened={() => { previewOpened.current = true }} />
      <Button
        className="prac-full-width"
        disabled={selectedScenario == null}
        onClick={() => {
          if (selectedScenario == null) return
          const prompt = PromptBuilder.buildLoungePrompt(scenarioMap(selectedScenario.raw), ktTrim(loungeContext))
          const caseJson = new JSONObject(selectedScenario.raw.toString())
          caseJson.put('persona_override', prompt)
          caseJson.put('case_name', selectedScenario.name)
          const raw = caseJson.toString()
          const concrete = previewOpened.current ? EverydayPhrasebook.markPreviewed(raw) : raw
          onStartCase(caseJson.optString('id', selectedScenario.name), selectedScenario.name, concrete)
        }}
      >
        {t('Start Lounge Session')}
      </Button>
    </div>
  )
}

// ---- §2.8 Exam & Diagnostic ----------------------------------------------------------------------

export function ExamPanel({ examKindKey, onExamKindChange, examScenarioIndex, onExamScenarioIndexChange, onStartExam }: {
  examKindKey: string; onExamKindChange: (key: string) => void
  examScenarioIndex: number; onExamScenarioIndexChange: (index: number) => void
  onStartExam: StartFn
}) {
  const t = useT()
  const examScenarios = useMemo(() => ExamMode.listExamScenarios(examKindKey), [examKindKey])
  const selectedScenario = examScenarios[examScenarioIndex] ?? null
  const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
  return (
    <div className="prac-panel prac-stack prac-stack--12 prac-noscroll" data-testid="exam-panel">
      <h2 className="type-title-large prac-bold prac-primary">{t('Exam Practice')}</h2>
      <p className="type-body-small prac-muted">{t('Score is AI-estimated practice feedback, not an official result.')}</p>
      <ExposedDropdown
        label={t('Exam type')}
        selectedLabel={ExamMode.KIND_LABELS.get(examKindKey) ?? examKindKey}
        options={[...ExamMode.KIND_LABELS].map(([key, label]) => ({ value: key, label }))}
        onSelect={onExamKindChange}
        testId="exam-kind"
      />
      <ExposedDropdown
        label={t('Scenario')}
        selectedLabel={str(selectedScenario?.get('title')) ?? ''}
        options={examScenarios.map((s, idx) => ({ value: idx, label: `${String(s.get('id'))} - ${String(s.get('title'))}` }))}
        onSelect={onExamScenarioIndexChange}
        testId="exam-scenario"
      />
      {selectedScenario != null && (
        <p className="type-body-medium prac-muted" data-testid="exam-info">
          {`${selectedScenario.get('learning_objective') ?? ''}  |  ` + t('Station') + `: ${selectedScenario.get('station_minutes') ?? '?'} ` + t('min')}
        </p>
      )}
      <Button
        className="prac-full-width"
        disabled={selectedScenario == null}
        onClick={() => {
          if (selectedScenario == null) return
          const json = new JSONObject()
          for (const [k, v] of selectedScenario) json.put(k, v)
          onStartExam(str(selectedScenario.get('id')) ?? 'exam_scenario', str(selectedScenario.get('title')) ?? t('Exam'), json.toString())
        }}
      >
        {t('Start Exam')}
      </Button>
    </div>
  )
}

// ---- §2.9 Lecture Teach-back ---------------------------------------------------------------------

export function TeachbackPanel({ viewModel, onStartTeachback }: { viewModel: MainViewModel; onStartTeachback: StartFn }) {
  const t = useT()
  const [personas, setPersonas] = useState<TeachbackPersona[]>([])
  const [personaIndex, setPersonaIndex] = useState(0)
  const [material, setMaterial] = useState('')
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const dir = 'cases/teachback'
      const files = await viewModel.listAssets(dir)
      const texts = new Map<string, string>()
      for (const f of files) if (f.endsWith('.json')) texts.set(`${dir}/${f}`, await viewModel.loadAsset(`${dir}/${f}`))
      const loaded = Teachback.loadPersonas({
        listAssets: (d) => (d === dir ? files : []),
        readAssetText: (path) => {
          const text = texts.get(path)
          if (text == null || text === '') throw new Error(`Asset not available: ${path}`)
          return text
        },
      })
      if (!cancelled) setPersonas(loaded)
    })()
    return () => { cancelled = true }
  }, [viewModel])
  const selectedPersona = personas[personaIndex] ?? null
  return (
    <div className="prac-panel prac-stack prac-stack--12" data-testid="teachback-panel">
      <h2 className="type-title-large prac-bold prac-primary">{t('Lecture Teach-back')}</h2>
      <p className="type-body-small prac-muted">{t("Paste your lecture notes, pick who you're teaching, then explain the material out loud.")}</p>
      <ExposedDropdown
        label={t('Who are you teaching?')}
        selectedLabel={selectedPersona?.name ?? ''}
        options={personas.map((p, idx) => ({ value: idx, label: p.name }))}
        onSelect={setPersonaIndex}
        testId="teachback-persona"
      />
      {selectedPersona != null && <p className="type-body-small prac-muted">{selectedPersona.description}</p>}
      <OutlinedTextField
        value={material}
        onValueChange={setMaterial}
        singleLine={false}
        minLines={6}
        className="prac-min-160"
        label={t('Lecture material')}
        placeholder={t('Paste your lecture notes or outline here...')}
      />
      {material.length > Teachback.CONDENSE_RECOMMENDED_OVER && (
        <p className="type-label-small prac-error" data-testid="teachback-long">{t('This is long — consider condensing it first for a tighter session.')}</p>
      )}
      <Button
        className="prac-full-width"
        disabled={selectedPersona == null || ktIsBlank(material)}
        onClick={() => {
          if (selectedPersona == null) return
          onStartTeachback(selectedPersona.id, selectedPersona.name, Teachback.buildTeachbackCase(selectedPersona, material).toString())
        }}
      >
        {t('Start Teach-back')}
      </Button>
    </div>
  )
}
