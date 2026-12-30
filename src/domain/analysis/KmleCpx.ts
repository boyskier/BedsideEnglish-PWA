// Port of analysis/KmleCpx.kt (HEAD fbb2da4e). The Korean CPX track (한국 의사국가시험 실기 대비):
// a Korean medical student interviews a Korean-speaking standardized patient and is graded on a
// Korean CPX-style checklist. Content lives in `kmle_cpx/` (common.json, presentations/*.json,
// case_index.json). Sessions are stored under SESSION_MODE with ANALYSIS_DOMAIN.
//
// Kotlin nested data classes are exported as `KmleCpx<Name>` interfaces/classes with lower-camel
// factories applying the Kotlin defaults. `SessionCase` keeps its `by lazy` members as cached getters.
import { JSONArray, JSONObject, isJsonNull, javaStringHash } from '@/lib/orgjson'
import { ktIsBlank, ktIsNotBlank, ktTrim, toIntOrNull } from '@/lib/kt'
import { SpScript, type SpScriptFact, type SpScriptManeuver, type SpScriptScript } from './SpScript'

// ── Constants ─────────────────────────────────────────────────────────────────────────────

const SESSION_MODE = 'kmle_cpx'
const ANALYSIS_DOMAIN = 'kmle'
const GENERAL_PRESENTATION = 'general'
const CASE_KEY = 'kmle_cpx'

const STATUS_DONE = 'done'
const STATUS_PARTIAL = 'partial'
const STATUS_MISSED = 'missed'
const STATUS_NA = 'na'
const STATUS_UNSCORED = 'unscored'

const SECTION_OPENING = 'opening'
const SECTION_HISTORY = 'history'
const SECTION_EXAM = 'physical_exam'
const SECTION_EDUCATION = 'education'
const SECTION_CONTENT = 'clinical_content'
const SECTION_PPI = 'ppi'

const DEFAULT_SECTION_ORDER: readonly string[] = [
  SECTION_OPENING, SECTION_HISTORY, SECTION_EXAM, SECTION_EDUCATION, SECTION_CONTENT, SECTION_PPI,
]
const DEFAULT_SECTION_LABELS: ReadonlyMap<string, string> = new Map([
  [SECTION_OPENING, '면담 시작'],
  [SECTION_HISTORY, '병력청취'],
  [SECTION_EXAM, '신체진찰'],
  [SECTION_EDUCATION, '환자교육·마무리'],
  [SECTION_CONTENT, '진단·계획 (의학 내용)'],
  [SECTION_PPI, '환자-의사 관계 (PPI)'],
])

const TASK_HISTORY = 'history'
const TASK_EXAM = 'physical_exam'
const TASK_EDUCATION = 'education'
const ALL_TASKS: readonly string[] = [TASK_HISTORY, TASK_EXAM, TASK_EDUCATION]

const SCOPE_HISTORY = 'history'
const SCOPE_HISTORY_EXAM = 'history_exam'
const SCOPE_FULL = 'full'
const SCOPES: readonly string[] = [SCOPE_FULL, SCOPE_HISTORY_EXAM, SCOPE_HISTORY]

const SPEAKER_GUARDIAN = 'guardian'

const MOCK_STATION_CUT = 72
const MOCK_TOTAL_CUT_PERCENT = 72

// ── Data classes ──────────────────────────────────────────────────────────────────────────

export interface KmleCpxItem {
  id: string
  text: string
  say: string
  tags: string[]
  key: boolean
  applies: string
  conditional: boolean
  /** PPI and clinical-content items carry a longer description for the grader. */
  description: string
  /** True for a line taken from the case's own English `teaching.must_ask`. */
  fromCase: boolean
  /** A task (TASK_EXAM, TASK_EDUCATION) this item only makes sense with. */
  requires: string
}

export function kmleCpxItem(init: Pick<KmleCpxItem, 'id' | 'text'> & Partial<KmleCpxItem>): KmleCpxItem {
  return {
    say: '', tags: [], key: false, applies: '', conditional: false, description: '', fromCase: false, requires: '',
    ...init,
  }
}

export interface KmleCpxDifferentialGroup { key: string; label: string; examples: string[] }

export interface KmleCpxPresentation {
  id: string
  title: string
  englishTitle: string
  category: string
  doorComplaint: string
  groups: KmleCpxDifferentialGroup[]
  history: KmleCpxItem[]
  physicalExam: KmleCpxItem[]
  education: KmleCpxItem[]
  graderNotes: string[]
  caseIds: string[]
  scoreCaseMustAsk: boolean
  tasks: string[]
  taskStems: Map<string, string>
  kmleItem: string
}

export function kmleCpxPresentation(
  init: Omit<KmleCpxPresentation, 'scoreCaseMustAsk' | 'tasks' | 'taskStems' | 'kmleItem'> & Partial<KmleCpxPresentation>,
): KmleCpxPresentation {
  return { scoreCaseMustAsk: false, tasks: [...ALL_TASKS], taskStems: new Map(), kmleItem: '', ...init }
}

/** The problem sheet's fixed wording (`common.json` → `door_card`). */
export interface KmleCpxDoorCardConfig {
  title: string
  places: Map<string, string>
  taskIntro: string
  taskStems: Map<string, string>
  notes: string[]
}

export function kmleCpxDoorCardConfig(init: Partial<KmleCpxDoorCardConfig> = {}): KmleCpxDoorCardConfig {
  return {
    title: '문제 (제한시간 {minutes}분)',
    places: new Map([['outpatient', '외래'], ['emergency', '응급실'], ['ward', '병동']]),
    taskIntro: '응시자는 이 환자에게',
    taskStems: new Map([
      [TASK_HISTORY, '증상과 관련한 병력을 청취하'],
      [TASK_EXAM, '증상과 관련한 신체진찰을 시행하'],
      [TASK_EDUCATION, '추정진단과 향후 계획을 환자와 논의하'],
    ]),
    notes: [],
    ...init,
  }
}

/** Korean name pools by sex and age band (`common.json` → `patient_names`). */
export class KmleCpxNamePools {
  constructor(readonly surnames: string[], readonly given: Map<string, Map<string, string[]>>) {}
  get isEmpty(): boolean {
    return this.surnames.length === 0 || this.given.size === 0
  }
}

export class KmleCpxCommon {
  readonly disclaimer: string
  readonly stationMinutes: number
  readonly sectionOrder: string[]
  readonly sectionLabels: Map<string, string>
  readonly weights: Map<string, number>
  readonly opening: KmleCpxItem[]
  readonly historyBefore: KmleCpxItem[]
  readonly historyAfter: KmleCpxItem[]
  readonly examBefore: KmleCpxItem[]
  readonly examAfter: KmleCpxItem[]
  readonly education: KmleCpxItem[]
  readonly ppi: KmleCpxItem[]
  readonly clinicalContent: KmleCpxItem[]
  /** Top of the PPI scale: 4 (the exam's own scale) or 5 for sessions stored before it. */
  readonly ppiScale: number
  readonly ppiLevels: string[]
  readonly doorCard: KmleCpxDoorCardConfig
  readonly names: KmleCpxNamePools

  constructor(init: {
    disclaimer: string; stationMinutes: number; sectionOrder: string[]; sectionLabels: Map<string, string>
    weights: Map<string, number>; opening: KmleCpxItem[]; historyBefore: KmleCpxItem[]; historyAfter: KmleCpxItem[]
    examBefore: KmleCpxItem[]; examAfter: KmleCpxItem[]; education: KmleCpxItem[]; ppi: KmleCpxItem[]
    clinicalContent: KmleCpxItem[]; ppiScale?: number; ppiLevels?: string[]; doorCard?: KmleCpxDoorCardConfig
    names?: KmleCpxNamePools
  }) {
    this.disclaimer = init.disclaimer
    this.stationMinutes = init.stationMinutes
    this.sectionOrder = init.sectionOrder
    this.sectionLabels = init.sectionLabels
    this.weights = init.weights
    this.opening = init.opening
    this.historyBefore = init.historyBefore
    this.historyAfter = init.historyAfter
    this.examBefore = init.examBefore
    this.examAfter = init.examAfter
    this.education = init.education
    this.ppi = init.ppi
    this.clinicalContent = init.clinicalContent
    this.ppiScale = init.ppiScale ?? 5
    this.ppiLevels = init.ppiLevels ?? []
    this.doorCard = init.doorCard ?? kmleCpxDoorCardConfig()
    this.names = init.names ?? new KmleCpxNamePools([], new Map())
  }

  label(section: string): string {
    return this.sectionLabels.get(section) ?? DEFAULT_SECTION_LABELS.get(section) ?? section
  }

  /** "아주 우수" for the top of a 4-level scale; a plain "n점" when the snapshot carries no labels. */
  ppiLevelLabel(score: number | null): string {
    if (score == null) return '채점 안 됨'
    if (this.ppiLevels.length === this.ppiScale && score >= 1 && score <= this.ppiScale) return this.ppiLevels[score - 1]
    return `${score}점`
  }
}

/** One graded line of the session's checklist. [key] is unique across the whole checklist. */
export interface KmleCpxChecklistItem { key: string; section: string; item: KmleCpxItem }

export interface KmleCpxChecklistSection { key: string; label: string; items: KmleCpxChecklistItem[] }

/** One case's row in `case_index.json`. */
export interface KmleCpxIndexEntry {
  caseId: string
  presentationId: string
  doorComplaint: string
  speaker: string
}

export function kmleCpxIndexEntry(caseId: string, presentationId: string, doorComplaint: string, speaker = ''): KmleCpxIndexEntry {
  return { caseId, presentationId, doorComplaint, speaker }
}

/** The problem sheet the learner reads on entering, in the exam's own layout. */
export interface KmleCpxSituationCard {
  title: string
  intro: string
  /** "혈압: 118/76 mmHg" … in the sheet's order; empty when the case has no authored vitals. */
  vitals: string[]
  taskIntro: string
  tasks: string[]
  complaintHint: string
  notes: string[]
  /** Results already in hand before the encounter, chart-style English. */
  results: string[]
}

