// Port of ui/screens/PracticeModeSelection.kt (pure helpers behind the Practice tab) plus the two
// JSON stampers PracticeScreen.kt applies at start: `withFollowUpPracticeFocus` (:665-678) and
// `withEncounterOptions` (:2600-2609). No React, no DOM.
import { JSONArray, JSONObject, isJsonNull } from '@/lib/orgjson'
import { ktIsBlank, ktTrim } from '@/lib/kt'

/** PracticeModeSelection.kt:12 — one normalized interview scenario rendered as its own card. */
export interface InterviewScenarioOption {
  id: string
  title: string
  description: string
  category: string
  scenarioJson: string
}

const ifBlank = (s: string, fallback: () => string): string => (ktIsBlank(s) ? fallback() : s)

/**
 * `raw[key]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()`: a JSON null or a missing key is "",
 * a number/boolean is its literal text, and an object/array throws like `jsonPrimitive` does.
 */
function primitiveText(raw: JSONObject, key: string): string {
  if (!raw.has(key)) return ''
  const v = raw.opt(key)
  if (v == null || isJsonNull(v)) return ''
  if (v instanceof JSONObject || v instanceof JSONArray) {
    throw new Error(`Element ${key} is not a JsonPrimitive`)
  }
  // Numbers keep their source literal (orgjson remembers it); booleans print as true/false.
  return ktTrim(raw.optString(key))
}

/**
 * PracticeModeSelection.kt:24 — interview asset files are banks, not runnable cases. Flatten a bank
 * and make every scenario self-contained so the prompt never falls back to the first scenario.
 */
export function flattenInterviewBank(bankJson: string, fallbackBankId: string): InterviewScenarioOption[] {
  let root: JSONObject
  try {
    root = new JSONObject(bankJson)
  } catch {
    return []
  }
  const scenarios = root.opt('scenarios')
  if (!(scenarios instanceof JSONArray)) return []
  const bankCategory = ifBlank(fallbackBankId.endsWith('.json') ? fallbackBankId.slice(0, -5) : fallbackBankId, () => 'interview')

  const out: InterviewScenarioOption[] = []
  for (let index = 0; index < scenarios.length(); index++) {
    const raw = scenarios.opt(index)
    if (!(raw instanceof JSONObject)) continue
    const text = (key: string) => primitiveText(raw, key)

    const id = ifBlank(text('id'), () => `${bankCategory}_${index + 1}`)
    const openingQuestion = ifBlank(text('opening_question'), () => 'Tell me about yourself.')
    const title = ifBlank(ifBlank(ifBlank(text('title'), () => text('topic')), () => openingQuestion), () => id)
    const category = ifBlank(text('category'), () => bankCategory)
    const pd = ifBlank(ifBlank(text('pd'), () => text('pd_name')), () => 'Interviewer')
    const program = ifBlank(text('program'), () => 'Interview practice')
    const evalTemplate = ifBlank(text('eval_template'), () => 'residency_interview')
    const pool = raw.opt('follow_up_pool')
    const followUps = pool instanceof JSONArray ? pool : new JSONArray()

    // buildJsonObject over a LinkedHashMap: raw keys first, overrides keep an existing key's slot.
    const normalized = new JSONObject()
    for (const key of raw.keys()) normalized.put(key, raw.opt(key))
    normalized.put('id', id)
    normalized.put('title', title)
    normalized.put('category', category)
    normalized.put('opening_question', openingQuestion)
    normalized.put('follow_up_pool', followUps)
    normalized.put('pd', pd)
    normalized.put('pd_name', pd)
    normalized.put('program', program)
    normalized.put('eval_template', evalTemplate)

    out.push({ id, title, description: `${pd} | ${program} | ${category}`, category, scenarioJson: normalized.toString() })
  }
  return out
}

/** PracticeModeSelection.kt:73 */
export interface SurvivalSessionOptions {
  surpriseMode: boolean
  rapidFire: boolean
  earOnly: boolean
  accent: string
  speechStyle: string
  playbackSpeed: number
  /** "male" / "female" / "" (random across both genders). */
  voiceGenderPreference?: string
}

type CaseMap = Map<string, unknown>

const anyToText = (v: unknown): string => (v == null ? '' : String(v))

