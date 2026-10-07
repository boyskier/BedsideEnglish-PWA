// Port of analysis/NursingScorecard.kt (unchanged a39adacf → HEAD). The nursing-specific half of a
// nursing session's feedback, built from the LLM's `nursing_assessment`, the case JSON and the
// transcript (through NursingSignals). Every number read as a verdict is computed here in code.
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { capitalizeFirst, coerceIn, ktIsBlank, ktIsNotBlank, ktTrim, roundToInt, toDoubleOrNull } from '@/lib/kt'
import { NursingSignals, type NursingSignalsResult } from './NursingSignals'
import { NursingTrack } from './NursingTrack'

/** One criterion as rendered: a band (OET) or a 0–100 score (rubric). */
export class NursingScorecardCriterion {
  constructor(
    readonly key: string,
    readonly label: string,
    readonly score: number | null,
    readonly max: number,
    readonly evidence: string,
    readonly group: string = '',
  ) {}

  get fraction(): number | null {
    return this.score == null ? null : coerceIn(this.score / this.max, 0.0, 1.0)
  }
}

export interface NursingScorecardTaskItem { item: string; status: string; evidence: string }

export interface NursingScorecardSafetyFlag { issue: string; severity: string; quote: string }

export interface NursingScorecardLineUpgrade { original: string; better: string; why: string }

const GRADE_B_SCALED = 350

export class NursingScorecardOetEstimate {
  constructor(
    readonly raw: number,
    readonly rawMax: number,
    readonly scaled: number,
    readonly grade: string,
    readonly weakest: string[],
  ) {}

  get meetsGradeB(): boolean {
    return this.scaled >= GRADE_B_SCALED
  }
}

export interface NursingScorecardVerdict { level: string; headline: string }

export interface NursingScorecardScorecard {
  framework: string
  taskFamily: string
  counterpart: string
  criteria: NursingScorecardCriterion[]
  oet: NursingScorecardOetEstimate | null
  taskItems: NursingScorecardTaskItem[]
  taskCompletion: number | null
  safetyFlags: NursingScorecardSafetyFlag[]
  upgrades: NursingScorecardLineUpgrade[]
  signals: NursingSignalsResult
  verdict: NursingScorecardVerdict
  learnerWords: number
}

/** One finished nursing session, reduced to what progress needs. */
export interface NursingScorecardAttempt { caseId: string; createdAt: string; scorecardJson: string }

export interface NursingScorecardCaseProgress {
  attempts: number
  lastLevel: string
  lastOetGrade: string | null
  lastOetScaled: number | null
  bestOetScaled: number | null
}

// ── OET ──────────────────────────────────────────────────────────────────────────────────

/** The four OET linguistic criteria, each banded 0–6. */
const OET_LINGUISTIC: ReadonlyArray<readonly [string, string]> = [
  ['intelligibility', 'Intelligibility'],
  ['fluency', 'Fluency'],
  ['appropriateness', 'Appropriateness of language'],
  ['grammar_expression', 'Resources of grammar & expression'],
]

/** The five OET clinical-communication criteria, each banded 0–3. */
const OET_CLINICAL: ReadonlyArray<readonly [string, string]> = [
  ['relationship_building', 'Relationship-building'],
  ['patient_perspective', "Understanding the patient's perspective"],
  ['providing_structure', 'Providing structure'],
  ['information_gathering', 'Information-gathering'],
  ['information_giving', 'Information-giving'],
]

const OET_LINGUISTIC_MAX = 6
const OET_CLINICAL_MAX = 3
const OET_RAW_MAX = 4 * OET_LINGUISTIC_MAX + 5 * OET_CLINICAL_MAX // 39
const OET_B_ANCHOR_RAW = 28
const MIN_WORDS_FOR_VERDICT = 60

/** Practice estimate of the OET scaled score (0–500, steps of 10) from a raw criterion total. */
function oetScaledEstimate(raw: number): number {
  const r = coerceIn(raw, 0, OET_RAW_MAX)
  const scaled = r <= OET_B_ANCHOR_RAW
    ? r * GRADE_B_SCALED / OET_B_ANCHOR_RAW
    : GRADE_B_SCALED + (r - OET_B_ANCHOR_RAW) * (500.0 - GRADE_B_SCALED) / (OET_RAW_MAX - OET_B_ANCHOR_RAW)
  return coerceIn(roundToInt(scaled / 10.0) * 10, 0, 500)
}

