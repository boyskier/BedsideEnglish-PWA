// Port of analysis/NursingTrack.kt (unchanged a39adacf → HEAD). Everything the Nursing track knows
// about itself: task families, pathways, catalog cards, counterpart/framework routing, live
// role-play rules and the post-session scoring notes/contract.
//
// Kotlin `Map<String, Any?>` case/eval data is accepted as a JS `Map` or a plain object record
// (values may be org.json JSONObject/JSONArray, nested Maps/records, arrays or primitives).
// A JSONObject is never treated as a Kotlin `Map` (`as? Map<*, *>` fails on it in Kotlin too).
import { JSONArray, JSONObject, isJsonNull, javaDoubleString } from '@/lib/orgjson'
import { isKtWhitespace, ktIsBlank, ktIsNotBlank, ktTrim, toDoubleOrNull } from '@/lib/kt'
import { NursingScorecard } from './NursingScorecard'
import { NursingSignals } from './NursingSignals'

/** Kotlin `Map<String, Any?>` as the TS port receives it. */
export type KtAnyMap = ReadonlyMap<string, unknown> | Readonly<Record<string, unknown>>

const SESSION_MODE = 'nursing'
const CATALOG_GROUP = 'nursing'

const FAMILY_OET = 'OET role-play'
const FAMILY_HANDOVER = 'Handover & escalation'
const FAMILY_EDUCATION = 'Patient education'
const FAMILY_BEDSIDE = 'Bedside care'
const FAMILY_SPEAK_UP = 'Speak up for safety'
const FAMILY_INTERVIEW = 'Job interview'

const TASK_FAMILIES: readonly string[] = [
  FAMILY_OET,
  FAMILY_HANDOVER,
  FAMILY_EDUCATION,
  FAMILY_BEDSIDE,
  FAMILY_SPEAK_UP,
  FAMILY_INTERVIEW,
]

const PATHWAY_OET = 'oet'
const PATHWAY_US = 'us'
const PATHWAY_UK_AU = 'uk_au'
const PATHWAYS: readonly string[] = [PATHWAY_OET, PATHWAY_US, PATHWAY_UK_AU]

const COUNTERPARTS: ReadonlySet<string> = new Set(['patient', 'relative', 'physician', 'nurse', 'pharmacist', 'interviewer'])

const FRAMEWORK_OET = 'oet'
const FRAMEWORK_RUBRIC = 'rubric'

/** One nursing scenario as the picker renders it, resolved from a catalog row alone. */
export interface NursingTrackCard {
  id: string
  title: string
  description: string
  taskFamily: string
  difficulty: string
  assetPath: string
  pathways: string[]
  counterpart: string
  stationMinutes: number | null
}

export function nursingTrackCard(
  init: Pick<NursingTrackCard, 'id' | 'title' | 'description' | 'taskFamily' | 'difficulty' | 'assetPath'> & Partial<NursingTrackCard>,
): NursingTrackCard {
  return { pathways: [], counterpart: '', stationMinutes: null, ...init }
}

// ── Kotlin Map / Any? helpers ────────────────────────────────────────────────────────────

function isKtMap(v: unknown): v is KtAnyMap {
  if (v instanceof Map) return true
  if (v == null || typeof v !== 'object') return false
  if (v instanceof JSONObject || v instanceof JSONArray || isJsonNull(v) || Array.isArray(v) || v instanceof Set) return false
  return Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null
}

function mapGet(m: KtAnyMap, key: string): unknown {
  return m instanceof Map ? m.get(key) : (m as Record<string, unknown>)[key]
}

function mapEntries(m: KtAnyMap): [string, unknown][] {
  return m instanceof Map ? [...m.entries()].map(([k, v]) => [String(k), v]) : Object.entries(m)
}

/** Kotlin `Iterable<*>` (JS arrays and Sets; a String or a Map is not Iterable in Kotlin). */
function isKtIterable(v: unknown): v is Iterable<unknown> {
  return Array.isArray(v) || v instanceof Set
}

