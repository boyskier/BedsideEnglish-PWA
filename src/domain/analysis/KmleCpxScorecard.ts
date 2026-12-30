// Port of analysis/KmleCpxScorecard.kt (HEAD fbb2da4e). The Korean CPX feedback card, built from
// the session's case snapshot and the grader's raw JSON. The grader only judges each line; every
// number the learner sees is computed here from those judgements with the weights in common.json.
import { JSONArray, JSONObject, isJsonNull } from '@/lib/orgjson'
import { coerceIn, ktIsBlank, ktTrim, roundToInt, toDoubleOrNull } from '@/lib/kt'
import {
  KmleCpx, type KmleCpxChecklistItem, type KmleCpxSessionCase, type KmleCpxSituationCard,
} from './KmleCpx'

export interface KmleCpxScorecardScoredItem {
  key: string
  section: string
  text: string
  say: string
  critical: boolean
  status: string
  evidence: string
  /** True when the learner corrected the grader's verdict for this line (see withOverride). */
  overridden: boolean
}

export interface KmleCpxScorecardPpiScore {
  id: string
  label: string
  description: string
  score: number | null
  comment: string
  /** The level's own name ("우수"), or "n점" for a snapshot without level names. */
  level: string
  scale: number
}

export interface KmleCpxScorecardContentScore { id: string; label: string; description: string; rating: string; comment: string }

export interface KmleCpxScorecardSectionScore {
  key: string
  label: string
  weight: number
  /** 0-100, or null when nothing in the section could be scored. */
  percent: number | null
  items: KmleCpxScorecardScoredItem[]
}

/** Kotlin `SectionScore(key, label, weight, percent, items = emptyList())`. */
export function kmleCpxScorecardSectionScore(
  key: string, label: string, weight: number, percent: number | null, items: KmleCpxScorecardScoredItem[] = [],
): KmleCpxScorecardSectionScore {
  return { key, label, weight, percent, items }
}

export interface KmleCpxScorecardSafetyFlag { issue: string; severity: string; quote: string }

export interface KmleCpxScorecardModelLine { situation: string; better: string }

export interface KmleCpxScorecardScorecard {
  presentationTitle: string
  doorNote: string
  disclaimer: string
  /** 0-100 weighted total, or null when the session was not graded. */
  overall: number | null
  sections: KmleCpxScorecardSectionScore[]
  ppi: KmleCpxScorecardPpiScore[]
  content: KmleCpxScorecardContentScore[]
  studentDiagnosis: string
  actualDiagnosis: string
  safetyFlags: KmleCpxScorecardSafetyFlag[]
  summary: string
  strengths: string[]
  improvements: string[]
  modelLines: KmleCpxScorecardModelLine[]
  /** Checklist lines marked [핵심] that were missed or only partly done. */
  missedKeyItems: KmleCpxScorecardScoredItem[]
  /** True when no analysis ran (no API key): the checklist is shown for self-review only. */
  locked: boolean
  /** What this session asked for ("병력청취만" …). */
  scopeLabel: string
  /** The problem sheet as the learner saw it. */
  situationCard: KmleCpxSituationCard | null
  answerKey: import('./KmleCpx').KmleAnswerKey | null
}

const OVERRIDES_KEY = '_overrides'

/**
 * Common history lines that legitimately do not apply to every patient even without an explicit
 * condition, so the grader's "not applicable" is accepted for them.
 */
const CONTEXTUAL_COMMON_KEYS: ReadonlySet<string> = new Set(['history.family', 'history.social', 'education.feasibility'])

function isContextual(item: KmleCpxChecklistItem): boolean {
  return CONTEXTUAL_COMMON_KEYS.has(item.key)
}

const ifBlank = (s: string, f: () => string): string => (ktIsBlank(s) ? f() : s)
const ifEmpty = (s: string, f: () => string): string => (s.length === 0 ? f() : s)

/** Credit for a checklist status; null means the line does not count toward the section. */
function credit(status: string): number | null {
  switch (status) {
    case KmleCpx.STATUS_DONE: return 1.0
    case KmleCpx.STATUS_PARTIAL: return 0.5
    case KmleCpx.STATUS_MISSED: return 0.0
    default: return null
  }
}

function contentCredit(rating: string): number | null {
  switch (rating) {
    case 'good': return 1.0
    case 'partial': return 0.5
    case 'poor':
    case 'not_stated': return 0.0
    default: return null
  }
}