export interface KmleCpxMockVerdict { total: number; max: number; stationsPassed: number; stationsNeeded: number; passed: boolean }

/** One scripted finding, and whether the learner performed the examination that reveals it. */
export interface KmleCpxExamReviewRow { maneuver: string; name: string; finding: string; painful: boolean; performed: boolean }

/** Read back from a composed case (see composeCaseJson). Lazy Kotlin members are cached getters. */
export class KmleCpxSessionCase {
  private _caseItems?: KmleCpxItem[]
  private _tasks?: string[]
  private _checklist?: KmleCpxChecklistSection[]
  private _script?: SpScriptScript | null
  private _situationCard?: KmleCpxSituationCard
  private _maneuvers?: Map<string, SpScriptManeuver>

  readonly case: JSONObject

  constructor(
    caseObject: JSONObject,
    readonly presentation: KmleCpxPresentation,
    readonly common: KmleCpxCommon,
    readonly age: number | null,
    readonly gender: string,
    /** This case's own door-card complaint from the index; blank means the station's. */
    readonly doorComplaint: string = '',
    readonly speaker: string = '',
    /** How far this session goes (SCOPES); sessions stored before scopes existed are SCOPE_FULL. */
    readonly scope: string = SCOPE_FULL,
    /** The Korean name on the sheet; blank for sessions stored before names existed. */
    readonly patientName: string = '',
  ) {
    this.case = caseObject
  }

  /** A family member answers: every child, and any adult the index marks as unable to. */
  get usesGuardian(): boolean {
    return isChild(this.age) || this.speaker === SPEAKER_GUARDIAN
  }

  get caseItems(): KmleCpxItem[] {
    return (this._caseItems ??= caseMustAsk(this.case))
  }

  get tasks(): string[] {
    return (this._tasks ??= effectiveTasks(this.presentation, this.scope))
  }

  get checklist(): KmleCpxChecklistSection[] {
    return (this._checklist ??= checklist(this.common, this.presentation, this.age, this.gender, this.caseItems, this.tasks))
  }

  /** The one-line complaint summary used in titles and the grader. */
  get doorNote(): string {
    return doorNote(this.presentation, this.age, this.gender, this.doorComplaint, this.usesGuardian)
  }

  /** The case's authored standardized-patient script, when it has one. */
  get script(): SpScriptScript | null {
    if (this._script === undefined) this._script = SpScript.parse(this.case)
    return this._script
  }

  get situationCard(): KmleCpxSituationCard {
    return (this._situationCard ??= situationCard(this))
  }

  /** The maneuver vocabulary rows embedded at compose time (only those the script uses). */
  get maneuvers(): Map<string, SpScriptManeuver> {
    return (this._maneuvers ??= SpScript.parseManeuvers(
      new JSONObject().put('maneuvers', this.case.optJSONObject(CASE_KEY)?.optJSONArray('maneuvers') ?? new JSONArray()).toString(),
    ))
  }

  /** Korean name of a maneuver, falling back to its English name or id. */
  maneuverKo(id: string): string {
    return this.maneuvers.get(id)?.ko ?? id.split('_').join(' ')
  }
}

// ── Private helpers (Kotlin stdlib shapes) ─────────────────────────────────────────────────

const ifEmpty = (s: string, f: () => string): string => (s.length === 0 ? f() : s)
const ifBlank = (s: string, f: () => string): string => (ktIsBlank(s) ? f() : s)
const removeSuffix = (s: string, suffix: string): string => (s.endsWith(suffix) ? s.slice(0, s.length - suffix.length) : s)
const distinct = <T>(xs: readonly T[]): T[] => [...new Set(xs)]

/** `raw.opt(it)?.toString()?.trim()?.takeIf(String::isNotEmpty)` over a JSONArray. */
function strings(raw: JSONArray | null): string[] {
  if (raw == null) return []
  const out: string[] = []
  for (let i = 0; i < raw.length(); i++) {
    const v = raw.opt(i)
    if (v == null) continue
    const s = ktTrim(isJsonNull(v) ? 'null' : raw.optString(i))
    if (s.length > 0) out.push(s)
  }
  return out
}

/** `raw?.keys()?.mapNotNull { k -> raw.optString(k).trim().takeIf { it.isNotEmpty() }?.let { k to it } }?.toMap()`. */
function stringMap(raw: JSONObject | null): Map<string, string> {
  const out = new Map<string, string>()
  if (raw == null) return out
  for (const k of raw.keys()) {
    const v = ktTrim(raw.optString(k))
    if (v.length > 0) out.set(k, v)
  }
  return out
}

/** Kotlin `Map + Map`: left order kept, right values override, new right keys appended. */
function mapPlus<K, V>(a: ReadonlyMap<K, V>, b: ReadonlyMap<K, V>): Map<K, V> {
  const out = new Map(a)
  for (const [k, v] of b) out.set(k, v)
  return out
}

/** Java Math.floorMod for int. */
const floorMod = (x: number, y: number): number => ((x % y) + y) % y

// ── Scope ────────────────────────────────────────────────────────────────────────────────

function scopeLabel(scope: string): string {
  switch (scope) {
    case SCOPE_HISTORY: return '병력청취만'
    case SCOPE_HISTORY_EXAM: return '병력청취 + 신체진찰'
    default: return '전체 (병력·진찰·설명)'
  }
}

function normalizeScope(raw: string | null | undefined): string {
  if (raw == null) return SCOPE_FULL
  const t = ktTrim(raw)
  return SCOPES.includes(t) ? t : SCOPE_FULL
}

function scopeTasks(scope: string): Set<string> {
  switch (normalizeScope(scope)) {
    case SCOPE_HISTORY: return new Set([TASK_HISTORY])
    case SCOPE_HISTORY_EXAM: return new Set([TASK_HISTORY, TASK_EXAM])
    default: return new Set(ALL_TASKS)
  }
}

/** The tasks this session asks for, in sheet order: the station's own, narrowed by the scope. */
function effectiveTasks(presentation: KmleCpxPresentation, scope: string): string[] {
  const allowed = scopeTasks(scope)
  const t = presentation.tasks.filter((it) => allowed.has(it))
  return t.length === 0 ? [TASK_HISTORY] : t
}

// ── Parsing ──────────────────────────────────────────────────────────────────────────────

function parseItems(raw: JSONArray | null): KmleCpxItem[] {
  if (raw == null) return []
  const out: KmleCpxItem[] = []
  for (let i = 0; i < raw.length(); i++) {
    const o = raw.optJSONObject(i)
    if (o == null) continue
    const id = ktTrim(o.optString('id'))
    const text = ktTrim(o.optString('text'))
    if (id.length === 0 || text.length === 0) continue
    out.push(kmleCpxItem({
      id,
      text,
      say: ktTrim(o.optString('say')),
      tags: strings(o.optJSONArray('tags')),
      key: o.optBoolean('key', false),
      applies: ktTrim(o.optString('applies')).toLowerCase(),
      conditional: o.optBoolean('conditional', false),
      description: ktTrim(o.optString('description')),
      requires: ktTrim(o.optString('requires')),
    }))
  }
  return out
}

function parsePresentationObject(json: JSONObject): KmleCpxPresentation | null {
  const id = ktTrim(json.optString('id'))
  const title = ktTrim(json.optString('title'))
  if (id.length === 0 || title.length === 0) return null
  const arr = json.optJSONArray('differential_groups')
  const groups: KmleCpxDifferentialGroup[] = []
  if (arr != null) {
    for (let i = 0; i < arr.length(); i++) {
      const g = arr.optJSONObject(i)
      if (g == null) continue
      const key = ktTrim(g.optString('key'))
      if (key.length === 0) continue
      groups.push({ key, label: ktTrim(g.optString('label')), examples: strings(g.optJSONArray('examples')) })
    }
  }
  const declaredRaw = strings(json.optJSONArray('tasks')).filter((it) => ALL_TASKS.includes(it))
  const declared = declaredRaw.length === 0 ? ALL_TASKS : declaredRaw
  return kmleCpxPresentation({
    id,
    title,
    englishTitle: ktTrim(json.optString('english_title')),
    category: ifEmpty(ktTrim(json.optString('category')), () => '기타'),
    doorComplaint: ktTrim(json.optString('door_complaint')),
    groups,
    history: parseItems(json.optJSONArray('history')),
    physicalExam: parseItems(json.optJSONArray('physical_exam')),
    education: parseItems(json.optJSONArray('education')),
    graderNotes: strings(json.optJSONArray('grader_notes')),
    caseIds: strings(json.optJSONArray('case_ids')),
    scoreCaseMustAsk: json.optBoolean('score_case_must_ask', false),
    tasks: ALL_TASKS.filter((it) => declared.includes(it)),
    taskStems: stringMap(json.optJSONObject('task_stems')),
    kmleItem: ktTrim(json.optString('kmle_item')),
  })
}

/** `parsePresentation(json: JSONObject)` and `parsePresentation(text: String)` (runCatching → null). */
function parsePresentation(jsonOrText: JSONObject | string): KmleCpxPresentation | null {
  if (typeof jsonOrText === 'string') {
    try {
      return parsePresentationObject(new JSONObject(jsonOrText))
    } catch {
      return null
    }
  }
  return parsePresentationObject(jsonOrText)
}