/** Kotlin `Any?.toString()` for the value shapes a case map holds (null → caller handles). */
function anyToString(v: unknown): string {
  if (typeof v === 'string') return v
  if (typeof v === 'number') return Number.isInteger(v) && !Object.is(v, -0) ? String(v) : javaDoubleString(v)
  if (typeof v === 'boolean') return String(v)
  if (v instanceof JSONObject || v instanceof JSONArray) return v.toString()
  if (isJsonNull(v)) return 'null'
  if (isKtMap(v)) return '{' + mapEntries(v).map(([k, x]) => `${k}=${x == null ? 'null' : anyToString(x)}`).join(', ') + '}'
  if (isKtIterable(v)) return '[' + [...v].map((x) => (x == null ? 'null' : anyToString(x))).join(', ') + ']'
  return String(v)
}

/** `caseData[key]?.toString()` */
function mapString(m: KtAnyMap, key: string): string | null {
  const v = mapGet(m, key)
  return v == null ? null : anyToString(v)
}

const removeSuffix = (s: string, suffix: string): string => (s.endsWith(suffix) ? s.slice(0, s.length - suffix.length) : s)
const ifBlank = (s: string, f: () => string): string => (ktIsBlank(s) ? f() : s)
const substringAfterLast = (s: string, ch: string): string => {
  const i = s.lastIndexOf(ch)
  return i < 0 ? s : s.substring(i + 1)
}

/** Kotlin Double.toInt(): truncation toward zero, NaN → 0, saturating at the Int range. */
function doubleToInt(d: number): number {
  if (Number.isNaN(d)) return 0
  if (d >= 2147483647) return 2147483647
  if (d <= -2147483648) return -2147483648
  return Math.trunc(d)
}

// ── Picker ───────────────────────────────────────────────────────────────────────────────

function pathwayLabel(pathway: string): string {
  switch (pathway) {
    case PATHWAY_OET: return 'OET Nursing'
    case PATHWAY_US: return 'US hospital (NCLEX-RN)'
    case PATHWAY_UK_AU: return 'UK · Australia · NZ'
    default: return pathway
  }
}

/** Sort rank for a task family; an unrecognized family sorts last (Int.MAX_VALUE). */
function taskFamilyRank(taskFamily: string): number {
  const i = TASK_FAMILIES.indexOf(taskFamily)
  return i >= 0 ? i : 2147483647
}

/** The families to show as filter chips: known ones in curriculum order, unknown ones alphabetically. */
function orderedTaskFamilies(present: Iterable<string>): string[] {
  const found = new Set([...present].filter((it) => ktIsNotBlank(it)))
  const unknown = [...found].filter((it) => !TASK_FAMILIES.includes(it))
  unknown.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  return [...TASK_FAMILIES.filter((it) => found.has(it)), ...unknown]
}

/** The pathway chips to show, in PATHWAYS order, for the pathways the cards actually carry. */
function orderedPathways(cards: Iterable<NursingTrackCard>): string[] {
  const found = new Set([...cards].flatMap((it) => it.pathways))
  return PATHWAYS.filter((it) => found.has(it))
}

/** Cards for one goal, or all of them when [pathway] is null. */
function filterByPathway(cards: NursingTrackCard[], pathway: string | null): NursingTrackCard[] {
  return pathway == null ? cards : cards.filter((it) => it.pathways.includes(pathway))
}

