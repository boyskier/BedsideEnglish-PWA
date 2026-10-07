// Pure helpers of the Korean CPX screens (ui/screens/KmleCpxScreens.kt:41-100, 132-149, 341-345;
// KmleStudyScreen.kt:242-270). Framework-free so the stats, filters and colour thresholds are
// testable without rendering. Korean-only copy (KOREAN_CPX.md language rule): no i18n keys here.
import { KmleCpx, type KmleCpxPresentation } from '@/domain/analysis/KmleCpx'
import { KmleCpxScorecard } from '@/domain/analysis/KmleCpxScorecard'
import type { SessionEntity } from '@/domain/db/Entities'
import { ktIsBlank, ktTrim } from '@/lib/kt'
import type { KmleCaseRow } from '@/state/cpx/KmleCpxController'

/**
 * A colour tone of the track: DONE_COLOR #2E7D32, PARTIAL_COLOR #F9A825, MISSED_COLOR #C62828 or
 * Compose `Color.Gray`. Rendered through the `cpx-tone--<tone>` classes of cpx.css, which map to
 * the `--literal-cpx-*` tokens.
 */
export type CpxTone = 'done' | 'partial' | 'missed' | 'gray'

/** KmleCpxScreens.kt:45 statusColor. */
export function statusTone(status: string): CpxTone {
  switch (status) {
    case KmleCpx.STATUS_DONE: return 'done'
    case KmleCpx.STATUS_PARTIAL: return 'partial'
    case KmleCpx.STATUS_MISSED: return 'missed'
    default: return 'gray'
  }
}

/** KmleCpxScreens.kt:52 ratingColor. */
export function ratingTone(rating: string): CpxTone {
  switch (rating) {
    case 'good': return 'done'
    case 'partial': return 'partial'
    case 'poor': case 'not_stated': return 'missed'
    default: return 'gray'
  }
}

/** KmleCpxScreens.kt:59 scoreColor: null → gray; ≥80 done; ≥60 partial; else missed. */
export function scoreTone(percent: number | null): CpxTone {
  if (percent == null) return 'gray'
  if (percent >= 80) return 'done'
  if (percent >= 60) return 'partial'
  return 'missed'
}

/** PpiCard value colour: `scoreColor(((score - 1) * 100) / (scale - 1).coerceAtLeast(1))` (Int division). */
export function ppiTone(score: number | null, scale: number): CpxTone {
  if (score == null) return 'gray'
  return scoreTone(Math.trunc(((score - 1) * 100) / Math.max(scale - 1, 1)))
}

/** KmleCpxScreens.kt:66 — the first 16 chars with `T` replaced by a space ("2026-09-30 14:05"). */
export function shortDate(createdAt: string): string {
  return createdAt.slice(0, 16).split('T').join(' ')
}

/** Score for one stored CPX session, or null when it was never graded. */
export function storedOverall(session: Pick<SessionEntity, 'rawCaseJson' | 'rawEvalJson'>): number | null {
  return KmleCpxScorecard.build(session.rawCaseJson, session.rawEvalJson)?.overall ?? null
}

/** A started-then-abandoned station (nothing said, nothing graded) is not a practice record. */
export function isRecord(session: Pick<SessionEntity, 'learnerTurnCount' | 'rawEvalJson'>): boolean {
  return session.learnerTurnCount > 0 || !(session.rawEvalJson == null || ktIsBlank(session.rawEvalJson))
}

export function presentationIdOf(session: Pick<SessionEntity, 'rawCaseJson'>): string {
  return KmleCpx.sessionCase(session.rawCaseJson)?.presentation.id ?? ''
}

/** Korean names for the case library's body-system folders (`cases/<system>/`). */
export const SYSTEM_LABELS: ReadonlyMap<string, string> = new Map([
  ['allergy', '알레르기'], ['cardio', '순환기'], ['cs', '흉부외과'], ['derm', '피부과'],
  ['em', '응급의학'], ['endo', '내분비'], ['ent', '이비인후과'], ['fm', '가정의학'],
  ['gi', '소화기'], ['gs', '일반외과'], ['hemato', '혈액종양'], ['id', '감염'],
  ['nephro', '신장'], ['neuro', '신경과'], ['ns', '신경외과'], ['obgyn', '산부인과'],
  ['opht', '안과'], ['ortho', '정형외과'], ['peds', '소아청소년과'], ['pmr', '재활의학'],
  ['ps', '성형외과'], ['psych', '정신건강의학'], ['pulm', '호흡기'], ['rheum', '류마티스'],
  ['urology', '비뇨의학'],
])

export function systemLabel(system: string): string {
  return SYSTEM_LABELS.get(system) ?? system
}

export function difficultyLabel(difficulty: string): string {
  switch (difficulty) {
    case 'beginner': return '기초'
    case 'intermediate': return '중급'
    case 'advanced': return '고급'
    default: return ''
  }
}

/** Kotlin `groupBy`: groups in first-appearance order, items in list order. */
export function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const item of items) {
    const k = key(item)
    const group = out.get(k)
    if (group) group.push(item)
    else out.set(k, [item])
  }
  return out
}

export interface HomeStats {
  /** Stored sessions that count as a practice record, in list order. */
  records: SessionEntity[]
  /** Latest graded score per presentation id (by `createdAt`). */
  latestByPresentation: Map<string, number>
  /** Integer-truncated mean of the 10 most recent graded records, or null when none. */
  recentMean: number | null
  /** Official item → its stations, in presentation-list order. */
  officialItems: Map<string, KmleCpxPresentation[]>
  /** Official items with at least one practised station. */
  practicedItems: Set<string>
  /** Official items never practised (the "안 해 본 임상표현" pool). */
  untried: Map<string, KmleCpxPresentation[]>
  /** Case ids that appear among the records. */
  playedCaseIds: Set<string>
}

