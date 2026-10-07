// Port of analysis/GuidedPath.kt (Android HEAD fbb2da4e; unchanged since a39adacf).
// Beginner guided path for clinical survival English.
import { JSONObject } from '@/lib/orgjson'
import { JRegex } from './JRegex'

export interface GuidedPathRoute {
  readonly tab: string
  readonly system: string | null
  readonly kind: string | null
  readonly scenarioId: string | null
  readonly caseId: string | null
}

function route(init: Partial<GuidedPathRoute> & { tab: string }): GuidedPathRoute {
  return {
    tab: init.tab,
    system: init.system ?? null,
    kind: init.kind ?? null,
    scenarioId: init.scenarioId ?? null,
    caseId: init.caseId ?? null,
  }
}

export interface GuidedStep {
  readonly key: string
  readonly title: string
  readonly target: string
  readonly route: GuidedPathRoute
  readonly completed: boolean
  readonly status: string
}

export interface GuidedPathResult {
  readonly completed: number
  readonly total: number
  readonly percentage: number
  readonly steps: readonly GuidedStep[]
  readonly nextStep: GuidedStep | null
}

interface StepDef {
  readonly key: string
  readonly title: string
  readonly target: string
  readonly route: GuidedPathRoute
  readonly caseIds: ReadonlySet<string>
}

const GUIDED_STEPS: readonly StepDef[] = [
  {
    key: 'demo',
    title: 'Try a no-API demo',
    target: 'See the full loop: scripted patient, feedback, mistake tracking.',
    route: route({ tab: 'exam', kind: 'diagnostic', scenarioId: 'diagnostic_english_baseline' }),
    caseIds: new Set(['diagnostic_english_baseline']),
  },
  {
    key: 'opening',
    title: 'Open and build rapport',
    target: 'Introduce yourself, acknowledge worry, ask permission.',
    route: route({ tab: 'encounter', system: 'foundations', caseId: 'found_001' }),
    caseIds: new Set(['found_001', 'found_002']),
  },
  {
    key: 'pain_history',
    title: 'Take a focused symptom history',
    target: 'Ask onset, severity, radiation, associated symptoms, ICE.',
    route: route({ tab: 'encounter', system: 'cardio', caseId: 'cardio_001' }),
    caseIds: new Set(['cardio_001', 'cardio_002']),
  },
  {
    key: 'plain_language',
    title: 'Explain without jargon',
    target: 'Turn medical terms into patient-friendly English.',
    route: route({ tab: 'encounter', system: 'drills', caseId: 'drill_plain_language' }),
    caseIds: new Set(['drill_plain_language']),
  },
  {
    key: 'mediation',
    title: 'Translate between patient and team',
    target: 'Patient words to chart/team English, then back to patient English.',
    route: route({ tab: 'encounter', system: 'drills', caseId: 'drill_mediation_patient_team' }),
    caseIds: new Set(['drill_mediation_patient_team', 'drill_register_switching']),
  },
  {
    key: 'survival',
    title: 'Clarify unsafe or unclear instructions',
    target: 'Ask for repetition, read back numbers, and speak up safely.',
    route: route({ tab: 'encounter', system: 'drills', caseId: 'drill_clarify_orders' }),
    caseIds: new Set(['drill_clarify_orders', 'drill_speak_up', 'drill_rapid_readback']),
  },
  {
    key: 'sbar',
    title: 'Give a 45-second SBAR',
    target: 'Sound organized when calling a senior or signing out.',
    route: route({ tab: 'encounter', system: 'drills', caseId: 'handover_night_shift' }),
    caseIds: new Set(['handover_night_shift']),
  },
]

/** A session row as Kotlin's `Map<String, Any?>`. */
export type SessionRow = ReadonlyMap<string, unknown> | Readonly<Record<string, unknown>>

const rowGet = (s: SessionRow, k: string): unknown => (s instanceof Map ? s.get(k) : (s as Record<string, unknown>)[k])

const ID_FALLBACK = new JRegex('"id"\\s*:\\s*"([^"]+)"')

function caseIdOf(session: SessionRow): string {
  const cid = rowGet(session, 'case_id')
  if (typeof cid === 'string' && cid.length > 0) return cid
  const raw = rowGet(session, 'raw_case_json')
  try {
    let obj: JSONObject
    if (typeof raw === 'string') obj = new JSONObject(raw)
    else if (raw instanceof JSONObject) obj = raw
    else obj = new JSONObject()
    return obj.optString('id', '')
  } catch {
    if (typeof raw === 'string') {
      return ID_FALLBACK.find(raw)?.groupValues[1] ?? ''
    }
    return ''
  }
}

/** Java Math.round(double): floor(x + 0.5), returned as a Long. */
function javaMathRound(x: number): number {
  return Math.floor(x + 0.5)
}

function buildGuidedPath(sessions: readonly SessionRow[], maxItems = 7): GuidedPathResult {
  const practiced = new Set(sessions.map((it) => caseIdOf(it)).filter((it) => it.length > 0))

  let firstUnfinished: string | null = null
  let completedCount = 0
  const steps: GuidedStep[] = []

  for (const step of GUIDED_STEPS) {
    const done = [...step.caseIds].some((id) => practiced.has(id))
    if (done) {
      completedCount++
    } else if (firstUnfinished == null) {
      firstUnfinished = step.key
    }
    const status = done ? 'Done' : step.key === firstUnfinished ? 'Next' : 'Locked'
    steps.push({
      key: step.key,
      title: step.title,
      target: step.target,
      route: step.route,
      completed: done,
      status,
    })
  }

  const total = GUIDED_STEPS.length
  const percentage = total > 0 ? javaMathRound((completedCount / total) * 1000) / 10.0 : 0.0
  const nextStep = steps.find((it) => !it.completed) ?? (steps.length > 0 ? steps[steps.length - 1] : null)
  // Kotlin take(n) rejects a negative count.
  if (maxItems < 0) throw new Error(`Requested element count ${maxItems} is less than zero.`)
  const limitedSteps = steps.slice(0, maxItems)
  if (nextStep != null && !limitedSteps.some((it) => it.key === nextStep.key)) {
    limitedSteps.push(nextStep)
  }

  return {
    completed: completedCount,
    total,
    percentage,
    steps: limitedSteps,
    nextStep,
  }
}

export const GuidedPath = {
  buildGuidedPath,
}
