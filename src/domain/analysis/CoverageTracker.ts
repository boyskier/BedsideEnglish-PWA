// Port of analysis/CoverageTracker.kt (Android HEAD fbb2da4e; unchanged since a39adacf).
// Rule-based history-coverage tracking, no API calls.
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { coerceIn, ktDouble, ktTrim } from '@/lib/kt'
import { InterviewRules } from './InterviewRules'
import {
  CoverageSignals,
  CoverageSource,
  type CoverageEvidence,
  coverageEvidence,
  coverageSourceOrdinal,
  evidenceMergedWith,
} from './CoverageSignals'

export interface HistoryDomain {
  readonly key: string
  readonly phase: number | null
  readonly core: boolean
  readonly label: string
  readonly keywords: readonly string[]
  readonly followCues: readonly string[]
  readonly questions: readonly string[]
  readonly chiefTerms: readonly string[]
}

export function historyDomain(init: Partial<HistoryDomain> & { key: string; phase: number | null }): HistoryDomain {
  return {
    key: init.key,
    phase: init.phase,
    core: init.core ?? true,
    label: init.label ?? '',
    keywords: init.keywords ?? [],
    followCues: init.followCues ?? [],
    questions: init.questions ?? [],
    chiefTerms: init.chiefTerms ?? [],
  }
}

/** Kotlin data-class equality for HistoryDomain. */
export function historyDomainEquals(a: HistoryDomain, b: HistoryDomain): boolean {
  if (a === b) return true
  const eqList = (x: readonly string[], y: readonly string[]) => x.length === y.length && x.every((v, i) => v === y[i])
  return a.key === b.key && a.phase === b.phase && a.core === b.core && a.label === b.label &&
    eqList(a.keywords, b.keywords) && eqList(a.followCues, b.followCues) &&
    eqList(a.questions, b.questions) && eqList(a.chiefTerms, b.chiefTerms)
}

const containsDomain = (list: readonly HistoryDomain[], d: HistoryDomain): boolean => list.some((x) => historyDomainEquals(x, d))

export interface CoverageHint {
  readonly domain: HistoryDomain
  readonly questions: readonly string[]
  readonly reason: string
  readonly phase: number
}

/** A case map as Kotlin's `Map<String, Any?>` (insertion-ordered). */
export type CaseMap = ReadonlyMap<string, unknown> | Readonly<Record<string, unknown>>

export function caseGet(c: CaseMap, key: string): unknown {
  return c instanceof Map ? c.get(key) : (c as Record<string, unknown>)[key]
}

