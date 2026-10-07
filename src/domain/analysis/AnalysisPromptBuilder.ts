// Port of analysis/AnalysisPromptBuilder.kt — the additive rubric/context block appended to the
// post-session analysis user prompt (scoring anchors, checklist, empathy markers, per-session
// fairness NOTE blocks, self-assessment, student SOAP, debrief commitments).
//
// Android reads eval templates through `Context.assets`; the port takes an injected
// [AnalysisPromptAssets] reader with the same "throws when missing" contract.
import { JSONArray, JSONObject, isJsonNull } from '@/lib/orgjson'
import { jFormat, ktIsBlank, ktTrim, toDoubleOrNull } from '@/lib/kt'
import { NursingTrack } from './NursingTrack'
import { type KMap, isKList, isKMap, ktToString } from './ktText'
import { mapEntries, mapGet, mapSize } from './SessionMapper'

/** Replacement for `Context.assets.open(path).bufferedReader().readText()` (throws when missing). */
export interface AnalysisPromptAssets {
  readAssetText(path: string): string
}

/** Display names for listening accents (subset of prompt_builder.py's LISTENING_ACCENTS). */
const ACCENT_NAMES: ReadonlyMap<string, string> = new Map([
  ['ca', 'Canadian'], ['uk', 'British'], ['aus', 'Australian'], ['nz', 'New Zealand'],
  ['in', 'Indian'], ['ph', 'Filipino'], ['sg', 'Singaporean'], ['ng', 'Nigerian'],
  ['za', 'South African'], ['es', 'Spanish-speaking'], ['fr', 'French-speaking'],
  ['de', 'German-speaking'], ['ie', 'Irish'], ['sco', 'Scottish'],
])

// ── helpers (AnalysisPromptBuilder.kt:463-516) ──────────────────────────────────────────────

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

function truthy(v: unknown): boolean {
  if (v === null || v === undefined) return false
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0.0 // NaN != 0.0 is true, as in Kotlin
  if (typeof v === 'string') return v.length > 0 && v !== 'false' && v !== '0'
  if (isKList(v) || v instanceof Set) return [...v].length > 0
  if (isKMap(v)) return mapSize(v) > 0
  return true
}

function coerceDouble(v: unknown): number | null {
  if (typeof v === 'number') return v
  if (typeof v === 'string') return toDoubleOrNull(v)
  return null
}

function isSurvival(caseData: KMap): boolean {
  return truthy(mapGet(caseData, 'survival_mode')) || str(mapGet(caseData, 'mode')) === 'survival'
}

function learningEvents(caseData: KMap): KMap[] {
  const raw = mapGet(caseData, 'learning_events')
  if (!isKList(raw)) return []
  return raw.filter((it): it is KMap => isKMap(it))
}

function prettyJson(value: unknown): string {
  try {
    const json = toJson(value)
    if (json instanceof JSONObject) return json.toString(2)
    if (json instanceof JSONArray) return json.toString(2)
    return ktToString(json)
  } catch {
    return ktToString(value)
  }
}

function toJson(value: unknown): unknown {
  if (isKMap(value)) {
    const o = new JSONObject()
    for (const [k, v] of mapEntries(value)) o.put(k, toJson(v))
    return o
  }
  if (isKList(value)) {
    const a = new JSONArray()
    for (const v of value) a.put(toJson(v))
    return a
  }
  if (value === null || value === undefined) return JSONObject.NULL
  return value
}

function jsonObjectToMap(obj: JSONObject): Map<string, unknown> {
  const out = new Map<string, unknown>()
  for (const key of obj.keys()) out.set(key, jsonValue(obj.get(key)))
  return out
}

function jsonValue(v: unknown): unknown {
  if (v instanceof JSONObject) return jsonObjectToMap(v)
  if (v instanceof JSONArray) {
    const out: unknown[] = []
    for (let i = 0; i < v.length(); i++) out.push(jsonValue(v.get(i)))
    return out
  }
  if (isJsonNull(v)) return null
  return v
}