/** Map one catalog row to a card, or null when the row is not a usable nursing scenario. */
function cardFrom(row: JSONObject): NursingTrackCard | null {
  if (row.optString('group') !== CATALOG_GROUP) return null
  const assetPath = row.optString('asset_path')
  if (ktIsBlank(assetPath)) return null
  const fallbackId = removeSuffix(substringAfterLast(assetPath, '/'), '.json')
  const id = ifBlank(row.optString('id'), () => fallbackId)
  if (ktIsBlank(id)) return null

  const title = ifBlank(ifBlank(row.optString('team_title'), () => row.optString('patient_name')), () => fallbackId)
  const description = ifBlank(ifBlank(row.optString('team_description'), () => row.optString('chief_complaint')), () => 'Nursing scenario.')

  const minutesD = toDoubleOrNull(ktTrim(row.optString('station_minutes')))
  const minutes = minutesD == null ? null : doubleToInt(minutesD)
  return nursingTrackCard({
    id,
    title,
    description,
    taskFamily: row.optString('nursing_task'),
    difficulty: row.optString('difficulty').toLowerCase(),
    assetPath,
    pathways: parsePathways(row.opt('nursing_pathways')),
    counterpart: ktTrim(row.optString('counterpart')).toLowerCase(),
    stationMinutes: minutes != null && minutes > 0 ? minutes : null,
  })
}

/** Every nursing card in the catalog, in curriculum order then alphabetically by title. */
function cards(catalog: readonly JSONObject[]): NursingTrackCard[] {
  const out = catalog.map(cardFrom).filter((it): it is NursingTrackCard => it != null)
  return out.sort((a, b) => {
    const r = taskFamilyRank(a.taskFamily) - taskFamilyRank(b.taskFamily)
    if (r !== 0) return r < 0 ? -1 : 1
    return a.title < b.title ? -1 : a.title > b.title ? 1 : 0
  })
}

/** Pathways from a comma-joined string, a JSON array or a list. Unknown ids dropped, order normalised. */
function parsePathways(raw: unknown): string[] {
  let values: string[]
  if (raw instanceof JSONArray) {
    values = []
    for (let i = 0; i < raw.length(); i++) values.push(raw.optString(i))
  } else if (isKtIterable(raw)) {
    values = [...raw].map((it) => (it == null ? '' : anyToString(it)))
  } else if (typeof raw === 'string') {
    values = raw.split(',')
  } else {
    values = []
  }
  const set = new Set(values.map((it) => ktTrim(it).toLowerCase()))
  return PATHWAYS.filter((it) => set.has(it))
}

/** True when this case JSON declares itself a nursing scenario. */
function isNursingCase(caseData: KtAnyMap): boolean {
  const v = mapString(caseData, 'session_mode')
  return v != null && ktTrim(v).toLowerCase() === SESSION_MODE
}

/** The counterpart a case declares, or the one its family implies. `counterpartOf(JSONObject | Map)`. */
function counterpartOf(c: JSONObject | KtAnyMap): string {
  if (c instanceof JSONObject) {
    const declared = ktTrim(c.optString('counterpart')).toLowerCase()
    return COUNTERPARTS.has(declared) ? declared : NursingSignals.inferCounterpart(c.optString('nursing_task'))
  }
  const raw = mapString(c, 'counterpart')
  const declared = raw == null ? null : ktTrim(raw).toLowerCase()
  return declared != null && COUNTERPARTS.has(declared) ? declared : NursingSignals.inferCounterpart(mapString(c, 'nursing_task') ?? '')
}

function frameworkFor(family: string, evalTemplate: string): string {
  return ktTrim(family) === FAMILY_OET || ktTrim(evalTemplate) === 'nursing_oet_roleplay' ? FRAMEWORK_OET : FRAMEWORK_RUBRIC
}

/** OET role-plays are scored on the OET criteria; every other family on its own rubric. */
function frameworkOf(c: JSONObject | KtAnyMap): string {
  if (c instanceof JSONObject) return frameworkFor(c.optString('nursing_task'), c.optString('eval_template'))
  return frameworkFor(mapString(c, 'nursing_task') ?? '', mapString(c, 'eval_template') ?? '')
}