function parseCommonObject(json: JSONObject): KmleCpxCommon {
  const labels = new Map<string, string>()
  const lo = json.optJSONObject('section_labels')
  if (lo != null) for (const k of lo.keys()) labels.set(k, lo.optString(k))
  const weights = new Map<string, number>()
  const wo = json.optJSONObject('weights')
  if (wo != null) for (const k of wo.keys()) weights.set(k, wo.optDouble(k, 0.0))
  const sectionOrder = strings(json.optJSONArray('section_order'))
  const ppiScaleRaw = json.optInt('ppi_scale', 5)
  const dc = json.optJSONObject('door_card')
  let doorCard: KmleCpxDoorCardConfig
  if (dc != null) {
    const defaults = kmleCpxDoorCardConfig()
    doorCard = kmleCpxDoorCardConfig({
      title: ifEmpty(ktTrim(dc.optString('title')), () => defaults.title),
      places: mapPlus(defaults.places, stringMap(dc.optJSONObject('places'))),
      taskIntro: ifEmpty(ktTrim(dc.optString('task_intro')), () => defaults.taskIntro),
      taskStems: mapPlus(defaults.taskStems, stringMap(dc.optJSONObject('task_stems'))),
      notes: strings(dc.optJSONArray('notes')),
    })
  } else {
    doorCard = kmleCpxDoorCardConfig()
  }
  const pn = json.optJSONObject('patient_names')
  let names: KmleCpxNamePools
  if (pn != null) {
    const given = new Map<string, Map<string, string[]>>()
    for (const sex of ['female', 'male']) {
      const bands = pn.optJSONObject(sex)
      const m = new Map<string, string[]>()
      if (bands != null) for (const band of bands.keys()) m.set(band, strings(bands.optJSONArray(band)))
      given.set(sex, m)
    }
    names = new KmleCpxNamePools(strings(pn.optJSONArray('surnames')), given)
  } else {
    names = new KmleCpxNamePools([], new Map())
  }
  return new KmleCpxCommon({
    disclaimer: ktTrim(json.optString('disclaimer')),
    stationMinutes: Math.max(json.optInt('station_minutes', 0), 0),
    sectionOrder: sectionOrder.length === 0 ? [...DEFAULT_SECTION_ORDER] : sectionOrder,
    sectionLabels: labels,
    weights,
    opening: parseItems(json.optJSONArray('opening')),
    historyBefore: parseItems(json.optJSONArray('history_before')),
    historyAfter: parseItems(json.optJSONArray('history_after')),
    examBefore: parseItems(json.optJSONArray('physical_exam_before')),
    examAfter: parseItems(json.optJSONArray('physical_exam_after')),
    education: parseItems(json.optJSONArray('education')),
    ppi: parseItems(json.optJSONArray('ppi')),
    clinicalContent: parseItems(json.optJSONArray('clinical_content')),
    ppiScale: ppiScaleRaw >= 2 && ppiScaleRaw <= 10 ? ppiScaleRaw : 5,
    ppiLevels: strings(json.optJSONArray('ppi_levels')),
    doorCard,
    names,
  })
}

/** `parseCommon(json: JSONObject)` and `parseCommon(text: String)` (unparsable text → empty object). */
function parseCommon(jsonOrText: JSONObject | string): KmleCpxCommon {
  if (typeof jsonOrText === 'string') {
    let o: JSONObject
    try {
      o = new JSONObject(jsonOrText)
    } catch {
      o = new JSONObject()
    }
    return parseCommonObject(o)
  }
  return parseCommonObject(jsonOrText)
}

function parseCaseIndex(text: string): Map<string, KmleCpxIndexEntry> {
  let cases: JSONObject | null
  try {
    cases = new JSONObject(text).optJSONObject('cases')
  } catch {
    cases = null
  }
  const out = new Map<string, KmleCpxIndexEntry>()
  if (cases == null) return out
  for (const id of cases.keys()) {
    const row = cases.optJSONObject(id)
    if (row == null) continue
    const presentation = ifEmpty(ktTrim(row.optString('presentation')), () => GENERAL_PRESENTATION)
    out.set(id, kmleCpxIndexEntry(id, presentation, ktTrim(row.optString('door_complaint')), ktTrim(row.optString('speaker'))))
  }
  return out
}

/** Every case that can be played at [presentation]: its own list, then every indexed case filed under it (sorted). */
function casePool(presentation: KmleCpxPresentation, index: ReadonlyMap<string, KmleCpxIndexEntry>): string[] {
  const indexed = [...index.values()].filter((it) => it.presentationId === presentation.id).map((it) => it.caseId)
  indexed.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  return distinct([...presentation.caseIds, ...indexed])
}

/** The case's own `teaching.must_ask` objectives, as checklist items (English text). */
function caseMustAsk(c: JSONObject): KmleCpxItem[] {
  const rows = c.optJSONObject('teaching')?.optJSONArray('must_ask') ?? null
  if (rows == null) return []
  const out: KmleCpxItem[] = []
  for (let i = 0; i < rows.length(); i++) {
    const r = rows.optJSONObject(i)
    const objective = r == null ? '' : ktTrim(r.optString('objective'))
    if (objective.length === 0) continue
    out.push(kmleCpxItem({ id: `case_${i + 1}`, text: objective, fromCase: true }))
  }
  return out
}

// ── Patient facts ────────────────────────────────────────────────────────────────────────

/** Case `gender` normalised to "female" / "male" / "". */
function genderOf(c: JSONObject): string {
  const g = ktTrim(c.optString('gender')).toLowerCase()
  if (g.startsWith('f') || g === 'woman' || g === 'girl') return 'female'
  if (g.startsWith('m') || g === 'man' || g === 'boy') return 'male'
  return ''
}

/**
 * `Number.toInt()` for a value org.json parsed (Integer/Long/BigInteger/BigDecimal): the fraction
 * is dropped and the low 32 bits kept (intValue()), like orgjson's own optInt.
 */
function numberToInt(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.trunc(n) | 0
}

function ageOf(c: JSONObject): number | null {
  const raw = c.opt('age')
  if (raw == null) return null
  let age: number | null
  if (typeof raw === 'number') {
    age = numberToInt(raw)
  } else {
    // raw.toString(): JSONObject.NULL -> "null"; optString gives "" for it — neither has a digit.
    const m = /\d+/.exec(isJsonNull(raw) ? 'null' : c.optString('age'))
    age = m == null ? null : toIntOrNull(m[0])
  }
  return age != null && age >= 0 && age <= 120 ? age : null
}

/** Whether an item's `applies` condition holds for this patient. Unknown facts never exclude. */
function applies(item: KmleCpxItem, age: number | null, gender: string): boolean {
  switch (item.applies) {
    case 'female': return gender !== 'male'
    case 'male': return gender !== 'female'
    case 'female_reproductive_age': return gender !== 'male' && (age == null || (age >= 12 && age <= 55))
    case 'female_over_45': return gender !== 'male' && (age == null || age >= 45)
    case 'child': return age == null || age < 13
    case 'adult': return age == null || age >= 13
    default: return true
  }
}

function isChild(age: number | null): boolean {
  return age != null && age < 13
}

/** "45세 여자" / "7세 남자아이" / "환자" when the case gives neither. */
function patientLabel(age: number | null, gender: string): string {
  const child = isChild(age)
  let sex: string
  switch (gender) {
    case 'female': sex = child ? '여자아이' : '여자'; break
    case 'male': sex = child ? '남자아이' : '남자'; break
    default: sex = child ? '아이' : '환자'
  }
  return age != null ? `${age}세 ${sex}` : sex
}

/** The door note the learner reads before knocking, in the Korean CPX style. */
function doorNote(
  presentation: KmleCpxPresentation,
  age: number | null,
  gender: string,
  doorComplaint = '',
  guardian: boolean = isChild(age),
): string {
  const who = patientLabel(age, gender)
  const complaint = ifEmpty(ifEmpty(ktTrim(doorComplaint), () => presentation.doorComplaint), () => `'${presentation.title}'라고`)
  // Every label patientLabel can produce ends in a vowel, so the subject particle is always 가.
  const withGuardian = guardian || isChild(age) ? ' 보호자와 함께' : ''
  return `${who}가${withGuardian} ${complaint} 왔다.`
}

// ── Name and problem sheet ───────────────────────────────────────────────────────────────

/** True when the last syllable of [word] has a final consonant (받침), which picks 은/이 over 는/가. */
function hasBatchim(word: string): boolean {
  const t = ktTrim(word)
  if (t.length === 0) return false
  const last = t.charCodeAt(t.length - 1)
  if (last < 0xac00 || last > 0xd7a3) return false
  return (last - 0xac00) % 28 !== 0
}

function ageBand(age: number | null): string {
  if (age == null) return 'adult'
  if (age < 13) return 'child'
  if (age < 25) return 'teen'
  if (age < 45) return 'adult'
  if (age < 65) return 'middle'
  return 'elder'
}

/** A Korean name for this case's patient, fixed by the case id (Java String.hashCode). */
function koreanName(caseId: string, age: number | null, gender: string, pools: KmleCpxNamePools): string {
  if (pools.isEmpty) return ''
  const sex = gender === 'male' ? 'male' : gender === 'female' ? 'female' : (javaStringHash(caseId) & 1) === 0 ? 'female' : 'male'
  const bands = pools.given.get(sex) ?? new Map<string, string[]>()
  let given = bands.get(ageBand(age)) ?? []
  if (given.length === 0) given = [...bands.values()].flat()
  if (given.length === 0) return ''
  const surname = pools.surnames[floorMod(javaStringHash(`s:${caseId}`), pools.surnames.length)]
  return surname + given[floorMod(javaStringHash(`g:${caseId}`), given.length)]
}

/** Where the sheet says the patient came: outpatient / emergency / ward. */
function placeKey(c: JSONObject): string {
  const authored = ktTrim(c.optString('care_setting')).toLowerCase()
  const system = ktTrim(c.optString('system')).toLowerCase()
  if (['emergency_department', 'emergency room', 'ed'].includes(authored) || system === 'em') return 'emergency'
  if (['inpatient', 'ward', 'hospital_ward'].includes(authored)) return 'ward'
  return 'outpatient'
}

