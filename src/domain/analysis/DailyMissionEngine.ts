// Port of analysis/DailyMissionEngine.kt — one high-leverage 5-minute task for today
// (SRS due -> debrief commitment -> first-run warm-up -> weakest metric < 7.5 -> date rotation).
import { ktDouble, ktIsNotBlank, ktTrim, parseLocalDate } from '@/lib/kt'
import { require } from '@/domain/api/JvmExceptions'
import type { DebriefCommitmentEntity } from '@/domain/db/Entities'
import { ScoreDomains } from './ScoreDomains'
import { type AnyMap, mapGet } from './SessionMapper'
import { localDateToday } from './SayItProgressTracker'

export interface MissionRoute {
  tab: string
  system: string | null
  caseId: string | null
  action: string | null
  category: string | null
}

export function missionRoute(init: Pick<MissionRoute, 'tab'> & Partial<MissionRoute>): MissionRoute {
  return { system: null, caseId: null, action: null, category: null, ...init }
}

/** Why the engine landed on this mission: a one-line summary and the rule behind it. */
export interface MissionBasis {
  label: string
  detail: string
}

export interface DailyMission {
  priority: string
  title: string
  reason: string
  cta: string
  durationMinutes: number
  route: MissionRoute | null
  weakestMetric: string | null
  weakestScore: number | null
  commitmentId: number | null
  commitmentText: string | null
  basis: MissionBasis | null
}

export function dailyMission(
  init: Pick<DailyMission, 'priority' | 'title' | 'reason' | 'cta' | 'durationMinutes' | 'route'> & Partial<DailyMission>,
): DailyMission {
  return { weakestMetric: null, weakestScore: null, commitmentId: null, commitmentText: null, basis: null, ...init }
}

interface MissionTemplate {
  title: string
  reason: string
  cta: string
  route: MissionRoute
}

const MISSION_BY_WEAK_METRIC = new Map<string, MissionTemplate>([
  ['grammar', {
    title: 'Clean clinical sentence frames',
    reason: 'Your recent grammar score is the lowest signal.',
    cta: 'Start Foundations',
    route: missionRoute({ tab: 'encounter', system: 'foundations' }),
  }],
  ['medical_accuracy', {
    title: 'Explain jargon in patient English',
    reason: 'Your medical vocabulary/accuracy score needs attention.',
    cta: 'Plain-language drill',
    route: missionRoute({ tab: 'encounter', system: 'drills', caseId: 'drill_plain_language' }),
  }],
  ['clinical_reasoning', {
    title: 'Organize one idea three ways',
    reason: 'Your structure score is the current bottleneck.',
    cta: 'Register drill',
    route: missionRoute({ tab: 'encounter', system: 'drills', caseId: 'drill_register_switching' }),
  }],
  ['professionalism', {
    title: 'Empathy and repair phrases',
    reason: 'Your rapport/professionalism score has room to grow.',
    cta: 'Empathy drill',
    route: missionRoute({ tab: 'encounter', system: 'drills', caseId: 'drill_empathy' }),
  }],
  ['fluency', {
    title: 'Listen, read back, then clarify',
    reason: 'Your fluency score is the lowest recent signal.',
    cta: 'Read-back drill',
    route: missionRoute({ tab: 'encounter', system: 'drills', caseId: 'drill_rapid_readback' }),
  }],
])

const ROTATION: readonly MissionTemplate[] = [
  {
    title: 'Clinical mediation mini drill',
    reason: 'Practice converting patient words into team language and back.',
    cta: 'Mediation drill',
    route: missionRoute({ tab: 'encounter', system: 'drills', caseId: 'drill_mediation_patient_team' }),
  },
  {
    title: 'Clarify one unsafe instruction',
    reason: 'Safe English means repeating, clarifying, and reading back.',
    cta: 'Clarifying drill',
    route: missionRoute({ tab: 'encounter', system: 'drills', caseId: 'drill_clarify_orders' }),
  },
  {
    title: 'SBAR in five minutes',
    reason: 'Keep team communication in rotation.',
    cta: 'Practice SBAR',
    route: missionRoute({ tab: 'encounter', system: 'drills', caseId: 'handover_night_shift' }),
  },
  {
    title: 'Plain-language mini drill',
    reason: 'Patient-friendly explanations are a high-yield habit.',
    cta: 'Plain-language drill',
    route: missionRoute({ tab: 'encounter', system: 'drills', caseId: 'drill_plain_language' }),
  },
  {
    title: 'Residency answer warm-up',
    reason: 'Specific stories make interview English stronger.',
    cta: 'Open IMG interview',
    route: missionRoute({ tab: 'interview', category: 'img_specific' }),
  },
]

const METRIC_LABELS = new Map<string, string>([
  ['grammar', 'Grammar'],
  ['medical_accuracy', 'Medical accuracy'],
  ['clinical_reasoning', 'Structure'],
  ['professionalism', 'Rapport'],
  ['fluency', 'Fluency'],
])

const METRIC_COLUMNS = new Map<string, string>([
  ['grammar', 'grammar_score'],
  ['medical_accuracy', 'medical_accuracy_score'],
  ['clinical_reasoning', 'clinical_reasoning_score'],
  ['professionalism', 'professionalism_score'],
  ['fluency', 'fluency_score'],
])

/** Kotlin `(row[col] as? Number)` — a JS number (Int/Long/Double are all `number` here). */
const isNumber = (v: unknown): v is number => typeof v === 'number'

