// The non-Composable parts of ui/screens/PracticeScreen.kt (PRACTICE.md §2.0-§2.16): the mode
// catalogue, lock/visibility rules, the per-mode case loaders and the Encounter filter pipeline.
// No React here, so every rule is testable on its own.
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { ktIsBlank, ktTrim } from '@/lib/kt'
import type { MaterialIconName } from '@/ui/icons/Icon'
import type { MainViewModel } from '@/state/MainViewModel'
import type { SessionCostSample } from '@/domain/db/Entities'
import { CostTracker } from '@/domain/analysis/CostTracker'
import { NursingTrack } from '@/domain/analysis/NursingTrack'
import { CASE_CATALOG_ASSET, buildCaseCatalogJson, type CaseSourceFile } from '@/domain/content/CaseCatalog'
import { EncounterCaseTag, type EncounterCaseTagsByCase } from '@/domain/ui/EncounterCaseTags'
import { flattenInterviewBank } from '@/domain/ui/PracticeModeSelection'
import { jFormat } from '@/lib/kt'

// ---- §2.0 mode catalogue -----------------------------------------------------------------------

/** PracticeScreen.kt:143 `PracticeTabKey` with its translation key. */
export const PracticeTabKey = {
  ENCOUNTER: 'tab.encounter',
  FOLLOW_UP: 'tab.follow_up',
  TEAM_COMMUNICATION: 'Team Communication',
  SURVIVAL: 'tab.survival',
  DRILLS: 'enc.system_drills',
  FOUNDATIONS: 'enc.system_foundations',
  SAYIT: 'tab.sayit',
  LOUNGE: 'tab.lounge',
  FREE_TALK: 'tab.free_talk',
  TEACHBACK: 'tab.teachback',
  INTERVIEW: 'tab.interview',
  EXAM: 'tab.exam',
  LISTENING: 'listening_lab.title',
  CUSTOM: 'tab.custom',
  NURSING: 'tab.nursing',
} as const
export type PracticeTabKeyName = keyof typeof PracticeTabKey

export interface PracticeTab {
  key: PracticeTabKeyName
  label: string
  icon: MaterialIconName
}

/** `allTabs` (PracticeScreen.kt:932): list order is the grid and tab-row order. */
export function allPracticeTabs(t: (key: string) => string, everydayOnly: boolean, nursingTrackEnabled: boolean): PracticeTab[] {
  const tab = (key: PracticeTabKeyName, icon: MaterialIconName): PracticeTab => ({ key, label: t(PracticeTabKey[key]), icon })
  return [
    tab('ENCOUNTER', 'MedicalServices'),
    tab('FOLLOW_UP', 'AssignmentInd'),
    tab('TEAM_COMMUNICATION', 'Groups'),
    tab('SURVIVAL', everydayOnly ? 'Public' : 'LocalHospital'),
    tab('FREE_TALK', 'Forum'),
    tab('DRILLS', 'FitnessCenter'),
    tab('FOUNDATIONS', 'School'),
    tab('SAYIT', 'Hearing'),
    tab('LOUNGE', 'Coffee'),
    tab('TEACHBACK', 'RecordVoiceOver'),
    tab('INTERVIEW', 'Work'),
    tab('EXAM', 'FactCheck'),
    tab('LISTENING', 'Headphones'),
    tab('CUSTOM', 'Edit'),
    tab('NURSING', 'MonitorHeart'),
  ].filter((it) => it.key !== 'NURSING' || nursingTrackEnabled)
}

const EVERYDAY_TABS: ReadonlySet<PracticeTabKeyName> = new Set(['SURVIVAL', 'FREE_TALK', 'LOUNGE', 'LISTENING', 'SAYIT'])

/** PracticeScreen.kt:964 — the everyday-only experience keeps five modes, in catalogue order. */
export function visiblePracticeTabs(all: readonly PracticeTab[], everydayOnly: boolean): PracticeTab[] {
  return everydayOnly ? all.filter((it) => EVERYDAY_TABS.has(it.key)) : [...all]
}