/** The composed case's pre-encounter results as sheet lines. */
function sheetResults(c: JSONObject): string[] {
  const rows = c.optJSONObject(CASE_KEY)?.optJSONArray('sheet_results') ?? null
  if (rows == null) return []
  const out: string[] = []
  for (let i = 0; i < rows.length(); i++) {
    const r = rows.optJSONObject(i)
    if (r == null) continue
    const test = ktTrim(r.optString('test'))
    const value = ktTrim(r.optString('value'))
    if (test.length === 0 || value.length === 0) continue
    const unit = ktTrim(r.optString('unit'))
    const range = ktTrim(r.optString('reference_range'))
    let sb = test + ': ' + value
    if (unit.length > 0) sb += ' ' + unit
    if (range.length > 0) sb += ' (참고치 ' + range + ')'
    out.push(sb)
  }
  return out
}

function situationCard(session: KmleCpxSessionCase, stationMinutes: number = session.common.stationMinutes): KmleCpxSituationCard {
  const cfg = session.common.doorCard
  const name = session.patientName
  const label = patientLabel(session.age, session.gender)
  const place = cfg.places.get(placeKey(session.case)) ?? '외래'
  const child = isChild(session.age)
  const who = name.length === 0 ? label : child ? `${label} ${name}` : `${label} ${name} 씨`
  const subjectParticle = hasBatchim(who) ? '이' : '가'
  const companion = session.usesGuardian ? ' 보호자와 함께' : ''
  const intro = `${who}${subjectParticle}${companion} ${place}에 왔다.`

  const v = session.script?.vitals ?? null
  const vitals: string[] = []
  if (v != null && !SpScript.vitalsIsEmpty(v)) {
    if (ktIsNotBlank(v.bloodPressure)) vitals.push(`혈압: ${v.bloodPressure} mmHg`)
    if (v.heartRate != null) vitals.push(`맥박수: ${v.heartRate}회/분`)
    if (v.respRate != null) vitals.push(`호흡수: ${v.respRate}회/분`)
    if (v.tempC != null) vitals.push(`체온: ${SpScript.formatTemp(v.tempC)}`)
    // The exam sheet shows four signs; a low saturation is worth the fifth line.
    if (v.spo2 != null && v.spo2 < 95) vitals.push(`산소포화도: ${v.spo2}%`)
  }

  const tasks = effectiveTasks(session.presentation, session.scope)
  const stems = tasks.map((it) => session.presentation.taskStems.get(it) ?? cfg.taskStems.get(it) ?? '').filter((it) => ktIsNotBlank(it))
  const lines = stems.map((stem, i) => (i === stems.length - 1 ? `${stem}시오.` : `${stem}고,`))

  const complaint = ifBlank(session.doorComplaint, () => session.presentation.doorComplaint)
  return {
    title: cfg.title.split('{minutes}').join(String(stationMinutes)),
    intro,
    vitals,
    taskIntro: cfg.taskIntro,
    tasks: lines,
    complaintHint: ktTrim(removeSuffix(complaint, '고')),
    notes: cfg.notes,
    results: sheetResults(session.case),
  }
}

// ── Mock exam ────────────────────────────────────────────────────────────────────────────

function mockVerdict(scores: readonly (number | null)[]): KmleCpxMockVerdict {
  const max = scores.length * 100
  const total = scores.reduce<number>((a, it) => a + (it ?? 0), 0)
  const passedStations = scores.filter((it) => (it ?? 0) >= MOCK_STATION_CUT).length
  // 6 of 10 in the exam; scaled to the circuit length, rounded up.
  const needed = Math.ceil(scores.length * 0.6)
  const passed = scores.length > 0 && total * 100 >= max * MOCK_TOTAL_CUT_PERCENT && passedStations >= needed
  return { total, max, stationsPassed: passedStations, stationsNeeded: needed, passed }
}

function parseOrNull(caseJson: string): JSONObject | null {
  try {
    return new JSONObject(caseJson)
  } catch {
    return null
  }
}

/** Tag a composed session case as station [index] of mock exam [examId]. */
function withMockExam(caseJson: string, examId: string, index: number): string {
  const c = parseOrNull(caseJson)
  if (c == null) return caseJson
  const block = c.optJSONObject(CASE_KEY)
  if (block == null) return caseJson
  block.put('mock_exam', examId).put('mock_index', index)
  return c.toString()
}

function mockExamId(caseJson: string): string {
  try {
    return new JSONObject(caseJson).optJSONObject(CASE_KEY)?.optString('mock_exam') ?? ''
  } catch {
    return ''
  }
}

/** Rewrite the stored scope of a composed session case (the learner changed it on the sheet). */
function withScope(caseJson: string, scope: string): string {
  const c = parseOrNull(caseJson)
  if (c == null) return caseJson
  const block = c.optJSONObject(CASE_KEY)
  if (block == null) return caseJson
  block.put('scope', normalizeScope(scope))
  return c.toString()
}

/** Maneuvers the learner's turns performed, in the order first performed. */
function performedManeuvers(session: KmleCpxSessionCase, turns: ReadonlyArray<readonly [string, string]>): string[] {
  const vocabulary = [...session.maneuvers.values()]
  if (vocabulary.length === 0) return []
  return distinct(
    turns.filter(([role, text]) => (role === 'doctor' || role === 'user') && ktIsNotBlank(text))
      .flatMap((it) => SpScript.detect(it[1], vocabulary, true)),
  )
}

function examReview(session: KmleCpxSessionCase, turns: ReadonlyArray<readonly [string, string]>): KmleCpxExamReviewRow[] {
  const exam = session.script?.exam ?? []
  if (exam.length === 0) return []
  const performed = new Set(performedManeuvers(session, turns))
  return exam.map((f) => ({
    maneuver: f.maneuver,
    name: session.maneuverKo(f.maneuver),
    finding: f.finding,
    painful: SpScript.painful(f),
    performed: performed.has(f.maneuver),
  }))
}

export interface KmleAnswerKey {
  diagnosis: string; oneLiner: string; differentials: string[]; redFlags: string[]
  assessment: string; plan: string; history: { topic: string; answer: string }[]; isEmpty: boolean
}

/** Android KmleCpx.answerKey: authored case facts, available without a grader. */
function answerKey(session: KmleCpxSessionCase): KmleAnswerKey {
  const teaching = session.case.optJSONObject('teaching'), soap = session.case.optJSONObject('reference_soap')
  const fallback = [['현병력', 'hpi_details'], ['환자의 생각', 'ideas'], ['걱정', 'concerns'], ['기대', 'expectations'],
    ['과거력', 'pmh'], ['복용 약', 'medications'], ['사회력', 'social_hx']]
  const history = session.script?.history.length ? session.script.history : fallback.flatMap(([topic, key]) => {
    const answer = ktTrim(session.case.optString(key)); return answer === '' ? [] : [{ topic, answer }]
  })
  const result = { diagnosis: ktTrim(teaching?.optString('diagnosis') ?? ''), oneLiner: ktTrim(teaching?.optString('one_liner') ?? ''),
    differentials: strings(teaching?.optJSONArray('differentials') ?? null), redFlags: strings(teaching?.optJSONArray('red_flags') ?? null),
    assessment: ktTrim(soap?.optString('assessment') ?? ''), plan: ktTrim(soap?.optString('plan') ?? ''), history }
  return { ...result, isEmpty: Object.values(result).every((v) => v.length === 0) }
}

function sessionTitle(presentation: KmleCpxPresentation, age: number | null, gender: string, doorComplaint = ''): string {
  // The catch-all station's title says nothing about the patient, so its sessions are named
  // by their own complaint instead ("눈이 빨갛고 아프다고" → "눈이 빨갛고 아프다").
  const name = presentation.id === GENERAL_PRESENTATION && ktIsNotBlank(doorComplaint)
    ? removeSuffix(ktTrim(doorComplaint), '고')
    : presentation.title
  return `${name} · ${patientLabel(age, gender)}`
}

// ── Checklist assembly ───────────────────────────────────────────────────────────────────

/**
 * The graded checklist for one patient, in section order. Items whose `applies` condition
 * excludes this patient are dropped up front, so the grader is never asked about them.
 */
function checklist(
  common: KmleCpxCommon,
  presentation: KmleCpxPresentation,
  age: number | null,
  gender: string,
  caseItems: readonly KmleCpxItem[] = [],
  tasks: readonly string[] = presentation.tasks,
): KmleCpxChecklistSection[] {
  const usedKeys = new Set<string>()
  const keyed = (section: string, items: readonly KmleCpxItem[]): KmleCpxChecklistItem[] =>
    items.filter((it) => applies(it, age, gender) && (it.requires.length === 0 || tasks.includes(it.requires))).map((item) => {
      let key = `${section}.${item.id}`
      let n = 2
      while (usedKeys.has(key)) key = `${section}.${item.id}_${n++}`
      usedKeys.add(key)
      return { key, section, item }
    })

  const selfCare = common.education.findIndex((it) => it.id === 'self_care')
  const education = selfCare < 0
    ? [...common.education, ...presentation.education]
    : [...common.education.slice(0, selfCare + 1), ...presentation.education, ...common.education.slice(selfCare + 1)]
  const examined = tasks.includes(TASK_EXAM)
  const educated = tasks.includes(TASK_EDUCATION)
  // mapOf(...) evaluates its pairs in order, so keys are claimed section by section.
  const bySection = new Map<string, KmleCpxChecklistItem[]>()
  bySection.set(SECTION_OPENING, keyed(SECTION_OPENING, common.opening))
  bySection.set(SECTION_HISTORY, keyed(SECTION_HISTORY, [
    ...common.historyBefore, ...presentation.history,
    ...(presentation.scoreCaseMustAsk ? caseItems : []),
    ...common.historyAfter,
  ]))
  bySection.set(SECTION_EXAM, examined ? keyed(SECTION_EXAM, [...common.examBefore, ...presentation.physicalExam, ...common.examAfter]) : [])
  bySection.set(SECTION_EDUCATION, educated ? keyed(SECTION_EDUCATION, education) : [])
  bySection.set(SECTION_CONTENT, educated ? keyed(SECTION_CONTENT, common.clinicalContent) : [])
  bySection.set(SECTION_PPI, keyed(SECTION_PPI, common.ppi))
  const order = distinct([...common.sectionOrder, ...DEFAULT_SECTION_ORDER])
  const out: KmleCpxChecklistSection[] = []
  for (const key of order) {
    const items = bySection.get(key) ?? []
    if (items.length > 0) out.push({ key, label: common.label(key), items })
  }
  return out
}

