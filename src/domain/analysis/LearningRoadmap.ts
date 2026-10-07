// Port of analysis/LearningRoadmap.kt — prioritized "what to practise next" dashboard cards and the
// post-session practice plan.
import { PresentationBuilder } from './PresentationBuilder'
import { ScoreDomains } from './ScoreDomains'
import { type AnyMap, ktAnyToString, mapGet } from './SessionMapper'
import { ktEqualsIgnoreCase } from './ktText'
import { JSONObject } from '@/lib/orgjson'
import { jFormat, ktIsBlank } from '@/lib/kt'

/** LearningRoadmap.kt:18 — one "what to practice next" card in the feedback window. */
export interface PracticePlanCard {
  title: string
  target: string
  reason: string
  cta: string
}

/** LearningRoadmap.kt:25 */
export interface RoadmapRoute {
  tab: string
  system: string | null
  caseId: string | null
  action: string | null
  category: string | null
}

export function roadmapRoute(init: Pick<RoadmapRoute, 'tab'> & Partial<RoadmapRoute>): RoadmapRoute {
  return { system: null, caseId: null, action: null, category: null, ...init }
}

/** LearningRoadmap.kt:33 */
export interface RoadmapCard {
  key: string
  title: string
  target: string
  cta: string
  route: RoadmapRoute
  reason: string
  status: string
  priority: number
}

const METRIC_LABELS: ReadonlyMap<string, string> = new Map([
  ['grammar', 'Grammar'],
  ['medical_accuracy', 'Medical vocabulary'],
  ['clinical_reasoning', 'Structure'],
  ['professionalism', 'Rapport'],
  ['communication_fluency', 'Fluency'],
  ['fluency', 'Fluency'],
])

/** LearningRoadmap.kt:55 */
interface SkillArea {
  key: string
  title: string
  target: string
  cta: string
  route: RoadmapRoute
  caseIds: ReadonlySet<string>
  weakMetrics: ReadonlySet<string>
  basePriority: number
}

const SKILL_AREAS: readonly SkillArea[] = [
  {
    key: 'attending_presentation',
    title: 'Present to a Senior',
    target: 'Turn a completed patient interview into a focused oral case presentation.',
    cta: 'Present Latest Patient',
    route: roadmapRoute({ tab: 'encounter', action: 'present_latest' }),
    caseIds: new Set(),
    weakMetrics: new Set(['clinical_reasoning', 'professionalism', 'communication_fluency']),
    basePriority: 78,
  },
  {
    key: 'foundations',
    title: 'Clinical English Foundations',
    target: 'Warm openings, symptom questions, empathy, and clean sentence frames.',
    cta: 'Start Foundations',
    route: roadmapRoute({ tab: 'encounter', system: 'foundations' }),
    caseIds: new Set(),
    weakMetrics: new Set(['grammar', 'communication_fluency', 'fluency']),
    basePriority: 82,
  },
  {
    key: 'plain_language',
    title: 'Plain-Language Explanations',
    target: 'Explain jargon like hypertension, biopsy, fasting, and side effect in patient English.',
    cta: 'Start Plain-Language Drill',
    route: roadmapRoute({ tab: 'encounter', system: 'drills', caseId: 'drill_plain_language' }),
    caseIds: new Set(['drill_plain_language']),
    weakMetrics: new Set(['medical_accuracy', 'professionalism']),
    basePriority: 76,
  },
  {
    key: 'register_switching',
    title: 'Register Switching',
    target: 'Say the same idea for a patient, a nurse/team member, and an attending.',
    cta: 'Start Register Drill',
    route: roadmapRoute({ tab: 'encounter', system: 'drills', caseId: 'drill_register_switching' }),
    caseIds: new Set(['drill_register_switching']),
    weakMetrics: new Set(['medical_accuracy', 'clinical_reasoning', 'professionalism']),
    basePriority: 74,
  },
  {
    key: 'clinical_mediation',
    title: 'Clinical Mediation',
    target: 'Convert patient words to team/chart English, then back to patient language.',
    cta: 'Start Mediation Drill',
    route: roadmapRoute({ tab: 'encounter', system: 'drills', caseId: 'drill_mediation_patient_team' }),
    caseIds: new Set(['drill_mediation_patient_team']),
    weakMetrics: new Set(['medical_accuracy', 'clinical_reasoning', 'professionalism']),
    basePriority: 72,
  },
  {
    key: 'clarify_orders',
    title: 'Clinical Survival English',
    target: 'Clarify unclear instructions, read back numbers, and speak up safely.',
    cta: 'Start Clarifying Drill',
    route: roadmapRoute({ tab: 'encounter', system: 'drills', caseId: 'drill_clarify_orders' }),
    caseIds: new Set(['drill_clarify_orders']),
    weakMetrics: new Set(['communication_fluency', 'fluency', 'professionalism']),
    basePriority: 71,
  },
  {
    key: 'listening_relay',
    title: 'Listening and Read-Back',
    target: 'Catch doses, timing, abbreviations, and instructions, then repeat them accurately.',
    cta: 'Start Read-Back Drill',
    route: roadmapRoute({ tab: 'encounter', system: 'drills', caseId: 'drill_rapid_readback' }),
    caseIds: new Set(['drill_rapid_readback', 'drill_listening_instructions', 'drill_listening_handover', 'drill_listening']),
    weakMetrics: new Set(['communication_fluency', 'fluency']),
    basePriority: 70,
  },
  {
    key: 'sbar_handover',
    title: 'SBAR and Team Communication',
    target: 'Sound organized when calling a senior, signing out, or asking for help.',
    cta: 'Practice SBAR',
    route: roadmapRoute({ tab: 'encounter', system: 'drills', caseId: 'handover_night_shift' }),
    caseIds: new Set(['handover_night_shift']),
    weakMetrics: new Set(['clinical_reasoning', 'professionalism']),
    basePriority: 64,
  },
  {
    key: 'img_interview',
    title: 'IMG Residency Interview English',
    target: 'Tell specific stories, explain transitions, and answer IMG-specific questions clearly.',
    cta: 'Open IMG Interview',
    route: roadmapRoute({ tab: 'interview', category: 'img_specific' }),
    caseIds: new Set(),
    weakMetrics: new Set(['professionalism', 'grammar']),
    basePriority: 58,
  },
]