/** PracticeScreen.kt:980 — Exam/Custom stay locked until any session row exists (ODDITY PRAC-1). */
export function lockedModeKeys(recentSessionCostSamples: readonly SessionCostSample[]): ReadonlySet<PracticeTabKeyName> {
  return recentSessionCostSamples.length > 0 ? new Set() : new Set<PracticeTabKeyName>(['EXAM', 'CUSTOM'])
}

/** PracticeScreen.kt:204 */
export const FEATURED_PRACTICE_MODES: ReadonlySet<PracticeTabKeyName> = new Set(['ENCOUNTER', 'FOLLOW_UP', 'TEAM_COMMUNICATION', 'SURVIVAL', 'NURSING'])
/** PracticeScreen.kt:215 */
export const BETA_PRACTICE_MODES: ReadonlySet<PracticeTabKeyName> = new Set(['NURSING'])

/** PracticeScreen.kt:171 `practiceModeDescription` (the caller passes it through t()). */
export function practiceModeDescription(key: PracticeTabKeyName, everydayOnly = false, locked = false): string {
  switch (key) {
    case 'ENCOUNTER': return 'Full patient history, scored on a clinical checklist'
    case 'FOLLOW_UP': return 'Read the prior chart, reassess progress, and agree on the next plan'
    case 'TEAM_COMMUNICATION': return 'Present to a senior, hand over, request a consult, and transfer care'
    case 'SURVIVAL': return 'The scene can move, skip ahead, or hand you to someone new'
    case 'DRILLS': return 'Short targeted reps on one weak skill'
    case 'FOUNDATIONS': return 'Warm-up chat & guided basics'
    case 'SAYIT': return everydayOnly ? 'Listen & repeat everyday expressions' : 'Listen & repeat key clinical phrases'
    case 'LOUNGE': return 'Free talk: debate, article, casual'
    case 'FREE_TALK': return 'Chat about anything — the AI keeps its replies to one short line'
    case 'TEACHBACK': return 'Explain a diagnosis in plain English'
    case 'INTERVIEW': return 'Residency-match Q&A practice'
    case 'EXAM': return locked ? 'Unlocks after your first scored encounter' : 'Exam-style stations with AI-estimated practice scores'
    case 'LISTENING': return 'Accent & detail-recall drills'
    case 'CUSTOM': return locked ? 'Unlocks after your first scored encounter' : 'Write your own scenario and partner persona'
    case 'NURSING': return 'OET Nursing role-plays, US & UK/AU ward English, job interviews'
  }
}

/**
 * PracticeScreen.kt:992 — the external request (Everyday Home tile, phrase drill) → the tab it
 * opens; anything else is ignored and NOT consumed.
 */
export function requestedPracticeTab(requestedMode: string | null | undefined): PracticeTabKeyName | null {
  switch (requestedMode) {
    case 'survival': case 'survival_beta': return 'SURVIVAL'
    case 'listening': return 'LISTENING'
    case 'lounge': return 'LOUNGE'
    case 'free_talk': return 'FREE_TALK'
    case 'sayit': case 'sayit_everyday': case 'sayit_session': return 'SAYIT'
    default: return null
  }
}

/**
 * PracticeScreen.kt:915 — the grid's cost line: null for the free demo/mock backends, else the
 * mean of recent same-backend analyzed samples or the model-priced 5-minute fallback.
 */
export function estimatedSessionCost(vm: MainViewModel, samples: readonly SessionCostSample[], voiceBackend: string, analysisBackend: string): [number, boolean] | null {
  if (voiceBackend === 'demo' || voiceBackend === 'mock') return null
  return CostTracker.estimateTypicalSessionCostFromSamples(
    samples, voiceBackend, analysisBackend, vm.getModelForBackend(analysisBackend), vm.getVoiceModelForBackend(voiceBackend))
}

