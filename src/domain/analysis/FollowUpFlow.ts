// Port of analysis/FollowUpFlow.kt (Android HEAD fbb2da4e; unchanged since a39adacf).
// Deterministic navigation for an established-patient review.
import { JSONObject } from '@/lib/orgjson'
import { distinctBy, ktTrim } from '@/lib/kt'
import { CoverageSource } from './CoverageSignals'
import { type RescueHint, rescueHint } from './PhaseTracker'

export interface FollowUpFlowState {
  readonly primary: RescueHint | null
  readonly options: readonly RescueHint[]
  readonly wrapUpSuggested: boolean
}

interface AuthoredHint {
  readonly objective: string
  readonly category: string
  readonly question: string
}

/** `coverage` is Kotlin's `Map<String, CoverageSource>`; a plain record is accepted too. */
export type CoverageSourceMap = ReadonlyMap<string, CoverageSource> | Readonly<Record<string, CoverageSource>>

function coverageGet(coverage: CoverageSourceMap, key: string): CoverageSource | null {
  if (coverage instanceof Map) return coverage.get(key) ?? null
  const rec = coverage as Readonly<Record<string, CoverageSource>>
  return Object.prototype.hasOwnProperty.call(rec, key) ? rec[key] : null
}

function derive(caseJson: string, coverage: CoverageSourceMap, learnerTurnCount: number): FollowUpFlowState {
  const hints = parseHints(caseJson)
  if (hints.length === 0) return { primary: null, options: [], wrapUpSuggested: false }

  const open = hints.filter((it) => {
    const c = coverageGet(coverage, it.objective)
    return c == null || c === CoverageSource.NONE
  })
  const uncertainSet = new Set<CoverageSource>([CoverageSource.LEARNER_WEAK, CoverageSource.PATIENT_VOLUNTEERED])
  const uncertain = hints.filter((it) => {
    const c = coverageGet(coverage, it.objective)
    return c != null && uncertainSet.has(c)
  })
  const candidates = distinctBy(
    [
      ...open.map((it) => [it, 'continue'] as const),
      ...uncertain.map((it) => [it, 'catch_up'] as const),
    ],
    (it) => it[0].objective,
  )
    .slice(0, 3)
    .map(([hint, reason]) => rescueHint({
      category: hint.category,
      question: hint.question,
      reason,
      domainKey: `follow_up::${hint.objective}`,
    }))

  // Only strong transcript evidence or explicit manual confirmation unlocks the closing nudge.
  const confirmedSources = new Set<CoverageSource>([CoverageSource.LEARNER_STRONG, CoverageSource.MANUAL])
  const allConfirmed = hints.every((it) => {
    const c = coverageGet(coverage, it.objective)
    return c != null && confirmedSources.has(c)
  })
  const wrapReady = learnerTurnCount >= 4 && allConfirmed
  const wrapHint = rescueHint({
    category: 'Wrap up',
    question: 'Before we finish, could you tell me in your own words what the plan is and when you would seek help?',
    reason: 'continue',
    domainKey: 'follow_up::wrap_up',
  })
  const options = wrapReady ? [wrapHint] : candidates
  return { primary: options.length > 0 ? options[0] : null, options, wrapUpSuggested: wrapReady }
}

function parseHints(caseJson: string): AuthoredHint[] {
  try {
    const array = new JSONObject(caseJson).optJSONArray('follow_up_hints')
    if (array == null) return []
    const out: AuthoredHint[] = []
    for (let index = 0; index < array.length(); index++) {
      const item = array.optJSONObject(index)
      if (item == null) continue
      const objective = ktTrim(item.optString('objective'))
      const category = ktTrim(item.optString('category'))
      const question = ktTrim(item.optString('question'))
      if (objective.length > 0 && category.length > 0 && question.length > 0) {
        out.push({ objective, category, question })
      }
    }
    return out
  } catch {
    return []
  }
}

export const FollowUpFlow = {
  derive,
}