/** PracticeModeSelection.kt:87 — add the Survival controls to a composed realization. */
export function applySurvivalSessionOptions(realization: ReadonlyMap<string, unknown>, options: SurvivalSessionOptions): CaseMap {
  const result: CaseMap = new Map(realization)
  const title = ifBlank(anyToText(result.get('title')), () => 'Everyday Reaction Sprint')
  const speed = Math.min(Math.max(options.playbackSpeed, 0.5), 2.5)

  result.set('id', ifBlank(anyToText(result.get('id')), () => 'survival_practice'))
  result.set('title', title)
  result.set('patient_name', title)
  result.set('case_name', title)
  result.set('survival_mode', true)
  result.set('analysis_domain', 'everyday')
  result.set('eval_template', 'survival')
  result.set('surprise_mode', options.surpriseMode)
  result.set('reveal_context_after_first_ai_turn', options.surpriseMode)
  result.set('public_brief_visible_before_start', !options.surpriseMode)
  result.set('rapid_fire', options.rapidFire)
  if (options.rapidFire) result.set('scenario_type', 'rapid_fire')
  result.set('ear_only', options.earOnly)
  result.set('listening_accent', options.accent)
  result.set('speech_style', options.speechStyle)
  result.set('voice_gender_preference', options.voiceGenderPreference ?? '')
  result.set('playback_speed', speed)
  result.set('requested_playback_speed', speed)
  result.set('ai_speaking_pace', speed < 0.9 ? 'slow' : speed > 1.5 ? 'challenge' : speed > 1.15 ? 'fast' : 'natural')
  result.set('kickoff_text', options.rapidFire
    ? 'Start the reaction sprint now with the first question.'
    : '(You are already in the scene together. Open the conversation now with your opening line.)')
  return result
}

/**
 * PracticeModeSelection.kt:137 — mark a composed Survival case as an advanced-beta session and
 * attach its category's scene-transition menu. A rapid-fire sprint is left alone.
 */
export function applyAdvancedBetaOptions(caseMap: ReadonlyMap<string, unknown>, sceneTransitionMenuFor: (category: string) => string): CaseMap {
  if (caseMap.get('scenario_type') != null && String(caseMap.get('scenario_type')) === 'rapid_fire') return new Map(caseMap)
  const result: CaseMap = new Map(caseMap)
  result.set('advanced_beta', true)
  result.set('scene_transition_menu', sceneTransitionMenuFor(anyToText(result.get('category'))))
  return result
}

/** PracticeModeSelection.kt:149 — the scenario shape SurvivalComposer / PromptBuilder recognise. */
export function rapidFireSurvivalFrame(questions: readonly string[]): CaseMap {
  const samples: string[] = []
  for (const q of questions) {
    const t = ktTrim(q)
    if (t.length > 0 && !samples.includes(t)) samples.push(t)
    if (samples.length === 12) break
  }
  return new Map<string, unknown>([
    ['id', 'survival_rapid_fire'],
    ['title', 'Everyday Reaction Sprint'],
    ['category', 'Rapid fire'],
    ['scenario_type', 'rapid_fire'],
    ['question_samples', samples],
    ['opener', samples[0] ?? ''],
    ['followups', samples.slice(1)],
    ['counterpart_role', 'a succession of ordinary people in quick real-life moments'],
    ['public_brief', 'Respond quickly and naturally to short everyday prompts.'],
    ['surprise_reveal', 'A rapid sequence of everyday prompts has started.'],
  ])
}

/**
 * PracticeScreen.kt:665 — records whether the learner opened the sample questions (English-only
 * focus) without exposing any hidden patient data. Invalid JSON is returned unchanged.
 */
export function withFollowUpPracticeFocus(caseJson: string, englishOnly: boolean): string {
  try {
    const root = new JSONObject(caseJson)
    root.put('practice_focus', englishOnly ? 'english_speaking' : 'clinical_and_english')
    const existing = root.optJSONObject('practice_aids')
    const aids = existing ?? new JSONObject()
    if (englishOnly) {
      aids.put('follow_up_english_focus', true)
      aids.put('follow_up_question_plan', true)
    } else {
      aids.remove('follow_up_english_focus')
      aids.remove('follow_up_question_plan')
    }
    root.put('practice_aids', aids)
    return root.toString()
  } catch {
    return caseJson
  }
}

/** PracticeScreen.kt:2600 — stamps the picked accent/delivery style onto an encounter case. */
export function withEncounterOptions(jsonContent: string, accent: string, style: string): string {
  const json = new JSONObject(jsonContent)
  json.put('listening_accent', accent)
  json.put('speech_style', style)
  return json.toString()
}