/** `"$" + "%.3f".format(usd)` */
export const formatCostUsd = (usd: number): string => '$' + jFormat('%.3f', usd)

// ---- §2.4 Encounter catalogue ------------------------------------------------------------------

/** PracticeScreen.kt:91 `ENCOUNTER_SYSTEM_LABELS` (not passed through t()). */
export const ENCOUNTER_SYSTEM_LABELS: ReadonlyMap<string, string> = new Map([
  ['gi', 'GI / Abdominal'],
  ['cardio', 'Cardiovascular'],
  ['neuro', 'Neurology'],
  ['pulm', 'Pulmonary'],
  ['endo', 'Endocrinology'],
  ['nephro', 'Nephrology'],
  ['hemato', 'Hematology & Oncology'],
  ['rheum', 'Rheumatology'],
  ['id', 'Infectious Disease'],
  ['allergy', 'Allergy & Immunology'],
  ['gs', 'General Surgery'],
  ['ortho', 'Orthopedic Surgery'],
  ['ns', 'Neurosurgery'],
  ['cs', 'Cardiothoracic Surgery'],
  ['ps', 'Plastic Surgery'],
  ['urology', 'Urology'],
  ['obgyn', 'Obstetrics & Gynecology'],
  ['peds', 'Pediatrics'],
  ['psych', 'Psychiatry'],
  ['derm', 'Dermatology'],
  ['opht', 'Ophthalmology'],
  ['ent', 'Otolaryngology (ENT)'],
  ['em', 'Emergency Medicine'],
  ['pmr', 'Physical Medicine & Rehab'],
  ['fm', 'Family Medicine'],
])

/** PracticeScreen.kt:125 `ENCOUNTER_SYSTEM_CATEGORIES` (duplicates intentional). */
export const ENCOUNTER_SYSTEM_CATEGORIES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['Internal Medicine', ['cardio', 'gi', 'pulm', 'endo', 'nephro', 'hemato', 'rheum', 'id', 'allergy', 'neuro', 'em']],
  ['Surgery', ['gs', 'ortho', 'ns', 'cs', 'ps', 'urology', 'obgyn', 'ent', 'em']],
  ['Primary & Community', ['fm', 'peds', 'psych', 'derm', 'opht', 'pmr', 'obgyn', 'ent']],
]

/** PracticeScreen.kt:225 */
export const EncounterCaseFilter = {
  ALL: null,
  FAVORITES: EncounterCaseTag.FAVORITE,
  TODO: EncounterCaseTag.TODO,
  DIFFICULT: EncounterCaseTag.DIFFICULT,
} as const
export type EncounterCaseFilterName = keyof typeof EncounterCaseFilter

/** PracticeScreen.kt:232 */
export const EncounterDifficulty = { ALL: null, BEGINNER: 'beginner', INTERMEDIATE: 'intermediate', ADVANCED: 'advanced' } as const
export type EncounterDifficultyName = keyof typeof EncounterDifficulty

/** PracticeScreen.kt:249 */
export function encounterDifficultyLabel(difficulty: string): string {
  switch (difficulty.toLowerCase()) {
    case 'beginner': return 'Beginner'
    case 'intermediate': return 'Intermediate'
    case 'advanced': return 'Advanced'
    default: return difficulty.length === 0 ? difficulty : difficulty[0].toUpperCase() + difficulty.slice(1)
  }
}