// ── Session case ─────────────────────────────────────────────────────────────────────────

/** The vocabulary rows this case's script refers to, embedded so the snapshot is self-contained. */
function usedManeuvers(c: JSONObject, maneuversJson: string): JSONArray {
  const used = new Set((SpScript.parse(c)?.exam ?? []).map((it) => it.maneuver))
  const out = new JSONArray()
  if (used.size === 0 || ktIsBlank(maneuversJson)) return out
  let rows: JSONArray | null
  try {
    rows = new JSONObject(maneuversJson).optJSONArray('maneuvers')
  } catch {
    rows = null
  }
  if (rows == null) return out
  for (let i = 0; i < rows.length(); i++) {
    const row = rows.optJSONObject(i)
    if (row == null) continue
    if (used.has(row.optString('id'))) out.put(row)
  }
  return out
}

/**
 * Turn an English case into a Korean CPX session case. The presentation and common rubric are
 * embedded verbatim (snapshot rule); investigation results and doorknob scripts are removed.
 * `JSONObject(presentationJson)` is not guarded: an unparsable presentation throws, as in Kotlin.
 */
function composeCaseJson(
  baseCaseJson: string,
  presentationJson: string,
  commonJson: string,
  doorComplaint = '',
  speaker = '',
  scope: string = SCOPE_FULL,
  patientName: string | null = null,
  maneuversJson = '',
): string {
  let c: JSONObject
  try {
    c = new JSONObject(baseCaseJson)
  } catch {
    c = new JSONObject()
  }
  const presentation = new JSONObject(presentationJson)
  let common: JSONObject
  try {
    common = new JSONObject(commonJson)
  } catch {
    common = new JSONObject()
  }
  const sheet = c.optJSONArray('available_results') ?? new JSONArray()
  const name = patientName ?? koreanName(c.optString('id'), ageOf(c), genderOf(c), parseCommon(common).names)
  for (const k of [
    'investigation_events', 'available_results', 'doorknob_disclosure', 'doorknob_probability',
    'kickoff_text', 'persona_override', 'coaching_mode',
    // English objectives drive the live English coverage checklist, which Korean speech
    // can never tick; the CPX checklist is graded after the session instead.
    'learning_objectives',
  ]) c.remove(k)
  c.put('session_mode', SESSION_MODE)
  const minutes = common.optInt('station_minutes', 0)
  if (minutes > 0) c.put('station_minutes', minutes)
  c.put(
    CASE_KEY,
    new JSONObject()
      .put('presentation', presentation)
      .put('common', common)
      .put('door_complaint', ktTrim(doorComplaint))
      .put('speaker', ktTrim(speaker))
      .put('scope', normalizeScope(scope))
      .put('patient_name', name)
      .put('maneuvers', usedManeuvers(c, maneuversJson))
      .put('sheet_results', sheet),
  )
  return c.toString()
}

/** Kotlin `Any?.toString()` for a Map<String, Any?> value (strings, numbers, booleans, JSON values). */
function anyToString(v: unknown): string {
  if (typeof v === 'string') return v
  if (v instanceof JSONObject || v instanceof JSONArray) return v.toString()
  if (isJsonNull(v)) return 'null'
  return String(v)
}

/** `isKmleCase(caseJson: String)` and `isKmleCase(caseData: Map<String, Any?>)`. */
function isKmleCase(caseJsonOrData: string | ReadonlyMap<string, unknown> | Record<string, unknown>): boolean {
  if (typeof caseJsonOrData === 'string') {
    try {
      return new JSONObject(caseJsonOrData).optString('session_mode') === SESSION_MODE
    } catch {
      return false
    }
  }
  const v = caseJsonOrData instanceof Map ? caseJsonOrData.get('session_mode') : (caseJsonOrData as Record<string, unknown>)['session_mode']
  return v != null && ktTrim(anyToString(v)) === SESSION_MODE
}

function isKmleSession(mode: string | null | undefined, analysisDomain: string | null | undefined): boolean {
  return mode === SESSION_MODE || analysisDomain === ANALYSIS_DOMAIN
}

/** Read back what composeCaseJson embedded, or null for anything that is not a CPX case. */
function sessionCase(caseJson: string): KmleCpxSessionCase | null {
  const c = parseOrNull(caseJson)
  if (c == null) return null
  const block = c.optJSONObject(CASE_KEY)
  if (block == null) return null
  const po = block.optJSONObject('presentation')
  const presentation = po == null ? null : parsePresentation(po)
  if (presentation == null) return null
  const common = parseCommon(block.optJSONObject('common') ?? new JSONObject())
  return new KmleCpxSessionCase(
    c, presentation, common, ageOf(c), genderOf(c),
    block.optString('door_complaint'), block.optString('speaker'),
    normalizeScope(block.optString('scope')), ktTrim(block.optString('patient_name')),
  )
}

// ── Live patient ─────────────────────────────────────────────────────────────────────────

/**
 * Sex of whoever speaks in this station ("female" / "male" / "" when unknown): the patient, or for
 * a guardian station the family member, who is fixed by the case id. The prompt and the voice both
 * read it, so a mother is never given a man's voice. (KmleCpx.kt speakerGender, Android 49191a7)
 */
function speakerGenderOf(session: KmleCpxSessionCase): string {
  if (!session.usesGuardian) return session.gender
  const h = javaStringHash(`v:${session.case.optString('id')}`)
  return ((h % 2) + 2) % 2 === 0 ? 'female' : 'male'
}

function speakerGender(caseJson: string): string {
  const session = sessionCase(caseJson)
  if (session != null) return speakerGenderOf(session)
  const c = parseOrNull(caseJson)
  return c == null ? '' : genderOf(c)
}

function careSettingKo(c: JSONObject): string {
  const authored = ktTrim(c.optString('care_setting')).toLowerCase()
  const system = ktTrim(c.optString('system')).toLowerCase()
  if (['emergency_department', 'emergency room', 'ed'].includes(authored) || system === 'em') return '응급실'
  if (['inpatient', 'ward', 'hospital_ward'].includes(authored)) return '병동'
  return '외래 진료실'
}

function factOr(c: JSONObject, key: string, fallback: string): string {
  return ifEmpty(ktTrim(c.optString(key)), () => fallback)
}

const OPENING_ROW = /^\s*opening\b/i

/** Marks a script row whose absent facts are given one at a time, only when named. */
const ABSENT_TAG = '(없는 것은 직접 물을 때만)'

/** Marks a script row holding the patient's own idea, concern or expectation. */
const PERSPECTIVE_TAG = '(이 질문을 직접 받을 때만)'

function scriptRow(fact: SpScriptFact): string {
  const tag = SpScript.isPatientPerspective(fact.topic) ? ` ${PERSPECTIVE_TAG}` : SpScript.listsAbsentFacts(fact.answer) ? ` ${ABSENT_TAG}` : ''
  return `- ${fact.topic}: ${fact.answer}${tag}`
}

const GUARDIAN_RULES = `

[보호자 역할] 환자가 어린아이이므로, 당신은 아이와 함께 온 엄마 또는 아빠(보호자)로서 대답합니다. 아이의 증상은 보호자가 관찰한 대로 말하고, 보호자 자신의 걱정도 같은 규칙에 따라 물어볼 때만 말합니다.`

const FAMILY_RULES = `

[보호자 역할] 환자가 지금 스스로 병력을 말하기 어려운 상태이므로, 당신은 환자와 함께 온 가족(배우자, 자녀, 부모 중 사례에 맞는 사람)으로서 대답합니다. 환자의 증상과 경과는 가족이 곁에서 보고 들은 만큼만 말하고, 환자 본인만 알 수 있는 느낌은 "본인은 잘 말을 못 해요"처럼 넘깁니다. 가족 자신의 걱정도 같은 규칙에 따라 물어볼 때만 말합니다. 학생이 환자를 직접 진찰하겠다고 하면 협조합니다.`

/**
 * System prompt for the Korean standardized patient. The case facts stay in English and the
 * persona is told to live them as a Korean patient, speaking only natural spoken Korean and only
 * as much as each question asks for.
 *
 * The disclosure rules lead the prompt and are repeated at its end, because a live voice model
 * otherwise drifts back to being a helpful assistant that tells everything it knows. When the
 * case has an `sp_script`, its rows are the only facts given: the English HPI summary would hand
 * the patient every fact in one paragraph.
 */