/** LearningRoadmap.kt:159 */
function metricAverages(sessions: readonly AnyMap[]): Map<string, number> {
  const cols = new Map([
    ['grammar', 'grammar_score'],
    ['medical_accuracy', 'medical_accuracy_score'],
    ['clinical_reasoning', 'clinical_reasoning_score'],
    ['professionalism', 'professionalism_score'],
    ['communication_fluency', 'fluency_score'],
  ])
  const buckets = new Map<string, number[]>([...cols.keys()].map((k) => [k, []]))
  for (const row of sessions) {
    for (const [metric, col] of cols) {
      const v = mapGet(row, col)
      if (typeof v === 'number') buckets.get(metric)!.push(v)
    }
  }
  const out = new Map<string, number>()
  for (const [k, v] of buckets) {
    if (v.length === 0) continue
    let sum = 0
    for (const x of v) sum += x
    out.set(k, sum / v.length)
  }
  return out
}

/** LearningRoadmap.kt:176 */
function caseIdOf(session: AnyMap): string | null {
  const caseId = mapGet(session, 'case_id')
  if (typeof caseId === 'string' && caseId.length > 0) return caseId
  const raw = mapGet(session, 'raw_case_json')
  try {
    const obj = typeof raw === 'string' ? new JSONObject(raw) : raw instanceof JSONObject ? raw : new JSONObject()
    const id = obj.optString('id', '')
    return id.length === 0 ? null : id
  } catch {
    return null
  }
}

/** LearningRoadmap.kt:191 */
function practicedCaseIds(sessions: readonly AnyMap[]): Set<string> {
  const out = new Set<string>()
  for (const s of sessions) {
    const id = caseIdOf(s)
    if (id !== null) out.add(id)
  }
  return out
}

/** Kotlin `List.take(n)`: throws for a negative count. */
function take<T>(xs: readonly T[], n: number): T[] {
  if (n < 0) throw new RangeError(`Requested element count ${n} is less than zero.`)
  return xs.slice(0, n)
}

/** Kotlin `List.takeLast(n)`: throws for a negative count. */
function takeLast<T>(xs: readonly T[], n: number): T[] {
  if (n < 0) throw new RangeError(`Requested element count ${n} is less than zero.`)
  return n === 0 ? [] : xs.slice(Math.max(0, xs.length - n))
}

