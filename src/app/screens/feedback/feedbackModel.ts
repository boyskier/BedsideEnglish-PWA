// Pure (React-free) logic of FeedbackScreen.kt / FeedbackLayout.kt / TranscriptAudioUi.kt
// (FEEDBACK.md §2, §9 "Non-composable logic"). Kotlin names are kept; line refs are to d014394.
import { JSONArray, JSONObject, isJsonNull } from '@/lib/orgjson'
import { ktIsBlank, ktTrim, roundToInt } from '@/lib/kt'
import { FluencyMetrics, type FluencyMetricsResult } from '@/domain/analysis/FluencyMetrics'
import { IntelligibilityOutcome, criticalMeaningDifference, type CriticalMeaningDifference } from '@/domain/analysis/IntelligibilityAssessment'
import type { PracticePlanCard } from '@/domain/analysis/LearningRoadmap'
import type { SessionFeeling } from '@/domain/analysis/SessionReflection'
import { CorrectionDecision, isBulkAcceptableCorrection, type EvaluationResult, type SrsCorrection } from '@/domain/ui/MainViewModelModels'

type T = (key: string) => string

// ── FeedbackLayout.kt ──────────────────────────────────────────────────────────────────────────

/** FL:50 — declaration order IS display order. */
export const FeedbackSection = {
  OVERVIEW: { name: 'OVERVIEW', labelKey: 'feedback.group_overview' },
  FIX: { name: 'FIX', labelKey: 'feedback.group_fix' },
  DELIVERY: { name: 'DELIVERY', labelKey: 'feedback.group_delivery' },
  REFLECT: { name: 'REFLECT', labelKey: 'feedback.group_reflect' },
  TRANSCRIPT: { name: 'TRANSCRIPT', labelKey: 'feedback.transcript_tab' },
  CLINICAL: { name: 'CLINICAL', labelKey: 'feedback.group_clinical' },
} as const
export type FeedbackSection = (typeof FeedbackSection)[keyof typeof FeedbackSection]
const SECTION_ENTRIES: readonly FeedbackSection[] = Object.values(FeedbackSection)

/** FL:70 */
export function feedbackSections(everyday: boolean): FeedbackSection[] {
  return SECTION_ENTRIES.filter((s) => !everyday || s !== FeedbackSection.CLINICAL)
}

/** FL:76 — only the conclusion opens itself. */
export function defaultExpandedSections(): Set<FeedbackSection> {
  return new Set([FeedbackSection.OVERVIEW])
}

/** FL:84 */
export type FeedbackBanner = 'EXPLAINER' | 'COST_PRIMER' | 'REMINDER_OPTIN'

/** FL:86 — a strict priority queue showing at most one banner. */
export function activeFeedbackBanner(explainerPending: boolean, costPrimerPending: boolean, reminderPending: boolean): FeedbackBanner | null {
  if (explainerPending) return 'EXPLAINER'
  if (costPrimerPending) return 'COST_PRIMER'
  if (reminderPending) return 'REMINDER_OPTIN'
  return null
}

/** FL:98 */
export const CORRECTION_PREVIEW_COUNT = 3

/** FL:106 — errors before style, then confidence descending, then original order. */
export function orderCorrectionsByImpact(corrections: readonly SrsCorrection[]): SrsCorrection[] {
  return corrections.map((value, index) => ({ value, index }))
    .sort((a, b) => {
      const ta = a.value.feedbackType === 'style' ? 1 : 0
      const tb = b.value.feedbackType === 'style' ? 1 : 0
      if (ta !== tb) return ta - tb
      if (a.value.confidence !== b.value.confidence) return b.value.confidence - a.value.confidence
      return a.index - b.index
    })
    .map((it) => it.value)
}

/** FL:115 */
export interface CorrectionTriageStats {
  total: number
  saved: number
  reviewed: number
  pendingBulkAcceptable: number
  pending: number
}