/** PracticeScreen.kt:2611-2649 voice option lists (labels untranslated in Survival). */
export interface VoiceChoice { key: string; label: string }
export const VOICE_ACCENTS: readonly VoiceChoice[] = [
  { key: 'us', label: 'General American' },
  { key: 'ca', label: 'Canadian' },
  { key: 'uk', label: 'British' },
  { key: 'aus', label: 'Australian' },
  { key: 'nz', label: 'New Zealand' },
  { key: 'in', label: 'Indian' },
  { key: 'ph', label: 'Filipino' },
  { key: 'sg', label: 'Singaporean' },
  { key: 'ng', label: 'Nigerian' },
  { key: 'za', label: 'South African' },
  { key: 'es', label: 'Spanish-speaking' },
  { key: 'fr', label: 'French-speaking' },
  { key: 'de', label: 'German-speaking' },
  { key: 'ie', label: 'Irish' },
  { key: 'sco', label: 'Scottish' },
]
export const VOICE_SPEECH_STYLES: readonly VoiceChoice[] = [
  { key: 'clear', label: 'Clear (textbook)' },
  { key: 'natural', label: 'Natural everyday' },
  { key: 'soft', label: 'Soft-spoken & trailing' },
  { key: 'dense', label: 'Information-dense burst' },
  { key: 'street', label: 'Fast & mumbly (hard mode)' },
]
export const VOICE_GENDER_CHOICES: readonly VoiceChoice[] = [
  { key: '', label: 'Random' },
  { key: 'female', label: 'Female' },
  { key: 'male', label: 'Male' },
]

/** PracticeScreen.kt:560 */
export const TEAM_COMMUNICATION_DRILL_IDS: ReadonlySet<string> = new Set([
  'handover_night_shift', 'chart_sbar_acs', 'drill_register_switching', 'drill_speak_up', 'drill_clarify_orders',
])

/** PracticeScreen.kt:218 */
export function nursingCounterpartPhrase(counterpart: string): string {
  switch (counterpart) {
    case 'physician': return 'with a doctor'
    case 'nurse': return 'with a nurse colleague'
    case 'interviewer': return 'with an interviewer'
    default: return `with a ${counterpart}`
  }
}

// ---- PracticeCase and the per-mode loaders (PracticeScreen.kt:1073-1302) -------------------------

/** PracticeScreen.kt:51 */
export interface PracticeCase {
  id: string
  title: string
  description: string
  jsonContent: string
  category: string
  system: string
  difficulty: string
  diagnosis: string
  searchText: string
  /** Bundled source loaded only when the learner opens this case. */
  assetPath: string | null
  /** Nursing destination pathways. */
  tags: string[]
}

export function practiceCase(init: Pick<PracticeCase, 'id' | 'title' | 'description' | 'jsonContent' | 'category'> & Partial<PracticeCase>): PracticeCase {
  return { system: '', difficulty: '', diagnosis: '', searchText: '', assetPath: null, tags: [], ...init }
}

/** `PracticeCase.materialize` (PracticeScreen.kt:84): the full JSON, loaded at tap. */
export async function materializeCase(vm: MainViewModel, c: PracticeCase): Promise<PracticeCase> {
  if (c.jsonContent.length > 0 || c.assetPath == null) return c
  const jsonContent = await vm.loadAsset(c.assetPath)
  // PWA-ONLY (UX-JRN-052 / UX-JRN-070): Android reads the case from the APK, which cannot be
  // missing. On the web the file is fetched and may not be cached while offline; starting a
  // session on an empty case would be a fake fallback, so say what is missing instead.
  if (ktIsBlank(jsonContent)) {
    throw new Error(`The practice content "${c.assetPath}" is not on this device yet. Connect to the internet and open it once to download it for offline use.`)
  }
  return { ...c, jsonContent }
}

const substringAfterLast = (s: string, ch: string): string => (s.includes(ch) ? s.slice(s.lastIndexOf(ch) + 1) : s)
const removeSuffix = (s: string, suffix: string): string => (s.endsWith(suffix) ? s.slice(0, -suffix.length) : s)
const ifBlank = (s: string, fallback: () => string): string => (ktIsBlank(s) ? fallback() : s)
/** Kotlin `take(n)` counts UTF-16 code units, like String.slice. */
const take = (s: string, n: number): string => s.slice(0, n)

