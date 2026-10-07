// Port of analysis/PhaseTracker.kt (Android HEAD fbb2da4e; unchanged since a39adacf).
// Deterministic interview-phase tracker backed by the shared coverage rules.
import { ktIsNotBlank, ktTrim } from '@/lib/kt'
import {
  type CaseMap,
  CoverageTracker,
  type HistoryDomain,
  HistoryDomains,
  anyToString,
  caseGet,
  domainPhase,
} from './CoverageTracker'

export interface PhaseSubitem { readonly kw: readonly string[]; readonly hint: string }
export interface PhaseDef {
  readonly name: string
  readonly keywords: readonly string[]
  readonly hints: readonly string[]
  readonly subitems: ReadonlyMap<string, PhaseSubitem>
}
export interface PhaseProgress { readonly status: string; readonly covered: number; readonly total: number; readonly complete: boolean }

function phaseDef(init: Partial<PhaseDef> & { name: string }): PhaseDef {
  return { name: init.name, keywords: init.keywords ?? [], hints: init.hints ?? [], subitems: init.subitems ?? new Map() }
}

/**
 * One deterministic "what could I ask next?" suggestion: the phase it belongs to, the question, and
 * why it is being offered ("follow_up", "continue", "catch_up").
 */
export interface RescueHint {
  readonly category: string
  readonly question: string
  readonly reason: string
  readonly domainKey: string
}

export function rescueHint(init: Partial<RescueHint> & { category: string; question: string }): RescueHint {
  return { category: init.category, question: init.question, reason: init.reason ?? 'continue', domainKey: init.domainKey ?? '' }
}

/** Shown when every applicable history area has been resolved and only closing is left. */
export const WRAP_UP_HINT: RescueHint = rescueHint({
  category: 'Wrap up',
  question: 'Before we finish — is there anything else you\'d like to mention?',
  reason: 'continue',
  domainKey: 'summary_closing',
})

const LEGACY_ITEM_BY_DOMAIN: ReadonlyMap<string, readonly string[]> = new Map([
  ['opening', ['phase_0']],
  ['onset_duration', ['1_onset']],
  ['location', ['1_location']],
  ['severity', ['1_severity']],
  ['radiation', ['1_radiation']],
  ['character', ['1_character']],
  ['aggravating', ['1_exacerbating']],
  ['relieving', ['1_relieving']],
  ['aggravating_relieving', ['1_exacerbating', '1_relieving']],
  ['progression', ['1_progression']],
  ['associated_symptoms', ['1_associated']],
  ['pmh', ['phase_2']],
  ['medications', ['3_meds']],
  ['allergies', ['3_allergy']],
  ['smoking', ['4_smoke']],
  ['alcohol', ['4_alcohol']],
  ['substances', ['4_substances']],
  ['living_work', ['4_living_work']],
  ['family_hx', ['4_family']],
  ['social_hx', ['4_smoke', '4_alcohol']],
  ['ideas', ['4_ideas']],
  ['concerns', ['4_concerns']],
  ['expectations', ['4_expectations']],
  ['summary_closing', ['4_close']],
])

const DOMAIN_BY_LEGACY_ITEM: ReadonlyMap<string, string> = new Map([
  ['phase_0', 'opening'],
  ['1_onset', 'onset_duration'],
  ['1_location', 'location'],
  ['1_severity', 'severity'],
  ['1_radiation', 'radiation'],
  ['1_character', 'character'],
  ['1_exacerbating', 'aggravating'],
  ['1_relieving', 'relieving'],
  ['1_progression', 'progression'],
  ['1_associated', 'associated_symptoms'],
  ['phase_2', 'pmh'],
  ['3_meds', 'medications'],
  ['3_allergy', 'allergies'],
  ['4_smoke', 'smoking'],
  ['4_alcohol', 'alcohol'],
  ['4_substances', 'substances'],
  ['4_living_work', 'living_work'],
  ['4_family', 'family_hx'],
  ['4_ideas', 'ideas'],
  ['4_concerns', 'concerns'],
  ['4_expectations', 'expectations'],
  ['4_close', 'summary_closing'],
])

const PHASE_LABELS: ReadonlyMap<number, string> = new Map([
  [0, 'Start'],
  [1, 'HPI'],
  [2, 'PMH'],
  [3, 'Meds & allergies'],
  [4, 'Social / patient perspective'],
])