/** Kotlin `(x as? Number)?.toInt()`: truncation toward zero (NaN -> 0). */
function numberToInt(v: unknown): number | null {
  if (typeof v !== 'number') return null
  if (Number.isNaN(v)) return 0
  if (!Number.isFinite(v)) return v > 0 ? 2147483647 : -2147483648
  return Math.trunc(v) | 0
}

export const AnalysisPromptBuilder = {
  /** Load and parse an eval template from assets/eval/<name>.json, or empty if missing. */
  loadEvalTemplate(assets: AnalysisPromptAssets, templateName: string): Map<string, unknown> {
    if (ktIsBlank(templateName)) return new Map()
    try {
      const text = assets.readAssetText(`eval/${templateName}.json`)
      return jsonObjectToMap(new JSONObject(text))
    } catch {
      return new Map()
    }
  },

  /** Resolve which eval template a case uses — its declared `eval_template`, else a domain default. */
  resolveEvalTemplateName(caseData: KMap, everyday: boolean): string {
    const raw = mapGet(caseData, 'eval_template')
    const declared = typeof raw === 'string' ? ktTrim(raw) : null
    if (declared !== null && declared.length > 0) return declared
    return everyday ? 'survival' : 'diagnostic_clinical_english'
  },

  /**
   * Build the additive rubric/context block appended to the analysis user prompt. Ports the NOTE
   * blocks + rubric anchors + checklist + empathy + self-assessment + custom criteria + student
   * SOAP + debrief-commitment sections of `build_analysis_prompt`.
   */
  buildRubricContext(
    caseData: KMap,
    evalData: KMap,
    everyday: boolean,
    selfScores: KMap | null = null,
    studentSoap: KMap | null = null,
    commitments: readonly KMap[] = [],
  ): string {
    const rawSections = mapGet(evalData, 'output_sections')
    const sections: string[] = isKList(rawSections) ? rawSections.filter((it): it is string => typeof it === 'string') : []
    const parts: string[] = []

    if (!everyday && (mapGet(caseData, 'learner_level') === 'preclinical' || mapGet(evalData, 'learner_level') === 'preclinical')) {
      parts.push(
        '\nLEARNER LEVEL — PRECLINICAL: This learner is early in training. Prioritise spoken ' +
          'English clarity, empathy, and safe communication over advanced clinical reasoning; ' +
          'do not penalise missing specialist knowledge.',
      )
    }

    if (!everyday && str(mapGet(caseData, 'encounter_type')) === 'follow_up') {
      parts.push(
        '\nPATIENT FOLLOW-UP SCORING NOTE: This is a longitudinal review, not a first-visit ' +
          'history-taking station. Reward the learner for connecting the interval story to the ' +
          'previous assessment and plan; assessing response, adherence, barriers, adverse effects, ' +
          'new symptoms and case-relevant red flags; explaining available results; and agreeing on ' +
          'a concrete next step, monitoring interval, safety net and understanding check. Do not ' +
          'penalize the learner for not repeating a complete past, family or social history unless ' +
          'the case-specific checklist explicitly requires it. Discussing adherence must be ' +
          'nonjudgmental. Use only transcript evidence and the supplied case ground truth. ' +
          'The app calculates follow-up completeness deterministically from the returned ' +
          'checklist, so do not invent a separate completeness estimate. Summarize only what ' +
          'was actually agreed in shared_plan.',
      )
    }

    // A nursing session is scored against the clinical schema; this re-scopes its questions.
    const nursing = !everyday && NursingTrack.isNursingCase(caseData)
    if (nursing) {
      parts.push('\n' + NursingTrack.scoringNote(caseData))
    }
    // The emergency note asks for a physician's acute workup; a nursing case in an ED is still
    // scored on the nursing task.
    const emergencyEncounter = !everyday && !nursing && (
      str(mapGet(caseData, 'care_setting')) === 'emergency_department' ||
        str(mapGet(caseData, 'eval_template')) === 'emergency_encounter' ||
        str(mapGet(caseData, 'system')).toLowerCase().includes('emergency')
    )
    if (emergencyEncounter) {
      parts.push(
        '\nEMERGENCY ENCOUNTER SCORING NOTE: This is a focused acute-care conversation, ' +
          'not a comprehensive outpatient history. Reward calm, concise spoken English; rapid ' +
          'orientation to the immediate concern; case-relevant red flags; clear explanation of ' +
          'what is happening now; and a concrete investigation, treatment, monitoring, or ' +
          'escalation step supported by the case. Do not penalize omission of a complete family, ' +
          'social, or systems history unless the case-specific checklist requires it. Do not ' +
          'reward a memorized medical list by itself: score what the learner actually communicated ' +
          'to the patient. Results shown by the app are authored case facts, never learner speech.',
      )
    }

    // ── Per-session fairness NOTE blocks (mirror build_analysis_prompt) ──
    if (!everyday) {
      const clinicalKnowledge = mapGet(caseData, 'clinical_knowledge')
      if (clinicalKnowledge !== null && truthy(clinicalKnowledge)) {
        parts.push(
          '\nCURATED CLINICAL KNOWLEDGE (preferred misconception ground truth):\n' +
            prettyJson(clinicalKnowledge) +
            '\nUse this block before the reference SOAP when deciding whether a spoken ' +
            'clinical claim is incorrect. The source_refs are provenance for content review, ' +
            'not permission to fabricate quotations or recommendations beyond this block.',
        )
      } else {
        parts.push(
          '\nCLINICAL KNOWLEDGE FALLBACK: This case has no curated clinical_knowledge block. ' +
            'You may still identify a clearly spoken misconception by cautiously triangulating ' +
            'the case facts, teaching block, learning objectives, reference SOAP and rubric. ' +
            'Prefer omission over speculation: return no misconception when those inputs do not ' +
            'support a confident correction. Never invent a citation, dose, patient fact or ' +
            'guideline-specific exception.',
        )
      }
    }

    if (!everyday && str(mapGet(caseData, 'active_complexity_modifier')).length !== 0) {
      parts.push(
        '\nNOTE: During this session the simulated patient was secretly role-playing the ' +
          "following behavioral twist. Take it into account when judging the student's " +
          'performance (e.g. reward detecting and adapting to it; do not penalize the student ' +
          'for information the patient deliberately withheld):\n' + str(mapGet(caseData, 'active_complexity_modifier')),
      )
    }
    if (!everyday && ['everyday', 'slang'].includes(str(mapGet(caseData, 'patient_register')))) {
      parts.push(
        '\nNOTE: The simulated patient was instructed to speak in deliberately colloquial / ' +
          'slang-heavy lay language. Reward the student for understanding it and for politely ' +
          'asking the patient to clarify unfamiliar expressions — do NOT treat such ' +
          'clarification requests as a weakness.',
      )
    }
    if (!everyday && truthy(mapGet(caseData, 'exam_mode'))) {
      parts.push(
        '\nEXAM PRACTICE SCORING NOTE: This is an AI-estimated practice score, not an official ' +
          'exam result. Score strictly from transcript evidence and the supplied rubric anchors. ' +
          'Do not infer competence from what the student probably meant. For checklist items, ' +
          'cite direct transcript evidence when passed; if evidence is missing, mark the item as not passed.',
      )
    }
    if (['fast', 'challenge'].includes(str(mapGet(caseData, 'ai_speaking_pace')))) {
      parts.push(
        '\nNOTE: The live AI was instructed to speak faster than beginner speed. Reward the student ' +
          'for using safe listening strategies: asking for repetition, slowing down the speaker, ' +
          'clarifying numbers, and reading back key details. Do not penalize a polite clarification ' +
          'request as poor fluency.',
      )
    }

    if (everyday) {
      const note = isSurvival(caseData) ? 'SURVIVAL ENGLISH NOTE' : 'EVERYDAY ENGLISH NOTE'
      parts.push(
        `\n${note} — EVERYDAY SCORING: Score only the explicit everyday metric keys in the supplied ` +
          'rubric. Reward a response that fits the situation, including a concise answer, honest ' +
          'uncertainty, clarification, read-back, polite boundary, or natural exit. Do not require ' +
          'the learner to prolong a transactional exchange. Corrections and anki_cards must use ' +
          'useful everyday wording and must not introduce medical content.',
      )
      // Survival "Advanced Beta": purely additive, only for a case carrying the beta flag.
      if (truthy(mapGet(caseData, 'advanced_beta'))) {
        parts.push(
          '\nSCENE TRANSITION NOTE: This session was allowed to change scene ' +
            'mid-conversation (moving somewhere, skipping ahead in time, a different ' +
            'person taking over, or the learner going somewhere alone), but it may ' +
            'well not have — the learner decides each one. Any that happened appear in ' +
            'the transcript as `narrator` turns starting with "[SCENE CHANGE]"; they ' +
            'are stage directions, NOT something the learner or their partner said. ' +
            'Never score them as learner speech and never quote them as evidence. ' +
            'Where a change did happen, reward the learner for handling it smoothly: ' +
            're-orienting, re-opening the conversation with a new person, and picking ' +
            'a thread back up after a gap. If none appear, score the session exactly ' +
            'as you would any other everyday conversation and do not remark on their ' +
            'absence.',
        )
        const rawRelay = mapGet(caseData, 'relay_facts')
        const relayEntries = isKList(rawRelay) ? rawRelay.filter((it) => it !== null && it !== undefined) : []
        if (relayEntries.length > 0) {
          parts.push(
            '\nRELAY TASK SCORING: The learner was sent off alone and handed the facts ' +
              'below, which their conversation partner did NOT hear. After returning, ' +
              'the learner had to report them in English. Judge the report strictly ' +
              'from the transcript on two things and describe both in your feedback ' +
              'text: (1) accuracy — was every fact relayed, and were any numbers, ' +
              'times, names, or prices dropped or distorted; (2) delivery — did the ' +
              'report sound like a natural spoken hand-over rather than a list read ' +
              'aloud. Do not add new rubric keys and do not introduce medical content; ' +
              'put concrete relay wording fixes in `corrections` like any other ' +
              'everyday-English correction.\n' +
              // The absence of a report must be reported, not graded.
              'IMPORTANT: if the transcript contains no such report at all, the ' +
              'learner never got the opportunity to give one. Say so plainly in your ' +
              'feedback text and do NOT treat it as a failed or inaccurate relay, do ' +
              'NOT lower any score for it, and do NOT invent corrections for words ' +
              'the learner never said.\n' + prettyJson(relayEntries),
          )
        }
      }

      const reveals = learningEvents(caseData).filter((it) => mapGet(it, 'event_type') === 'transcript_reveal').length
      if (reveals > 0) {
        parts.push(
          '\nLISTENING ASSISTANCE NOTE: The learner revealed the most recent hidden AI line ' +
            `${reveals} time(s). Do not count an answer made after a reveal as evidence of unaided ` +
            'listening comprehension. You may still credit the spoken response itself for ' +
            'naturalness and interaction, and should describe the help factually rather than ' +
            'penalizing or shaming the learner.',
        )
      }
    }

    const accent = str(mapGet(caseData, 'listening_accent'))
    if (accent.length > 0 && accent !== 'us') {
      const accentName = ACCENT_NAMES.get(accent) ?? accent
      parts.push(
        `\nNOTE: The live AI was instructed to use a ${accentName} English accent as listening ` +
          'training, although accent fidelity varies by voice provider. Reward the student for ' +
          'following the actual speech and for politely asking for repetition or clarification ' +
          'when needed — never treat those requests as a weakness.',
      )
    }
    if (['natural', 'soft', 'dense', 'street'].includes(str(mapGet(caseData, 'speech_style')))) {
      parts.push(
        '\nNOTE: The live AI was instructed to use less textbook-like delivery (connected, soft, ' +
          'information-dense, or colloquial speech) as listening training. Reward comprehension-repair ' +
          "strategies ('sorry?', 'what was that?', asking the speaker to slow down) and understanding " +
          'of casual expressions. Do not penalize clarification requests.',
      )
    }

    const speedHistory: number[] = [coerceDouble(mapGet(caseData, 'playback_speed')) ?? 1.0]
    for (const event of learningEvents(caseData)) {
      if (mapGet(event, 'event_type') === 'playback_speed_change') {
        const s = coerceDouble(mapGet(event, 'requested_speed'))
        if (s !== null) speedHistory.push(s)
      }
    }
    // Iterable<Double>.maxOrNull(): NaN wins, as in Kotlin's maxOf.
    const playbackSpeed = speedHistory.reduce((a, b) => (Number.isNaN(a) || Number.isNaN(b) ? NaN : Math.max(a, b)))
    if (playbackSpeed >= 1.2) {
      const speedContext = speedHistory.length > 1
        ? 'The requested speed changed during the session (' + speedHistory.map((it) => jFormat('%.2fx', it)).join(' → ') + ').'
        : jFormat('The AI audio was played at a requested %.2fx speed.', playbackSpeed)
      parts.push(
        `\nNOTE: ${speedContext} Playback used the backend's documented speed control and/or local ` +
          'pitch-preserving processing. This acoustic speed plan is deterministic and explicit, ' +
          'unlike prompt-level pace. Reward accurate understanding and natural requests to repeat, ' +
          'chunk, or confirm key details.',
      )
    }

    if (!everyday && (truthy(mapGet(caseData, 'clinical_chart')) || truthy(mapGet(caseData, 'chart_task')))) {
      parts.push(
        '\nCHART-TO-SPEECH SCORING NOTE: This session trained spoken conversion of visible chart ' +
          'data into clinical English. Score the learner on whether they accurately verbalized key ' +
          'chart facts, numbers, abnormal results, audience-appropriate register, and a clear next ' +
          'step or recommendation. Do not require hidden history-taking items unless the supplied ' +
          'checklist asks for them.',
      )
    }

    if (!everyday && (truthy(mapGet(caseData, 'available_results')) || truthy(mapGet(caseData, 'investigation_events')))) {
      const viewedEventIds = [...new Set(
        learningEvents(caseData)
          .filter((it) => mapGet(it, 'event_type') === 'investigation_result_viewed')
          .map((it) => {
            const id = mapGet(it, 'event_id')
            if (id === null || id === undefined) return null
            const s = ktToString(id)
            return ktIsBlank(s) ? null : s
          })
          .filter((it): it is string => it !== null),
      )]
      parts.push(
        '\nINVESTIGATION VISIBILITY NOTE: `available_results` were visible to the learner ' +
          'before and during the encounter. Dynamic `investigation_events` were NOT visible ' +
          'unless their id appears in this viewed list: ' + prettyJson(viewedEventIds) + '. ' +
          'Do not penalize the learner for failing to discuss an unrevealed result, and never ' +
          'quote an app-authored result as learner speech.',
      )
    }

    const helpEvents = learningEvents(caseData).filter((it) => mapGet(it, 'event_type') === 'help_continue').length
    if (helpEvents > 0) {
      parts.push(
        `\nLIVE LANGUAGE SUPPORT: The learner used 'Help me continue' ${helpEvents} time(s). Do not ` +
          'shame or directly deduct points for using the scaffold. Do not treat the suggested question ' +
          'itself as unaided language retrieval; instead evaluate how naturally the learner delivered ' +
          'it, understood the answer, and continued the interaction. Suggest one concrete way to need ' +
          'less support next time.',
      )
    }

    const aids = mapGet(caseData, 'practice_aids')
    if (isKMap(aids)) {
      const used: string[] = []
      if (truthy(mapGet(aids, 'briefed'))) {
        used.push(
          'a pre-visit briefing naming the diagnosis and the questions to ask, read before ' +
            'the encounter began (so this session was never a diagnostic exercise — do ' +
            'not credit or fault the student for knowing what was wrong)',
        )
      }
      if (truthy(mapGet(aids, 'follow_up_english_focus'))) {
        used.push(
          'an established-patient chart plus a ready-made follow-up question plan reviewed ' +
            'before the visit (this was an English-speaking rehearsal, not a test of ' +
            'independently selecting the clinical agenda; judge how naturally, clearly and ' +
            'responsively the learner used the plan)',
        )
      }
      // A briefing already hands over sections 1-3; report the sheet only beyond that.
      const briefedSections = truthy(mapGet(aids, 'briefed')) ? 3 : 0
      const sectionsRevealed = numberToInt(mapGet(aids, 'sections_revealed'))
      if (sectionsRevealed !== null && sectionsRevealed > briefedSections) {
        used.push(`an open-book answer sheet (${sectionsRevealed} section(s) revealed)`)
      }
      const closingRevealed = numberToInt(mapGet(aids, 'closing_revealed'))
      if (closingRevealed !== null && closingRevealed > 0) {
        used.push(
          `an open-book closing script (level ${closingRevealed}) covering how to explain the diagnosis, ` +
            'state a plan, safety-net and teach-back',
        )
      }
      // The everyday counterpart of the answer sheet (EverydayPhrasebook), reported by level.
      const phrasebookRevealed = numberToInt(mapGet(aids, 'phrasebook_revealed'))
      if (phrasebookRevealed !== null && phrasebookRevealed > 0) {
        used.push(
          `an everyday phrasebook (level ${phrasebookRevealed} of 3) offering model expressions for this ` +
            'situation — at level 3 the complete sentences were on screen, so wording ' +
            'that matches them was read rather than retrieved',
        )
      }
      if (truthy(mapGet(aids, 'phrasebook_previewed'))) {
        used.push('a pre-start card showing a few model expressions before the conversation began')
      }
      if (truthy(mapGet(aids, 'guided_script'))) used.push('a guided script of model questions to read aloud')
      if (truthy(mapGet(aids, 'hints_used'))) {
        const hints = mapGet(aids, 'hints_used')
        used.push(`${ktToString(numberToInt(hints) ?? hints)} 'next question' hint(s)`)
      }
      if (used.length > 0) {
        parts.push(
          '\nPRACTICE AIDS: This was a deliberately scaffolded session — the student used ' +
            used.join(', ') + '. Do NOT penalize reliance on these aids or missing information ' +
            'the aids made obvious. Focus feedback on spoken language quality, pronunciation-relevant ' +
            'phrasing, and rapport. Be encouraging, and suggest one concrete way to depend less on the ' +
            'scaffolding next time.',
        )
      }
    }

    // ── Rubric anchors / checklist / empathy markers from the eval template ──
    const metrics = mapGet(evalData, 'metrics')
    if (metrics !== null) {
      parts.push('\nSCORING RUBRIC ANCHORS:\n' + prettyJson(metrics))
    }
    const isFollowUp = !everyday && str(mapGet(caseData, 'encounter_type')) === 'follow_up'
    const rawObjectives = mapGet(caseData, 'learning_objectives')
    const followUpObjectives: string[] = isKList(rawObjectives)
      ? rawObjectives
        .map((it) => (typeof it === 'string' ? ktTrim(it) : null))
        .filter((it): it is string => it !== null && it.length > 0)
      : []
    if (sections.includes('checklist') &&
      (followUpObjectives.length > 0 || mapGet(caseData, 'evaluation_checklist') !== null || mapGet(evalData, 'checklist') !== null)
    ) {
      // Follow-up's live checklist already uses learning_objectives; reuse the exact strings.
      const checklist = isFollowUp && followUpObjectives.length > 0
        ? followUpObjectives.map((it) => new Map<string, unknown>([['item', it], ['required', true]]))
        : mapGet(caseData, 'evaluation_checklist') ?? mapGet(evalData, 'checklist')
      parts.push(
        '\nCHECKLIST (evaluate each item against transcript):\n' + prettyJson(checklist) +
          '\nReturn every supplied item exactly once. If an item declares applicable=false, ' +
          'return status=not_applicable, required=false and passed=false, explain why briefly, ' +
          'and do not lower any score for it. Otherwise return status=passed or failed.',
      )
    }
    if (sections.includes('ice_empathy') && mapGet(evalData, 'empathy_markers') !== null) {
      parts.push('\nEMPATHY MARKERS TO DETECT:\n' + prettyJson(mapGet(evalData, 'empathy_markers')))
    }
    if (selfScores !== null && selfScores !== undefined && mapSize(selfScores) > 0) {
      parts.push('\nSTUDENT SELF-ASSESSMENT (include delta in output for comparison):\n' + prettyJson(selfScores))
    }
    const criteria = str(mapGet(evalData, 'custom_criteria_prose') ?? mapGet(caseData, 'custom_criteria_prose'))
    if (criteria.length > 0) {
      parts.push(`\nADDITIONAL EVALUATION CRITERIA:\n${criteria}`)
    }
    if (studentSoap !== null && studentSoap !== undefined && mapSize(studentSoap) > 0 && !everyday) {
      parts.push(
        '\n<STUDENT_SOAP>\nThe student wrote the following SOAP note. Compare it to your ideal SOAP ' +
          'note and include specific corrections for it in the `corrections` list.\n' +
          prettyJson(studentSoap) + '\n</STUDENT_SOAP>\n',
      )
    }

    if (!everyday && commitments.length > 0) {
      const lines = commitments.flatMap((c) => {
        const textVal = str(mapGet(c, 'text'))
        if (textVal.length === 0) return []
        return [new Map<string, unknown>([
          ['id', mapGet(c, 'id')],
          ['commitment', textVal],
          ['focus_area', str(mapGet(c, 'focus_area'))],
        ])]
      })
      if (lines.length > 0) {
        parts.push(
          '\nDEBRIEF COMMITMENTS TO CHECK:\nAfter a previous session\'s debrief, the student ' +
            'committed to the behaviors below. Judge each strictly from THIS transcript and add a ' +
            '"commitment_results" key to your JSON output:\n\n"commitment_results": [\n  {"id": ' +
            '<int, the commitment id given below>,\n    "commitment": "<the commitment text>",\n    ' +
            '"result": "<kept | missed | not_applicable>",\n    "evidence": "<short transcript ' +
            'quote, or why it was not applicable>"}\n]\n\nRules: "kept" needs direct transcript ' +
            'evidence; "missed" means a clear opportunity existed and the student did not do it; ' +
            '"not_applicable" means this scenario offered no real opportunity. Do not lower any scores ' +
            'because a commitment was missed — report it factually in commitment_results only.\n\n' +
            prettyJson(lines),
        )
      }
    }

    const result = parts.join('\n')
    const capped = result.length > 15_000 ? result.slice(0, 15_000) : result
    // Outside the cap on purpose: a long clinical_knowledge block must never truncate away the
    // output contract the nursing feedback card depends on.
    return nursing ? capped + '\n' + NursingTrack.assessmentContract(caseData, evalData) : capped
  },
}