function stringList(raw: unknown): string[] {
  let values: string[]
  if (raw instanceof JSONArray) {
    values = []
    for (let i = 0; i < raw.length(); i++) values.push(raw.optString(i))
  } else if (isKtIterable(raw)) {
    values = [...raw].map((it) => (it == null ? '' : anyToString(it)))
  } else {
    values = []
  }
  return values.map((it) => ktTrim(it)).filter((it) => it.length > 0)
}

/** The brief's task list — the authority on what the learner was asked to do. */
function mustInclude(c: JSONObject | KtAnyMap): string[] {
  if (c instanceof JSONObject) return stringList(c.optJSONObject('team_brief')?.opt('must_include') ?? null)
  const brief = mapGet(c, 'team_brief')
  let raw: unknown = null
  if (brief instanceof JSONObject) raw = brief.opt('must_include')
  else if (isKtMap(brief)) raw = mapGet(brief, 'must_include')
  return stringList(raw)
}

// ── Live role-play ───────────────────────────────────────────────────────────────────────

function liveRolePlayRules(counterpart: string, taskFamily: string): string {
  const who = ktTrim(counterpart).toLowerCase()
  let extra: string
  if (ktTrim(taskFamily) === FAMILY_OET) {
    extra = '\n- This is an OET-style role-play of about five minutes. Let the nurse lead. Raise your ' +
      'worry or resistance early and hold it until the nurse genuinely addresses it. When the ' +
      'tasks feel covered, wind down naturally (thank them, confirm what you will do).'
  } else if (ktTrim(taskFamily) === FAMILY_INTERVIEW || who === 'interviewer') {
    extra = '\n- Ask one question at a time and wait for the full answer. Probe a vague answer once ' +
      'before moving on. Never tell the candidate how they did.'
  } else if (NursingSignals.CLINICIAN_COUNTERPARTS.has(who)) {
    extra = '\n- You are a busy colleague. If the nurse\'s message is unclear, disorganised, or has no ' +
      'request, respond the way a real colleague would (ask what they need, or what their ' +
      'concern is) rather than filling the gap for them.'
  } else {
    extra = '\n- You are not medically trained. If the nurse uses a medical term or abbreviation without ' +
      'explaining it, ask what it means.'
  }
  return ktTrimEnd(`

NURSING ROLE-PLAY RULES: You are voicing the other person in a spoken nursing practice scenario. The
learner is the nurse, speaking English as a second language.
- Stay in character for the whole conversation. Never mention being an AI, a simulation, or a test.
- Keep each turn short and spoken (usually one to three sentences). React to what the nurse actually
  said, not to what the case expects them to say.
- Never coach, hint, score, or correct the nurse's English, and never complete the nurse's task for
  them (do not volunteer the key information they are supposed to ask for, explain, or request).
- If you genuinely cannot understand something the nurse said, ask them to repeat or rephrase it,
  as a real person would.${extra}
`)
}

// ── Scoring ──────────────────────────────────────────────────────────────────────────────

/** Kotlin `trimIndent()` result of the SCORING_NOTE raw string (first/last blank lines dropped, no common indent). */
const SCORING_NOTE = `
NURSING SCOPE SCORING NOTE: This session is a nursing scenario, not a physician history-taking
station. The learner is a nurse, and the other voice may be a physician, another nurse, a patient,
or a relative. Score only what a nurse is responsible for: the structure, clarity, and safety of
what they said, and whether they achieved the task set out in the case brief.

Do not require, and do not reward, a diagnosis, a differential, a prescribing decision, or a
physician's management plan. A nurse who correctly states a concern and escalates it — rather than
naming the underlying diagnosis — has done the right thing, and a nurse who declines to answer
something outside their scope and says who will answer it has also done the right thing. Score
those as strengths, never as gaps.

Map the required score keys onto this session as follows, and judge each one against the supplied
rubric anchors rather than the generic clinical meaning of its name:
- \`clinical_reasoning_score\` — nursing judgement: the completeness and structure of the assessment,
  handover, or teaching, whether the urgency and the specific request were made explicit, and
  whether the learner stayed within nursing scope.
- \`medical_accuracy_score\` — accuracy and precision of the clinical information the learner
  conveyed: observations, trends, outstanding tasks, warning signs, and terminology.
- \`professionalism_score\` — collegiality and advocacy, including holding a safety concern under
  pushback from a more senior clinician, and empathy toward a patient or relative.
- \`grammar_score\` and \`fluency_score\` — spoken English as usual.

For the remaining clinical keys: set \`history_completeness\` to how completely the learner covered
what the case brief's \`must_include\` list required, not to how much past medical history they
elicited. Set \`ice_elicited\` true only when eliciting the patient's or relative's own ideas,
concerns, or expectations was actually part of this nursing task. Fill \`soap_note\` only with what
the transcript supports for this task, and leave any section empty rather than inventing a clinical
workup the nurse was never asked to perform. Report a \`misconception_review\` entry only for a
clinical claim the learner actually made, never for a physician-level judgement they correctly
left alone.

The case brief was visible to the learner throughout, by design: these scenarios assess structured
spoken communication, not recall of the chart. Do not penalize the learner for reading from it.`