const COMPLETION_THRESHOLD: ReadonlyMap<number, number> = new Map([[0, 1], [1, 3], [2, 1], [3, 2], [4, 2]])

/**
 * [domains] is passed in rather than loaded here so the tracker can be driven from a plain test.
 * Kotlin's secondary `(context, case)` constructor loads `history_domains.json`; the PWA equivalent
 * is [InterviewPhaseTracker.fromAsset] with an injected asset reader.
 */
export class InterviewPhaseTracker {
  static fromAsset(readAsset: () => string, c: CaseMap | null = null): InterviewPhaseTracker {
    return new InterviewPhaseTracker(HistoryDomains.loadDomains(readAsset), c)
  }

  private readonly chief: string
  private readonly coverageCase: Map<string, unknown>
  readonly coverage: CoverageTracker
  readonly askedItems: Set<string> = new Set()
  private _currentPhase = 0
  get currentPhase(): number { return this._currentPhase }

  /** Retained for compatibility and for concise generic fallback hints. */
  readonly PHASES: ReadonlyMap<number, PhaseDef>

  constructor(domains: readonly HistoryDomain[], c: CaseMap | null = null) {
    const cc = c == null ? null : caseGet(c, 'chief_complaint')
    const raw = cc == null ? 'the symptoms' : anyToString(cc)
    this.chief = ktTrim(raw.split(' for ')[0].split(' since ')[0])

    const base = new Map<string, unknown>(c == null ? [] : c instanceof Map ? [...c.entries()] : Object.entries(c))
    if (base.get('chief_complaint') == null) base.set('chief_complaint', this.chief)
    this.coverageCase = base

    this.coverage = new CoverageTracker(domains, this.coverageCase)

    const chief = this.chief
    this.PHASES = new Map<number, PhaseDef>([
      [0, phaseDef({
        name: 'Initiation',
        keywords: ['brings you in', 'brought you here', 'how can i help'],
        hints: ['What brings you in today?'],
      })],
      [1, phaseDef({
        name: 'HPI (History of Present Illness)',
        subitems: new Map<string, PhaseSubitem>([
          ['onset', { kw: ['start', 'begin', 'how long', 'come on'], hint: `When did ${chief} start?` }],
          ['location', { kw: ['where', 'location', 'point'], hint: `Where exactly do you feel ${chief}?` }],
          ['character', { kw: ['describe', 'feel like', 'sharp', 'dull'], hint: `Can you describe what ${chief} feels like?` }],
          ['severity', { kw: ['scale', 'rate', 'how bad', 'out of ten'], hint: 'On a scale of 1 to 10, how bad is it?' }],
          ['radiation', { kw: ['radiate', 'spread', 'travel'], hint: `Does ${chief} move or spread anywhere?` }],
          ['exacerbating', { kw: ['worse', 'trigger', 'aggravate'], hint: 'Does anything make it worse?' }],
          ['relieving', { kw: ['better', 'relieve', 'ease'], hint: 'Does anything make it better?' }],
          ['progression', { kw: ['constant', 'come and go', 'getting worse'], hint: 'Is it constant, or does it come and go?' }],
          ['associated', { kw: ['other symptoms', 'anything else', 'nausea'], hint: 'Have you noticed any other symptoms with it?' }],
        ]),
      })],
      [2, phaseDef({
        name: 'Past Medical History',
        keywords: ['medical history', 'conditions', 'diagnosed', 'operation'],
        hints: ['Do you have any medical conditions I should know about?'],
      })],
      [3, phaseDef({
        name: 'Medications & Allergies',
        subitems: new Map<string, PhaseSubitem>([
          ['meds', { kw: ['medication', 'medicine', 'taking', 'regularly'], hint: 'Are you taking any medications at the moment?' }],
          ['allergy', { kw: ['allergy', 'reaction', 'sensitivity'], hint: 'Do you have any allergies, especially to medicines?' }],
        ]),
      })],
      [4, phaseDef({
        name: 'Social & Family History',
        subitems: new Map<string, PhaseSubitem>([
          ['smoke', { kw: ['smoke', 'cigarette', 'tobacco', 'vape'], hint: 'Do you smoke or vape?' }],
          ['alcohol', { kw: ['alcohol', 'beer', 'wine'], hint: 'Do you drink alcohol?' }],
          ['family', { kw: ['family history', 'run in your family'], hint: 'Are there any major illnesses in your family?' }],
        ]),
      })],
    ])
  }

