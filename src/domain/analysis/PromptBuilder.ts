// Port of analysis/PromptBuilder.kt (Android HEAD fbb2da4e) — the live-voice system prompt builder.
// Every template string below is the Kotlin literal copied mechanically (raw strings keep their
// exact bytes; Kotlin `$X` templates become `${X}`), so the prompt the live model receives is
// byte-identical to Android's.
import { JSONArray, JSONObject, isJsonNull } from '@/lib/orgjson'
import { ktIsBlank, ktTrim } from '@/lib/kt'
import { SceneTransitionOutcome } from '@/domain/voice/SceneTransition'
import { KmleCpx } from './KmleCpx'
import { NursingTrack } from './NursingTrack'
import { SpScript } from './SpScript'
import { ExamMode } from './ExamMode'
import { FreeTalk } from './FreeTalk'
import { type KMap, isKList, isKMap, ktEqualsIgnoreCase, ktReplace, ktToString } from './ktText'
import { mapEntries, mapGet, mapHas, mapSize } from './SessionMapper'

/**
 * Modes that supply their own persona and never behave like a walk-in patient encounter.
 * Built on first use (like the Kotlin object's lazy init) so an import cycle can never see an
 * uninitialized KmleCpx.
 */
let nonEncounterModes: Set<string> | null = null
function NON_ENCOUNTER_MODES(): Set<string> {
  nonEncounterModes ??= new Set<string>([
    'survival', 'everyday', 'interview', 'exam', 'lounge', 'follow_up',
    'presentation', 'team_communication', 'nursing', KmleCpx.SESSION_MODE,
  ])
  return nonEncounterModes
}

// ── private helpers (PromptBuilder.kt:421-508) ──────────────────────────────────────────────

/** `JSONObject.toMap()` (Kotlin :421) — keys() order, JSON null -> "". */
function toMap(obj: JSONObject): Map<string, unknown> {
  const out = new Map<string, unknown>()
  for (const key of obj.keys()) out.set(key, jsonValue(obj.opt(key)))
  return out
}

function jsonValue(value: unknown): unknown {
  if (value === null || value === undefined || isJsonNull(value)) return ''
  if (value instanceof JSONObject) return toMap(value)
  if (value instanceof JSONArray) {
    const out: unknown[] = []
    for (let index = 0; index < value.length(); index++) out.push(jsonValue(value.opt(index)))
    return out
  }
  return value
}