/** Extra mapping for OET role-plays: the five stored scores in OET terms. */
const OET_NOTE = `OET ROLE-PLAY NOTE: This is an OET-style Nursing Speaking role-play (about five minutes, nurse with
a patient, relative or carer). Judge it the way an OET assessor would: on the four linguistic
criteria (Intelligibility, Fluency, Appropriateness of Language, Resources of Grammar and
Expression, each 0-6) and the five clinical communication criteria (Relationship-building,
Understanding and Incorporating the Patient's Perspective, Providing Structure,
Information-gathering, Information-giving, each 0-3). Keep the five stored 0-100 scores consistent
with those bands: \`grammar_score\` = Resources of Grammar and Expression; \`fluency_score\` = Fluency
together with Intelligibility; \`professionalism_score\` = Relationship-building together with the
Patient's Perspective; \`clinical_reasoning_score\` = Providing Structure together with
Information-gathering; \`medical_accuracy_score\` = Information-giving together with
Appropriateness of Language. Clinical knowledge is not assessed in OET Speaking — never lower a
score for a clinical detail the card did not ask for. Covering every task on the card matters.`

/** Extra mapping for job interviews: the clinical keys mean the interview dimensions. */
const INTERVIEW_NOTE = `NURSE JOB INTERVIEW NOTE: This is an employment interview, not a clinical encounter. The other voice
is an interviewer. Map the stored scores as follows: \`clinical_reasoning_score\` = answer structure
(STAR for behavioural questions) together with clinical judgement and safety in any scenario
question; \`medical_accuracy_score\` = accuracy of clinical content and use of the destination
country's terminology; \`professionalism_score\` = motivation, fit, and professional presence. Leave
\`soap_note\` sections empty and set \`ice_elicited\` false. Judge what the candidate said about their
own experience as given — do not invent facts about their background.`

/** The complete nursing scoring note for one case: the scope note plus its framework's mapping. */
function scoringNote(caseData: KtAnyMap): string {
  const family = ktTrim(mapString(caseData, 'nursing_task') ?? '')
  let sb = SCORING_NOTE
  if (frameworkOf(caseData) === FRAMEWORK_OET) sb += '\n\n' + OET_NOTE
  else if (family === FAMILY_INTERVIEW) sb += '\n\n' + INTERVIEW_NOTE
  return sb
}