/** Named/default parameters of [LearningRoadmap.buildPostSessionPracticePlan]. */
export interface PostSessionPlanInput {
  everyday: boolean
  correctionCount: number
  communicationFluency: number | null
  wpm: number | null
  fillerDensity: number | null
  medicalAccuracy?: number | null
  clinicalReasoning?: number | null
  professionalism?: number | null
  naturalness?: number | null
  interaction?: number | null
  comprehensionRepair?: number | null
  caseName?: string
}

export const LearningRoadmap = {
  /** LearningRoadmap.kt:196 — prioritized dashboard cards for US-facing medical English study. */
  buildUsClinicalEnglishRoadmap(sessions: readonly AnyMap[], dueCount = 0, maxItems = 4): RoadmapCard[] {
    const clinical = ScoreDomains.clinicalSessions([...sessions])
    const total = clinical.length
    const averages = metricAverages(clinical)
    const practiced = practicedCaseIds(clinical)
    let weakestMetric: string | null = null
    let weakestScore: number | null = null
    for (const [k, v] of averages) {
      if (weakestMetric === null || (weakestScore as number) > v) {
        weakestMetric = k
        weakestScore = v
      }
    }

    const cards: RoadmapCard[] = []
    if (dueCount >= 3) {
      cards.push({
        key: 'my_mistakes',
        title: 'Practice My Mistakes',
        target: 'Turn recurring corrections into automatic spoken phrases.',
        cta: `Review ${dueCount} error(s)`,
        route: roadmapRoute({ tab: 'encounter', action: 'review' }),
        reason: `${dueCount} correction(s) are due for spaced review.`,
        status: 'Due now',
        priority: 100 + Math.min(dueCount, 10),
      })
    }

    for (const area of SKILL_AREAS) {
      const practicedArea = area.caseIds.size > 0 && [...area.caseIds].some((it) => practiced.has(it))
      let priority = area.basePriority
      let reason = 'Build this core skill for US clinical settings.'
      let status = 'Build next'

      const hasPresentableEncounter = clinical.some((it) => PresentationBuilder.isPresentable(it))
      const hasPresentation = clinical.some((it) => {
        const mode = mapGet(it, 'mode')
        return ktEqualsIgnoreCase(mode == null ? '' : ktAnyToString(mode), 'presentation')
      })
      if (area.key === 'attending_presentation' && hasPresentableEncounter && !hasPresentation) {
        priority += 30
        reason = 'Use your latest interview while the patient details are still fresh.'
        status = 'Ready now'
      } else if (area.key === 'attending_presentation' && !hasPresentableEncounter) {
        priority -= 35
        reason = 'Complete a patient encounter first; the same patient will carry forward.'
        status = 'After an encounter'
      } else if (total === 0 && area.key === 'foundations') {
        priority += 28
        reason = 'Start here: it lowers the barrier before harder cases.'
        status = 'Start here'
      } else if (weakestMetric !== null && area.weakMetrics.has(weakestMetric) && weakestScore !== null) {
        priority += 18
        const label = METRIC_LABELS.get(weakestMetric) ?? weakestMetric
        reason = `Your recent ${label} average is ${jFormat('%.1f', weakestScore / 10.0)}/10.`
        status = 'Needs attention'
      } else if (practicedArea) {
        priority -= 18
        reason = 'You have practiced this recently; keep it in rotation.'
        status = 'Maintain'
      } else if (total >= 3 && (area.key === 'sbar_handover' || area.key === 'img_interview')) {
        priority += 8
        reason = 'You have enough practice history to add higher-stakes English.'
      }

      cards.push({
        key: area.key,
        title: area.title,
        target: area.target,
        cta: area.cta,
        route: area.route,
        reason,
        status,
        priority,
      })
    }

    return take([...cards].sort((a, b) => b.priority - a.priority), maxItems)
  },

  /**
   * LearningRoadmap.kt:295 — deterministic next-step advice for the feedback window. Scores are on
   * this app's 0–100 scale (thresholds `< 70.0`); `wpm < 90` and `fillerDensity > 8` are absolute.
   */
  buildPostSessionPracticePlan(input: PostSessionPlanInput): PracticePlanCard[] {
    const {
      everyday, correctionCount, communicationFluency, wpm, fillerDensity,
    } = input
    const medicalAccuracy = input.medicalAccuracy ?? null
    const clinicalReasoning = input.clinicalReasoning ?? null
    const professionalism = input.professionalism ?? null
    const naturalness = input.naturalness ?? null
    const interaction = input.interaction ?? null
    const comprehensionRepair = input.comprehensionRepair ?? null
    const caseName = input.caseName ?? ''
    const plan: PracticePlanCard[] = []

    if (correctionCount > 0) {
      plan.push({
        title: "Repair today's exact mistakes",
        target: 'Read each corrected sentence aloud three times, then run Practice My Mistakes.',
        reason: `${correctionCount} correction(s) were saved for SRS review.`,
        cta: 'Practice corrections',
      })
    }

    if ((communicationFluency !== null && communicationFluency < 70.0) || (wpm !== null && wpm < 90)) {
      plan.push({
        title: 'Shadow one better version',
        target: 'Use the Shadowing tab: listen, pause, imitate, then say it once without looking.',
        reason: 'This converts edited English into mouth memory.',
        cta: 'Use Shadowing',
      })
    }
    if (fillerDensity !== null && fillerDensity > 8) {
      plan.push({
        title: everyday ? 'Replace fillers with calm pauses' : 'Replace fillers with clinical pauses',
        target: 'Practice a two-second silent pause before answering difficult questions.',
        reason: `Filler density was ${jFormat('%.1f', fillerDensity)}%.`,
        cta: 'Repeat with pauses',
      })
    }

    const medVocab = everyday ? null : medicalAccuracy
    const structure = everyday ? null : clinicalReasoning
    const prof = everyday ? null : professionalism
    if (everyday) {
      if (naturalness !== null && naturalness < 70.0) {
        plan.push({
          title: 'Make one response sound more natural',
          target: 'Say the corrected everyday response three times, then use it in a new situation.',
          reason: 'Natural everyday wording is the clearest next step from this session.',
          cta: 'Practice natural phrasing',
        })
      }
      if (interaction !== null && interaction < 70.0) {
        plan.push({
          title: 'Complete the conversational job',
          target: 'Practice one fitting response: answer, ask back, choose, decline, or end politely.',
          reason: 'Real-life success depends on a response that fits the moment, not on speaking longer.',
          cta: 'Retry the situation',
        })
      }
      if (comprehensionRepair !== null && comprehensionRepair < 70.0) {
        plan.push({
          title: 'Use a repair phrase out loud',
          target: "Practice: 'Sorry, was that B12?' and 'Could you say the last part again?'.",
          reason: 'Clarification and read-back are successful real-life communication.',
          cta: 'Practice clarification',
        })
      }
    }
    if (medVocab !== null && medVocab < 70.0) {
      plan.push({
        title: 'Plain-language drill',
        target: 'Explain five medical words without using another medical word.',
        reason: 'US patient communication rewards clear, everyday wording.',
        cta: 'Plain-language drill',
      })
    }
    if (structure !== null && structure < 70.0) {
      plan.push({
        title: 'Register switching drill',
        target: 'Say one idea three ways: patient-friendly, team update, attending one-liner.',
        reason: 'US clinical English depends on changing register for the listener.',
        cta: 'Register switching',
      })
    }
    if (prof !== null && prof < 70.0) {
      plan.push({
        title: 'Empathy and repair phrases',
        target: 'Practice: acknowledge emotion, ask permission, summarize, check understanding.',
        reason: 'Rapport language is often the fastest score gain for IMGs.',
        cta: 'Empathy drill',
      })
    }

    const name = ktIsBlank(caseName) ? 'the same scenario' : caseName
    const fallbackCards: PracticePlanCard[] = [
      {
        title: 'Review session transcript',
        target: 'Scan your transcript for any hesitation or filler words.',
        reason: 'Awareness of speech patterns prevents future errors.',
        cta: 'Review transcript',
      },
      {
        title: 'Shadow your strongest turn',
        target: 'Listen to your best response in this session and shadow it out loud twice.',
        reason: 'Reinforce fluent delivery and professional tone.',
        cta: 'Shadow turn',
      },
      {
        title: 'Repeat once with one constraint',
        target: 'Run a short second attempt and focus on only one target phrase family.',
        reason: `Repeating ${name} immediately makes feedback stick.`,
        cta: 'Repeat session',
      },
    ]
    const needed = 3 - plan.length
    if (needed > 0) plan.push(...takeLast(fallbackCards, needed))
    return plan
  },
}