function ppiCredit(score: number | null | undefined, scale = 5): number | null {
  if (score == null) return null
  if (!(scale > 1 && score >= 1 && score <= scale)) return null
  return (score - 1) / (scale - 1)
}

function normalizeStatus(raw: string): string {
  switch (ktTrim(raw).toLowerCase()) {
    case 'done': case 'yes': case 'met': case 'complete': case 'completed': case 'pass': case 'passed': case '수행':
      return KmleCpx.STATUS_DONE
    case 'partial': case 'partially': case 'partly': case '부분':
      return KmleCpx.STATUS_PARTIAL
    case 'missed': case 'no': case 'not_done': case 'not done': case 'missing': case 'fail': case '미수행':
      return KmleCpx.STATUS_MISSED
    case 'na': case 'n/a': case 'not_applicable': case 'not applicable': case '해당없음':
      return KmleCpx.STATUS_NA
    default:
      return KmleCpx.STATUS_UNSCORED
  }
}

function normalizeRating(raw: string): string {
  switch (ktTrim(raw).toLowerCase()) {
    case 'good': case 'correct': case 'appropriate': case '적절': return 'good'
    case 'partial': case 'partially': case '부분': return 'partial'
    case 'poor': case 'incorrect': case 'wrong': case 'inappropriate': case '부적절': return 'poor'
    case 'not_stated': case 'not stated': case 'none': case 'missing': case '언급 없음': return 'not_stated'
    default: return ''
  }
}

function ratingLabel(rating: string): string {
  switch (rating) {
    case 'good': return '적절'
    case 'partial': return '부분적'
    case 'poor': return '부적절'
    case 'not_stated': return '언급 없음'
    default: return '채점 안 됨'
  }
}

function statusLabel(status: string): string {
  switch (status) {
    case KmleCpx.STATUS_DONE: return '수행'
    case KmleCpx.STATUS_PARTIAL: return '부분'
    case KmleCpx.STATUS_MISSED: return '누락'
    case KmleCpx.STATUS_NA: return '해당 없음'
    default: return '채점 안 됨'
  }
}

/** Extract the JSON object from a model reply that may wrap it in fences or prose. */
function parseModelJson(raw: string | null | undefined): JSONObject | null {
  if (raw == null || ktIsBlank(raw)) return null
  const cleaned = ktTrim(raw.split('```json').join('').split('```').join(''))
  try {
    return new JSONObject(cleaned)
  } catch {
    // fall through to the brace slice
  }
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return new JSONObject(cleaned.substring(start, end + 1))
  } catch {
    return null
  }
}

function percentOf(credits: readonly (number | null)[]): number | null {
  const counted = credits.filter((it): it is number => it != null)
  if (counted.length === 0) return null
  const sum = counted.reduce((a, b) => a + b, 0)
  return coerceIn(roundToInt(sum / counted.length * 100), 0, 100)
}

/** Weighted mean of the section percents; sections with nothing scorable drop out of the weights. */
function weightedOverall(sections: readonly KmleCpxScorecardSectionScore[]): number | null {
  const scored = sections.filter((it) => it.percent != null && it.weight > 0)
  const totalWeight = scored.reduce((a, it) => a + it.weight, 0)
  if (scored.length === 0 || totalWeight <= 0) return null
  return coerceIn(roundToInt(scored.reduce((a, it) => a + it.weight * (it.percent as number), 0) / totalWeight), 0, 100)
}

function parseSafetyFlags(arr: JSONArray | null): KmleCpxScorecardSafetyFlag[] {
  if (arr == null) return []
  const out: KmleCpxScorecardSafetyFlag[] = []
  for (let i = 0; i < arr.length(); i++) {
    const o = arr.optJSONObject(i)
    if (o == null) continue
    const issue = ktTrim(o.optString('issue'))
    if (issue.length === 0) continue
    out.push({ issue, severity: ifEmpty(ktTrim(o.optString('severity')).toLowerCase(), () => 'major'), quote: ktTrim(o.optString('quote')) })
  }
  return out
}

function parseModelLines(arr: JSONArray | null): KmleCpxScorecardModelLine[] {
  if (arr == null) return []
  const out: KmleCpxScorecardModelLine[] = []
  for (let i = 0; i < arr.length(); i++) {
    const o = arr.optJSONObject(i)
    if (o == null) continue
    const better = ktTrim(o.optString('better'))
    if (better.length === 0) continue
    out.push({ situation: ktTrim(o.optString('situation')), better })
  }
  return out
}