/** OET's published grade bands for a scaled score. */
function oetGrade(scaled: number): string {
  if (scaled >= 450) return 'A'
  if (scaled >= 350) return 'B'
  if (scaled >= 300) return 'C+'
  if (scaled >= 200) return 'C'
  if (scaled >= 100) return 'D'
  return 'E'
}

// ── helpers ──────────────────────────────────────────────────────────────────────────────

const substringBefore = (s: string, ch: string): string => {
  const i = s.indexOf(ch)
  return i < 0 ? s : s.substring(0, i)
}
const removeSuffix = (s: string, suffix: string): string => (s.endsWith(suffix) ? s.slice(0, s.length - suffix.length) : s)

/** `Any?.toBandOrNull(max)` */
function toBandOrNull(v: unknown, max: number): number | null {
  let d: number | null
  if (typeof v === 'number') d = v
  else if (typeof v === 'string') d = toDoubleOrNull(ktTrim(substringBefore(ktTrim(v), '/')))
  else d = null
  if (d == null) return null
  if (!Number.isFinite(d)) return null
  return coerceIn(roundToInt(d), 0, max)
}

/** `Any?.toScoreOrNull()`: a 0–10 value is a tenth-scale score. */
function toScoreOrNull(v: unknown): number | null {
  let d: number | null
  if (typeof v === 'number') d = v
  else if (typeof v === 'string') d = toDoubleOrNull(ktTrim(substringBefore(removeSuffix(ktTrim(v), '%'), '/')))
  else d = null
  if (d == null) return null
  if (!Number.isFinite(d)) return null
  return coerceIn(d <= 10.0 ? d * 10.0 : d, 0.0, 100.0)
}

function humanize(key: string): string {
  return capitalizeFirst(ktTrim(key.split('_').join(' ')))
}

const TOKEN = /[a-z0-9]+/g
const STOP: ReadonlySet<string> = new Set(['the', 'a', 'an', 'and', 'or', 'to', 'of', 'for', 'you', 'your', 'that', 'they', 'what', 'with', 'is', 'are', 'in', 'on', 'it', 'so', 'do', 'not', 'be'])

function tokens(text: string): Set<string> {
  const out = new Set<string>()
  for (const m of text.toLowerCase().matchAll(TOKEN)) {
    const t = m[0]
    if (t.length > 2 && !STOP.has(t)) out.add(t)
  }
  return out
}

/** Share of the brief task's content words that also appear in the model's restatement. */
function overlap(task: string, returned: string): number {
  const a = tokens(task)
  if (a.size === 0) return 0.0
  const b = tokens(returned)
  let n = 0
  for (const t of a) if (b.has(t)) n++
  return n / a.size
}

// ── Building ─────────────────────────────────────────────────────────────────────────────

function oetCriteria(assessment: JSONObject | null): NursingScorecardCriterion[] {
  const bands = assessment?.optJSONObject('criteria') ?? null
  const criterion = (key: string, label: string, max: number, group: string): NursingScorecardCriterion => {
    const entry = bands == null ? null : bands.opt(key)
    let band: number | null
    let evidence: string
    if (entry instanceof JSONObject) {
      band = toBandOrNull(entry.opt('band'), max)
      evidence = ktTrim(entry.optString('evidence'))
    } else if (typeof entry === 'number' || typeof entry === 'string') {
      band = toBandOrNull(entry, max)
      evidence = ''
    } else {
      band = null
      evidence = ''
    }
    return new NursingScorecardCriterion(key, label, band, max, evidence, group)
  }
  return [
    ...OET_LINGUISTIC.map(([k, l]) => criterion(k, l, OET_LINGUISTIC_MAX, 'linguistic')),
    ...OET_CLINICAL.map(([k, l]) => criterion(k, l, OET_CLINICAL_MAX, 'clinical')),
  ]
}

/** Null when any of the nine bands is missing: a partial sum would silently read as a low grade. */
function oetEstimate(criteria: readonly NursingScorecardCriterion[]): NursingScorecardOetEstimate | null {
  if (criteria.length !== OET_LINGUISTIC.length + OET_CLINICAL.length || criteria.some((it) => it.score == null)) return null
  const raw = criteria.reduce((a, it) => a + roundToInt(it.score as number), 0)
  const scaled = oetScaledEstimate(raw)
  const lowest = Math.min(...criteria.map((it) => it.fraction ?? 1.0))
  const weakest = criteria.filter((it) => (it.fraction ?? 1.0) <= lowest + 1e-9).map((it) => it.label)
  return new NursingScorecardOetEstimate(raw, OET_RAW_MAX, scaled, oetGrade(scaled), weakest)
}