/**
 * `BundledCaseCatalog.load` (PracticeScreen.kt:69): cached per ViewModel. Android bundles the asset
 * from its build; the PWA build emits the same file (scripts/caseCatalogPlugin.ts) and, when it is
 * absent, generates the rows from the shipped case files (CaseCatalog.ts, the same generator).
 */
const catalogCache = new WeakMap<MainViewModel, Promise<JSONObject[]>>()

export function loadBundledCaseCatalog(vm: MainViewModel): Promise<JSONObject[]> {
  let cached = catalogCache.get(vm)
  if (!cached) {
    cached = (async () => {
      let text = await vm.loadAsset(CASE_CATALOG_ASSET)
      if (ktIsBlank(text)) text = await generateCaseCatalogFromAssets(vm)
      const array = new JSONArray(text)
      const out: JSONObject[] = []
      for (let i = 0; i < array.length(); i++) out.push(array.getJSONObject(i))
      return out
    })()
    cached.catch(() => catalogCache.delete(vm))
    catalogCache.set(vm, cached)
  }
  return cached
}

async function generateCaseCatalogFromAssets(vm: MainViewModel): Promise<string> {
  const files: CaseSourceFile[] = []
  const walk = async (dir: string): Promise<void> => {
    for (const name of await vm.listAssets(dir)) {
      const path = `${dir}/${name}`
      if (name.toLowerCase().endsWith('.json')) {
        files.push({ relative: path.slice('cases/'.length), text: await vm.loadAsset(path) })
      } else {
        await walk(path)
      }
    }
  }
  await walk('cases')
  return buildCaseCatalogJson(files)
}

/** `titleAndDescriptionFrom` (PracticeScreen.kt:136). */
function titleAndDescriptionFrom(json: JSONObject, fallbackId: string, defaultDescription: string): [string, string] {
  const name = ifBlank(ifBlank(json.optString('patient_name', ''), () => json.optString('scenario_name', '')), () => fallbackId)
  const complaint = json.optString('chief_complaint', '')
  const description = ifBlank(ifBlank(complaint, () => json.optString('setup', '')), () => defaultDescription)
  return [name, description]
}

const CATALOG_MODES: ReadonlySet<PracticeTabKeyName> = new Set(['ENCOUNTER', 'FOLLOW_UP', 'TEAM_COMMUNICATION', 'DRILLS', 'FOUNDATIONS', 'TEACHBACK', 'NURSING'])

export interface LoadedPracticeTab {
  cases: PracticeCase[]
  /** LISTENING only: the parsed drills (the adaptive pick chooses among them). */
  listeningDrills: JSONObject[]
}