/** FL:124 */
export function correctionTriageStats(corrections: readonly SrsCorrection[], decisions: ReadonlyMap<string, CorrectionDecision>): CorrectionTriageStats {
  const decisionOf = (c: SrsCorrection) => decisions.get(c.decisionKey()) ?? CorrectionDecision.PENDING
  const total = corrections.length
  const reviewed = corrections.filter((c) => decisionOf(c) !== CorrectionDecision.PENDING).length
  return {
    total,
    saved: corrections.filter((c) => decisionOf(c) === CorrectionDecision.ACCEPTED).length,
    reviewed,
    pendingBulkAcceptable: corrections.filter((c) => isBulkAcceptableCorrection(c) && decisionOf(c) === CorrectionDecision.PENDING).length,
    pending: total - reviewed,
  }
}

/** `String.format(Locale.US, "%.1f", x)` (half-up on the decimal expansion, as java.util.Formatter). */
export function format1(x: number): string {
  const sign = x < 0 ? '-' : ''
  const scaled = Math.round(Math.abs(x) * 10 + 1e-9)
  return `${sign}${Math.floor(scaled / 10)}.${scaled % 10}`
}

/** Kotlin string template of a JSON-ish value (Int stays "8", Double shows "8.0"). */
function kString(v: unknown): string {
  return v == null ? 'null' : String(v)
}

/** FL:146 */
export function deliveryHeadline(fluency: FluencyMetricsResult | null, intelligibility: ReadonlyMap<string, unknown> | null): string {
  const parts: string[] = []
  if (fluency != null) {
    parts.push(FluencyMetrics.fluencyGrade(fluency)[0])
    if (fluency.wordsPerMinute != null) parts.push(`${roundToInt(fluency.wordsPerMinute)} WPM`)
    parts.push(`${format1(fluency.fillerDensity)}% fillers`)
  }
  if (parts.length === 0) {
    const g = intelligibility?.get('grade')
    const grade = g == null ? null : String(g)
    const score = intelligibility?.get('score')
    if (grade != null && !ktIsBlank(grade)) parts.push(score != null ? `${grade} (${kString(score)}/10)` : grade)
  }
  return parts.join(' · ')
}

/** FL:282 FeedbackExpansionState — a comma-separated set of section names. */
export function encodeExpansion(sections: Iterable<FeedbackSection>): string {
  return [...sections].map((s) => s.name).join(',')
}
export function decodeExpansion(encoded: string): Set<string> {
  return new Set(encoded.split(',').filter((it) => !ktIsBlank(it)))
}

// ── FeedbackScreen.kt helpers ─────────────────────────────────────────────────────────────────

export interface ChecklistFeedbackItem { item: string; required: boolean; passed: boolean; evidence: string; status: string }
export interface ShadowingFeedbackItem { original: string; target: string; focus: string }

/** FS:67 */
export function parseChecklistResults(rawJson: string): ChecklistFeedbackItem[] {
  try {
    const array = new JSONArray(ktIsBlank(rawJson) ? '[]' : rawJson)
    const out: ChecklistFeedbackItem[] = []
    for (let i = 0; i < array.length(); i++) {
      const item = array.optJSONObject(i)
      if (item == null) continue
      const ev = item.opt('evidence')
      const status = item.optString('status')
      out.push({
        item: item.optString('item'),
        required: item.optBoolean('required'),
        passed: item.has('passed') ? item.optBoolean('passed') : item.optBoolean('elicited'),
        evidence: ev == null || isJsonNull(ev) ? '' : String(ev),
        status: ktIsBlank(status) ? (item.optBoolean('passed') ? 'passed' : 'failed') : status,
      })
    }
    return out
  } catch {
    return []
  }
}

/** FS:93 */
export function parseShadowingItems(rawJson: string): ShadowingFeedbackItem[] {
  try {
    const array = new JSONArray(ktIsBlank(rawJson) ? '[]' : rawJson)
    const out: ShadowingFeedbackItem[] = []
    for (let i = 0; i < array.length(); i++) {
      const item = array.optJSONObject(i)
      if (item == null) continue
      const pick = (a: string, b: string) => { const v = item.optString(a); return ktIsBlank(v) ? item.optString(b) : v }
      const target = pick('target', 'ideal_version')
      if (!ktIsBlank(target)) out.push({ original: pick('original', 'student_said'), target, focus: pick('focus', 'why') })
    }
    return out
  } catch {
    return []
  }
}