/** The extra JSON key a nursing session's analysis must return, `nursing_assessment`. */
function assessmentContract(caseData: KtAnyMap, evalData: KtAnyMap): string {
  const tasks = mustInclude(caseData)
  const taskLines = tasks.length === 0 ? '(none listed)' : tasks.map((t, i) => `${i + 1}. ${t}`).join('\n')
  let criteriaSpec: string
  if (frameworkOf(caseData) === FRAMEWORK_OET) {
    const linguistic = NursingScorecard.OET_LINGUISTIC.map((it) => `"${it[0]}"`).join(', ')
    const clinical = NursingScorecard.OET_CLINICAL.map((it) => `"${it[0]}"`).join(', ')
    criteriaSpec = ktTrimEnd(`
    "criteria": {
      // OET linguistic criteria, integer band 0-6 each: ${linguistic}
      // OET clinical communication criteria, integer band 0-3 each: ${clinical}
      "<criterion key>": {"band": <integer>, "evidence": "<short transcript quote or reason>"}
    },`)
  } else {
    const metricsRaw = mapGet(evalData, 'metrics')
    const metrics: [string, string][] = isKtMap(metricsRaw)
      ? mapEntries(metricsRaw).map(([k, v]) => {
        const label = isKtMap(v) ? mapGet(v, 'label') : null
        return [k, label == null ? k : anyToString(label)]
      })
      : []
    const keysJoined = metrics.map((it) => `"${it[0]}" (${it[1]})`).join(', ')
    const keys = keysJoined.length === 0 ? 'the rubric metric keys' : keysJoined
    criteriaSpec = ktTrimEnd(`
    "criteria": {
      // One entry for EVERY rubric metric key: ${keys}
      "<metric key>": {"score": <integer 0-100 judged against that metric's anchors>, "evidence": "<short transcript quote or reason>"}
    },`)
  }
  return ktTrimEnd(`

NURSING ASSESSMENT OUTPUT (required for this session): add a top-level key "nursing_assessment" to
your JSON output, in addition to every other required key:

"nursing_assessment": {${criteriaSpec}
    "task_items": [
      // One entry per task below, in this exact order, restating the task text in "item".
      {"item": "<task text>", "status": "done | partial | missed", "evidence": "<short transcript quote, or what was missing>"}
    ],
    "safety_flags": [
      // Only for something the learner actually SAID or clearly failed to do that could harm a
      // patient or breach professional standards (wrong information, unsafe advice, missed
      // escalation of a deteriorating patient, privacy breach). Empty array when there is none.
      {"issue": "<what was unsafe>", "severity": "critical | major | minor", "quote": "<learner's words>"}
    ],
    "line_upgrades": [
      // 1-3 of the learner's weakest spoken lines for this task, rewritten the way a confident
      // native-speaking nurse in the destination country would say them.
      {"original": "<learner's exact words>", "better": "<improved line>", "why": "<one short reason>"}
    ]
}

Tasks from the learner's brief (score each one):
${taskLines}

Judge "status" strictly from the transcript: "done" needs clear evidence, "partial" means attempted
but incomplete or unclear, "missed" means no attempt. Never invent quotes.
`)
}

/** Kotlin `trimEnd()` (Char.isWhitespace). */
function ktTrimEnd(s: string): string {
  let end = s.length
  while (end > 0 && isKtWhitespace(s[end - 1])) end--
  return s.slice(0, end)
}

export const NursingTrack = {
  SESSION_MODE,
  CATALOG_GROUP,
  FAMILY_OET,
  FAMILY_HANDOVER,
  FAMILY_EDUCATION,
  FAMILY_BEDSIDE,
  FAMILY_SPEAK_UP,
  FAMILY_INTERVIEW,
  TASK_FAMILIES,
  PATHWAY_OET,
  PATHWAY_US,
  PATHWAY_UK_AU,
  PATHWAYS,
  COUNTERPARTS,
  FRAMEWORK_OET,
  FRAMEWORK_RUBRIC,
  SCORING_NOTE,
  OET_NOTE,
  INTERVIEW_NOTE,
  pathwayLabel,
  taskFamilyRank,
  orderedTaskFamilies,
  orderedPathways,
  filterByPathway,
  cardFrom,
  cards,
  parsePathways,
  isNursingCase,
  counterpartOf,
  frameworkOf,
  mustInclude,
  liveRolePlayRules,
  scoringNote,
  assessmentContract,
}