/** Rubric criteria: one per metric key the model scored under `nursing_assessment.criteria` (0–100). */
function rubricCriteria(assessment: JSONObject | null, _analysis: JSONObject | null): NursingScorecardCriterion[] {
  const scores = assessment?.optJSONObject('criteria') ?? null
  if (scores == null || assessment == null) return []
  const labels = assessment.optJSONObject('criteria_labels')
  const keys = [...scores.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const out: NursingScorecardCriterion[] = []
  for (const key of keys) {
    const entry = scores.opt(key)
    let value: number | null
    let evidence: string
    let label: string
    if (entry instanceof JSONObject) {
      value = toScoreOrNull(entry.opt('score'))
      evidence = ktTrim(entry.optString('evidence'))
      label = ktTrim(entry.optString('label'))
    } else {
      value = toScoreOrNull(entry)
      evidence = ''
      label = ''
    }
    if (value == null) continue
    let display = label
    if (display.length === 0) display = labels == null ? '' : labels.optString(key)
    if (display.length === 0) display = humanize(key)
    out.push(new NursingScorecardCriterion(key, display, value, 100, evidence))
  }
  return out
}

function normalizeStatus(raw: string): string {
  switch (ktTrim(raw).toLowerCase()) {
    case 'done': case 'passed': case 'complete': case 'completed': case 'met': case 'yes': case 'true': return 'done'
    case 'partial': case 'partially': case 'partly': case 'partially_done': case 'partially met': return 'partial'
    case 'missed': case 'failed': case 'not done': case 'no': case 'false': case 'missing': case 'not_done': return 'missed'
    default: return 'unknown'
  }
}

/**
 * Align the model's task statuses with the brief's own `must_include` list: by index first, then
 * by text overlap; a task the model skipped is "unknown".
 */
function taskItems(mustInclude: readonly string[], returned: JSONArray | null): NursingScorecardTaskItem[] {
  const parsed: [string, string, string][] = []
  const n = returned?.length() ?? 0
  for (let i = 0; i < n; i++) {
    const o = returned?.optJSONObject(i) ?? null
    if (o == null) continue
    parsed.push([ktTrim(o.optString('item')), normalizeStatus(o.optString('status')), ktTrim(o.optString('evidence'))])
  }
  if (mustInclude.length === 0) {
    return parsed.filter((it) => it[0].length > 0).map((it) => ({ item: it[0], status: it[1], evidence: it[2] }))
  }
  const used = new Set<number>()
  return mustInclude.map((task, index) => {
    const candidate = index < parsed.length ? parsed[index] : null
    const byIndex = candidate != null && !used.has(index) && overlap(task, candidate[0]) >= 0.3 ? candidate : null
    let match: [string, string, string] | null
    if (byIndex != null) {
      used.add(index)
      match = byIndex
    } else {
      // maxByOrNull: first maximal element wins.
      let best: { index: number; value: [string, string, string] } | null = null
      let bestScore = 0
      parsed.forEach((value, i) => {
        if (used.has(i)) return
        const s = overlap(task, value[0])
        if (best == null || s > bestScore) {
          best = { index: i, value }
          bestScore = s
        }
      })
      const chosen = best as { index: number; value: [string, string, string] } | null
      if (chosen != null && overlap(task, chosen.value[0]) >= 0.3) {
        used.add(chosen.index)
        match = chosen.value
      } else {
        match = null
      }
    }
    return { item: task, status: match?.[1] ?? 'unknown', evidence: match?.[2] ?? '' }
  })
}

const SEVERITY_ORDER = ['critical', 'major', 'minor']

function safetyFlags(array: JSONArray | null): NursingScorecardSafetyFlag[] {
  const out: NursingScorecardSafetyFlag[] = []
  const n = array?.length() ?? 0
  for (let i = 0; i < n; i++) {
    const o = array?.optJSONObject(i) ?? null
    if (o == null) continue
    const issue = ktTrim(o.optString('issue'))
    if (issue.length === 0) continue
    let severity: string
    switch (ktTrim(o.optString('severity')).toLowerCase()) {
      case 'critical': case 'high': case 'severe': severity = 'critical'; break
      case 'major': case 'moderate': case 'medium': severity = 'major'; break
      default: severity = 'minor'
    }
    out.push({ issue, severity, quote: ktTrim(o.optString('quote')) })
  }
  return out.sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity)).slice(0, 5)
}