/** FS:108 */
export function parseStringArray(rawJson: string): string[] {
  try {
    const array = new JSONArray(ktIsBlank(rawJson) ? '[]' : rawJson)
    const out: string[] = []
    for (let i = 0; i < array.length(); i++) {
      const v = ktTrim(array.optString(i))
      if (v.length > 0) out.push(v)
    }
    return out
  } catch {
    return []
  }
}

/** FS:119 */
export function jsonArraySize(rawJson: string): number {
  try { return new JSONArray(ktIsBlank(rawJson) ? '[]' : rawJson).length() } catch { return 0 }
}

/** FS:640 — rounded mean of 4 (everyday) or 5 (clinical) scores. */
export function overallScoreOf(evaluation: EvaluationResult, everyday: boolean): number {
  const scores = everyday
    ? [evaluation.grammarScore, evaluation.medicalAccuracy, evaluation.clinicalReasoning, evaluation.fluencyScore]
    : [evaluation.grammarScore, evaluation.medicalAccuracy, evaluation.clinicalReasoning, evaluation.professionalism, evaluation.fluencyScore]
  return roundToInt(scores.reduce((a, b) => a + b, 0) / scores.length)
}

/** Badge confidence first, then `reliability` lowercased (the one source order, ODDITY FB-4). */
export function evidenceConfidence(evaluation: EvaluationResult): string {
  const c = evaluation.reliabilityBadge?.get('confidence')
  return typeof c === 'string' ? c : evaluation.reliability.toLowerCase()
}

/** FS:660 */
export function overviewHeadline(evaluation: EvaluationResult, everyday: boolean, t: T): string {
  if (evaluation.evaluationLocked) return t('demo.locked_title')
  const confidence = evidenceConfidence(evaluation)
  const key = ['high', 'medium', 'low'].includes(confidence) ? `feedback.confidence_${confidence}` : 'feedback.confidence_medium'
  return `${overallScoreOf(evaluation, everyday)}/100 · ${t(key)}`
}

/** FS:674 */
export function correctionsHeadline(stats: CorrectionTriageStats, locked: boolean, t: T): string {
  if (locked) return t('demo.locked_title')
  if (stats.total === 0) return t('feedback.headline_no_corrections')
  const parts = [
    t('feedback.headline_corrections').replace('{n}', String(stats.total)),
    t('feedback.headline_saved').replace('{n}', String(stats.saved)),
  ]
  if (stats.pending > 0) parts.push(t('feedback.headline_to_review').replace('{n}', String(stats.pending)))
  return parts.join(' · ')
}

/** FS:691 */
export function reflectHeadline(planCount: number, selfAssessmentSaved: boolean, t: T): string {
  const parts: string[] = []
  if (planCount > 0) parts.push(t('feedback.headline_plan').replace('{n}', String(planCount)))
  parts.push(selfAssessmentSaved ? t('feedback.headline_self_done') : t('feedback.headline_self_pending'))
  return parts.join(' · ')
}

/** FS:701 */
export function clinicalHeadline(checklistItems: readonly ChecklistFeedbackItem[], soapSaved: boolean, t: T): string {
  const soapPart = soapSaved ? t('feedback.headline_soap_written') : t('feedback.headline_soap_missing')
  if (checklistItems.length === 0) return soapPart
  const applicable = checklistItems.filter((it) => it.status !== 'not_applicable')
  const required = applicable.filter((it) => it.required)
  return t('feedback.headline_checklist')
    .replace('{p}', String(applicable.filter((it) => it.passed).length))
    .replace('{t}', String(applicable.length))
    .replace('{rp}', String(required.filter((it) => it.passed).length))
    .replace('{rt}', String(required.length)) + ' · ' + soapPart
}

/** FS:889 — plan CTAs that open a group on this same page. */
export function practiceCtaSection(cta: string): FeedbackSection | null {
  switch (cta) {
    case 'Practice corrections':
    case 'Use Shadowing':
    case 'Shadow turn':
      return FeedbackSection.FIX
    case 'Review transcript':
      return FeedbackSection.TRANSCRIPT
    default:
      return null
  }
}