/** One pass over the stored sessions (KmleCpxScreens.kt:117, 132-149). */
export function homeStats(allSessions: readonly SessionEntity[], presentations: readonly KmleCpxPresentation[] | null): HomeStats {
  const records = allSessions.filter(isRecord)
  const scores: Array<[presentationId: string, createdAt: string, overall: number]> = []
  for (const s of records) {
    const overall = storedOverall(s)
    if (overall != null) scores.push([presentationIdOf(s), s.createdAt, overall])
  }
  const latestByPresentation = new Map<string, number>()
  for (const [id, rows] of groupBy(scores, (it) => it[0])) {
    // maxByOrNull: the first of equal maxima wins.
    let best = rows[0]
    for (const row of rows) if (row[1] > best[1]) best = row
    latestByPresentation.set(id, best[2])
  }
  // sortedByDescending is stable; take(10); average().toInt() truncates.
  const recent = [...scores].sort((a, b) => (a[1] < b[1] ? 1 : a[1] > b[1] ? -1 : 0)).slice(0, 10).map((it) => it[2])
  const recentMean = recent.length === 0 ? null : Math.trunc(recent.reduce((a, b) => a + b, 0) / recent.length)
  const practicedIds = new Set(records.map(presentationIdOf))
  const officialItems = groupBy((presentations ?? []).filter((it) => !ktIsBlank(it.kmleItem)), (it) => it.kmleItem)
  const practicedItems = new Set<string>()
  const untried = new Map<string, KmleCpxPresentation[]>()
  for (const [item, stations] of officialItems) {
    if (stations.some((it) => practicedIds.has(it.id))) practicedItems.add(item)
    else untried.set(item, stations)
  }
  const playedCaseIds = new Set<string>()
  for (const s of records) if (s.caseId != null) playedCaseIds.add(s.caseId)
  return { records, latestByPresentation, recentMean, officialItems, practicedItems, untried, playedCaseIds }
}

/** 전체 케이스 filter: the trimmed query as a case-sensitive substring of any of the four fields. */
export function filterCaseRows(rows: readonly KmleCaseRow[], query: string): KmleCaseRow[] {
  const q = ktTrim(query)
  if (q.length === 0) return [...rows]
  return rows.filter((row) =>
    row.doorComplaint.includes(q) || row.presentationTitle.includes(q) ||
    systemLabel(row.system).includes(q) || KmleCpx.patientLabel(row.age, row.gender).includes(q))
}

/** CaseRowCard line 2: station title, difficulty and "연습함", blank parts dropped. */
export function caseRowSubtitle(row: KmleCaseRow, played: boolean): string {
  return [row.presentationTitle, difficultyLabel(row.difficulty), played ? '연습함' : ''].filter((it) => !ktIsBlank(it)).join(' · ')
}

/** One checklist line and how often the learner missed it across graded stations. */
export interface WeakItem { presentationId: string; text: string; say: string; missed: number; seen: number }

/**
 * Most-missed checklist lines, from every graded CPX session (KmleStudyScreen.kt:248). Common
 * lines are pooled across stations (presentationId ""), station lines stay per station; a case's
 * own must-ask lines (".case_") are skipped; sorted by miss ratio, then miss count.
 */
export function weakItems(sessions: readonly SessionEntity[]): WeakItem[] {
  const tally = new Map<string, { owner: string; missed: number; seen: number; say: string; text: string }>()
  for (const s of sessions) {
    const session = KmleCpx.sessionCase(s.rawCaseJson)
    if (session == null) continue
    const card = KmleCpxScorecard.build(s.rawCaseJson, s.rawEvalJson)
    if (card == null || card.locked) continue
    const p = session.presentation
    const stationItemIds = new Set([...p.history, ...p.physicalExam, ...p.education].map((it) => it.id))
    for (const item of card.sections.flatMap((it) => it.items)) {
      if (KmleCpxScorecard.credit(item.status) == null || item.key.includes('.case_')) continue
      const dot = item.key.indexOf('.')
      const itemId = dot < 0 ? item.key : item.key.slice(dot + 1)
      const owner = stationItemIds.has(itemId) ? p.id : ''
      const mapKey = `${owner}\u0000${item.key}`
      let t = tally.get(mapKey)
      if (t == null) {
        t = { owner, missed: 0, seen: 0, say: '', text: '' }
        tally.set(mapKey, t)
      }
      t.seen++
      t.text = item.text
      t.say = item.say
      if (item.status !== KmleCpx.STATUS_DONE) t.missed++
    }
  }
  const out: WeakItem[] = []
  for (const t of tally.values()) {
    if (t.missed > 0) out.push({ presentationId: t.owner, text: t.text, say: t.say, missed: t.missed, seen: t.seen })
  }
  // compareByDescending { missed / seen }.thenByDescending { missed }; stable.
  return out.sort((a, b) => (b.missed / b.seen - a.missed / a.seen) || (b.missed - a.missed))
}

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** `"%02d:%02d".format(seconds / 60, seconds % 60)`. */
export function mmss(seconds: number): string {
  return `${pad2(Math.trunc(seconds / 60))}:${pad2(seconds % 60)}`
}

/** S52 recording line (KmlePeerScreen.kt:112-115). */
export function peerRecordingLine(elapsed: number, stationSeconds: number): { text: string; warn: boolean } {
  const warn = elapsed >= stationSeconds - 120
  const suffix = elapsed >= stationSeconds ? ' · 시험 종료' : warn ? ' · 종료 2분 전' : ''
  return { text: `● 녹음 중 ${mmss(elapsed)} / ${pad2(Math.trunc(stationSeconds / 60))}:00${suffix}`, warn }
}