/** Kotlin `Any?.toString()` for values coming out of a case map. */
export function anyToString(v: unknown): string {
  if (v === null || v === undefined) return 'null'
  if (typeof v === 'string') return v
  // JSON-sourced numbers: integral values were Int/Long on the JVM, the rest Double.
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : ktDouble(v)
  if (v instanceof Map) return '{' + [...v.entries()].map(([k, x]) => `${anyToString(k)}=${anyToString(x)}`).join(', ') + '}'
  if (Array.isArray(v)) return '[' + v.map(anyToString).join(', ') + ']'
  if (v instanceof JSONObject || v instanceof JSONArray) return v.toString()
  if (typeof v === 'object') return '{' + Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k}=${anyToString(x)}`).join(', ') + '}'
  return String(v)
}

const PHASE_BY_KEY: ReadonlyMap<string, number> = new Map([
  ['opening', 0],
  ['onset_duration', 1],
  ['location', 1],
  ['character', 1],
  ['severity', 1],
  ['radiation', 1],
  ['aggravating', 1],
  ['relieving', 1],
  ['aggravating_relieving', 1],
  ['progression', 1],
  ['associated_symptoms', 1],
  ['pmh', 2],
  ['medications', 3],
  ['allergies', 3],
  ['smoking', 4],
  ['alcohol', 4],
  ['substances', 4],
  ['living_work', 4],
  ['family_hx', 4],
  ['social_hx', 4],
  ['ideas', 4],
  ['concerns', 4],
  ['expectations', 4],
  ['summary_closing', 4],
])

/** Return the five-stage UI phase for one coverage-domain definition. */
export function domainPhase(domain: HistoryDomain): number {
  const explicit = domain.phase
  if (explicit != null) return coerceIn(explicit, 0, 4)
  return PHASE_BY_KEY.get(domain.key) ?? 1
}

/** History domains only make sense for standard patient encounters. */
export function supportsHistoryCoverage(c: CaseMap | null | undefined): boolean {
  if (c == null) return false
  const it = caseGet(c, 'persona_override')
  return it == null || it === ''
}

// Known placeholder strings in history_domains.json questions -> replacement templates.
const SYMPTOM_SUBS: ReadonlyArray<readonly [string, string]> = [
  ['symptoms', '{chief}'],
  ['How long have you had this?', 'How long have you had {chief}?'],
  ['Can you describe what it feels like?', 'Can you describe what {chief} feels like?'],
  ['Where exactly do you feel it?', 'Where exactly do you feel {chief}?'],
]

function jsonStringList(arr: JSONArray | null): string[] {
  if (arr == null) return []
  const out: string[] = []
  for (let i = 0; i < arr.length(); i++) out.push(arr.optString(i, ''))
  return out
}

export const HistoryDomains = {
  /**
   * Kotlin `loadDomains(context)` reads the `history_domains.json` asset. The PWA injects the
   * asset reader (fetch of public/content/history_domains.json at runtime, fs in tests).
   */
  loadDomains(readAsset: () => string): HistoryDomain[] {
    return HistoryDomains.parseDomains(readAsset)
  },

  /** The parsing half, separated from the asset lookup (ledger LOG-41). */
  parseDomains(read: () => string): HistoryDomain[] {
    try {
      const text = read()
      const root = new JSONObject(text)
      const arr = root.optJSONArray('domains')
      if (arr == null) return []
      const out: HistoryDomain[] = []
      for (let i = 0; i < arr.length(); i++) {
        const d = arr.getJSONObject(i)
        out.push(historyDomain({
          key: d.optString('key', ''),
          phase: d.has('phase') ? d.optInt('phase') : null,
          core: d.optBoolean('core', true),
          label: d.optString('label', ''),
          keywords: jsonStringList(d.optJSONArray('keywords')),
          followCues: jsonStringList(d.optJSONArray('follow_cues')),
          questions: jsonStringList(d.optJSONArray('questions')),
          chiefTerms: jsonStringList(d.optJSONArray('chief_terms')),
        }))
      }
      return out
    } catch {
      return []
    }
  },

  contextualize(question: string, chief: string): string {
    if (chief.length === 0) return question
    let result = question
    for (const [placeholder, template] of SYMPTOM_SUBS) {
      if (result.includes(placeholder)) {
        result = result.split(placeholder).join(template.split('{chief}').join(chief))
      }
    }
    return result
  },
}

const CUE_HIT = 1.0
const CUE_DECAY = 0.5
const CUE_MIN = 0.75

/**
 * Tracks which history domains the student's turns have touched, and which domains the
 * patient's recent answers make a natural next question.
 */
export class CoverageTracker {
  static readonly CUE_HIT = CUE_HIT
  static readonly CUE_DECAY = CUE_DECAY
  static readonly CUE_MIN = CUE_MIN

  readonly domains: readonly HistoryDomain[]
  readonly covered: Set<string> = new Set()
  readonly volunteered: Set<string> = new Set()
  private readonly suggested: Set<string> = new Set()
  private chief = ''
  furthestPhase = 0
  lastPhase = 0

  private readonly evidenceByDomain = new Map<string, CoverageEvidence>()
  private readonly manualOverrides = new Map<string, boolean>()

  private _learnerTurns = 0
  get learnerTurns(): number { return this._learnerTurns }

  private normalizedChief = ''
  private readonly normalizedChiefTerms = new Map<string, string[]>()
  private readonly normalizedFollowCues = new Map<string, string[]>()

  private readonly cueScore = new Map<string, number>()

  constructor(domains: readonly HistoryDomain[], c: CaseMap | null = null) {
    this.domains = domains
    if (c != null) this.setChief(c)
  }

  private normalizedChiefTermsFor(domain: HistoryDomain): string[] {
    let v = this.normalizedChiefTerms.get(domain.key)
    if (v === undefined) {
      v = domain.chiefTerms.map((it) => InterviewRules.normalizeTranscript(it))
      this.normalizedChiefTerms.set(domain.key, v)
    }
    return v
  }

  private normalizedFollowCuesFor(domain: HistoryDomain): string[] {
    let v = this.normalizedFollowCues.get(domain.key)
    if (v === undefined) {
      v = domain.followCues.map((it) => InterviewRules.normalizeTranscript(it))
      this.normalizedFollowCues.set(domain.key, v)
    }
    return v
  }

  private setChief(c: CaseMap): void {
    const v = caseGet(c, 'chief_complaint')
    const raw = v == null ? '' : anyToString(v)
    this.chief = raw.length > 0 ? ktTrim(raw.split(' for ')[0].split(' since ')[0]) : ''
    this.normalizedChief = InterviewRules.normalizeTranscript(this.chief)
  }

  reset(c: CaseMap | null = null): void {
    if (c != null) this.setChief(c)
    this.covered.clear()
    this.volunteered.clear()
    this.suggested.clear()
    this.cueScore.clear()
    this.evidenceByDomain.clear()
    this.manualOverrides.clear()
    this._learnerTurns = 0
    this.furthestPhase = 0
    this.lastPhase = 0
  }

  /** Information already obtained, whether asked or volunteered (fresh set per read). */
  get resolved(): Set<string> {
    const out = new Set<string>()
    for (const k of [...this.covered, ...this.volunteered]) if (this.manualOverrides.get(k) !== false) out.add(k)
    for (const [key, manuallyCovered] of this.manualOverrides) if (manuallyCovered) out.add(key)
    return out
  }

  private isResolved(key: string): boolean {
    const m = this.manualOverrides.get(key)
    return m !== undefined ? m : this.covered.has(key) || this.volunteered.has(key)
  }

  /** How this domain came to be ticked. */
  evidenceFor(key: string): CoverageEvidence {
    const manual = this.manualOverrides.get(key)
    if (manual !== undefined) {
      return manual ? coverageEvidence({ source: CoverageSource.MANUAL }) : coverageEvidence({ source: CoverageSource.NONE })
    }
    const ev = this.evidenceByDomain.get(key)
    if (ev !== undefined) return ev
    if (this.covered.has(key)) return coverageEvidence({ source: CoverageSource.LEARNER_STRONG })
    if (this.volunteered.has(key)) return coverageEvidence({ source: CoverageSource.PATIENT_VOLUNTEERED })
    return coverageEvidence()
  }

  /** Record the learner's own verdict for a domain: true ticked, false cleared, null back to rules. */
  setManualOverride(key: string, covered: boolean | null): void {
    if (covered == null) this.manualOverrides.delete(key)
    else this.manualOverrides.set(key, covered)
  }

  manualOverrideFor(key: string): boolean | null {
    return this.manualOverrides.get(key) ?? null
  }

  private openingIsBygone(): boolean {
    return this._learnerTurns >= CoverageSignals.OPENING_STALE_AFTER_LEARNER_TURNS ||
      this.furthestPhase >= 1 ||
      this.domains.some((it) => domainPhase(it) === 1 && this.isResolved(it.key))
  }

  private suggestableUncovered(): HistoryDomain[] {
    const bygone = this.openingIsBygone()
    return this.domains.filter((it) =>
      this.isApplicable(it) && !this.isResolved(it.key) && !(bygone && domainPhase(it) === 0))
  }

  isApplicable(domain: HistoryDomain): boolean {
    const chiefTerms = domain.chiefTerms
    if (chiefTerms.length === 0 || this.chief.length === 0 || this.chief === 'the symptoms' || this.chief === 'symptoms') return true
    return this.normalizedChiefTermsFor(domain).some((it) => this.normalizedChief.includes(it))
  }

  phaseItems(phase: number, resolvedOnly = false): Set<string> {
    const keys = new Set(this.domains.filter((it) => this.isApplicable(it) && domainPhase(it) === phase).map((it) => it.key))
    if (!resolvedOnly) return keys
    const resolved = this.resolved
    return new Set([...keys].filter((k) => resolved.has(k)))
  }

  private contextualize(question: string): string {
    return HistoryDomains.contextualize(question, this.chief)
  }

  /** Mark domains matched by this student turn; returns newly covered keys. */
  update(userText: string, turnIndex = -1): Set<string> {
    const text = InterviewRules.normalizeTranscript(userText)
    this._learnerTurns += 1
    if (text.length === 0) return new Set()
    const quote = CoverageSignals.shortQuote(userText)
    const added = new Set<string>()
    for (const d of this.domains) {
      if (!this.isApplicable(d)) continue
      const alreadyCovered = this.covered.has(d.key)
      if (alreadyCovered && coverageSourceOrdinal(this.evidenceFor(d.key).source) >= coverageSourceOrdinal(CoverageSource.LEARNER_STRONG)) continue
      const source = CoverageSignals.learnerSource(d.key, text, d.keywords)
      if (source === CoverageSource.NONE) continue
      const observed = coverageEvidence({ source, turnIndex, quote })
      const prev = this.evidenceByDomain.get(d.key)
      this.evidenceByDomain.set(d.key, prev !== undefined ? evidenceMergedWith(prev, observed) : observed)
      if (!alreadyCovered) {
        this.covered.add(d.key)
        added.add(d.key)
      }
    }
    if (added.size > 0) {
      const phases = this.domains.filter((it) => added.has(it.key)).map((it) => domainPhase(it))
      this.lastPhase = Math.max(...phases)
      this.furthestPhase = Math.max(this.furthestPhase, this.lastPhase)
    }
    return added
  }

  /** Read the patient's answer and bias the next hint toward what the patient volunteered. */
  notePatientTurn(patientText: string, turnIndex = -1): Set<string> {
    const text = InterviewRules.normalizeTranscript(patientText)
    for (const k of [...this.cueScore.keys()]) {
      const decayed = this.cueScore.get(k)! * CUE_DECAY
      if (decayed < 0.01) this.cueScore.delete(k)
      else this.cueScore.set(k, decayed)
    }
    if (ktTrim(text).length === 0) return new Set()

    const quote = CoverageSignals.shortQuote(patientText)
    const newlyResolved = new Set<string>()
    const openingBygone = this.openingIsBygone()
    for (const d of this.domains) {
      const key = d.key
      if (key.length === 0 || !this.isApplicable(d)) continue
      if (openingBygone && domainPhase(d) === 0) continue
      if (!this.isResolved(key) && CoverageSignals.patientEvidence(key, text)) {
        this.volunteered.add(key)
        newlyResolved.add(key)
        const observed = coverageEvidence({ source: CoverageSource.PATIENT_VOLUNTEERED, turnIndex, quote })
        const prev = this.evidenceByDomain.get(key)
        this.evidenceByDomain.set(key, prev !== undefined ? evidenceMergedWith(prev, observed) : observed)
      }
      if (this.isResolved(key)) continue
      if (this.normalizedFollowCuesFor(d).some((it) => InterviewRules.kwHit(text, it))) {
        this.cueScore.set(key, (this.cueScore.get(key) ?? 0.0) + CUE_HIT)
      }
    }
    if (newlyResolved.size > 0) {
      const phases = this.domains.filter((it) => newlyResolved.has(it.key)).map((it) => domainPhase(it))
      this.lastPhase = Math.max(...phases)
      this.furthestPhase = Math.max(this.furthestPhase, this.lastPhase)
    }
    return newlyResolved
  }

  /** Uncovered domains the patient's recent answers point to, strongest first. */
  private cuedUncovered(): HistoryDomain[] {
    return this.domains
      .map((value, index) => ({ index, value }))
      .filter(({ value: d }) => this.isApplicable(d) && !this.isResolved(d.key) && (this.cueScore.get(d.key) ?? 0.0) >= CUE_MIN)
      .sort((a, b) => {
        const sa = this.cueScore.get(a.value.key) ?? 0.0
        const sb = this.cueScore.get(b.value.key) ?? 0.0
        if (sa !== sb) return sb > sa ? 1 : -1
        return a.index - b.index
      })
      .map((it) => it.value)
  }

  /** Return a context-first continuation hint without early-stage lock-in. */
  nextHint(): CoverageHint | null {
    const uncovered = this.suggestableUncovered()
    if (uncovered.length === 0) return null

    const cued = this.cuedUncovered()
    for (const d of cued) {
      if (containsDomain(uncovered, d) && !this.suggested.has(d.key)) {
        this.suggested.add(d.key)
        return this.withHintReason(d, 'follow_up')
      }
    }

    const forward = uncovered.filter((it) => domainPhase(it) >= this.furthestPhase)
    const earlier = uncovered.filter((it) => domainPhase(it) < this.furthestPhase)
    const ordered = [...forward, ...earlier]
    for (const d of ordered) {
      if (!this.suggested.has(d.key)) {
        this.suggested.add(d.key)
        const reason = containsDomain(forward, d) ? 'continue' : 'catch_up'
        return this.withHintReason(d, reason)
      }
    }

    this.suggested.clear()
    const nxt = cued.find((it) => containsDomain(uncovered, it)) ?? ordered[0]
    this.suggested.add(nxt.key)
    const reason = cued.some((it) => it.key === nxt.key) ? 'follow_up' : containsDomain(forward, nxt) ? 'continue' : 'catch_up'
    return this.withHintReason(nxt, reason)
  }

  private withHintReason(domain: HistoryDomain, reason: string): CoverageHint {
    const questions = this.withContextualizedQuestions(domain)
    return { domain, questions, reason, phase: domainPhase(domain) }
  }

  /** The top few things worth asking next, best first (read-only; never consumes the rotation). */
  hintOptions(limit = 3): CoverageHint[] {
    if (limit <= 0) return []
    const uncovered = this.suggestableUncovered()
    if (uncovered.length === 0) return []
    const uncoveredKeys = new Set(uncovered.map((it) => it.key))

    const picked = new Map<string, CoverageHint>()
    const take = (candidates: HistoryDomain[], reason: string, max: number): void => {
      let used = 0
      for (const d of candidates) {
        if (used >= max || picked.size >= limit) return
        if (picked.has(d.key)) continue
        picked.set(d.key, this.withHintReason(d, reason))
        used += 1
      }
    }

    take(this.cuedUncovered().filter((it) => uncoveredKeys.has(it.key)), 'follow_up', 1)
    take(uncovered.filter((it) => domainPhase(it) >= this.furthestPhase), 'continue', 2)
    take(uncovered.filter((it) => domainPhase(it) < this.furthestPhase), 'catch_up', 1)
    for (const d of uncovered) {
      if (picked.size >= limit) break
      if (picked.has(d.key)) continue
      picked.set(d.key, this.withHintReason(d, domainPhase(d) < this.furthestPhase ? 'catch_up' : 'continue'))
    }
    return [...picked.values()]
  }

  private withContextualizedQuestions(d: HistoryDomain): readonly string[] {
    if (this.chief.length === 0 || d.questions.length === 0) return d.questions
    const firstQ = this.contextualize(d.questions[0])
    if (firstQ === d.questions[0]) return d.questions
    return [firstQ, ...d.questions.slice(1)]
  }
}

export interface GuidedScriptStep {
  readonly domain: string
  readonly label: string
  readonly question: string
}

/**
 * Ordered list of guided-script steps. A case may ship its own `guided_script` (list of strings or
 * of {question, domain, label} maps); otherwise one model question per generic history domain.
 */
export function buildGuidedScript(c: CaseMap, allDomains: readonly HistoryDomain[]): GuidedScriptStep[] {
  const rawCustom = caseGet(c, 'guided_script')
  const custom = Array.isArray(rawCustom) ? (rawCustom as unknown[]) : null
  if (custom != null && custom.length > 0) {
    return custom.map((entry, i) => {
      if (typeof entry === 'string') return { domain: `step_${i}`, label: `Step ${i + 1}`, question: entry }
      if (entry instanceof Map || (entry !== null && typeof entry === 'object' && !Array.isArray(entry))) {
        const m = entry as CaseMap
        const dom = caseGet(m, 'domain')
        const lab = caseGet(m, 'label')
        const q = caseGet(m, 'question')
        return {
          domain: dom != null ? anyToString(dom) : `step_${i}`,
          label: lab != null ? anyToString(lab) : `Step ${i + 1}`,
          question: q != null ? anyToString(q) : '',
        }
      }
      return { domain: `step_${i}`, label: `Step ${i + 1}`, question: '' }
    })
  }
  return allDomains.filter((it) => it.questions.length > 0).map((it) => ({
    domain: it.key,
    label: it.label.length === 0 ? it.key : it.label,
    question: it.questions[0],
  }))
}