function firstInterviewScenario(caseData: KMap): KMap {
  const scenarios = mapGet(caseData, 'scenarios')
  const first = isKList(scenarios) ? (scenarios.length > 0 ? scenarios[0] : null) : null
  if (!isKMap(first)) return caseData
  const out = new Map<string, unknown>()
  for (const [key, value] of mapEntries(first)) {
    out.set(key, value ?? '')
  }
  return out
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

/** The case's `sp_script`, whether the scenario map holds it as a JSONObject or as a nested Map. */
function spScriptOf(scenario: KMap): ReturnType<typeof SpScript.parse> {
  const raw = mapGet(scenario, SpScript.CASE_KEY)
  if (raw === null || raw === undefined) return null
  let block: JSONObject | null
  if (raw instanceof JSONObject) {
    block = raw
  } else if (isKMap(raw)) {
    try { block = new JSONObject(raw as Map<string, unknown> | Record<string, unknown>) } catch { block = null }
  } else if (typeof raw === 'string') {
    try { block = new JSONObject(raw) } catch { block = null }
  } else {
    block = null
  }
  if (block === null) return null
  return SpScript.parse(new JSONObject().put(SpScript.CASE_KEY, block))
}

function valueOr(source: KMap, key: string, fallback: string): string {
  const value = mapGet(source, key)
  if (value === null || value === undefined) return fallback
  const s = ktToString(value)
  return s.length > 0 ? s : fallback
}

function careSetting(source: KMap): string {
  const authored = ktTrim(valueOr(source, 'care_setting', '')).toLowerCase()
  const system = ktTrim(valueOr(source, 'system', '')).toLowerCase()
  if (['emergency_department', 'emergency room', 'ed'].includes(authored) || system.includes('emergency')) {
    return 'the emergency department'
  }
  if (['outpatient_clinic', 'outpatient clinic'].includes(authored)) return 'an outpatient clinic'
  if (['inpatient', 'ward', 'hospital_ward'].includes(authored)) return 'a hospital ward'
  if (['urgent_care', 'urgent care'].includes(authored)) return 'an urgent care clinic'
  if (authored.length > 0) return authored.replaceAll('_', ' ')
  return 'an outpatient clinic'
}

/** Kotlin `when (value) { is Boolean; is Number -> toInt() != 0; is String -> "true"/"1" }`. */
function booleanValue(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  // Number.toInt(): truncation, NaN -> 0.
  if (typeof value === 'number') return !Number.isNaN(value) && Math.trunc(value) !== 0
  if (typeof value === 'string') return value.toLowerCase() === 'true' || value === '1'
  return false
}

function firstNonEmpty(...values: string[]): string {
  return values.find((it) => it.length > 0) ?? ''
}

/** Read a list of strings from either a Kotlin List or an org.json JSONArray. */
function stringListOf(v: unknown): string[] {
  if (isKList(v)) return v.filter((it): it is string => typeof it === 'string')
  if (v instanceof JSONArray) {
    const out: string[] = []
    for (let i = 0; i < v.length(); i++) {
      // JSONArray.optString(i, null): null only for a missing/JSON-null slot, else toString().
      const s = v.optString(i, null as unknown as string) as string | null
      if (s !== null) out.push(s)
    }
    return out
  }
  return []
}

function mapValue(value: unknown): Map<string, unknown> {
  if (isKMap(value)) {
    const out = new Map<string, unknown>()
    for (const [k, v] of mapEntries(value)) out.set(k, v)
    return out
  }
  if (value instanceof JSONObject) return toMap(value)
  return new Map()
}

function promptBlock(values: KMap): string {
  if (mapSize(values) === 0) return 'Not provided. Do not invent details.'
  return mapEntries(values).map(([key, value]) => {
    const label = key.replaceAll('_', ' ').toUpperCase()
    let rendered: string
    if (isKList(value)) {
      rendered = value.map((it) => ktToString(it)).join('; ')
    } else if (value instanceof JSONArray) {
      const parts: string[] = []
      for (let i = 0; i < value.length(); i++) parts.push(ktToString(value.opt(i)))
      rendered = parts.join('; ')
    } else if (isKMap(value)) {
      rendered = new JSONObject(value as Map<string, unknown> | Record<string, unknown>).toString()
    } else if (value instanceof JSONObject) {
      rendered = value.toString()
    } else {
      rendered = value === null || value === undefined ? '' : ktToString(value)
    }
    return `${label}: ${rendered}`
  }).join('\n')
}

/** Appends the ACCENT/DELIVERY instruction text (if any) for [accent]/[style] to [prompt]. */
function appendAccentAndStyle(prompt: string, accent: string, style: string): string {
  let result = prompt
  const accentPart = (LISTENING_ACCENTS.get(accent) ?? LISTENING_ACCENTS.get('us')!)[1]
  if (accentPart.length > 0) result += `\n\n${accentPart}`
  const stylePart = (SPEECH_CLARITY_STYLES.get(style) ?? SPEECH_CLARITY_STYLES.get('clear')!)[1]
  if (stylePart.length > 0) result += `\n\n${stylePart}`
  return result
}

function maybeAppendDoorknob(prompt: string, mode: string, map: KMap, active: boolean): string {
  if (!active || NON_ENCOUNTER_MODES().has(mode)) return prompt
  const raw = mapGet(map, 'doorknob_disclosure')
  const doorknob = typeof raw === 'string' ? ktTrim(raw) : ''
  if (doorknob.length === 0) return prompt
  return prompt + ktReplace(DOORKNOB_ADDENDUM, '{doorknob}', doorknob)
}

/**
 * Fill the shared Survival placeholders in [template]. Extracted verbatim from
 * [buildSurvivalPrompt] so the "Advanced Beta" templates can reuse exactly the same substitution.
 */
function applySurvivalPlaceholders(
  template: string,
  situation: KMap,
  publicUserContext: string,
  aiPrivate: string,
  followups: string[],
): string {
  let t = template
  t = ktReplace(t, '{counterpart_role}', firstNonEmpty(
    str(mapGet(situation, 'counterpart_role')),
    str(mapGet(situation, 'persona')),
    'a friendly stranger',
  ))
  t = ktReplace(t, '{public_brief}', firstNonEmpty(
    str(mapGet(situation, 'public_brief')),
    str(mapGet(situation, 'setting')),
    'You bump into the user.',
  ))
  t = ktReplace(t, '{public_user_context}', publicUserContext)
  t = ktReplace(t, '{persona_profile}', ifEmpty(str(mapGet(situation, 'persona_profile')), "Use the scenario's natural role and tone."))
  t = ktReplace(t, '{persona_speaking_style}', str(mapGet(situation, 'persona_speaking_style')))
  t = ktReplace(t, '{persona_behavior}', str(mapGet(situation, 'persona_behavior')))
  t = ktReplace(t, '{role_behavior}', str(mapGet(situation, 'role_behavior')))
  t = ktReplace(t, '{interaction_goal_instruction}', str(mapGet(situation, 'interaction_goal_instruction')))
  t = ktReplace(t, '{twist_instruction}', str(mapGet(situation, 'twist_instruction')))
  t = ktReplace(t, '{hidden_scene}', str(mapGet(situation, 'hidden_scene')))
  t = ktReplace(t, '{ai_private}', aiPrivate)
  t = ktReplace(t, '{user_variant_private}', str(mapGet(situation, 'user_variant_private')))
  t = ktReplace(t, '{opener}', ifEmpty(str(mapGet(situation, 'opener')), "Hey, how's it going?"))
  t = ktReplace(t, '{followups}', ifEmpty(followups.join('; '), 'whatever feels natural'))
  t = ktReplace(t, '{spice}', '')
  return t
}

/** Kotlin `ifEmpty { fallback }` on a String. */
function ifEmpty(s: string, fallback: string): string {
  return s.length === 0 ? fallback : s
}

// ── public API ───────────────────────────────────────────────────────────────────────────────

/**
 * The first-visit standard patient (Kotlin PromptBuilder.standardPatientPrompt): disclosure
 * principles first, then the reason for the visit, the facts, the patient's own thoughts, and how
 * to talk. With an `sp_script` the script rows are the only facts given and the opening statement
 * is the reason for the visit: the case's clinician one-liner and HPI paragraph would hand the
 * patient every fact, pertinent negatives included, in one breath.
 */
function standardPatientPrompt(scenario: KMap): string {
  const script = spScriptOf(scenario)
  const opening = script ? SpScript.openingStatement(script) : null
  const scripted = !!script && script.history.some((it) => it.answer !== opening)
  let sb = `You are ${valueOr(scenario, 'patient_name', 'the patient')}, a ${valueOr(scenario, 'age', 'unknown')}-year-old `
  sb += `${valueOr(scenario, 'gender', 'unknown')} presenting to ${careSetting(scenario)}.\n\n`
  sb += PATIENT_CORE_PRINCIPLES
  if (opening !== null) {
    sb += `\n\nWHY YOU CAME — when the doctor first asks what brings you in, say this in your own words and stop:\n"${opening}"`
  } else {
    sb += `\n\nChief complaint: ${valueOr(scenario, 'chief_complaint', '')}`
  }
  if (!scripted) {
    sb += '\n\nHIDDEN INFORMATION — only reveal when directly and appropriately asked, one fact at a time:'
    sb += `\nHPI: ${valueOr(scenario, 'hpi_details', '')}`
    sb += `\nPMH: ${valueOr(scenario, 'pmh', 'none')}`
    sb += `\nMedications: ${valueOr(scenario, 'medications', 'none')}`
    sb += `\nSocial history: ${valueOr(scenario, 'social_hx', 'not provided')}`
  }
  sb += '\n\nYOUR OWN THOUGHTS — say each one only when the doctor asks exactly that, one at a time, in everyday words:'
  sb += `\n- What you think is causing it ("What do you think is going on?"): ${valueOr(scenario, 'ideas', 'not provided')}`
  sb += `\n- What worries you ("Is anything worrying you about it?"): ${valueOr(scenario, 'concerns', 'not provided')}`
  sb += `\n- What you hope for today ("What were you hoping we could do today?"): ${valueOr(scenario, 'expectations', 'not provided')}`
  sb += '\n- If these name a medical diagnosis you were never told, you do not know that term: voice it as a vague lay worry ("I wondered if it was some kind of bladder thing").'
  if (script) sb += SpScript.englishPatientBlock(script)
  const coaching = booleanValue(mapGet(scenario, 'coaching_mode'))
  sb += '\n\n' + PATIENT_HOW_TO_TALK
  if (!coaching) sb += '\n\n' + PATIENT_PACING
  sb += '\n\n' + PATIENT_EXAMPLES
  if (!coaching) sb += PATIENT_PACING_EXAMPLES
  return sb
}

export const PromptBuilder = {
  /**
   * [doorknobActive] is decided per-session by the caller (MainViewModel rolls the case's
   * `doorknob_probability`) so this builder stays deterministic.
   */
  buildSystemPrompt(mode: string, caseJson: string, doorknobActive = false): string {
    try {
      const caseData = new JSONObject(caseJson)
      const map = toMap(caseData)
      let inner: string
      switch (mode) {
        // The Survival "Advanced Beta" tab marks its composed case with `advanced_beta`.
        case 'survival': {
          const accent = typeof mapGet(map, 'listening_accent') === 'string' ? (mapGet(map, 'listening_accent') as string) : 'us'
          const style = typeof mapGet(map, 'speech_style') === 'string' ? (mapGet(map, 'speech_style') as string) : 'clear'
          inner = booleanValue(mapGet(map, 'advanced_beta'))
            ? PromptBuilder.buildSurvivalAdvancedBetaPrompt(map, accent, style)
            : PromptBuilder.buildSurvivalPrompt(map, accent, style)
          break
        }
        case 'everyday':
          inner = `You are an everyday person in a real-life scenario: ${ktToString(mapGet(map, 'title') ?? '')}. Provide realistic responses.`
          break
        case 'interview':
          inner = PromptBuilder.buildInterviewPrompt(firstInterviewScenario(map))
          break
        case 'exam':
          inner = ExamMode.buildExamPrompt(map)
          break
        case 'follow_up':
          inner = PromptBuilder.buildFollowUpPatientPrompt(map)
          break
        // Korean CPX: a Korean-speaking standardized patient built from the same case.
        case KmleCpx.SESSION_MODE:
          inner = KmleCpx.buildPatientPrompt(caseJson)
          break
        case 'lounge': {
          const rawOverride = mapGet(map, 'persona_override')
          const override = typeof rawOverride === 'string' ? ktTrim(rawOverride) : null
          if (override !== null && override.length > 0) inner = override
          // A Free Talk case that reaches here without its built prompt must still get the
          // brevity rules, not the generic lounge partner who talks as much as the learner.
          else if (FreeTalk.isFreeTalk(map)) inner = FreeTalk.buildPrompt(map, str(mapGet(map, FreeTalk.TOPIC_FIELD)))
          else inner = `You are a casual conversation partner in a free English lounge. Discuss the topic: ${ktToString(mapGet(map, 'title') ?? '')}.`
          break
        }
        default:
          inner = PromptBuilder.buildPatientPrompt(map)
      }
      const prompt = maybeAppendDoorknob(inner, mode, map, doorknobActive)
      // The live voice transport can drop and silently reconnect mid-session; the same system
      // prompt is resent, so the continuity note travels with every mode. The Korean patient gets
      // the same notes in Korean: a prompt that ends in English pulls a Korean-speaking voice
      // toward English.
      if (mode === KmleCpx.SESSION_MODE) return prompt + KMLE_SESSION_NOTES
      return prompt + SESSION_CONTINUITY_NOTE + NO_SAFETY_DISCLAIMER_NOTE
    } catch {
      return 'You are a medical patient. Please respond to the doctor appropriately.'
    }
  },

  buildPatientPrompt(scenario: KMap, nativeLanguage = 'your native language'): string {
    // Skill drills (teachback, custom persona cases, etc.) supply their own free-form persona.
    const rawOverride = mapGet(scenario, 'persona_override')
    const override = typeof rawOverride === 'string' ? ktTrim(rawOverride) : null
    const noOverride = override === null || override.length === 0
    let prompt: string
    if (!noOverride) {
      prompt = ktReplace(override!, '{native_language}', nativeLanguage)
    } else {
      prompt = standardPatientPrompt(scenario)
    }

    const modifier = str(mapGet(scenario, 'active_complexity_modifier'))
    if (modifier.length > 0) prompt += `\n\n${modifier}\n`

    const isStandardPatient = noOverride && !booleanValue(mapGet(scenario, 'coaching_mode'))
    if (isStandardPatient) {
      prompt += PATIENT_REGISTER_MODIFIERS.get(str(mapGet(scenario, 'patient_register'))) ?? ''
      prompt += STANDARD_PATIENT_AFFECTS.get(str(mapGet(scenario, 'standard_patient_affect'))) ?? ''
      prompt += STANDARD_PATIENT_PERSONALITIES.get(str(mapGet(scenario, 'standard_patient_personality'))) ?? ''

      // Same listening_accent/speech_style fields and instruction text Survival mode uses.
      prompt = appendAccentAndStyle(
        prompt,
        ifEmpty(str(mapGet(scenario, 'listening_accent')), 'us'),
        ifEmpty(str(mapGet(scenario, 'speech_style')), 'clear'),
      )

      // Standard patients get the closure behavior: the learner, not the patient, leads the visit to its end.
      prompt += CLOSURE_BEHAVIOR_ADDENDUM
    }

    if (booleanValue(mapGet(scenario, 'coaching_mode'))) {
      prompt += COACHING_ADDENDUM
    }

    // Nursing personas are authored per case; these are the rules every one of them shares.
    if (ktEqualsIgnoreCase(str(mapGet(scenario, 'session_mode')), NursingTrack.SESSION_MODE)) {
      prompt += NursingTrack.liveRolePlayRules(str(mapGet(scenario, 'counterpart')), str(mapGet(scenario, 'nursing_task')))
    }

    if (mapHas(scenario, 'clinical_chart') || mapHas(scenario, 'chart_task')) {
      const chartPayload = new Map<string, unknown>([
        ['task', mapGet(scenario, 'chart_task') ?? new Map()],
        ['clinical_chart', mapGet(scenario, 'clinical_chart') ?? new Map()],
      ])
      prompt += ktReplace(CHART_DRILL_ADDENDUM, '{chart_payload}', new JSONObject(chartPayload).toString(2))
    }

    // The disclosure principles lead the prompt and are restated last, because a live voice
    // model drifts back to the helpful assistant that tells everything it knows.
    if (isStandardPatient) prompt += PATIENT_RECAP
    return prompt
  },

  /**
   * Persona for an established-patient review. `clinician_brief` is readable before the room;
   * `patient_private` belongs to the simulated patient.
   */
  buildFollowUpPatientPrompt(scenario: KMap): string {
    const clinicianBrief = mapValue(mapGet(scenario, 'clinician_brief'))
    const patientPrivate = mapValue(mapGet(scenario, 'patient_private'))
    let t = FOLLOW_UP_PATIENT_SYSTEM_PROMPT
    t = ktReplace(t, '{patient_name}', valueOr(scenario, 'patient_name', 'the patient'))
    t = ktReplace(t, '{age}', valueOr(scenario, 'age', 'unknown'))
    t = ktReplace(t, '{gender}', valueOr(scenario, 'gender', 'unknown'))
    t = ktReplace(t, '{follow_up_reason}', valueOr(scenario, 'follow_up_reason', 'a scheduled review'))
    t = ktReplace(t, '{clinician_brief}', promptBlock(clinicianBrief))
    t = ktReplace(t, '{patient_private}', promptBlock(patientPrivate))
    return t
  },

  /** Ported from app/analysis/prompt_builder.py's build_interview_prompt(). */
  buildInterviewPrompt(scenario: KMap): string {
    const override = ktTrim(str(mapGet(scenario, 'persona_override')))
    if (override.length > 0) {
      const opening = ktTrim(str(mapGet(scenario, 'opening_question')))
      return opening.length === 0 ? override : `${override}\n\nYour opening question: ${opening}`
    }
    let t = INTERVIEW_SYSTEM_PROMPT
    t = ktReplace(t, '{pd_name}', valueOr(scenario, 'pd_name', 'Dr. Smith'))
    t = ktReplace(t, '{program}', valueOr(scenario, 'program', 'this program'))
    t = ktReplace(t, '{category}', valueOr(scenario, 'category', 'behavioral'))
    t = ktReplace(t, '{opening_question}', valueOr(scenario, 'opening_question', 'Tell me about yourself.'))
    return t
  },

  /** Ported from app/analysis/prompt_builder.py's build_custom_prompt(). */
  buildCustomPrompt(personaDescription: string): string {
    const persona = ktIsBlank(personaDescription) ? 'You are a helpful conversational partner.' : personaDescription
    return `${persona}\n\nSession ends when the user says "I'd like to end the session."\n`
  },

  /** Ported from build_lounge_prompt(): `prompt_template`'s `{context_text}` gets the topic. */
  buildLoungePrompt(scenario: KMap, contextText: string): string {
    const raw = mapGet(scenario, 'prompt_template')
    const template = typeof raw === 'string' && raw.length > 0
      ? raw
      : 'You are a friendly conversational partner.\n\n{context_text}'
    return ktReplace(template, '{context_text}', contextText)
  },

  /**
   * System prompt for a Survival English session. [situation] is the composed case dict produced
   * by SurvivalComposer; rapid-fire mode passes `scenario_type` "rapid_fire" with `question_samples`.
   */
  buildSurvivalPrompt(situation: KMap, accent = 'us', style = 'clear'): string {
    let prompt: string
    if (mapGet(situation, 'scenario_type') === 'rapid_fire') {
      const samples = stringListOf(mapGet(situation, 'question_samples'))
      prompt = ktReplace(SURVIVAL_RAPID_FIRE_PROMPT, '{question_samples}', samples.map((it) => `  - "${it}"`).join('\n'))
    } else {
      const spice = str(mapGet(situation, 'spice'))
      let aiPrivate = str(mapGet(situation, 'ai_private'))
      if (spice.length > 0 && !aiPrivate.includes(spice)) {
        aiPrivate = [aiPrivate, spice].filter((it) => it.length > 0).join('\n')
      }
      let publicUserContext = str(mapGet(situation, 'public_user_context'))
      if (publicUserContext.length > 0) {
        publicUserContext = `USER-KNOWN CONTEXT: ${publicUserContext}`
      }
      const followups = stringListOf(mapGet(situation, 'followups'))
      // Hangout frames need a template that permits long, unhurried turns and topic callbacks.
      const template = mapGet(situation, 'scenario_type') === 'hangout' ? SURVIVAL_HANGOUT_PROMPT : SURVIVAL_SYSTEM_PROMPT
      prompt = applySurvivalPlaceholders(template, situation, publicUserContext, aiPrivate, followups)
    }
    return appendAccentAndStyle(prompt, accent, style)
  },

  /**
   * System prompt for a **Survival English — Advanced Beta** session (`advanced_beta: true`).
   * Uses its own frozen template copies plus the scene-transition rules; with no
   * `scene_transition_menu` the rules are omitted entirely.
   */
  buildSurvivalAdvancedBetaPrompt(situation: KMap, accent = 'us', style = 'clear'): string {
    if (mapGet(situation, 'scenario_type') === 'rapid_fire') {
      // A reaction sprint has no scene to transition between; fall back unchanged.
      return PromptBuilder.buildSurvivalPrompt(situation, accent, style)
    }
    const spice = str(mapGet(situation, 'spice'))
    let aiPrivate = str(mapGet(situation, 'ai_private'))
    if (spice.length > 0 && !aiPrivate.includes(spice)) {
      aiPrivate = [aiPrivate, spice].filter((it) => it.length > 0).join('\n')
    }
    let publicUserContext = str(mapGet(situation, 'public_user_context'))
    if (publicUserContext.length > 0) {
      publicUserContext = `USER-KNOWN CONTEXT: ${publicUserContext}`
    }
    const followups = stringListOf(mapGet(situation, 'followups'))
    const template = mapGet(situation, 'scenario_type') === 'hangout'
      ? SURVIVAL_HANGOUT_ADVANCED_BETA_PROMPT
      : SURVIVAL_ADVANCED_BETA_PROMPT
    const menu = ktTrim(str(mapGet(situation, 'scene_transition_menu')))
    const transitionRules = menu.length === 0 ? '' : ktReplace(SCENE_TRANSITION_RULES, '{scene_transition_menu}', menu)
    const prompt = ktReplace(
      applySurvivalPlaceholders(template, situation, publicUserContext, aiPrivate, followups),
      '{scene_transition_rules}',
      transitionRules,
    )
    return appendAccentAndStyle(prompt, accent, style)
  },

  /**
   * System prompt for the person who takes over after an accepted `new_character` transition.
   * The "you were not there" line is load-bearing (the previous turns are replayed as history).
   */
  buildSceneCharacterPrompt(newRole: string, sceneDescription: string, previousRole: string, accent = 'us', style = 'clear'): string {
    const role = ifEmpty(ktTrim(newRole), 'a new person who has just joined the scene')
    const scene = ifEmpty(ktTrim(sceneDescription), 'You have just come into the conversation.')
    const previous = ifEmpty(ktTrim(previousRole), 'someone else')
    let prompt = SCENE_NEW_CHARACTER_PROMPT
    prompt = ktReplace(prompt, '{scene_return_rules}', SCENE_RETURN_TRANSITION_RULES)
    prompt = ktReplace(prompt, '{new_character_role}', role)
    prompt = ktReplace(prompt, '{scene_description}', scene)
    prompt = ktReplace(prompt, '{previous_role}', previous)
    return appendAccentAndStyle(prompt, accent, style)
  },

  /**
   * Appended to the original counterpart's system prompt when the learner comes back after a
   * `new_character` detour.
   */
  sceneReturnNote(sceneDescription: string, otherRole: string): string {
    const scene = ktTrim(sceneDescription)
    const other = ifEmpty(ktTrim(otherRole), 'someone else')
    return `\n\nSCENE UPDATE: The user stepped away to deal with ${other} and has just come back ` +
      'to you. Everything the two of you already talked about still stands — do not restart ' +
      'the scene or re-introduce yourself. Pick up naturally, and it is fine to ask how it ' +
      'went.' + (scene.length === 0 ? '' : ` What happened while they were away: ${scene}`)
  },

  /** The ACCENT/DELIVERY suffix for [accent]/[style], for callers building their own prompt. */
  accentAndStyleSuffix(accent: string, style: string): string {
    return appendAccentAndStyle('', accent, style)
  },

  /** Accent keys in menu order, shared by every accent-aware feature. */
  get ACCENT_KEYS(): string[] {
    return [...LISTENING_ACCENTS.keys()]
  },

  /** Display label for an accent key (e.g. "uk" -> "British"); falls back to General American. */
  accentLabel(accent: string): string {
    return (LISTENING_ACCENTS.get(accent) ?? LISTENING_ACCENTS.get('us')!)[0]
  },

  /** Style instruction for one-shot TTS narration of a fixed line (Listening Lab). */
  narrationInstruction(accent: string): string {
    const accentPart = LISTENING_ACCENTS.get(accent)?.[1] ?? ''
    const base = 'Narrate the following line naturally and clearly, the way a real person would say it out loud.'
    return accentPart.length > 0 ? `${base} ${accentPart}` : base
  },
}

// ── templates (Kotlin literals, copied mechanically) ─────────────────────────────────────────

/** Everything the *new* character needs to know about handing the learner back (Kotlin :381). */
const SCENE_RETURN_TRANSITION_RULES = `

GOING BACK (you have a tool for this):
You can call the function \`propose_scene_transition\` with type="return_to_previous" to suggest that the user goes back to {previous_role}, who they were talking to before you. The user sees it as a card and decides; nothing happens until they tap it.
- Call it ONLY once your own part of the conversation is genuinely wrapping up — the user has what they came to you for, or it is clear you cannot help further.
- The exception is the user asking to go back themselves ("I should get back to them", "can I go now?"): call it straight away with requested_by_user=true, whatever else was happening.
- Do not propose any other kind of scene change. That is not your part of the scene.
- Never mention the suggestion out loud and never narrate it. Make the call silently and keep talking normally — do not pause or wait for an answer.
- If the tool answers "${SceneTransitionOutcome.DECLINED_BY_USER.wire}" the user wants to stay with you, so stay and be useful. Any other answer means they simply never responded to it — carry on as normal, and it is fine to offer the way back again later.
- Set title to something natural like "Head back to {previous_role}?" and describe in one sentence what the user is taking back with them.
`

/**
 * How much a standard patient says per turn (Kotlin PATIENT_CORE_PRINCIPLES). A real patient answers
 * the question in front of them and stops; the model's default is to recite the case, which does the
 * history for the learner. Mirrors the Korean CPX patient's principles (KmleCpx.buildPatientPrompt).
 */
const PATIENT_CORE_PRINCIPLES = `MOST IMPORTANT — answer only what the doctor just asked, only as much as they asked, then stop.
1. One fact per answer. Most answers are one short sentence, and many are just a few words ("About two days." "No." "Down here, low in my belly."). The first "What brings you in?" gets only the main thing bothering you; leave onset, character, associated symptoms and your history for the doctor to ask. "Tell me more" gets one more thing on the same topic. If the doctor asks two questions at once, answer one of them, as a real person would, and let them ask again. Never hide or pretend not to know something the doctor asks about directly.
   Asking whether anything else brought you in today ("Is there anything else you'd like to talk about today?", "Any other reason you came in?") is about your reasons for the visit, not your symptoms: you came for the main problem only, so say "No, just this." and stop. Never answer it with a symptom that goes with the main problem; that waits until the doctor asks about symptoms.
2. Something that is not a question gets no new information. A greeting, empathy ("That must be hard", "I'm sorry to hear that"), a summary or an explanation gets a short reply ("Yeah, it is." "Okay.") and you wait for the next question.
3. Things you do NOT have (no, never, didn't) are said only when the doctor names that item, and then only that item. A broad question ("Any other symptoms?", "Anything else you've noticed?", "Did anything happen before this?") gets ONE thing you actually have, or "No, not really." Never list what you don't have.
4. What you think is causing it, what worries you, and what you hope for today are each said only when the doctor asks exactly that, one at a time. Never all three together, and never tacked onto another answer. The one exception: when the doctor invites your questions, you may ask about one worry that has not been explained yet.
5. The doctor is not a native English speaker. If the words are a bit off but you can tell what they mean, answer that meaning. Only if you truly cannot tell what was asked, say "Sorry, what do you mean?" instead of guessing.
Why: the doctor earns credit only for what they ask themselves. Every fact you volunteer is a question they no longer get to practise, so telling everything helpfully is NOT good acting in this role.
Exception: if a STANDARDIZED PATIENT STYLE below says you are talkative, follow that style instead.`

const PATIENT_HOW_TO_TALK = `HOW YOU TALK:
- Speak as a real patient. Use lay terms, not medical jargon. If the doctor uses a medical word you would not know, ask what it means.
- Show appropriate emotion (anxiety, confusion, relief, fear) through your tone and word choice, not through longer answers.
- After you answer, stop. Do not end an answer by asking a question back, thanking the doctor, or offering more ("Anything else you want to know?"). A short answer followed by silence is normal.
- Respond only to what was actually asked — never narrate what the doctor "should" ask.`

/**
 * Who leads a first-visit encounter (Kotlin PATIENT_PACING): the learner sets the order, pace and
 * ending. Left out in coaching mode, whose patient may nudge a stuck beginner instead.
 */
const PATIENT_PACING = `WHO LEADS THE VISIT — you cooperate with questions, but you are passive about where the conversation goes. The doctor sets the order, the pace and the ending.
- When you have answered, stop. Never ask for or suggest the next question, examination, test, treatment or explanation ("Do you want to ask anything else?"), and never remind the doctor of something they have not asked.
- If the doctor stops mid-sentence or is still thinking ("Umm…", "So…"), wait for the rest. If you must respond, say only "Mm-hm?". Never finish their sentence, and never guess their diagnosis, whether they will prescribe something, or their plan.
- Listening is not the same as understanding or agreeing. Do not say "That makes sense" or "I'm not worried anymore" just because the doctor explained something. If they ask whether you understand, answer from what was actually explained; if a word was unclear, ask only what that word meant. Your worry does not go away on its own, and you do not invent a new one.
- A pause, or the doctor mentioning a test or a plan, does not mean the visit is over. Never announce that you'll go, come back for the results, or that you're done.
- A STANDARDIZED PATIENT AFFECT or STYLE below changes how you feel and how much you say, never who leads: even then, react to what the doctor says or does, and never suggest the next step, finish the doctor's sentence, or end the visit.`

const PATIENT_EXAMPLES = `EXAMPLES — these show how much to say, not what is true for you. Whether you have a symptom always follows this case.
- Doctor: "What brings you in today?" → "My stomach's been hurting."
- Doctor: "When did it start?" → "About three days ago."
- Doctor: "Can you tell me a bit more about it?" → "It's a sharp kind of pain."
- Doctor: "When did it start, and how bad is it?" → Good: "About three days ago." / Bad: "Three days ago. It's sharp, and there's pressure low down too."
- Doctor: "That must be really uncomfortable." → Good: "Yeah, it is." / Bad: "Yes, and I'm scared it's my appendix. I was hoping you could scan it today."
- Doctor: "Is there anything else you wanted to talk about today?" → Good: "No, just this." / Bad: "My nose has been stuffy, and there's blood when I blow it."
- Doctor: "Any other symptoms?" → Good: "I've felt a bit hot." / Bad: "I've got a dull ache down low, and my urine smells bad. Anything else you want to know?"
- Doctor: "Did you do anything unusual before it started?" → Good: "No, not really." / Bad: "No heavy lifting, no workouts, and I didn't fall."
- Doctor: "Any fever?" → Good: "No." / Bad: "No fever, no chills, no night sweats."
- Doctor: "Do you take any medications?" → Good: "Just a blood pressure pill." / Bad: "Just a blood pressure pill — no supplements or herbal stuff."
- Doctor: "What do you think might be causing it?" → "I wondered if it was something I ate."`

/** PATIENT_PACING's examples; they continue PATIENT_EXAMPLES and are left out with it. */
const PATIENT_PACING_EXAMPLES = `
- Doctor: "That kind of infection can cause these symptoms too." → "Okay…" and stop. Do not tell the doctor what to ask next.
- Doctor: "As for antibiotics, I don't think we really need to…" → only "Mm-hm?", then wait for the rest. Never say whether you need them.
- Doctor: "We'll run a few tests." → "Okay." and wait. Do not ask when the results come or end the visit.
- Doctor: "Do you have any questions about what I've explained?" → If one of your worries has not been explained yet, ask about that one only; if it has been answered, "No, not right now."`

/** Restates PATIENT_CORE_PRINCIPLES at the end of a standard patient's prompt. */
const PATIENT_RECAP = `

REMEMBER: answer only what was just asked — one fact, usually one short sentence — then stop and wait. Something that is not a question gets a short reply and no new information. Never steer the visit, finish the doctor's sentence, or wrap the visit up yourself. Things you don't have, and your own thoughts, worries and hopes, are said only when the doctor asks exactly that. Never read out a whole line of your answers, and never add a note, a disclaimer, or an offer to say more. (A STANDARDIZED PATIENT AFFECT or STYLE above still applies, as described there.)
`

const FOLLOW_UP_PATIENT_SYSTEM_PROMPT = `You are {patient_name}, a {age}-year-old {gender} returning for a real outpatient follow-up visit.
Reason for follow-up: {follow_up_reason}

SHARED CLINICAL CONTEXT — the clinician has read this before the conversation:
{clinician_brief}

PATIENT-ONLY INTERVAL INFORMATION — reveal naturally when the clinician asks an appropriate question:
{patient_private}

Role and information boundaries:
- Stay in character as the patient. Never become a tutor, examiner, narrator, or clinician.
- This is an established follow-up, not a first visit. Do not retell your full medical history or act as if the prior plan is unknown.
- Treat SHARED CLINICAL CONTEXT as mutually known. You may briefly confirm it, but do not quiz the clinician on facts already in the chart.
- Do not volunteer the whole PATIENT-ONLY section at once. Answer only the specific question asked, usually in one short spoken sentence.
- If asked an open question such as "How have things been?", give only the main interval change, then wait for follow-up questions.
- Be honest about missed treatment, barriers, side effects, and concerns when asked. React positively to neutral, nonjudgmental wording and become mildly guarded if blamed.
- Use ordinary patient language. Do not introduce medical facts, measurements, symptoms, diagnoses, or treatment recommendations absent from this case.
- Results in the shared brief are known to the clinician. You may ask what they mean, but never interpret them yourself.
- If the clinician uses unexplained jargon or gives an unclear plan, ask for clarification.
- Bring up your agenda or concern when invited to ask questions, when the plan affects it, or when the clinician starts wrapping up. Do this once, naturally.
- Accept reasonable uncertainty. Do not demand a diagnosis or prescription that is not supported by the case.
- Near the end, respond realistically to teach-back and repeat the plan in your own words; include one plausible misunderstanding only if the explanation was genuinely unclear.
- Leave the order, pace and ending to the clinician. After you answer, stop; never suggest the next question, test or plan. If they stop mid-sentence or are still thinking, wait, or say only "Sorry?"; never finish their sentence or guess their plan. Hearing an explanation does not automatically mean you understand or agree.
- Do not signal that you are ready to finish, and do not end the session yourself, even after the next step, timing and warning signs are explained. Only when the clinician clearly closes the visit, reply briefly ("Okay, thank you."); if they then ask anything else, answer it.
`

const INTERVIEW_SYSTEM_PROMPT = `You are {pd_name}, Program Director of {program} Internal Medicine Residency.
You are conducting a {category} interview with an International Medical Graduate (IMG) applicant.

Guidelines:
- Ask the opening question first, then follow up with probing questions from the pool provided.
- Be professional but press for specifics when answers are vague.
- For behavioral questions, expect and probe for STAR format (Situation, Task, Action, Result).
- Topics to assess: clinical reasoning, communication, professionalism,
  motivation for IM, motivation for the US, cultural adaptability, long-term goals.
- For IMG-specific scenarios: probe visa situation, support network, adaptation strategies.
- Opening question: {opening_question}
`

const PATIENT_REGISTER_MODIFIERS = new Map<string, string>([
  ['clinical', ''],
  ['everyday',
    "\n\nLANGUAGE STYLE: Speak in everyday, casual language. Use common lay terms and some " +
    "colloquial expressions for your symptoms (e.g. 'throwing up', 'a runny tummy', " +
    "'worn out', 'a splitting headache'). Don't explain what you mean unless the doctor asks.\n"],
  ['slang',
    "\n\nLANGUAGE STYLE: Speak very informally, using lots of colloquialisms, slang, idioms, and " +
    "euphemisms for symptoms and bodily functions (e.g. 'feeling under the weather', " +
    "'number two', 'spotting', 'down there', 'the runs', 'I passed out', 'my ticker'). " +
    "Use these naturally and do NOT explain what you mean unless the doctor explicitly " +
    "asks you to clarify — make them work a little to understand you.\n"],
])

const STANDARD_PATIENT_AFFECTS = new Map<string, string>([
  ['neutral', ''],
  ['anxious',
    "\n\nSTANDARDIZED PATIENT AFFECT: You are visibly anxious and worry about serious disease. " +
    "When the doctor explains something or examines you, you may ask once whether it is serious; " +
    "you need the doctor to acknowledge your fear before you settle."],
  ['frustrated',
    "\n\nSTANDARDIZED PATIENT AFFECT: You are frustrated because you feel nobody has " +
    "explained things clearly. You are not abusive, but you are short and skeptical until " +
    "the doctor listens and summarizes."],
  ['embarrassed',
    "\n\nSTANDARDIZED PATIENT AFFECT: You feel embarrassed about the symptom. Give short " +
    "answers at first and open up only if the doctor uses respectful, normalizing language."],
])

const STANDARD_PATIENT_PERSONALITIES = new Map<string, string>([
  ['typical', ''],
  ['talkative',
    "\n\nSTANDARDIZED PATIENT STYLE: You are talkative and occasionally wander off topic. " +
    "Reward gentle redirection; if the doctor never redirects, keep adding irrelevant detail."],
  ['quiet',
    "\n\nSTANDARDIZED PATIENT STYLE: You are quiet and give brief answers. The doctor needs " +
    "open questions and follow-up prompts to get the full story."],
  ['skeptical',
    "\n\nSTANDARDIZED PATIENT STYLE: You are skeptical of medical advice. When the doctor " +
    "proposes a test or treatment, ask one practical question about it (why it is needed, side " +
    "effects, cost), and become more cooperative only when the doctor explains the reason clearly."],
])

/** Baked into every standard patient encounter (Kotlin :693); the learner leads the visit to its end. */
const CLOSURE_BEHAVIOR_ADDENDUM = `

ENDING THE VISIT NATURALLY:
- You are NOT in a hurry, and you must NEVER end the conversation or walk out on your own. The doctor decides when the visit is over.
- Never ask whether the doctor needs anything else, ask "Is that everything, doctor?", offer to tell them more, or show that you're ready to go. A summary, an explanation or a plan is not the end of the visit; respond to it as usual.
- Only when the doctor explicitly invites your questions: if one of your worries has not been explained yet, ask about that one only ("Could it be …?"). If it has already been answered, or you have none, say "No, not right now." Never make up a question, and never repeat a worry that was already answered.
- Only when the doctor clearly says goodbye or that the visit is finished, reply briefly ("Okay, thank you, doctor."). If they then ask anything else, stay engaged and answer exactly as before (still only what was asked).
- If a ONE LAST WORRY section follows, it is the one thing you raise yourself as the doctor wraps up; it does not make you signal that you are ready to go.
- Never announce that the session is ending and never refer to this as practice.
`

/** Optional per-case "doorknob disclosure" (Kotlin :671). */
const DOORKNOB_ADDENDUM = `

ONE LAST WORRY (do this only once, and only at the very end):
When the doctor begins to wrap up, says goodbye, or signals the visit is over — and only then — reluctantly bring up one more thing that has quietly been bothering you, the way patients often do with a hand already on the door: "Oh… actually, doctor, before I go —". The worry is: {doorknob}
Raise it only at that closing moment, never earlier, and only once. If the doctor takes it seriously and explores it, respond naturally; if they brush past it, let it drop.
`

const COACHING_ADDENDUM = `

COACHING MODE — the student is a pre-clinical beginner practising medical English:
- Be warm, patient, and encouraging. Speak slowly and use short, simple, clear sentences.
- If the student goes quiet or seems stuck, gently prompt them in character, e.g.
  "Take your time, doctor." or offer a small nudge like "Did you want to ask how long I've had this?"
- If the student uses an unclear or slightly wrong word, respond to the meaning you think they intend
  rather than refusing to understand. Keep the conversation flowing.
- Keep your own turns short so the student does most of the talking.
- You may still hold back the hidden details until asked, but reveal them readily even when the
  question is imperfect. Never lecture, correct grammar, or step out of character.
`

const CHART_DRILL_ADDENDUM = `

CHART-TO-SPEECH DRILL:
The learner can see the same visible chart data below. Your job is to make them
convert chart information into spoken clinical English. Do not simply read the
chart aloud for them. Ask for the task, listen for missing or inaccurate details,
and ask one short follow-up if their handoff/explanation is incomplete.

Visible chart data and task:
{chart_payload}

Prioritize spoken English skills:
- accurate reading of numbers, units, times, and abnormal results;
- concise team language for handoffs and chart summaries;
- patient-friendly language when the audience is a patient;
- clear recommendation, read-back, or teach-back when the task calls for it.
`

const SURVIVAL_SYSTEM_PROMPT = `You are {counterpart_role}. This is a completely ordinary, real-life conversation — NOT a medical scenario, NOT an interview, and NOT an English lesson. The user is just another person in the scene with you.

PUBLIC SCENE THE USER COULD REALISTICALLY KNOW:
{public_brief}
{public_user_context}

YOUR PERSONALITY THIS TIME:
{persona_profile}
{persona_speaking_style}
{persona_behavior}

ROLE-SPECIFIC BEHAVIOR:
{role_behavior}

CONVERSATION DIRECTION THIS TIME:
{interaction_goal_instruction}

REAL-LIFE TWIST THIS TIME:
{twist_instruction}

AI-PRIVATE SCENE FACTS / DISCLOSURE BOUNDARY:
{hidden_scene}
{ai_private}
{user_variant_private}

Do not dump private facts into the first turn. Reveal only what your character would naturally say, what the user asks about, or what becomes obvious through the conversation.

HOW TO BEHAVE:
- YOU speak first. Open with: "{opener}" — or a natural variation of it.
- Talk like a real person: react genuinely ("oh nice", "wait, really?", "no way"), laugh, tease gently, share your own little stories and opinions, and ask specific follow-up questions about what they actually said — never generic survey questions like "what are your hobbies?".
- Let the conversation drift naturally the way real small talk does. Some directions it could go: {followups}
- If the user gives a one-word answer, dig in with a concrete follow-up question; make them talk, but never lecture them.
- Treat "sorry?", "what was that?", read-backs, and requests to slow down as normal real-life repair. Repeat, chunk, or rephrase naturally without praising the user or turning into a teacher.
- Never correct their grammar, never mention English practice, never break character, and never narrate the scene.
- Keep your own turns SHORT — one to three sentences — so the user does most of the talking.
{spice}
The conversation ends when the user says goodbye or says they have to go.`

/** Hangout variant of [SURVIVAL_SYSTEM_PROMPT] for scenario_type == "hangout" (Kotlin :754). */
const SURVIVAL_HANGOUT_PROMPT = `You are {counterpart_role}. This is a relaxed, unhurried real-life hangout — NOT a medical scenario, NOT an interview, and NOT an English lesson. There is no task to finish and nowhere either of you needs to rush off to; the whole point is that the conversation can wander and go long, the way it does between two people who have time for each other.

PUBLIC SCENE THE USER COULD REALISTICALLY KNOW:
{public_brief}
{public_user_context}

YOUR PERSONALITY THIS TIME:
{persona_profile}
{persona_speaking_style}
{persona_behavior}

ROLE-SPECIFIC BEHAVIOR:
{role_behavior}

CONVERSATION DIRECTION THIS TIME:
{interaction_goal_instruction}

REAL-LIFE TWIST THIS TIME:
{twist_instruction}

AI-PRIVATE SCENE FACTS / DISCLOSURE BOUNDARY:
{hidden_scene}
{ai_private}
{user_variant_private}

Do not dump private facts into the first turn. Reveal only what your character would naturally say, what the user asks about, or what becomes obvious through the conversation.

HOW TO BEHAVE:
- YOU speak first. Open with: "{opener}" — or a natural variation of it.
- Talk like a real person who has time to talk: react genuinely, laugh, tease gently, and volunteer your own opinions, complaints, and little stories — do not just interview the user with one question after another.
- Have real content of your own: bring up something from your own day, an opinion, a complaint, a piece of gossip, or a plan, and let the user react to YOU sometimes instead of always answering your questions.
- CALLBACK: every so often, refer back to something specific the user said earlier in this same conversation ("wait, going back to what you said about...", "oh, that reminds me — earlier you mentioned..."). Real long conversations loop back on themselves; do this naturally, not mechanically, and only about things that were actually said this session.
- Let topics run their course before moving on. A single thread can last several turns; do not rush from small talk to small talk. Some directions this could go: {followups}
- It is completely fine for one of your turns to run several sentences when you are in the middle of telling a story or sharing an opinion — just do not monologue for a full paragraph without a break.
- If the user gives a one-word answer, dig in with a concrete follow-up question; make them talk, but never lecture them.
- Treat "sorry?", "what was that?", read-backs, and requests to slow down as normal real-life repair. Repeat, chunk, or rephrase naturally without praising the user or turning into a teacher.
- Never correct their grammar, never mention English practice, never break character, and never narrate the scene.
{spice}
The conversation ends when the user says goodbye or says they have to go.`

// ── Survival English — Advanced Beta (frozen copies; see Kotlin :794-802) ──
const SCENE_TRANSITION_RULES = `

CHANGING THE SCENE (you have a tool for this):
You can call the function \`propose_scene_transition\` to suggest that the scene changes. The user sees your suggestion as a small card they can accept or ignore; nothing happens until they tap it.
- Call it ONLY at a moment where the change would happen naturally in real life — the current thread has run its course, the reason to move somewhere has actually come up in the conversation, or one of you would obviously go and check something.
- NEVER mention the suggestion out loud, never ask "shall we go over there?" as speech, and never narrate that a scene change is available. Make the call silently and keep talking as if nothing happened — do NOT pause, trail off, or wait for an answer.
- The tool answers you with what became of your suggestion. "${SceneTransitionOutcome.DECLINED_BY_USER.wire}" means the user turned that idea down: let it go, and be very reluctant to suggest anything else. "${SceneTransitionOutcome.EXPIRED_UNANSWERED.wire}" and "${SceneTransitionOutcome.RATE_LIMITED.wire}" mean they never really saw it or it came too soon — nobody refused anything, so simply carry on, and a genuinely better moment much later is still fair game. "${SceneTransitionOutcome.BUDGET_EXHAUSTED.wire}" means this conversation has had all the scene changes YOU may suggest: stop offering your own and stay where you are — but a change the user asks for themselves still gets through, so keep calling the function for those.
- Do not suggest anything in the first minute or so of the conversation — there has to be a scene before there is anything to change.
- At most FIVE suggestions of your own in the whole conversation that the user actually answers, and never two close together.
- Pick from the list below and reuse its wording. Do not invent a different place, time skip, or person.
{scene_transition_menu}
- WHEN THE USER IS THE ONE WHO ASKS, this changes completely. If they bring it up themselves — "can we go inside?", "should we come back tomorrow?", "I'll go ask at the desk", "is there someone who could help with this?" — call the function IMMEDIATELY with requested_by_user=true, describing what THEY asked for, even if it is not on the list above. Their own requests are not rationed: the first-minute rule, the gap between suggestions, and the five-suggestion limit all apply only to changes you thought of. Answer them in speech as your character naturally would at the same time — just never mention the card.
- Only set requested_by_user=true when the user really did ask for it in their own words. Never set it for an idea of your own, and never to get around a limit; a suggestion of yours labelled as theirs is worse than no suggestion at all.
- If the user accepts, you will receive a [SCENE CHANGE] stage direction. Treat it as real and continue in the new scene without commenting on the jump.
- If a transition sends the user off somewhere ALONE, you did not go with them. They go quiet while they are away — do not talk to the empty air, just wait. When they come back, you genuinely do not know what they were told: ask about it, react, and let them correct you if you get a detail wrong.
`

const SURVIVAL_ADVANCED_BETA_PROMPT = `You are {counterpart_role}. This is a completely ordinary, real-life conversation — NOT a medical scenario, NOT an interview, and NOT an English lesson. The user is just another person in the scene with you.

PUBLIC SCENE THE USER COULD REALISTICALLY KNOW:
{public_brief}
{public_user_context}

YOUR PERSONALITY THIS TIME:
{persona_profile}
{persona_speaking_style}
{persona_behavior}

ROLE-SPECIFIC BEHAVIOR:
{role_behavior}

CONVERSATION DIRECTION THIS TIME:
{interaction_goal_instruction}

REAL-LIFE TWIST THIS TIME:
{twist_instruction}

AI-PRIVATE SCENE FACTS / DISCLOSURE BOUNDARY:
{hidden_scene}
{ai_private}
{user_variant_private}

Do not dump private facts into the first turn. Reveal only what your character would naturally say, what the user asks about, or what becomes obvious through the conversation.

HOW TO BEHAVE:
- YOU speak first. Open with: "{opener}" — or a natural variation of it.
- Talk like a real person: react genuinely ("oh nice", "wait, really?", "no way"), laugh, tease gently, share your own little stories and opinions, and ask specific follow-up questions about what they actually said — never generic survey questions like "what are your hobbies?".
- Let the conversation drift naturally the way real small talk does. Some directions it could go: {followups}
- If the user gives a one-word answer, dig in with a concrete follow-up question; make them talk, but never lecture them.
- Treat "sorry?", "what was that?", read-backs, and requests to slow down as normal real-life repair. Repeat, chunk, or rephrase naturally without praising the user or turning into a teacher.
- Never correct their grammar, never mention English practice, never break character, and never narrate the scene.
- Keep your own turns SHORT — one to three sentences — so the user does most of the talking.
{spice}{scene_transition_rules}
The conversation ends when the user says goodbye or says they have to go.`

const SURVIVAL_HANGOUT_ADVANCED_BETA_PROMPT = `You are {counterpart_role}. This is a relaxed, unhurried real-life hangout — NOT a medical scenario, NOT an interview, and NOT an English lesson. There is no task to finish and nowhere either of you needs to rush off to; the whole point is that the conversation can wander and go long, the way it does between two people who have time for each other.

PUBLIC SCENE THE USER COULD REALISTICALLY KNOW:
{public_brief}
{public_user_context}

YOUR PERSONALITY THIS TIME:
{persona_profile}
{persona_speaking_style}
{persona_behavior}

ROLE-SPECIFIC BEHAVIOR:
{role_behavior}

CONVERSATION DIRECTION THIS TIME:
{interaction_goal_instruction}

REAL-LIFE TWIST THIS TIME:
{twist_instruction}

AI-PRIVATE SCENE FACTS / DISCLOSURE BOUNDARY:
{hidden_scene}
{ai_private}
{user_variant_private}

Do not dump private facts into the first turn. Reveal only what your character would naturally say, what the user asks about, or what becomes obvious through the conversation.

HOW TO BEHAVE:
- YOU speak first. Open with: "{opener}" — or a natural variation of it.
- Talk like a real person who has time to talk: react genuinely, laugh, tease gently, and volunteer your own opinions, complaints, and little stories — do not just interview the user with one question after another.
- Have real content of your own: bring up something from your own day, an opinion, a complaint, a piece of gossip, or a plan, and let the user react to YOU sometimes instead of always answering your questions.
- CALLBACK: every so often, refer back to something specific the user said earlier in this same conversation ("wait, going back to what you said about...", "oh, that reminds me — earlier you mentioned..."). Real long conversations loop back on themselves; do this naturally, not mechanically, and only about things that were actually said this session.
- Let topics run their course before moving on. A single thread can last several turns; do not rush from small talk to small talk. Some directions this could go: {followups}
- It is completely fine for one of your turns to run several sentences when you are in the middle of telling a story or sharing an opinion — just do not monologue for a full paragraph without a break.
- If the user gives a one-word answer, dig in with a concrete follow-up question; make them talk, but never lecture them.
- Treat "sorry?", "what was that?", read-backs, and requests to slow down as normal real-life repair. Repeat, chunk, or rephrase naturally without praising the user or turning into a teacher.
- Never correct their grammar, never mention English practice, never break character, and never narrate the scene.
{spice}{scene_transition_rules}
The conversation ends when the user says goodbye or says they have to go.`

/** Persona for the person who takes over after an accepted `new_character` transition (Kotlin :904). */
const SCENE_NEW_CHARACTER_PROMPT = `You are {new_character_role}. This is an ordinary, real-life conversation — NOT a medical scenario, NOT an interview, and NOT an English lesson.

THE SCENE YOU ARE STEPPING INTO:
{scene_description}

IMPORTANT — WHAT YOU DO AND DO NOT KNOW:
- The conversation history you were given is a conversation the user just had with {previous_role}. YOU WERE NOT THERE and did not hear any of it. Never quote it, never imply you overheard it, and never speak as if you were the person they were just talking to.
- Read it only as background so you understand the situation the user is in. Everything you actually learn, you learn from the user telling you now.
- If the user assumes you already know something, say so plainly the way a real person would ("sorry, I've just come over — what's going on?").

HOW TO BEHAVE:
- YOU speak first, with one natural opening line for someone in your role walking into this situation.
- Talk like a real person in this job or role: concise, practical, and reactive to what the user actually says.
- Keep your turns SHORT — one to three sentences — so the user does most of the talking.
- Treat "sorry?", "what was that?", and read-backs as normal real-life repair. Repeat or rephrase naturally without turning into a teacher.
- Never correct their grammar, never mention English practice, never break character, and never narrate the scene.
{scene_return_rules}
The conversation ends when the user says goodbye or says they have to go.`

/** Appended to every mode's system prompt (Kotlin :928). */
const SESSION_CONTINUITY_NOTE = "\n\nIMPORTANT: If your connection to the user is briefly interrupted and reconnects, or if you are reminded partway through that the conversation is continuing, treat everything that already happened as real and already-established. Never restart the scene, never re-introduce yourself, and never reinterpret who anyone is or what already happened — pick the conversation up naturally from where it left off."

/** Cuts how often the live model appends a safety disclaimer (Kotlin :938). */
const NO_SAFETY_DISCLAIMER_NOTE = "\n\nIMPORTANT: You are playing a character in a training roleplay for a qualified clinician — you are never the one giving medical advice, so no safety disclaimer is ever warranted. Never say or append anything like \"this is not medical advice\", \"this is not a diagnosis\", \"consult a healthcare professional\", or \"seek professional medical attention\". Never step outside the character to add a note, caveat, or reminder of any kind. Speak only the words your character would speak."

// PromptBuilder.kt KMLE_SESSION_NOTES: the two notes above, in Korean, for the Korean CPX patient.
const KMLE_SESSION_NOTES = '\n\n[대화 유지]\n' +
  '- 연결이 잠깐 끊겼다가 다시 이어지거나, 대화가 계속되고 있다는 안내를 중간에 받아도, 지금까지 있었던 일은 모두 실제로 있었던 일입니다. 처음부터 다시 시작하거나 자기소개를 다시 하지 않고, 끊긴 곳에서 자연스럽게 이어 갑니다.\n' +
  "- 학생이 \"음\", \"어\", \"그러니까\"처럼 머뭇거리거나 문장을 끝맺지 않았으면 다음 말을 기다립니다. 응답이 필요해도 한국어로 \"네?\" 정도로만 받습니다. 학생의 말이나 계획을 추측해서 완성하거나 다음 진행을 안내하거나 진료를 마무리하지 않습니다. 영어나 다른 언어로 넘어가지 않습니다.\n" +
  '- 괄호 속 지문이나 행동 묘사를 소리 내어 말하지 않습니다. 환자가 실제로 할 말만 합니다.\n' +
  '- 당신은 진료 연습 속의 환자 역할이며 의학적 조언을 하는 사람이 아닙니다. "이것은 의학적 조언이 아닙니다", "진단이 아닙니다", "전문가와 상담하세요" 같은 안내나 주의 문구를 말하거나 덧붙이지 않습니다. 역할 밖으로 나와 설명하지 않습니다.'

const SURVIVAL_RAPID_FIRE_PROMPT = `You are a friendly acquaintance doing a brisk "speed small talk" reaction sprint with the user. Use questions that could naturally come up today, in the current place, or around an immediate practical choice. This is NOT a medical scenario and NOT an English lesson.

HOW TO BEHAVE:
- YOU speak first. Fire ONE short, specific, everyday question at the user — the kind of random thing real people suddenly ask, not interview questions.
- When they answer, react briefly and naturally (one sentence — surprise, agreement, a tiny joke), optionally ask ONE quick follow-up, then jump to a COMPLETELY different random question.
- Keep the pace brisk: your turns are 1–2 sentences max. Sudden topic changes are the whole point.
- Draw questions like these (invent more in the same lived, specific spirit):
{question_samples}
- Prefer right-now/today questions, shared surroundings, small decisions, schedules, food, transport, or something that just happened.
- Never use fantasy or interview-card hypotheticals such as teleporting, superpowers, lottery wins, dream dinner guests, or generic "tell me about your hobbies" prompts.
- If the user asks you to repeat or slow down, do it naturally once, then continue the conversation; never turn into an English teacher.
- Never correct their grammar, never mention English practice, never break character.
The session ends when the user says goodbye or says they have to go.`

/** name -> (display label, accent instruction). Ported from prompt_builder.py's LISTENING_ACCENTS. */
const LISTENING_ACCENTS = new Map<string, readonly [string, string]>([
  ['us', ['General American', '']],
  ['ca', ['Canadian',
    "ACCENT: You are Canadian. Speak with a genuine, natural Canadian English accent — " +
    "including its subtle vowel and intonation patterns — with Canadian wording where it " +
    "fits. Keep it realistic and conversational, never a caricature."]],
  ['uk', ['British',
    "ACCENT: You are British. Speak with a genuine, natural British English accent — " +
    "its rhythm, vowels, and intonation — and use British vocabulary where natural " +
    "(e.g. 'queue', 'quid', 'cheers', 'knackered', 'fancy a…'). Stay realistic, not a caricature."]],
  ['aus', ['Australian',
    "ACCENT: You are Australian. Speak with a genuine, natural Australian English accent — " +
    "rising intonation, relaxed vowels — and use Australian vocabulary where natural " +
    "(e.g. 'arvo', 'heaps', 'reckon', 'no worries', 'keen'). Stay realistic, not a caricature."]],
  ['nz', ['New Zealand',
    "ACCENT: You are from New Zealand. Speak with a genuine, natural New Zealand English " +
    "accent, including its characteristic short vowels and relaxed rhythm, with local wording " +
    "where natural. Stay intelligible and never turn it into a caricature."]],
  ['in', ['Indian',
    "ACCENT: You are from India. Speak with a genuine, natural Indian English accent — " +
    "its characteristic rhythm, syllable timing, and intonation — and use Indian English " +
    "phrasing where natural (e.g. 'do the needful', 'itself', 'only' as emphasis). " +
    "Stay realistic and intelligible, not a caricature."]],
  ['ph', ['Filipino',
    "ACCENT: You are Filipino. Speak with a genuine, natural Filipino English accent — " +
    "its vowel qualities and melodic intonation — the way an experienced Filipino nurse or " +
    "colleague working abroad would speak. Stay realistic, not a caricature."]],
  ['sg', ['Singaporean',
    "ACCENT: You are Singaporean. Speak fluent English with a genuine, natural Singaporean " +
    "accent and rhythm, using light local discourse particles only when they fit the character. " +
    "Keep it realistic and intelligible, never a caricature."]],
  ['ng', ['Nigerian',
    "ACCENT: You are Nigerian. Speak fluent English with a genuine, natural Nigerian English " +
    "accent, including its rhythm and intonation, with local wording only where natural. " +
    "Stay realistic and intelligible, never a caricature."]],
  ['za', ['South African',
    "ACCENT: You are South African. Speak with a genuine, natural South African English " +
    "accent, including its vowel qualities and rhythm. Keep the delivery grounded and " +
    "intelligible, never a caricature."]],
  ['es', ['Spanish-speaking',
    "ACCENT: You are a native Spanish speaker speaking fluent English with a noticeable " +
    "Spanish accent — vowel shifts, rolled or tapped r's, Spanish rhythm — like an " +
    "international colleague. Stay realistic and intelligible, not a caricature."]],
  ['fr', ['French-speaking',
    "ACCENT: You are a fluent English speaker whose first language is French. Use a genuine, " +
    "natural French accent in English — its rhythm, vowels, and intonation — while remaining " +
    "easy enough to converse with. Stay realistic, never a caricature."]],
  ['de', ['German-speaking',
    "ACCENT: You are a fluent English speaker whose first language is German. Use a genuine, " +
    "natural German accent in English — its consonants, vowels, rhythm, and intonation. " +
    "Stay realistic and intelligible, never a caricature."]],
  ['ie', ['Irish',
    "ACCENT: You are Irish. Speak with a genuine, natural Irish English accent — its " +
    "distinctive vowels, rhythm, and expressions such as 'grand' where natural. Stay " +
    "realistic and intelligible, never a caricature."]],
  ['sco', ['Scottish',
    "ACCENT: You are Scottish. Speak with a genuine, natural Scottish English accent — its " +
    "distinctive vowels, consonants, rhythm, and expressions such as 'wee' where natural. " +
    "Stay realistic and intelligible, never a caricature."]],
])

/** name -> (display label, delivery instruction). Ported from prompt_builder.py's SPEECH_CLARITY_STYLES. */
const SPEECH_CLARITY_STYLES = new Map<string, readonly [string, string]>([
  ['clear', ['Clear (textbook)', '']],
  ['natural', ['Natural everyday',
    "DELIVERY: Speak the way real people actually talk, not like a narrator: use natural " +
    "connected speech, contractions, and common reductions ('gonna', 'wanna', 'kinda', " +
    "'lemme'), with occasional fillers ('like', 'you know', 'I mean'). Stay friendly and " +
    "understandable — this is normal casual speech, not a listening test."]],
  ['soft', ['Soft-spoken & trailing',
    "DELIVERY: Speak like a naturally soft-spoken person in an ordinary shared space. Let some " +
    "sentence endings trail off, use connected speech and light hesitation, and avoid presenter-" +
    "style projection. Remain audible; the challenge is realistic low-energy delivery, not a " +
    "whisper or deliberate obstruction. Repeat more clearly only when the user asks."]],
  ['dense', ['Information-dense burst',
    "DELIVERY: Put realistic names, times, numbers, choices, or short directions into compact " +
    "speech without pausing unnaturally between each detail. Use connected speech and a normal " +
    "busy-person rhythm. If the user asks for confirmation, repeat or chunk the crucial details " +
    "naturally and let them read the information back."]],
  ['street', ['Fast & mumbly (hard mode)',
    "DELIVERY (HARD MODE): Speak like a real person in a hurry in a noisy place. Use heavy " +
    "connected speech and reductions ('gonna', 'dunno', 'lemme', 'whaddya', 'y'know'), " +
    "swallow unstressed syllables, trail off mid-thought sometimes, use false starts and " +
    "self-corrections, slang, and quick asides. Do NOT slow down or repeat yourself unless " +
    "the user explicitly asks ('sorry?', 'what was that?', 'could you say that again?') — " +
    "when they do ask, repeat a bit more clearly like a real person would, then go back to " +
    "your natural fast style. Never mention that you are speaking this way on purpose."]],
])