/** The tab loader of PracticeScreen.kt:1091-1299 for one mode (SURVIVAL's catalog loads elsewhere). */
export async function loadPracticeTab(vm: MainViewModel, key: PracticeTabKeyName, t: (k: string) => string): Promise<LoadedPracticeTab> {
  const loaded: PracticeCase[] = []
  const listeningDrills: JSONObject[] = []
  const catalog = CATALOG_MODES.has(key) ? await loadBundledCaseCatalog(vm) : []
  switch (key) {
    case 'ENCOUNTER':
      for (const json of catalog.filter((it) => ENCOUNTER_SYSTEM_LABELS.has(it.optString('group')))) {
        const path = json.optString('asset_path')
        loaded.push(practiceCase({
          id: json.optString('id', removeSuffix(substringAfterLast(path, '/'), '.json')),
          title: json.optString('patient_name', substringAfterLast(path, '/')) + ' - ' + json.optString('chief_complaint', 'Encounter'),
          description: take(json.optString('hpi_details', 'No description available.'), 100) + '...',
          jsonContent: '', category: 'encounter', system: json.optString('group'),
          difficulty: json.optString('difficulty').toLowerCase(),
          diagnosis: json.optString('diagnosis'),
          searchText: json.optString('search_text'),
          assetPath: path,
        }))
      }
      break
    case 'FOLLOW_UP':
      for (const json of catalog.filter((it) => it.optString('group') === 'follow_up')) {
        const path = json.optString('asset_path')
        loaded.push(practiceCase({
          id: json.optString('id', removeSuffix(substringAfterLast(path, '/'), '.json')),
          title: json.optString('visit_title', json.optString('patient_name', 'Follow-up')),
          description: `${json.optString('patient_name')} · ${json.optString('follow_up_reason')}`,
          jsonContent: '', category: 'follow_up', system: json.optString('follow_up_type'),
          assetPath: path,
        }))
      }
      break
    case 'DRILLS':
      for (const json of catalog.filter((it) => (it.optString('group') === 'drills' || it.optString('group') === 'chart_drills') &&
        !TEAM_COMMUNICATION_DRILL_IDS.has(it.optString('id')))) {
        const path = json.optString('asset_path')
        const fallbackId = removeSuffix(substringAfterLast(path, '/'), '.json')
        const [title, description] = titleAndDescriptionFrom(json, fallbackId, 'Drill scenario.')
        loaded.push(practiceCase({
          id: json.optString('id', substringAfterLast(path, '/')), title, description, jsonContent: '', category: 'drill', assetPath: path,
        }))
      }
      break
    case 'TEAM_COMMUNICATION':
      for (const json of catalog.filter((it) => it.optString('group') === 'team_communication' || TEAM_COMMUNICATION_DRILL_IDS.has(it.optString('id')))) {
        const path = json.optString('asset_path')
        const fallbackId = removeSuffix(substringAfterLast(path, '/'), '.json')
        const [fallbackTitle, fallbackDescription] = titleAndDescriptionFrom(json, fallbackId, 'Team communication scenario.')
        const title = ifBlank(json.optString('team_title'), () => fallbackTitle)
        const description = ifBlank(json.optString('team_description'), () => fallbackDescription)
        const task = ifBlank(json.optString('communication_task'), () => {
          if (fallbackId.includes('transfer')) return 'Transfer'
          if (fallbackId.includes('consult') || fallbackId.includes('referral')) return 'Consult / referral'
          if (fallbackId.includes('order') || fallbackId.includes('readback')) return 'Read-back'
          return 'Handover / escalation'
        })
        loaded.push(practiceCase({
          id: json.optString('id', fallbackId), title, description, jsonContent: '', category: 'team_communication',
          system: json.optString('team_case_type') === 'skill_drill' ? 'Skill drill' : task, assetPath: path,
        }))
      }
      break
    case 'NURSING':
      for (const card of NursingTrack.cards(catalog)) {
        const meta = [
          card.stationMinutes != null ? `${card.stationMinutes} min` : null,
          card.counterpart.length > 0 ? nursingCounterpartPhrase(card.counterpart) : null,
        ].filter((it): it is string => it != null).join(' · ')
        loaded.push(practiceCase({
          id: card.id, title: card.title,
          description: meta.length === 0 ? card.description : `${meta} — ${card.description}`,
          jsonContent: '', category: 'nursing', system: card.taskFamily, difficulty: card.difficulty,
          assetPath: card.assetPath, tags: card.pathways,
        }))
      }
      break
    case 'FOUNDATIONS':
      for (const json of catalog.filter((it) => it.optString('group') === 'foundations')) {
        const path = json.optString('asset_path')
        const fallbackId = removeSuffix(substringAfterLast(path, '/'), '.json')
        const name = ifBlank(ifBlank(json.optString('patient_name', ''), () => json.optString('scenario_name', '')), () => fallbackId)
        const complaint = json.optString('chief_complaint', '')
        loaded.push(practiceCase({
          id: json.optString('id', substringAfterLast(path, '/')),
          title: !ktIsBlank(complaint) ? `${name} - ${complaint}` : name,
          description: ifBlank(ifBlank(json.optString('hpi_details', ''), () => json.optString('setup', '')), () => 'Foundations practice.'),
          jsonContent: '', category: 'encounter', assetPath: path,
        }))
      }
      break
    case 'TEACHBACK':
      for (const json of catalog.filter((it) => it.optString('group') === 'teachback')) {
        const path = json.optString('asset_path')
        loaded.push(practiceCase({
          id: json.optString('id', substringAfterLast(path, '/')),
          title: json.optString('scenario_name', removeSuffix(substringAfterLast(path, '/'), '.json')),
          description: json.optString('setup', 'Teachback scenario.'),
          jsonContent: '', category: 'teachback', assetPath: path,
        }))
      }
      break
    case 'INTERVIEW':
      for (const file of await vm.listAssets('interview_banks')) {
        if (!file.endsWith('.json')) continue
        const jsonStr = await vm.loadAsset(`interview_banks/${file}`)
        for (const scenario of flattenInterviewBank(jsonStr, removeSuffix(file, '.json'))) {
          loaded.push(practiceCase({
            id: scenario.id, title: scenario.title, description: scenario.description, jsonContent: scenario.scenarioJson, category: 'interview',
          }))
        }
      }
      break
    case 'LISTENING': {
      const jsonStr = await vm.loadAsset('listening_drills.json')
      try {
        const drills = new JSONObject(jsonStr).optJSONArray('drills')
        if (drills != null) {
          for (let i = 0; i < drills.length(); i++) {
            const drill = drills.getJSONObject(i)
            listeningDrills.push(drill)
            loaded.push(listeningDrillCase(drill, i))
          }
        }
      } catch {
        // Parse errors → no cards, no error (PRACTICE.md §2.7).
      }
      if (listeningDrills.length > 0) {
        loaded.unshift(practiceCase({
          id: 'adaptive_pick',
          title: '🎲 ' + t('Adaptive pick (recommended)'),
          description: 'Chooses your next drill based on due dates and your weakest skills.',
          jsonContent: '',
          category: 'listening',
        }))
      }
      break
    }
    default:
      break
  }
  return { cases: loaded, listeningDrills }
}