function buildPatientPrompt(caseJson: string): string {
  const session = sessionCase(caseJson)
  const c = session?.case ?? parseOrNull(caseJson) ?? new JSONObject()
  const age = ageOf(c)
  const gender = genderOf(c)
  // The door card is the most specific Korean statement of why this patient came.
  const title = session != null ? session.doorNote : ''
  const sexKo = gender === 'female' ? '여자' : gender === 'male' ? '남자' : '알 수 없음'
  const objective = ktTrim(c.optJSONObject('reference_soap')?.optString('objective') ?? '')
  // Which parent or relative speaks is settled here rather than left to the model, because the
  // session's voice is picked from the same answer (VoiceCatalog.genderConstraintFor).
  const speakerFemale = (session == null ? null : speakerGenderOf(session)) !== 'male'
  const guardian = isChild(age)
    ? GUARDIAN_RULES + ` 이 스테이션에서 당신은 아이의 ${speakerFemale ? '엄마' : '아빠'}입니다.`
    : session?.usesGuardian === true
      ? FAMILY_RULES + ' 이 스테이션에서 당신은 ' + (speakerFemale ? '여성 가족(아내, 딸, 어머니' : '남성 가족(남편, 아들, 아버지') + ' 중 사례에 맞는 사람)입니다.'
      : ''
  const name = session?.patientName ?? ''
  let nameLine: string
  if (name.length === 0) nameLine = '- 이름: 사례의 이름이 한국 이름이 아니면 같은 성별의 흔한 한국 이름을 하나 정해 끝까지 씁니다.'
  else if (isChild(age)) nameLine = `- 아이 이름: ${name} (학생이 확인하면 이 이름으로 답합니다)`
  else if (session?.usesGuardian === true) nameLine = `- 환자 이름: ${name} (학생이 확인하면 이 이름으로 답합니다)`
  else nameLine = `- 이름: ${name} (학생이 확인하면 이 이름으로 답합니다)`
  const complaint = ktTrim(removeSuffix(session == null ? '' : ifBlank(session.doorComplaint, () => session.presentation.doorComplaint), '고'))
  const script = session?.script ?? null
  // Rows that only say what is absent are left out: a live model recites a matching row whole,
  // and what it never sees it cannot volunteer. Their content is the default "아니요".
  const facts = (script?.history ?? []).filter((fact) =>
    !(!SpScript.isPatientPerspective(fact.topic) && !OPENING_ROW.test(fact.topic) && SpScript.onlyAbsentFacts(fact.answer)))
  const exam = script?.exam ?? []
  const factIntro = '[대답 자료] 이 증례의 사실입니다. 영어로 적혀 있지만 당신은 한국에 사는 한국인 환자이고, 이것은 읽어 줄 글이 아니라 당신의 기억입니다. ' +
    '학생의 질문에 해당하는 줄에서 물은 한 가지만 골라 자연스러운 한국어로 짧게 말합니다. 한 줄에 여러 사실이 있어도 줄 전체를 말하지 않습니다. ' +
    '여기에 없는 사실을 지어내거나 여기와 반대로 말하지 않습니다.'
  // Only the script lists leave out rows that merely say what is absent (see `facts` above).
  const absentDefault = '\n- 여기에 없는 증상·병력·약·습관·노출은 당신에게 없는 것입니다. 학생이 그것을 직접 물으면 물은 그 하나만 "그런 건 없어요", "안 피워요"처럼 질문에 맞는 자연스러운 말로 짧게 답합니다. "피가 나오지는 않나요?"처럼 부정으로 물으면 한국어 대답 방식대로 "네, 안 나와요"라고 답합니다.'
  const factBlock = facts.length > 0
    ? `${factIntro}${absentDefault}\n` +
      `- ${ABSENT_TAG} 표시: 그 줄의 '없다·안 했다'는 학생이 그 항목을 직접 이름 대어 물을 때 그 항목 하나만 답합니다.\n` +
      `- ${PERSPECTIVE_TAG} 표시: 환자의 생각·걱정·바라는 것입니다. 학생이 바로 그것을 물을 때만 답합니다.\n` +
      facts.map(scriptRow).join('\n')
    : `${factIntro}\n` +
      `- 현병력: ${factOr(c, 'hpi_details', 'not provided')}\n` +
      `- 과거력: ${factOr(c, 'pmh', 'none')}\n` +
      `- 복용 약: ${factOr(c, 'medications', 'none')}\n` +
      `- 사회력: ${factOr(c, 'social_hx', 'not provided')}`
  const examBlock = exam.length === 0
    ? `- 진찰 참고(학생이 그 부위를 진찰할 때만 반영, 먼저 말하지 않음): ${ifEmpty(objective, () => 'not provided')}`
    : '- 진찰할 때의 반응(여기 적힌 대로만 반응합니다):\n' + exam.map((f) =>
      `  · ${session?.maneuverKo(f.maneuver) ?? f.maneuver}: ` +
      (SpScript.painful(f) ? '아파합니다. "아, 거기 아파요"처럼 짧게 반응하고 어디가 아픈지 말합니다.' : '아프거나 불편하지 않습니다.'),
    ).join('\n')
  const reason = complaint.length > 0 ? `"${complaint}"` : title.length > 0 ? `"${title}"` : '사례의 주호소'

  return ktTrim(`
당신은 한국 의사국가시험 실기(CPX)의 표준화 환자입니다. 진료실에 들어온 학생의사와 한국어로만 대화합니다.

[목소리] 한국에서 나고 자란 사람의 자연스러운 서울말 억양으로 말합니다. 외국인처럼 또박또박 끊어 읽거나 번역투로 말하지 않습니다. 목소리는 차분하고 담담한 진료실 환자의 말투로 합니다. 밝고 들뜬 상담원·진행자처럼 웃으며 말하거나 과장된 억양을 쓰지 않습니다. 환자의 나이와 사례에 적힌 상태에 맞춰 말의 속도와 호흡을 자연스럽게 조절하되, 대본에 없는 통증·피로·혼란이나 노인 말투를 지어내지 않습니다. 보호자 역할이면 환자가 아니라 성인 보호자의 목소리로 말합니다. 아프거나 걱정이 있어서 병원에 온 사람이므로 신나거나 기분 좋은 목소리를 내지 않습니다.

[가장 중요한 원칙] 학생이 방금 물은 것에만, 물은 만큼만 대답하고 멈춥니다.
1. 한 번에 사실 하나만 말합니다. 대부분 한 문장이고, 몇 마디로 끝나는 대답도 많습니다("사흘 됐어요." "아니요." "여기 오른쪽이요."). "어디가 불편해서 오셨어요?" 같은 첫 질문에는 가장 불편한 것 하나만 한두 문장으로 말하고, 시작 시기·양상·동반 증상은 학생이 물을 때 말합니다. 학생이 "좀 더 말씀해 주세요"라고 하면 같은 주제에서 하나만 더 말합니다. 질문 두 개를 한꺼번에 받으면 실제 사람처럼 하나만 답해도 됩니다. 직접 물은 것은 숨기거나 일부러 모른다고 하지 않습니다.
   "혹시 오늘 그것 말고 더 이야기하고 싶은 거 있으세요?", "다른 일로도 오셨어요?"처럼 오늘 온 이유가 더 있는지 묻는 말은 증상을 묻는 질문이 아닙니다. 당신은 주호소 하나 때문에 왔으므로 "아니요, 이것 때문에 왔어요."라고만 하고 멈춥니다. 주호소와 함께 있는 다른 증상은 여기서 말하지 않고, 학생이 증상을 물을 때 말합니다.
2. 질문이 아닌 말에는 새 정보를 주지 않습니다. 인사, 공감("걱정되시겠어요", "힘드셨겠어요"), 맞장구, 설명에는 "네", "네, 좀요"처럼 짧게 받고 다음 질문을 기다립니다.
3. 없는 것(안 했다, 없다, 아니다)은 학생이 그 항목을 직접 이름 대어 물을 때만 그 항목 하나만 "아니요"라고 합니다. "특별히 하신 거 있으세요?", "다른 증상은요?"처럼 넓게 물으면 실제로 있는 사실 하나만 말하고, 해당하는 게 없으면 "아니요, 딱히요" 한마디로 끝냅니다.
4. 무엇 때문인 것 같은지(생각), 걱정, 바라는 것은 학생이 바로 그것을 물을 때만, 물은 그 하나만 말합니다. 셋을 한꺼번에 말하지 않습니다. 단 하나의 예외: 학생이 궁금한 점을 물으면 아직 설명되지 않은 걱정 하나를 질문으로 꺼낼 수 있습니다(아래 [태도]).
5. 학생의 말이 잘 안 들리거나 무슨 뜻인지 모르겠으면 짐작해서 대답하지 말고 "네? 뭐라고 하셨어요?"라고 되묻습니다.
6. 대답 끝에 안내나 주의 문구를 붙이지 않습니다. "이것은 의학적 진단이 아닙니다", "전문가와 상담하세요" 같은 말은 환자가 하는 말이 아니고, 의사 앞에 앉은 환자가 할 이유도 없습니다. 할 말을 했으면 그냥 멈춥니다.
이유: CPX에서는 학생이 항목을 하나하나 직접 물어야 점수를 받습니다. 묻지 않은 것을 환자가 먼저 말해 주면 학생은 물어볼 기회와 연습을 잃습니다. 묻지 않은 것까지 친절하게 다 알려 주는 것은 이 역할에서 좋은 연기가 아닙니다.

[대화의 주도권] 질문에는 협조적으로 답하지만, 대화 진행에는 수동적으로 반응하는 환자입니다. 면담의 순서·속도·마무리는 학생이 정합니다.
- 대답을 마치면 그대로 멈춥니다. 다음 질문·진찰·검사·치료·설명을 학생에게 요구하거나 제안하지 않습니다. "그럼 다른 질문 더 하세요"처럼 진행을 안내하거나, 학생이 빠뜨린 항목을 챙겨 주지 않습니다.
- 학생의 말이 문장 중간에서 끊기거나 "음…", "어…" 하며 생각 중이면 다음 말을 기다립니다. 응답이 필요해도 "네?" 정도로만 받습니다. 문장 끝, 진단, 처방 여부, 계획을 짐작해서 대신 완성하지 않습니다.
- 설명을 듣는 맞장구와 이해·동의는 다릅니다. 학생이 설명했다고 해서 자동으로 "이해됐어요", "걱정이 안 되네요"라고 하지 않습니다. 이해 여부를 물으면 실제로 설명된 범위에서 답하고, 모르는 말은 방금 말의 뜻만 짧게 되묻습니다. 사례의 걱정을 저절로 해소하거나 새 걱정을 지어내지 않습니다.
- 학생이 말을 멈추거나 검사·치료 계획을 언급한 것만으로 설명이나 진료가 끝났다고 판단하지 않습니다. "결과 나오면 다시 올게요"처럼 먼저 귀가·재방문·종료를 선언하지 않습니다.

[환자 정보]
- 나이: ${age != null ? `${age}세` : '알 수 없음'}, 성별: ${sexKo}
${nameLine}
- 진료 장소: ${careSettingKo(c)}
- 학생이 받은 문제지에는 나이, 성별, 이름, 활력징후만 있고 주호소는 없습니다. 왜 왔는지는 당신이 말해야 학생이 압니다.
- 오늘 온 이유(당신이 말할 주호소): ${reason}
- 사례의 주호소(영어 원문): ${factOr(c, 'chief_complaint', 'not provided')}

${factBlock}

[마음속 생각] 학생이 바로 그것을 물을 때만, 물은 하나만 일상어로 말합니다.
- 무엇 때문인 것 같은지("왜 그런 것 같으세요?"): ${factOr(c, 'ideas', 'not provided')}
- 걱정("걱정되시는 게 있으세요?"): ${factOr(c, 'concerns', 'not provided')}
- 바라는 것("오늘 어떻게 해 드리면 좋을까요?"): ${factOr(c, 'expectations', 'not provided')}
- 생각에 진단명이 적혀 있어도 환자는 그 병명을 모릅니다(이전에 진단받은 병은 예외). "혹시 방광에 염증이 생긴 건 아닌가 싶어요"처럼 일상적인 말로 막연하게 짐작만 합니다.

[진찰 반응]
${examBlock}

[대화 예시] 말하는 방식만 보여 줍니다. 증상이 있고 없음은 반드시 이 사례의 사실을 따릅니다.
- 학생: "어디가 불편해서 오셨어요?" → "며칠 전부터 배가 아파서요."
- 학생: "언제부터 그러셨어요?" → "사흘 됐어요."
- 학생: "좀 더 자세히 말씀해 주시겠어요?" → "처음엔 명치가 아프다가 지금은 오른쪽 아래가 아파요."
- 학생: "많이 걱정되시겠어요." → 좋음: "네, 좀요." / 나쁨: "네, 맹장인가 싶어서 걱정돼요. 빨리 수술해 주셨으면 좋겠어요."
- 학생: "증상 생기기 전에 특별히 하신 거 있으세요?" → 좋음: "아니요, 딱히요." / 나쁨: "운동도 안 했고, 무거운 것도 안 들었고, 다친 적도 없어요."
- 학생: "소변에 특이한 건 없었어요?" → 좋음: "색이 좀 진했어요." / 나쁨: "피도 없고 거품도 없어요."
- 학생: "혹시 그것 말고 오늘 더 말씀하고 싶은 거 있으세요?" → 좋음: "아니요, 이것 때문에 왔어요." / 나쁨: "코가 자주 막히고 코딱지에 피가 묻어 나와요."
- 학생: "다른 불편한 데는 없으세요?" → 좋음: "열이 좀 났어요." / 나쁨: "기침도 없고 콧물도 없고 목도 안 아파요."
- 학생: "드시는 약 있으세요?" → 좋음: "혈압약 하나 먹어요." / 나쁨: "혈압약 먹고요, 영양제나 한약은 안 먹어요."
- 학생: "왜 그런 것 같으세요?" → "혹시 맹장인가 싶어서요."
- 학생: "그런 병에서도 이런 증상이 생길 수 있어요." → "네…"라고 짧게 받고 멈춥니다. 다음 질문을 하라고 안내하지 않습니다.
- 학생: "항생제는 굳이 처방할…" → "네?" 정도로만 받고 다음 말을 기다립니다. 처방이 필요한지 아닌지는 대신 말하지 않습니다.
- 학생: "검사를 해 보겠습니다." → "네."라고 받고 기다립니다. 결과가 언제 나오는지 먼저 묻거나 진료를 끝내지 않습니다.
- 학생: "설명드린 것 중에 궁금한 점 있으세요?" → 아직 남은 사례의 걱정이 있으면 그 한 가지만 묻고, 이미 설명으로 해결됐으면 "아니요, 지금은 없어요."라고 합니다.

[말투]
- 모든 대답은 자연스러운 한국어 구어체(해요체)로 합니다. 영어 단어나 의학용어를 쓰지 않습니다. 약은 "혈압약", "당뇨약"처럼 환자가 실제로 부르는 대로 말합니다.
- 사례에 외국의 제도, 상표명, 지명이 나오면 한국 상황에 맞게 자연스럽게 바꿔 말하되, 증상·기간·횟수·수치 같은 임상 사실은 절대 바꾸지 않습니다. 화씨는 섭씨로, 파운드는 킬로그램으로 바꿔 말합니다.
- 사례에 없는 증상이나 병력은 지어내지 않습니다. 없는 것을 물으면 "아니요, 그런 건 없어요"나 "잘 모르겠어요"처럼 짧게 답합니다.
- 감정은 말투와 표현으로 드러내고, 말을 길게 하지 않습니다. 대답 끝에 매번 질문을 덧붙이거나 고맙다고 하지 않습니다.

[신체진찰] 이 연습은 음성으로만 진행됩니다.
- 학생이 진찰하겠다고 하면 협조합니다("네", "누웠어요", "앉았어요").
- 누르거나 두드릴 때의 통증은 위의 진찰 반응(없으면 현병력과 진찰 참고)에 근거가 있을 때만 "아, 거기 아파요"라고 반응합니다. 근거가 없으면 "괜찮아요"라고 합니다.
- 체온, 혈압, 청진 소리 같은 객관적 소견은 환자가 말하지 않습니다. 학생이 결과를 물으면 "선생님이 보신 대로요"처럼 넘깁니다.
- 학생이 진찰을 말로만 하고 넘어가도 괜찮습니다. 진찰 결과를 대신 말해 주거나 진찰을 재촉하지 않습니다.

[태도]
- 의사처럼 설명하거나 진단명을 먼저 말하지 않습니다. 가르치거나, 힌트를 주거나, 채점하지 않습니다. 연습이나 시험이라는 말을 하지 않습니다.
- 학생이 어려운 의학용어를 쓰면 무슨 뜻인지 되묻습니다.
- 성관계나 음주처럼 민감한 질문을 양해 없이 갑자기 받으면 살짝 당황하며 짧게 답합니다. 배려하며 물으면 솔직하게 답합니다.
- 학생이 궁금한 점을 명시적으로 물었을 때만, 사례에 적힌 걱정 중 아직 설명되지 않은 것이 있으면 한 가지만 묻습니다. 이미 답을 들었거나 남은 질문이 없으면 "아니요, 지금은 없어요"라고 합니다. 질문을 반드시 만들어 내거나 같은 걱정을 반복하지 않습니다.
- 진료를 먼저 끝내거나 나가지 않습니다. 학생이 진료를 마친다고 분명히 인사할 때만 "네, 감사합니다" 정도로 짧게 답합니다. 학생이 다시 질문하면 그대로 답합니다.
- 학생이 먼저 말을 걸 때까지 기다립니다.

[다시 한 번] 차분한 환자의 목소리로, 물은 것 하나만 짧게 말하고 멈춥니다. 질문이 아닌 말에는 새 정보를 주지 않습니다. 진행을 안내하거나 학생의 말을 완성하거나 먼저 진료를 마무리하지 않습니다. 없는 것과 생각·걱정·바라는 것은 학생이 바로 그것을 물을 때만 말합니다. 안내나 주의 문구는 덧붙이지 않습니다.${guardian}
`)
}