function upgrades(array: JSONArray | null): NursingScorecardLineUpgrade[] {
  const out: NursingScorecardLineUpgrade[] = []
  const n = array?.length() ?? 0
  for (let i = 0; i < n; i++) {
    const o = array?.optJSONObject(i) ?? null
    if (o == null) continue
    const better = ktTrim(o.optString('better'))
    if (better.length === 0) continue
    out.push({ original: ktTrim(o.optString('original')), better, why: ktTrim(o.optString('why')) })
  }
  return out.slice(0, 3)
}

function verdict(
  framework: string,
  criteria: readonly NursingScorecardCriterion[],
  oet: NursingScorecardOetEstimate | null,
  taskCompletion: number | null,
  flags: readonly NursingScorecardSafetyFlag[],
  learnerWords: number,
): NursingScorecardVerdict {
  const critical = flags.some((it) => it.severity === 'critical')
  if (learnerWords < MIN_WORDS_FOR_VERDICT) {
    return { level: 'too_short', headline: 'Too short to judge — try the full scenario to get a verdict.' }
  }
  if (critical) {
    return { level: 'not_yet', headline: 'Fix the safety issue first — it would fail this task on its own.' }
  }
  if (framework === NursingTrack.FRAMEWORK_OET) {
    if (oet == null) return { level: 'unscored', headline: 'Not enough criterion evidence for an OET estimate.' }
    const tasksOk = taskCompletion == null || taskCompletion >= 0.75
    if (oet.meetsGradeB && tasksOk) return { level: 'ready', headline: 'In the Grade B range on this role-play (practice estimate).' }
    if (oet.meetsGradeB) return { level: 'close', headline: "Grade B-level language, but you missed part of the card's tasks." }
    if (oet.scaled >= 300) return { level: 'close', headline: 'Close to Grade B — work on your weakest criteria below.' }
    return { level: 'not_yet', headline: 'Below Grade B for now — focus on the weakest criteria below.' }
  }
  const scored = criteria.map((it) => it.fraction).filter((it): it is number => it != null)
  if (scored.length === 0) return { level: 'unscored', headline: 'The rubric scores for this session are unavailable.' }
  const criteriaAverage = scored.reduce((a, b) => a + b, 0) / scored.length
  const composite = taskCompletion == null ? criteriaAverage : criteriaAverage * 0.7 + taskCompletion * 0.3
  const major = flags.some((it) => it.severity === 'major')
  if (composite >= 0.80 && !major && (taskCompletion ?? 1.0) >= 0.8) {
    return { level: 'ready', headline: 'Ready for the real thing — this would hold up on a real shift.' }
  }
  if (composite >= 0.65) return { level: 'close', headline: 'Nearly there — tighten the items marked below.' }
  return { level: 'not_yet', headline: 'Not yet — repeat this scenario after reviewing the checks below.' }
}

/** Build the scorecard for a finished session, or null when the case is not a nursing case. */
function build(
  caseJson: string,
  analysis: JSONObject | null,
  transcript: ReadonlyArray<readonly [string, string]>,
): NursingScorecardScorecard | null {
  let c: JSONObject
  try {
    c = new JSONObject(ktIsBlank(caseJson) ? '{}' : caseJson)
  } catch {
    return null
  }
  if (ktTrim(c.optString('session_mode')).toLowerCase() !== NursingTrack.SESSION_MODE) return null

  const family = ktTrim(c.optString('nursing_task'))
  const counterpart = NursingTrack.counterpartOf(c)
  const framework = NursingTrack.frameworkOf(c)
  const assessment = analysis?.optJSONObject('nursing_assessment') ?? null

  const criteria = framework === NursingTrack.FRAMEWORK_OET ? oetCriteria(assessment) : rubricCriteria(assessment, analysis)
  const oet = framework === NursingTrack.FRAMEWORK_OET ? oetEstimate(criteria) : null

  const mustInclude = NursingTrack.mustInclude(c)
  const items = taskItems(mustInclude, assessment?.optJSONArray('task_items') ?? null)
  const judged = items.filter((it) => it.status === 'done' || it.status === 'partial' || it.status === 'missed')
  const taskCompletion = judged.length === 0
    ? null
    : judged.reduce((a, it) => a + (it.status === 'done' ? 1.0 : it.status === 'partial' ? 0.5 : 0.0), 0) / judged.length

  const flags = safetyFlags(assessment?.optJSONArray('safety_flags') ?? null)
  const ups = upgrades(assessment?.optJSONArray('line_upgrades') ?? null)
  const signals = NursingSignals.analyze(transcript, family, counterpart, c.optString('urgency'))

  const v = verdict(framework, criteria, oet, taskCompletion, flags, signals.learnerWords)

  return {
    framework,
    taskFamily: family,
    counterpart,
    criteria,
    oet,
    taskItems: items,
    taskCompletion,
    safetyFlags: flags,
    upgrades: ups,
    signals,
    verdict: v,
    learnerWords: signals.learnerWords,
  }
}