/**
 * One listening drill as a card. Titles use "{Category} · Level N" everywhere, including the
 * adaptive pick (ODDITY PRAC-7 KEEP: the "|" form is never rendered).
 */
export function listeningDrillCase(drill: JSONObject, index: number): PracticeCase {
  return practiceCase({
    id: drill.optString('id', `drill_${index}`),
    title: `${drill.optString('category', 'Listening Drill')} · Level ${drill.optInt('difficulty', 1)}`,
    description: drill.optString('context', 'Listen and extract exact details.'),
    jsonContent: drill.toString(),
    category: 'listening',
  })
}

// ---- §2.4.3 filter pipeline --------------------------------------------------------------------

export interface PracticeFilterState {
  tab: PracticeTabKeyName
  encounterCategory: string | null
  encounterSystem: string | null
  encounterDifficulty: EncounterDifficultyName
  encounterCaseFilter: EncounterCaseFilterName
  encounterSearchQuery: string
  /** The last finished scoring: `{query, scores}` (PracticeScreen.kt:244). */
  encounterSearchResult: { query: string; scores: ReadonlyMap<string, number> }
  communicationTask: string | null
  nursingTask: string | null
  nursingPathway: string | null
}

/** PracticeScreen.kt:1348-1429: specialty → difficulty → saved tag → search (score desc). */
export function visiblePracticeCases(cases: readonly PracticeCase[], f: PracticeFilterState, tags: EncounterCaseTagsByCase): PracticeCase[] {
  let list: PracticeCase[]
  if (f.tab === 'ENCOUNTER' && f.encounterSystem != null) {
    list = cases.filter((it) => it.system === f.encounterSystem)
  } else if (f.tab === 'ENCOUNTER' && f.encounterCategory != null) {
    const allowed = ENCOUNTER_SYSTEM_CATEGORIES.find(([c]) => c === f.encounterCategory)?.[1] ?? []
    list = cases.filter((it) => allowed.includes(it.system))
  } else if (f.tab === 'TEAM_COMMUNICATION' && f.communicationTask != null) {
    list = cases.filter((it) => it.system === f.communicationTask)
  } else if (f.tab === 'NURSING') {
    list = cases.filter((it) => (f.nursingTask == null || it.system === f.nursingTask) && (f.nursingPathway == null || it.tags.includes(f.nursingPathway)))
  } else {
    list = [...cases]
  }
  const requiredDifficulty = EncounterDifficulty[f.encounterDifficulty]
  if (f.tab === 'ENCOUNTER' && requiredDifficulty != null) list = list.filter((it) => it.difficulty === requiredDifficulty)
  const requiredTag = EncounterCaseFilter[f.encounterCaseFilter]
  if (f.tab === 'ENCOUNTER' && requiredTag != null) list = list.filter((it) => tags.get(it.id)?.has(requiredTag) ?? false)
  if (f.tab === 'ENCOUNTER' && !ktIsBlank(f.encounterSearchQuery) && f.encounterSearchResult.query === f.encounterSearchQuery) {
    const scored: Array<[PracticeCase, number]> = []
    for (const c of list) {
      const score = f.encounterSearchResult.scores.get(c.id)
      if (score !== undefined) scored.push([c, score])
    }
    // sortedByDescending is stable: ties keep catalogue order.
    list = scored.sort((a, b) => b[1] - a[1]).map(([c]) => c)
  }
  return list
}

