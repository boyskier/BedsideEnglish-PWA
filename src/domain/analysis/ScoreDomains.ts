// Port of analysis/ScoreDomains.kt — clinical vs everyday (and Korean CPX) domain classification.
import { JSONObject } from '@/lib/orgjson'
import { ktTrim } from '@/lib/kt'
import { type AnyMap, isAnyMap, ktAnyToString, mapGet, mapKeys } from './SessionMapper'
import { KmleCpx } from './KmleCpx'

const SURVIVAL_METRIC_KEYS = new Set(['naturalness', 'interaction', 'comprehension_repair', 'fluency'])
const EVERYDAY_MODES = new Set(['survival', 'lounge'])
const EVERYDAY_EVAL_NAMES = new Set(['survival english eval', 'free english lounge eval', 'free talk eval'])

/** Kotlin `x?.toString()` (null stays null). */
const str = (v: unknown): string | null => (v == null ? null : ktAnyToString(v))

/** `for (key in obj.keys()) map[key] = obj.opt(key)` */
function jsonObjectShallowMap(obj: JSONObject): Map<string, unknown> {
  const map = new Map<string, unknown>()
  for (const key of obj.keys()) map.set(key, obj.opt(key))
  return map
}

const EVERYDAY_COLUMNS = ['naturalness_score', 'interaction_score', 'repair_score', 'fluency_score']
const CLINICAL_COLUMNS = ['grammar_score', 'medical_accuracy_score', 'clinical_reasoning_score', 'professionalism_score', 'fluency_score']