  private syncLegacyItems(): void {
    for (const key of this.coverage.covered) {
      for (const item of LEGACY_ITEM_BY_DOMAIN.get(key) ?? []) this.askedItems.add(item)
    }
  }

  /** Keep direct askedItems mutation working for older callers/tests. */
  private syncInjectedLegacyItems(): void {
    for (const item of this.askedItems) {
      const key = DOMAIN_BY_LEGACY_ITEM.get(item)
      if (key != null) this.coverage.covered.add(key)
    }
    const resolved = this.coverage.resolved
    const observed = this.coverage.domains.filter((it) => resolved.has(it.key)).map((it) => domainPhase(it))
    if (observed.length > 0) {
      this.coverage.furthestPhase = Math.max(this.coverage.furthestPhase, this._currentPhase, Math.max(...observed))
    }
  }

  /** Consume one learner transcript and return newly recognised domains. */
  updateFromTurn(text: string, turnIndex = -1): Set<string> {
    const added = this.coverage.update(text, turnIndex)
    this.syncLegacyItems()
    this._currentPhase = Math.max(this._currentPhase, this.coverage.furthestPhase)
    return added
  }

  /** Use a clear patient answer to corroborate garbled learner ASR. */
  updateFromPatientTurn(text: string, turnIndex = -1): Set<string> {
    const added = this.coverage.notePatientTurn(text, turnIndex)
    this._currentPhase = Math.max(this._currentPhase, this.coverage.furthestPhase)
    return added
  }

  /** Label for the five-stage navigator. */
  phaseLabel(phase: number): string {
    return PHASE_LABELS.get(phase) ?? 'Next'
  }

  /** Return independent evidence/completion state for one UI phase. */
  phaseProgress(phase: number): PhaseProgress {
    const allKeys = new Set(this.coverage.domains
      .filter((it) => domainPhase(it) === phase && this.coverage.isApplicable(it) && it.core)
      .map((it) => it.key))
    const resolved = this.coverage.resolved
    const resolvedKeys = [...allKeys].filter((k) => resolved.has(k))
    const threshold = Math.min(allKeys.size, COMPLETION_THRESHOLD.get(phase) ?? 1)
    const complete = threshold > 0 && resolvedKeys.length >= threshold
    let status: string
    if (phase === this._currentPhase) status = 'active'
    else if (phase < this._currentPhase) status = complete ? 'completed' : resolvedKeys.length > 0 ? 'visited' : 'skipped'
    else status = 'not_started'
    return { status, covered: resolvedKeys.length, total: allKeys.size, complete }
  }

  /** Same hint as [getRescueHint], kept split into its two parts. */
  getRescueHintParts(): RescueHint {
    this.syncInjectedLegacyItems()
    const hint = this.coverage.nextHint()
    if (hint == null) return WRAP_UP_HINT
    return rescueHint({
      category: PHASE_LABELS.get(hint.phase) ?? 'Next',
      question: hint.questions[0] ?? '',
      reason: hint.reason,
      domainKey: hint.domain.key,
    })
  }

  /** A short menu of things worth asking next rather than a single guess. */
  getRescueHintOptions(limit = 3): RescueHint[] {
    this.syncInjectedLegacyItems()
    const options: RescueHint[] = []
    for (const hint of this.coverage.hintOptions(limit)) {
      const first = hint.questions.length > 0 ? hint.questions[0] : null
      const question = first != null && ktIsNotBlank(first) ? first : null
      if (question == null) continue
      options.push(rescueHint({
        category: PHASE_LABELS.get(hint.phase) ?? 'Next',
        question,
        reason: hint.reason,
        domainKey: hint.domain.key,
      }))
    }
    return options.length === 0 ? [WRAP_UP_HINT] : options
  }

  /** Legacy single-string form ("💡 Category: question"). */
  getRescueHint(): string {
    const parts = this.getRescueHintParts()
    return `💡 ${parts.category}: ${parts.question}`
  }
}