/** `activeFilterCount` (PracticeScreen.kt:443) — the search query does not count. */
export function activeEncounterFilterCount(f: Pick<PracticeFilterState, 'encounterCategory' | 'encounterSystem' | 'encounterDifficulty' | 'encounterCaseFilter'>, accentKey: string, styleKey: string): number {
  return [
    f.encounterCategory != null,
    f.encounterSystem != null,
    f.encounterDifficulty !== 'ALL',
    f.encounterCaseFilter !== 'ALL',
    accentKey !== 'us',
    styleKey !== 'clear',
  ].filter(Boolean).length
}

/** The context label above a card title (PracticeScreen.kt:2443-2457). */
export function practiceCardContextLabel(tab: PracticeTabKeyName, c: PracticeCase, searchQuery: string, t: (k: string) => string): string | null {
  let parts: string[]
  let sep: string
  if (tab === 'ENCOUNTER') {
    parts = [
      c.difficulty.trim().length > 0 ? t(encounterDifficultyLabel(c.difficulty)) : null,
      ENCOUNTER_SYSTEM_LABELS.get(c.system) ?? null,
      !ktIsBlank(searchQuery) && !ktIsBlank(c.diagnosis) ? c.diagnosis : null,
    ].filter((it): it is string => it != null)
    sep = ' • '
  } else if (tab === 'TEAM_COMMUNICATION' || tab === 'NURSING') {
    parts = [
      !ktIsBlank(c.system) ? c.system : null,
      !ktIsBlank(c.difficulty) ? t(encounterDifficultyLabel(c.difficulty)) : null,
    ].filter((it): it is string => it != null)
    sep = ' · '
  } else {
    return null
  }
  const label = parts.join(sep)
  return ktIsBlank(label) ? null : label
}

/** Distinct non-blank team tasks in first-appearance order (PracticeScreen.kt:2301). */
export function teamTasks(cases: readonly PracticeCase[]): string[] {
  const out: string[] = []
  for (const c of cases) if (!ktIsBlank(c.system) && !out.includes(c.system)) out.push(c.system)
  return out
}

export { ktTrim }