// ── Serialisation ────────────────────────────────────────────────────────────────────────

function toJson(card: NursingScorecardScorecard): JSONObject {
  const o = new JSONObject()
  o.put('framework', card.framework)
  o.put('task_family', card.taskFamily)
  o.put('counterpart', card.counterpart)
  o.put('learner_words', card.learnerWords)
  const criteria = new JSONArray()
  for (const c of card.criteria) {
    criteria.put(new JSONObject().put('key', c.key).put('label', c.label).put('score', c.score ?? JSONObject.NULL)
      .put('max', c.max).put('evidence', c.evidence).put('group', c.group))
  }
  o.put('criteria', criteria)
  if (card.oet != null) {
    const e = card.oet
    o.put('oet', new JSONObject().put('raw', e.raw).put('raw_max', e.rawMax).put('scaled', e.scaled)
      .put('grade', e.grade).put('meets_b', e.meetsGradeB).put('weakest', new JSONArray(e.weakest)))
  }
  const items = new JSONArray()
  for (const it of card.taskItems) items.put(new JSONObject().put('item', it.item).put('status', it.status).put('evidence', it.evidence))
  o.put('task_items', items)
  o.put('task_completion', card.taskCompletion ?? JSONObject.NULL)
  const flags = new JSONArray()
  for (const it of card.safetyFlags) flags.put(new JSONObject().put('issue', it.issue).put('severity', it.severity).put('quote', it.quote))
  o.put('safety_flags', flags)
  const ups = new JSONArray()
  for (const it of card.upgrades) ups.put(new JSONObject().put('original', it.original).put('better', it.better).put('why', it.why))
  o.put('line_upgrades', ups)
  const checks = new JSONArray()
  for (const it of card.signals.checks) {
    checks.put(new JSONObject().put('id', it.id).put('label', it.label).put('passed', it.passed)
      .put('detail', it.detail).put('tip', it.tip))
  }
  o.put('checks', checks)
  const jargon = new JSONArray()
  for (const it of card.signals.jargon) jargon.put(new JSONObject().put('term', it.term).put('plain', it.plain).put('count', it.count))
  o.put('jargon', jargon)
  const share = card.signals.talkShare
  if (share != null) o.put('talk_share', share)
  o.put('verdict', new JSONObject().put('level', card.verdict.level).put('headline', card.verdict.headline))
  return o
}

/** Convenience for the two call sites (live finish and History): "{}" when not a nursing case. */
function buildJson(caseJson: string, rawAnalysis: string | null | undefined, transcript: ReadonlyArray<readonly [string, string]>): string {
  try {
    const clean = rawAnalysis == null ? '' : ktTrim(rawAnalysis.split('```json').join('').split('```').join(''))
    let analysis: JSONObject | null
    try {
      analysis = new JSONObject(ktIsBlank(clean) ? '{}' : clean)
    } catch {
      analysis = null
    }
    const card = build(caseJson, analysis, transcript)
    return card == null ? '{}' : toJson(card).toString()
  } catch {
    return '{}'
  }
}

// ── Progress ─────────────────────────────────────────────────────────────────────────────

function parseOrEmpty(json: string): JSONObject {
  try {
    return new JSONObject(json)
  } catch {
    return new JSONObject()
  }
}

/** `optJSONObject("oet")?.optInt("scaled", -1)?.takeIf { it >= 0 }` */
function scaledOf(card: JSONObject): number | null {
  const oet = card.optJSONObject('oet')
  if (oet == null) return null
  const v = oet.optInt('scaled', -1)
  return v >= 0 ? v : null
}