function strings(arr: JSONArray | null): string[] {
  if (arr == null) return []
  const out: string[] = []
  for (let i = 0; i < arr.length(); i++) {
    const v = arr.opt(i)
    if (v == null) continue
    const s = ktTrim(isJsonNull(v) ? 'null' : arr.optString(i))
    if (s.length > 0) out.push(s)
  }
  return out
}

/** `when (val s = o.opt("score")) { is Number -> roundToInt; is String -> toDoubleOrNull()?.roundToInt() }`. */
function ppiScoreOf(s: unknown): number | null {
  if (typeof s === 'number') return roundToInt(s)
  if (typeof s === 'string') {
    const d = toDoubleOrNull(ktTrim(s))
    return d == null ? null : roundToInt(d)
  }
  return null
}

function buildFromSession(session: KmleCpxSessionCase, root: JSONObject | null): KmleCpxScorecardScorecard {
  const common = session.common
  const verdicts = new Map<string, [string, string]>()
  const labels = new Map<string, string>()
  const items = root?.optJSONArray('items') ?? null
  if (items != null) {
    for (let i = 0; i < items.length(); i++) {
      const o = items.optJSONObject(i)
      if (o == null) continue
      const key = ktTrim(ifBlank(o.optString('key'), () => o.optString('id')))
      if (key.length === 0 || verdicts.has(key)) continue
      verdicts.set(key, [normalizeStatus(o.optString('status')), ktTrim(o.optString('evidence'))])
      const label = ktTrim(o.optString('label'))
      if (label.length > 0) labels.set(key, label)
    }
  }
  // The learner's own corrections win over the grader's verdict.
  const overrides = new Map<string, string>()
  const ov = root?.optJSONObject(OVERRIDES_KEY) ?? null
  if (ov != null) {
    for (const k of ov.keys()) {
      const st = normalizeStatus(ov.optString(k))
      if (st !== KmleCpx.STATUS_UNSCORED) overrides.set(k, st)
    }
  }
  const ppiVerdicts = new Map<string, [number | null, string]>()
  const ppiArr = root?.optJSONArray('ppi') ?? null
  if (ppiArr != null) {
    for (let i = 0; i < ppiArr.length(); i++) {
      const o = ppiArr.optJSONObject(i)
      if (o == null) continue
      const id = ktTrim(o.optString('id'))
      if (id.length === 0 || ppiVerdicts.has(id)) continue
      const raw = ppiScoreOf(o.opt('score'))
      const score = raw != null && raw >= 1 && raw <= common.ppiScale ? raw : null
      ppiVerdicts.set(id, [score, ktTrim(o.optString('comment'))])
    }
  }
  const contentVerdicts = new Map<string, [string, string]>()
  const contentArr = root?.optJSONArray('clinical_content') ?? null
  if (contentArr != null) {
    for (let i = 0; i < contentArr.length(); i++) {
      const o = contentArr.optJSONObject(i)
      if (o == null) continue
      const id = ktTrim(o.optString('id'))
      if (id.length === 0 || contentVerdicts.has(id)) continue
      contentVerdicts.set(id, [normalizeRating(o.optString('rating')), ktTrim(o.optString('comment'))])
    }
  }

  const ppi: KmleCpxScorecardPpiScore[] = KmleCpx.scoredPpi(session).map((item) => {
    const [score, comment] = ppiVerdicts.get(item.id) ?? [null, '']
    return {
      id: item.id, label: item.text, description: item.description, score, comment,
      level: common.ppiLevelLabel(score), scale: common.ppiScale,
    }
  })
  const content: KmleCpxScorecardContentScore[] = KmleCpx.scoredContent(session).map((item) => {
    const [rating, comment] = contentVerdicts.get(item.id) ?? ['', '']
    return { id: item.id, label: item.text, description: item.description, rating, comment }
  })

  const sections: KmleCpxScorecardSectionScore[] = session.checklist.map((section) => {
    const weight = common.weights.get(section.key) ?? 0.0
    switch (section.key) {
      case KmleCpx.SECTION_PPI:
        return kmleCpxScorecardSectionScore(section.key, section.label, weight, percentOf(ppi.map((it) => ppiCredit(it.score, common.ppiScale))))
      case KmleCpx.SECTION_CONTENT:
        return kmleCpxScorecardSectionScore(section.key, section.label, weight, percentOf(content.map((it) => contentCredit(it.rating))))
      default: {
        const scored = section.items.map((ci): KmleCpxScorecardScoredItem => {
          const [status, evidence] = verdicts.get(ci.key) ?? [KmleCpx.STATUS_UNSCORED, '']
          // "Not applicable" is only honoured for a line that can genuinely not apply.
          const resolved = status === KmleCpx.STATUS_NA && !ci.item.conditional && ci.item.applies.length === 0 && !isContextual(ci)
            ? KmleCpx.STATUS_MISSED
            : status
          // A case's own must-ask line is authored in English; show the grader's Korean label.
          const text = ci.item.fromCase ? labels.get(ci.key) ?? ci.item.text : ci.item.text
          const corrected = overrides.get(ci.key)
          return {
            key: ci.key, section: section.key, text, say: ci.item.say, critical: ci.item.key,
            status: corrected ?? resolved, evidence, overridden: corrected != null && corrected !== resolved,
          }
        })
        return kmleCpxScorecardSectionScore(section.key, section.label, weight, percentOf(scored.map((it) => credit(it.status))), scored)
      }
    }
  })

  const overall = root == null ? null : weightedOverall(sections)
  const missedKey = sections.flatMap((it) => it.items)
    .filter((it) => it.critical && (it.status === KmleCpx.STATUS_MISSED || it.status === KmleCpx.STATUS_PARTIAL))

  const studentDiagnosis = root == null ? '' : ktTrim(root.optString('student_diagnosis'))
  const actualRaw = root == null ? '' : ktTrim(root.optString('actual_diagnosis'))
  return {
    presentationTitle: session.presentation.title,
    doorNote: session.doorNote,
    disclaimer: common.disclaimer,
    overall,
    sections,
    ppi,
    content,
    studentDiagnosis,
    actualDiagnosis: ifEmpty(actualRaw, () => ktTrim(session.case.optJSONObject('teaching')?.optString('diagnosis') ?? '')),
    safetyFlags: parseSafetyFlags(root?.optJSONArray('safety_flags') ?? null),
    summary: root == null ? '' : ktTrim(root.optString('summary')),
    strengths: strings(root?.optJSONArray('strengths') ?? null),
    improvements: strings(root?.optJSONArray('improvements') ?? null),
    modelLines: parseModelLines(root?.optJSONArray('model_lines') ?? null),
    missedKeyItems: missedKey,
    locked: root == null,
    scopeLabel: KmleCpx.scopeLabel(session.scope),
    situationCard: session.situationCard,
    answerKey: KmleCpx.answerKey(session),
  }
}