export const ScoreDomains = {
  /** ScoreDomains.kt:14 */
  isSurvivalCase(caseData: AnyMap | null | undefined): boolean {
    const c: AnyMap = caseData ?? new Map()
    if (mapGet(c, 'survival_mode') === false) return false
    return mapGet(c, 'survival_mode') === true ||
      ktTrim(str(mapGet(c, 'mode')) ?? '').toLowerCase() === 'survival' ||
      (str(mapGet(c, 'id'))?.startsWith('survival_') === true)
  },

  /** ScoreDomains.kt:22 */
  isEverydayCase(caseData: AnyMap | null | undefined): boolean {
    const c: AnyMap = caseData ?? new Map()
    const mode = ktTrim(
      str(mapGet(c, 'analysis_domain')) ?? str(mapGet(c, 'session_mode')) ?? str(mapGet(c, 'mode')) ?? str(mapGet(c, 'system')) ?? '',
    ).toLowerCase()
    return ScoreDomains.isSurvivalCase(c) ||
      EVERYDAY_MODES.has(mode) ||
      mode === 'everyday' ||
      (str(mapGet(c, 'id'))?.startsWith('lounge_') === true)
  },

  /** ScoreDomains.kt:33 — all averageable score columns for the target case / session domain. */
  getScoreColumns(caseData: AnyMap | null | undefined): string[] {
    return ScoreDomains.isEverydayCase(caseData) ? [...EVERYDAY_COLUMNS] : [...CLINICAL_COLUMNS]
  },

  /** ScoreDomains.kt:42 — `score_keys(session)`; inspects legacy rows & embedded cases. */
  getScoreKeysForSession(session: AnyMap): string[] {
    const domain = str(mapGet(session, 'analysis_domain')) ?? ''
    if (ktTrim(domain).toLowerCase() === 'everyday') return [...EVERYDAY_COLUMNS]
    const mode = str(mapGet(session, 'mode')) ?? ''
    if (EVERYDAY_MODES.has(ktTrim(mode).toLowerCase())) return [...EVERYDAY_COLUMNS]

    const rawCaseStr = str(mapGet(session, 'raw_case_json')) ?? '{}'
    try {
      const map = jsonObjectShallowMap(new JSONObject(rawCaseStr))
      if (ScoreDomains.isEverydayCase(map)) return [...EVERYDAY_COLUMNS]
    } catch {
      // fall back to checking legacy survival metric presence
    }

    const presentKeys = new Set(mapKeys(session))
    const hasOnlySurvivalKeys = [...SURVIVAL_METRIC_KEYS].some((it) => presentKeys.has(it) || presentKeys.has(`${it}_score`)) &&
      !presentKeys.has('medical_accuracy_score')
    if (hasOnlySurvivalKeys) return [...EVERYDAY_COLUMNS]
    return [...CLINICAL_COLUMNS]
  },

  /** ScoreDomains.kt:76 */
  inferAnalysisDomain(
    caseData: AnyMap | null = null,
    evalData: AnyMap | null = null,
    mode: string | null = null,
    evalTemplate: string | null = null,
  ): string {
    // Korean CPX sessions are graded in Korean on medical content only. Their own domain keeps
    // them out of every English aggregate (dashboards, SRS, clinical session queries).
    if ((mode == null ? null : ktTrim(mode)) === KmleCpx.SESSION_MODE || (caseData != null && KmleCpx.isKmleCase(caseData))) {
      return KmleCpx.ANALYSIS_DOMAIN
    }
    const eData: AnyMap = evalData ?? new Map()
    const metricsRawValue = mapGet(eData, 'metrics')
    const metricsRaw: AnyMap = isAnyMap(metricsRawValue) ? metricsRawValue : new Map()
    const metricKeys = new Set(mapKeys(metricsRaw).map((it) => ktAnyToString(it)))

    const evalNames = new Set([
      evalTemplate == null ? '' : ktTrim(evalTemplate).toLowerCase(),
      (() => { const n = str(mapGet(eData, 'name')); return n == null ? '' : ktTrim(n).toLowerCase() })(),
    ])

    const everyday = EVERYDAY_MODES.has(mode == null ? '' : ktTrim(mode).toLowerCase()) ||
      ScoreDomains.isEverydayCase(caseData) ||
      ['naturalness', 'interaction', 'comprehension_repair'].some((k) => metricKeys.has(k)) ||
      [...evalNames].some((n) => EVERYDAY_EVAL_NAMES.has(n))

    return everyday ? 'everyday' : 'clinical'
  },

  /** ScoreDomains.kt:104 */
  isEverydaySession(session: AnyMap): boolean {
    if (ktTrim(str(mapGet(session, 'analysis_domain')) ?? '').toLowerCase() === 'everyday') return true
    if (EVERYDAY_MODES.has(ktTrim(str(mapGet(session, 'mode')) ?? '').toLowerCase())) return true
    const rawCaseStr = str(mapGet(session, 'raw_case_json')) ?? '{}'
    try {
      return ScoreDomains.isEverydayCase(jsonObjectShallowMap(new JSONObject(rawCaseStr)))
    } catch {
      return false
    }
  },

  /** ScoreDomains.kt:122 — faithful port of `is_survival_session` (current + legacy Survival rows). */
  isSurvivalSession(session: AnyMap): boolean {
    if (ktTrim(str(mapGet(session, 'mode')) ?? '').toLowerCase() === 'survival') return true
    const rawCaseStr = str(mapGet(session, 'raw_case_json')) ?? '{}'
    try {
      return ScoreDomains.isSurvivalCase(jsonObjectShallowMap(new JSONObject(rawCaseStr)))
    } catch {
      return false
    }
  },

  /** ScoreDomains.kt:137 */
  clinicalSessions<T extends AnyMap>(sessions: readonly T[] | null | undefined): T[] {
    return (sessions ?? []).filter((it) => !ScoreDomains.isEverydaySession(it))
  },

  /** ScoreDomains.kt:141 */
  normalizeSurvivalScores(scores: AnyMap | null | undefined): Map<string, unknown> {
    const s: AnyMap = scores ?? new Map()
    const fluency = mapGet(s, 'fluency') ?? mapGet(s, 'communication_fluency')
    const naturalness = mapGet(s, 'naturalness') ?? mapGet(s, 'grammar')
    const interaction = mapGet(s, 'interaction') ?? mapGet(s, 'medical_accuracy') ?? fluency
    const repair = mapGet(s, 'comprehension_repair') ?? mapGet(s, 'clinical_reasoning')

    const result = new Map<string, unknown>()
    if (naturalness != null) result.set('naturalness', naturalness)
    if (interaction != null) result.set('interaction', interaction)
    if (repair != null) result.set('comprehension_repair', repair)
    if (fluency != null) result.set('fluency', fluency)
    return result
  },
}