function metricAverages(sessions: readonly AnyMap[]): Map<string, number> {
  const buckets = new Map<string, number[]>()
  for (const metric of METRIC_COLUMNS.keys()) buckets.set(metric, [])
  for (const row of sessions) {
    for (const [metric, col] of METRIC_COLUMNS) {
      const v = mapGet(row, col)
      if (isNumber(v)) buckets.get(metric)!.push(v)
    }
  }
  const out = new Map<string, number>()
  for (const [metric, values] of buckets) {
    if (values.length > 0) out.set(metric, values.reduce((a, b) => a + b, 0) / values.length)
  }
  return out
}

/** LocalDate.toEpochDay() of an ISO date string; throws like LocalDate.parse on bad text. */
function epochDayOf(iso: string): number {
  const d = parseLocalDate(iso)
  if (d === null) throw new Error(`Text '${iso}' could not be parsed`)
  return d
}

/** Java Math.round(double) (floor(x + 0.5)) as a long. */
const javaRound = (x: number): number => Math.floor(x + 0.5)

export const DailyMissionEngine = {
  /**
   * @param sessions already-fetched sessions as analysis maps; filtered to clinical-domain sessions.
   * @param dueCount SRS items due as of the relevant deadline.
   * @param openCommitments most-recent-first open debrief commitments.
   * @param today ISO date the mission is generated for (tomorrow's date for a preview).
   */
  generateMission(
    sessions: readonly AnyMap[],
    dueCount = 0,
    openCommitments: readonly DebriefCommitmentEntity[] = [],
    today: string = localDateToday(),
  ): DailyMission {
    require(dueCount >= 0, () => 'dueCount cannot be negative')
    const clinical = ScoreDomains.clinicalSessions(sessions)

    if (dueCount > 0) {
      return dailyMission({
        priority: 'srs_review',
        title: "Rescue yesterday's mistakes",
        reason: `${dueCount} saved correction(s) are due today.`,
        cta: `Review ${dueCount} correction(s)`,
        durationMinutes: 5,
        route: missionRoute({ tab: 'encounter', action: 'review' }),
        basis: {
          label: `Top priority · ${dueCount} due now`,
          detail: 'Spaced repetition scheduled these for today. Corrections you have ' +
            'already earned come before new practice, so they lead until the queue is clear.',
        },
      })
    }

    // A promise made to the AI tutor in a debrief outranks generic practice.
    if (clinical.length > 0) {
      const commitment = openCommitments.find((it) => ktIsNotBlank(it.text))
      if (commitment !== undefined) {
        const text = ktTrim(commitment.text.replace(/<[^>]*>/g, ''))
        return dailyMission({
          priority: 'debrief_commitment',
          title: 'Keep your debrief promise',
          reason: `You told your tutor: “${text}” — run one encounter and make it happen.`,
          cta: 'Practice your promise',
          durationMinutes: 5,
          route: missionRoute({ tab: 'encounter' }),
          commitmentId: commitment.id,
          commitmentText: text,
          basis: {
            label: 'Your own commitment',
            detail: 'You set this goal yourself in a debrief. A goal you chose outranks ' +
              'any generic pick, so it stays here until you run one encounter.',
          },
        })
      }
    }

    if (clinical.length === 0) {
      // A brand-new user's very first action is a short, friendly warm-up conversation.
      return dailyMission({
        priority: 'warmup',
        title: '2-minute warm-up chat',
        reason: "You already know English — let's just get it out of your mouth. No scores, no pressure.",
        cta: 'Start your warm-up',
        durationMinutes: 2,
        route: missionRoute({ tab: 'encounter', system: 'foundations', caseId: 'warmup_chat' }),
        basis: {
          label: 'Your first session',
          detail: 'There is no practice history to adapt to yet, so today is a short ' +
            'unscored chat rather than a graded case.',
        },
      })
    }

    const window = clinical.slice(0, 20)
    const averages = metricAverages(window)
    if (averages.size > 0) {
      // minByOrNull over entries: first minimal wins.
      let weakest: [string, number] | null = null
      for (const entry of averages) if (weakest === null || entry[1] < weakest[1]) weakest = entry
      const [weakestKey, weakestValue] = weakest!
      if (weakestValue < 7.5) {
        const template = MISSION_BY_WEAK_METRIC.get(weakestKey)
        if (template === undefined) throw new Error(`Key ${weakestKey} is missing in the map.`)
        const metricLabel = METRIC_LABELS.get(weakestKey) ?? weakestKey
        const rounded = javaRound(weakestValue * 10) / 10.0
        // The sessions that actually carry this score — the basis line counts its evidence.
        const col = METRIC_COLUMNS.get(weakestKey)
        const scored = col !== undefined ? window.filter((it) => isNumber(mapGet(it, col))).length : window.length
        return dailyMission({
          priority: 'weak_metric',
          title: template.title,
          reason: template.reason,
          cta: template.cta,
          durationMinutes: 5,
          route: template.route,
          weakestMetric: weakestKey,
          weakestScore: rounded,
          basis: {
            label: `Weakest score · ${metricLabel} ${ktDouble(rounded)}/10`,
            detail: `Averaged over your last ${scored} scored session(s), this is the ` +
              'lowest of your five scores and still under 7.5, so today aims at it.',
          },
        })
      }
    }

    const size = ROTATION.length
    const index = ((epochDayOf(today) % size) + size) % size
    const template = ROTATION[index]
    return dailyMission({
      priority: 'rotation',
      title: template.title,
      reason: template.reason,
      cta: template.cta,
      durationMinutes: 5,
      route: template.route,
      basis: {
        label: `Keeping in rotation · day ${index + 1} of ${size}`,
        detail: 'Nothing is due for review and all five recent scores are 7.5 or above, so ' +
          "the pick cycles through the drill set by date — tomorrow's is a different one.",
      },
    })
  },
}