/**
 * `build(caseJson, rawModelJson)` → card or null when caseJson is not a CPX session case, and
 * `build(session, root)` → card (the Kotlin overloads, dispatched on the first argument).
 */
function build(caseJson: string, rawModelJson: string | null | undefined): KmleCpxScorecardScorecard | null
function build(session: KmleCpxSessionCase, root: JSONObject | null): KmleCpxScorecardScorecard
function build(a: string | KmleCpxSessionCase, b: string | JSONObject | null | undefined): KmleCpxScorecardScorecard | null {
  if (typeof a !== 'string') return buildFromSession(a, (b as JSONObject | null | undefined) ?? null)
  const session = KmleCpx.sessionCase(a)
  if (session == null) return null
  const root = parseModelJson(b as string | null | undefined)
  const locked = root == null || root.optBoolean('_locked', false)
  return buildFromSession(session, locked ? null : root)
}

/**
 * The stored grader reply with the learner's correction for one checklist line. Passing the
 * grader's own verdict back removes the correction.
 */
function withOverride(rawEvalJson: string | null | undefined, key: string, status: string, graderStatus: string | null = null): string | null {
  const root = parseModelJson(rawEvalJson)
  if (root == null) return null
  if (root.optBoolean('_locked', false)) return null
  let overrides = root.optJSONObject(OVERRIDES_KEY)
  if (overrides == null) {
    overrides = new JSONObject()
    root.put(OVERRIDES_KEY, overrides)
  }
  if (status === graderStatus) overrides.remove(key)
  else overrides.put(key, status)
  return root.toString()
}

/** Stored in `rawEvalJson` when no analysis key was available, so History shows a locked card. */
function lockedPlaceholder(): string {
  return new JSONObject().put('_locked', true).toString()
}

export const KmleCpxScorecard = {
  OVERRIDES_KEY,
  credit,
  contentCredit,
  ppiCredit,
  normalizeStatus,
  normalizeRating,
  ratingLabel,
  statusLabel,
  parseModelJson,
  build,
  percentOf,
  weightedOverall,
  withOverride,
  lockedPlaceholder,
}