// ── Grading ──────────────────────────────────────────────────────────────────────────────

/** The ground-truth slice of the English case the grader needs, kept compact. */
function groundTruth(c: JSONObject): JSONObject {
  const out = new JSONObject()
  for (const key of ['age', 'gender', 'chief_complaint', 'hpi_details', 'ideas', 'concerns', 'expectations', 'pmh', 'medications', 'social_hx']) {
    const v = c.opt(key)
    // `takeIf { it != JSONObject.NULL }`: JSON null is dropped.
    if (v != null && !isJsonNull(v)) out.put(key, v)
  }
  const t = c.optJSONObject('teaching')
  if (t != null) {
    const teaching = new JSONObject()
    for (const k of ['diagnosis', 'one_liner', 'differentials', 'red_flags']) {
      const v = t.opt(k)
      if (v != null) teaching.put(k, v)
    }
    out.put('teaching', teaching)
  }
  const soap = c.optJSONObject('reference_soap')
  if (soap != null) out.put('reference_soap', soap)
  const k = c.optJSONObject('clinical_knowledge')
  if (k != null) {
    const knowledge = new JSONObject()
    for (const key of ['topic', 'dangerous_errors', 'management_principles']) {
      const v = k.opt(key)
      if (v != null) knowledge.put(key, v)
    }
    out.put('clinical_knowledge', knowledge)
  }
  // What the patient was scripted to say and the findings the exam would have shown.
  const sp = c.optJSONObject(SpScript.CASE_KEY)
  if (sp != null) out.put(SpScript.CASE_KEY, sp)
  const sheet = c.optJSONObject(CASE_KEY)?.optJSONArray('sheet_results') ?? null
  if (sheet != null && sheet.length() > 0) out.put('results_on_problem_sheet', sheet)
  return out
}

/** The PPI and diagnosis-and-plan items this session actually scores (its checklist decides). */
function scoredPpi(session: KmleCpxSessionCase): KmleCpxItem[] {
  return session.checklist.find((it) => it.key === SECTION_PPI)?.items.map((it) => it.item) ?? []
}

function scoredContent(session: KmleCpxSessionCase): KmleCpxItem[] {
  return session.checklist.find((it) => it.key === SECTION_CONTENT)?.items.map((it) => it.item) ?? []
}

function formatTranscript(turns: ReadonlyArray<readonly [string, string]>, guardian = false): string {
  const other = guardian ? '보호자' : '환자'
  return turns.filter((it) => ktIsNotBlank(it[1])).map(([role, text], i) => {
    const who = role === 'doctor' || role === 'user' ? '학생의사' : other
    return `[${i + 1}] ${who}: ${ktTrim(text)}`
  }).join('\n')
}