/** FS:895 */
export function reflectionPlanFor(feeling: SessionFeeling, practicePlan: readonly PracticePlanCard[]): PracticePlanCard | null {
  switch (feeling.name) {
    case 'STUCK':
      return practicePlan.find((it) => ['Practice corrections', 'Use Shadowing', 'Practice clarification'].includes(it.cta)) ?? practicePlan[0] ?? null
    case 'EFFORTFUL':
      return practicePlan.find((it) => /repeat|retry|pauses/i.test(it.cta)) ?? practicePlan[1] ?? practicePlan[0] ?? null
    case 'COMFORTABLE': {
      const matches = practicePlan.filter((it) => ['Repeat session', 'Retry the situation'].includes(it.cta))
      return matches.at(-1) ?? practicePlan.at(-1) ?? null
    }
  }
}

/** FS:2153 */
export interface BlindFeedbackObservation {
  turnIndex: number
  intended: string
  heard: string
  outcome: IntelligibilityOutcome
  uncertainWords: string[]
  criticalDifferences: CriticalMeaningDifference[]
}

function asList(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw
  if (raw instanceof JSONArray) { const out: unknown[] = []; for (let i = 0; i < raw.length(); i++) out.push(raw.opt(i)); return out }
  return []
}
function field(item: unknown, key: string): unknown {
  if (item instanceof Map) return item.get(key)
  if (item instanceof JSONObject) return item.opt(key)
  return undefined
}
function fieldString(item: unknown, key: string): string {
  const v = field(item, key)
  return v == null || isJsonNull(v) ? '' : String(v)
}

/** FS:2162 — drop turn_index < 0, blank intended or heard; dedupe by turn index. */
export function parseBlindFeedbackObservations(value: unknown): BlindFeedbackObservation[] {
  const out: BlindFeedbackObservation[] = []
  const seen = new Set<number>()
  for (const item of asList(value)) {
    if (!(item instanceof Map) && !(item instanceof JSONObject)) continue
    const rawTurn = field(item, 'turn_index')
    const turnIndex = typeof rawTurn === 'number' ? Math.trunc(rawTurn) : item instanceof JSONObject ? item.optInt('turn_index', -1) : -1
    const intended = fieldString(item, 'intended')
    const heard = fieldString(item, 'heard')
    if (turnIndex < 0 || ktIsBlank(intended) || ktIsBlank(heard)) continue
    const uncertainWords = asList(field(item, 'uncertain_words')).map((w) => (w == null ? '' : ktTrim(String(w)))).filter((w) => !ktIsBlank(w))
    const criticalDifferences: CriticalMeaningDifference[] = []
    for (const d of asList(field(item, 'critical_differences'))) {
      if (!(d instanceof Map) && !(d instanceof JSONObject)) continue
      const expected = fieldString(d, 'expected')
      if (ktIsBlank(expected)) continue
      const h = fieldString(d, 'heard')
      criticalDifferences.push(criticalMeaningDifference(fieldString(d, 'type'), expected, ktIsBlank(h) ? null : h))
    }
    if (seen.has(turnIndex)) continue
    seen.add(turnIndex)
    out.push({ turnIndex, intended, heard, outcome: IntelligibilityOutcome.fromWireName(fieldString(item, 'outcome')), uncertainWords, criticalDifferences })
  }
  return out
}

// ── TranscriptAudioUi.kt ───────────────────────────────────────────────────────────────────────

export interface StoredTranscriptTurn {
  role: string
  text: string
  learnerAudioPath: string | null
  learnerAudioDurationMs: number
}

/** TA:50 — clip for turn i = clips[i]. */
export function transcriptTurns(
  transcript: readonly (readonly [string, string])[],
  clips: ReadonlyMap<number, { path: string; durationMs: number }>,
): StoredTranscriptTurn[] {
  return transcript.map(([role, text], index) => {
    const clip = clips.get(index)
    return { role, text, learnerAudioPath: clip?.path ?? null, learnerAudioDurationMs: clip?.durationMs ?? 0 }
  })
}

/** TA:228 — seconds = max(1, ms/1000); "m:ss". */
export function formatClipDuration(durationMs: number): string {
  const seconds = Math.max(1, Math.trunc(durationMs / 1000))
  return `${Math.trunc(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}