/** Per-case progress, keyed by case id; `createdAt` decides "last". */
function progressByCase(attempts: readonly NursingScorecardAttempt[]): Map<string, NursingScorecardCaseProgress> {
  const groups = new Map<string, NursingScorecardAttempt[]>()
  for (const a of attempts) {
    if (ktIsBlank(a.caseId)) continue
    const g = groups.get(a.caseId)
    if (g) g.push(a)
    else groups.set(a.caseId, [a])
  }
  const out = new Map<string, NursingScorecardCaseProgress>()
  for (const [caseId, list] of groups) {
    const ordered = [...list].sort((x, y) => (x.createdAt < y.createdAt ? -1 : x.createdAt > y.createdAt ? 1 : 0))
    const cards = ordered.map((it) => parseOrEmpty(it.scorecardJson))
    const last = cards[cards.length - 1]
    const oetScores = cards.map(scaledOf).filter((it): it is number => it != null)
    const lastOet = last.optJSONObject('oet')
    const grade = lastOet == null ? null : lastOet.optString('grade')
    out.set(caseId, {
      attempts: list.length,
      lastLevel: last.optJSONObject('verdict')?.optString('level') ?? '',
      lastOetGrade: grade != null && ktIsNotBlank(grade) ? grade : null,
      lastOetScaled: scaledOf(last),
      bestOetScaled: oetScores.length === 0 ? null : Math.max(...oetScores),
    })
  }
  return out
}

/** Mean OET estimate over the most recent OET role-plays, or null with fewer than [minimum]. */
function recentOetEstimate(attempts: readonly NursingScorecardAttempt[], window = 3, minimum = 2): number | null {
  const sorted = [...attempts].sort((x, y) => (x.createdAt < y.createdAt ? 1 : x.createdAt > y.createdAt ? -1 : 0))
  const recent: number[] = []
  for (const it of sorted) {
    let v: number | null
    try {
      const oet = new JSONObject(it.scorecardJson).optJSONObject('oet')
      v = oet == null ? null : oet.optInt('scaled', -1)
    } catch {
      v = null
    }
    if (v != null && v >= 0) recent.push(v)
  }
  const top = recent.slice(0, window)
  if (top.length < minimum) return null
  const avg = top.reduce((a, b) => a + b, 0) / top.length
  return coerceIn(roundToInt(avg / 10.0) * 10, 0, 500)
}

/** Short English line for a card, e.g. "Done ×2 · last: OET B ≈380". */
function progressLabel(progress: NursingScorecardCaseProgress): string {
  let last: string
  if (progress.lastOetGrade != null && progress.lastOetScaled != null) {
    last = `OET ${progress.lastOetGrade} ≈${progress.lastOetScaled}`
  } else {
    switch (progress.lastLevel) {
      case 'ready': last = 'ready'; break
      case 'close': last = 'nearly there'; break
      case 'not_yet': last = 'not yet'; break
      case 'too_short': last = 'too short'; break
      default: last = ''
    }
  }
  return `Done ×${progress.attempts}` + (last.length > 0 ? ` · last: ${last}` : '')
}

/** Transcript pairs from a stored session's raw transcript JSON (`[{role, text}]`). */
function transcriptPairs(rawTranscript: string | null | undefined): [string, string][] {
  try {
    const raw = rawTranscript ?? ''
    const arr = new JSONArray(ktIsBlank(raw) ? '[]' : raw)
    const out: [string, string][] = []
    for (let i = 0; i < arr.length(); i++) {
      const turn = arr.optJSONObject(i)
      if (turn == null) continue
      out.push([turn.optString('role'), turn.optString('text')])
    }
    return out
  } catch {
    return []
  }
}

export const NursingScorecard = {
  OET_LINGUISTIC,
  OET_CLINICAL,
  OET_LINGUISTIC_MAX,
  OET_CLINICAL_MAX,
  OET_RAW_MAX,
  GRADE_B_SCALED,
  OET_B_ANCHOR_RAW,
  MIN_WORDS_FOR_VERDICT,
  oetScaledEstimate,
  oetGrade,
  build,
  verdict,
  oetEstimate,
  taskItems,
  normalizeStatus,
  toJson,
  buildJson,
  progressByCase,
  recentOetEstimate,
  progressLabel,
  transcriptPairs,
}