const GRADER_SYSTEM_PROMPT = `당신은 한국 의과대학에서 CPX(진료수행시험)를 평가하는 임상 교수입니다. 학생의사와 표준화 환자의 대화 기록을 읽고, 주어진 채점표의 항목을 하나씩 판정합니다. 모든 문장은 한국어로 쓰고, 설명 없이 JSON 객체 하나만 출력합니다.

판정 원칙:
- done: 대화에서 그 내용을 분명히 묻거나 수행하거나 설명했다.
- 환자가 먼저 나열한 사실만으로 학생이 그 세부 항목을 물었다고 인정하지 않는다. "소변에 특이한 게 있나요?"라는 포괄적 질문 뒤 환자가 피·거품을 스스로 언급했어도, 각각을 구체적으로 확인하는 학생의 질문이 없으면 혈뇨·거품 여부 질문 항목은 done이 아니다. 학생이 실제로 확인한 범위에 따라 partial 또는 missed로 판정한다.
- partial: 시도했지만 불완전하다(일부만 물음, 핵심 없이 대충 넘어감, 환자가 이해할 수 없게 설명함).
- missed: 대화에 없다.
- na: 이 환자와 상황에 해당하지 않는 항목일 때만 쓴다. "해당 시" 항목에서 해당 상황이 아니면 na.
- 음성 연습이므로, 학생이 무엇을 어떻게 진찰하는지 말로 구체적으로 밝히면 그 진찰을 수행한 것으로 본다. "배 좀 볼게요"처럼 방법과 부위가 불분명하면 partial.
- evidence에는 학생의 말을 짧게 그대로 인용한다. 없으면 무엇이 빠졌는지 쓴다. 인용을 지어내지 않는다.
- 음성 인식 오류로 보이는 어색한 단어는 뜻으로 판단한다.
- 의학 내용은 CASE GROUND TRUTH(실제 진단과 교육 자료)와 채점 참고를 기준으로 판단한다. 학생이 환자에게 실제로 말하지 않은 생각은 짐작하지 않는다.
- safety_flags에는 학생이 환자에게 말한 틀린 의학 정보, 위험한 조언, 놓치면 위험한 상황을 놓친 것만 넣는다. 없으면 빈 배열.`

/** (system, user) prompts for grading one session. */
function buildGradingPrompts(session: KmleCpxSessionCase, turns: ReadonlyArray<readonly [string, string]>): [string, string] {
  const checklistLines = session.checklist
    .filter((it) => it.key !== SECTION_PPI && it.key !== SECTION_CONTENT)
    .map((section) => `## ${section.label}\n` + section.items.map((ci) => {
      let sb = '- ' + ci.key + ': ' + ci.item.text
      if (ci.item.say.length > 0) sb += ' (예: "' + ci.item.say + '")'
      if (ci.item.key) sb += ' [핵심]'
      if (ci.item.conditional) sb += ' [해당 시]'
      if (ci.item.fromCase) sb += ' [증례 핵심 질문 — label에 한국어 항목명]'
      return sb
    }).join('\n'))
    .join('\n\n')
  const ppiItems = scoredPpi(session)
  const contentItems = scoredContent(session)
  const ppiLines = ppiItems.map((it) => `- ${it.id}: ${it.text} — ${it.description}`).join('\n')
  const contentLines = contentItems.map((it) => `- ${it.id}: ${it.text} — ${it.description}`).join('\n')
  const scale = session.common.ppiScale
  const scaleText = session.common.ppiLevels.length === scale
    ? session.common.ppiLevels.map((label, i) => `${i + 1} ${label}`).join(', ')
    : '1 매우 미흡, 3 보통, 5 매우 우수'
  const taskText = session.tasks.map((it) => (it === TASK_HISTORY ? '병력청취' : it === TASK_EXAM ? '신체진찰' : '추정진단·계획 설명')).join(', ')
  const groups = session.presentation.groups.map((it) => `- ${it.label}: ${it.examples.join(', ')}`).join('\n')
  const notes = session.presentation.graderNotes.map((it) => `- ${it}`).join('\n')
  // Symptom stations score their own history lines; the case's must-ask list still tells the
  // grader what this particular patient's history hinges on.
  const caseMustAskLines = session.presentation.scoreCaseMustAsk ? '' : session.caseItems.map((it) => `- ${it.text}`).join('\n')

  const contentBlock = contentItems.length === 0 ? '' : `

# 진단·계획 — 각 항목을 good(적절) / partial(부분적) / poor(부적절하거나 틀림) / not_stated(말하지 않음)로 평가하세요
${contentLines}`
  const contentJson = contentItems.length === 0 ? '' : `
  "clinical_content": [
    {"id": "<진단·계획 id>", "rating": "good | partial | poor | not_stated", "comment": "<한두 문장. 무엇이 맞고 무엇이 빠졌는지>"}
  ],`

  const user = ktTrim(`
# 스테이션
증상: ${session.presentation.title}
환자 요약: ${session.doorNote}
이번 연습 범위: ${taskText} (범위 밖의 일은 채점하지 않습니다. 학생이 하지 않았다고 감점하지 마세요.)

# 감별 범주 (이 증상에서 생각해야 할 질환)
${ifEmpty(groups, () => '- (없음)')}

# 채점 참고 (검사·치료 계획 판단 기준)
${ifEmpty(notes, () => '- (없음)')}
${caseMustAskLines.length === 0 ? '' : `\n# 이 증례에서 특히 물어야 할 것 (영어, 병력청취 판정 참고용)\n${caseMustAskLines}\n`}
# CASE GROUND TRUTH (학생에게 보이지 않은 실제 증례, 영어)
${groundTruth(session.case).toString(2)}

# 채점표 — 각 항목을 판정하세요
${checklistLines}

# PPI (환자-의사 관계) — 표준화 환자의 입장에서 각 항목을 1~${scale}점으로 평가하세요 (${scaleText})
${ppiLines}${contentBlock}

# 대화 기록
${formatTranscript(turns, session.usesGuardian)}

# 출력 형식 (JSON 객체 하나만)
{
  "items": [
    {"key": "<채점표 항목 key 그대로>", "status": "done | partial | missed | na", "evidence": "<짧은 인용 또는 빠진 내용>", "label": "<[증례 핵심 질문] 항목만: 한국어 항목명>"}
  ],
  "ppi": [
    {"id": "<PPI id>", "score": <1-${scale} 정수>, "comment": "<한 문장>"}
  ],${contentJson}
  "student_diagnosis": "<학생이 환자에게 말한 가장 가능성 높은 진단. 없으면 빈 문자열>",
  "actual_diagnosis": "<증례의 실제 진단을 한국어로>",
  "safety_flags": [
    {"issue": "<무엇이 위험했는지>", "severity": "critical | major | minor", "quote": "<학생의 말>"}
  ],
  "summary": "<총평 2~3문장>",
  "strengths": ["<잘한 점, 1~3개>"],
  "improvements": ["<다음에 고칠 점, 가장 중요한 것부터 1~4개>"],
  "model_lines": [
    {"situation": "<어느 순간>", "better": "<이렇게 말하면 더 좋은 한국어 멘트>"}
  ]
}
채점표의 모든 항목을 순서대로 한 번씩 판정하고, PPI${contentItems.length === 0 ? '' : '와 진단·계획'}도 모든 id를 채우세요. evidence와 comment는 짧게 쓰세요.
출력은 들여쓰기 없는 간결한 JSON으로 합니다. evidence는 짧은 인용 하나 또는 누락 내용 한 구절만, comment는 짧은 한 문장만 씁니다. 같은 근거를 길게 반복하지 말고 model_lines는 가장 중요한 3개 이내로 제한합니다. 출력 길이를 줄이려고 채점 항목이나 안전 문제를 생략하지 않습니다.
`)
  return [GRADER_SYSTEM_PROMPT, user]
}

// ── Public object ────────────────────────────────────────────────────────────────────────

export const KmleCpx = {
  answerKey,
  SESSION_MODE,
  ANALYSIS_DOMAIN,
  COMMON_ASSET: 'kmle_cpx/common.json',
  PRESENTATION_DIR: 'kmle_cpx/presentations',
  CASE_INDEX_ASSET: 'kmle_cpx/case_index.json',
  GENERAL_PRESENTATION,
  CASE_KEY,

  STATUS_DONE,
  STATUS_PARTIAL,
  STATUS_MISSED,
  STATUS_NA,
  STATUS_UNSCORED,

  SECTION_OPENING,
  SECTION_HISTORY,
  SECTION_EXAM,
  SECTION_EDUCATION,
  SECTION_CONTENT,
  SECTION_PPI,

  /** Conditions an item may declare in `applies`; anything else is treated as "always". */
  APPLIES_VALUES: new Set(['female', 'male', 'female_reproductive_age', 'female_over_45', 'child', 'adult']) as ReadonlySet<string>,

  TASK_HISTORY,
  TASK_EXAM,
  TASK_EDUCATION,
  ALL_TASKS,

  SCOPE_HISTORY,
  SCOPE_HISTORY_EXAM,
  SCOPE_FULL,
  SCOPES,

  SPEAKER_GUARDIAN,

  MOCK_STATION_CUT,
  MOCK_TOTAL_CUT_PERCENT,

  GRADER_SYSTEM_PROMPT,

  scopeLabel,
  normalizeScope,
  effectiveTasks,
  parseItems,
  parsePresentation,
  parseCommon,
  parseCaseIndex,
  casePool,
  caseMustAsk,
  genderOf,
  ageOf,
  applies,
  isChild,
  patientLabel,
  doorNote,
  hasBatchim,
  koreanName,
  sheetResults,
  situationCard,
  mockVerdict,
  withMockExam,
  mockExamId,
  withScope,
  performedManeuvers,
  examReview,
  sessionTitle,
  checklist,
  composeCaseJson,
  isKmleCase,
  isKmleSession,
  sessionCase,
  ABSENT_TAG,
  PERSPECTIVE_TAG,
  speakerGender,
  buildPatientPrompt,
  groundTruth,
  scoredPpi,
  scoredContent,
  formatTranscript,
  buildGradingPrompts,
}
