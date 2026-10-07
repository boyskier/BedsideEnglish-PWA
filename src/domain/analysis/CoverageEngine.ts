// Port of analysis/CoverageEngine.kt (Android HEAD fbb2da4e; unchanged since a39adacf).
// Deterministic evaluation of a case's learning_objectives against the live transcript.
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { coerceIn, ktIsNotBlank, maxByOrNull, minByOrNull } from '@/lib/kt'
import { InterviewRules } from './InterviewRules'
import {
  CoverageSignals,
  CoverageSource,
  type CoverageEvidence,
  coverageEvidence,
  coverageSourceOrdinal,
  evidenceIsMet,
  evidenceMergedWith,
} from './CoverageSignals'
import type { CoverageTracker } from './CoverageTracker'
import { JRegex } from './JRegex'

/** How one objective can be satisfied (domain path or content-word path). */
export interface ObjectiveRule {
  readonly objective: string
  /** History-domain keys that count toward this objective. */
  readonly domains: readonly string[]
  /** How many of [domains] must be resolved before the objective counts as met. */
  readonly minDomains: number
  /** Stemmed content words drawn from the objective text (see [CoverageEngine.contentTokens]). */
  readonly tokens: readonly string[]
  /** How many distinct [tokens] the learner must have used. */
  readonly minTokens: number
  /** True when a case author explicitly selected the keywords/threshold for this objective. */
  readonly authored: boolean
}

export function objectiveRule(init: Partial<ObjectiveRule> & { objective: string }): ObjectiveRule {
  return {
    objective: init.objective,
    domains: init.domains ?? [],
    minDomains: init.minDomains ?? 0,
    tokens: init.tokens ?? [],
    minTokens: init.minTokens ?? 0,
    authored: init.authored ?? false,
  }
}

/** Kotlin `ObjectiveRule.propagatesManualTick`: only single-domain objectives qualify. */
export function propagatesManualTick(rule: ObjectiveRule): boolean {
  return rule.domains.length === 1
}

interface Concept { readonly pattern: JRegex; readonly domains: readonly string[]; readonly min: number }

const IC = { ignoreCase: true }

const SOCRATES_DOMAINS = [
  'onset_duration', 'location', 'character', 'severity',
  'radiation', 'aggravating', 'relieving', 'progression',
]

const CONCEPTS: readonly Concept[] = [
  { pattern: new JRegex('\\bsocrates\\b|\\bhistory\\s+of\\s+present\\s+illness\\b|\\bhpi\\b', IC), domains: SOCRATES_DOMAINS, min: 4 },
  { pattern: new JRegex('\\bpain\\s+history\\b|\\bcharacteri[sz]e\\s+the\\s+(?:pain|symptom)', IC), domains: SOCRATES_DOMAINS, min: 3 },
  { pattern: new JRegex("\\bice\\b|\\bideas,?\\s+concerns|\\bpatient(?:'s)?\\s+perspective\\b", IC), domains: ['ideas', 'concerns', 'expectations'], min: 2 },
  { pattern: new JRegex('\\brisk\\s+factors?\\b', IC), domains: ['smoking', 'alcohol', 'family_hx', 'pmh'], min: 2 },
  { pattern: new JRegex('\\bsocial\\s+history\\b|\\blifestyle\\b', IC), domains: ['smoking', 'alcohol', 'living_work'], min: 2 },
  { pattern: new JRegex('\\bred\\s+flags?\\b|\\bassociated\\s+symptoms?\\b|\\bsystems?\\s+review\\b', IC), domains: ['associated_symptoms'], min: 1 },
  { pattern: new JRegex('\\bpast\\s+medical\\b|\\bcomorbidit|\\bmedical\\s+background\\b|\\bpmh\\b', IC), domains: ['pmh'], min: 1 },
  { pattern: new JRegex("\\bmedications?\\b|\\bdrug\\s+history\\b|\\bwhat\\s+they(?:'re| are)\\s+taking\\b", IC), domains: ['medications'], min: 1 },
  { pattern: new JRegex('\\ballerg', IC), domains: ['allergies'], min: 1 },
  { pattern: new JRegex('\\bfamily\\s+(?:history|hx)\\b', IC), domains: ['family_hx'], min: 1 },
  { pattern: new JRegex('\\bsmoking\\b|\\bsmoker\\b|\\btobacco\\b', IC), domains: ['smoking'], min: 1 },
  { pattern: new JRegex('\\balcohol\\b|\\bdrinking\\b', IC), domains: ['alcohol'], min: 1 },
  { pattern: new JRegex('\\brecreational\\s+drugs?\\b|\\bsubstance\\s+use\\b', IC), domains: ['substances'], min: 1 },
  { pattern: new JRegex('\\boccupation\\b|\\bliving\\s+situation\\b|\\bhome\\s+circumstances\\b|\\bwho\\s+they\\s+live\\s+with\\b', IC), domains: ['living_work'], min: 1 },
  { pattern: new JRegex('\\bonset\\b|\\bduration\\b|\\btimeline\\b|\\bhow\\s+long\\b', IC), domains: ['onset_duration'], min: 1 },
  { pattern: new JRegex('\\bseverity\\b|\\bpain\\s+score\\b', IC), domains: ['severity'], min: 1 },
  { pattern: new JRegex('\\bradiation\\b|\\bradiat', IC), domains: ['radiation'], min: 1 },
  { pattern: new JRegex('\\bconcerns?\\b|\\bworr(?:y|ies|ied)\\b|\\bfears?\\b|\\banxiet', IC), domains: ['concerns'], min: 1 },
  { pattern: new JRegex('\\bexpectations?\\b|\\bhoping\\s+for\\b|\\bwhat\\s+they\\s+want\\b', IC), domains: ['expectations'], min: 1 },
  { pattern: new JRegex('\\bideas?\\s+about\\b|\\bwhat\\s+they\\s+think\\b|\\bhealth\\s+beliefs?\\b', IC), domains: ['ideas'], min: 1 },
  { pattern: new JRegex('\\bgreet\\b|\\bintroduce\\b|\\brapport\\b|\\bopen(?:ing|\\s+the\\s+consultation)?\\b|\\bopen[\\s-]ended\\b|\\bchief\\s+complaint\\b|\\bpresenting\\s+complaint\\b', IC), domains: ['opening'], min: 1 },
  { pattern: new JRegex('\\bsummari[sz]|\\bclosing\\b|\\bclose\\s+the\\s+consultation\\b|\\bsafety[\\s-]net', IC), domains: ['summary_closing'], min: 1 },
]

const STOPWORDS: ReadonlySet<string> = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'about', 'their', 'them',
  'they', 'you', 'your', 'his', 'her', 'its', 'our', 'are', 'was', 'were', 'have', 'has',
  'had', 'not', 'any', 'all', 'can', 'will', 'would', 'should', 'when', 'what', 'which',
  'who', 'why', 'how', 'then', 'than', 'such', 'each', 'other', 'more', 'most', 'some',
  'using', 'use', 'used', 'via', 'per', 'own', 'one', 'two', 'first', 'also', 'well',
  'elicit', 'explore', 'address', 'identify', 'obtain', 'gather', 'ask', 'asking', 'take',
  'taking', 'demonstrate', 'practise', 'practice', 'perform', 'verbalise', 'verbalize',
  'discuss', 'describe', 'explain', 'check', 'confirm', 'cover', 'manage', 'handle',
  'communicate', 'respond', 'recognise', 'recognize', 'acknowledge', 'establish', 'build',
  'show', 'give', 'provide', 'ensure', 'make', 'let', 'keep', 'systematically', 'clearly',
  'appropriately', 'effectively', 'properly', 'correctly', 'patient', 'patients', 'doctor',
  'history', 'question', 'questions', 'information', 'detail', 'details', 'way', 'words',
  'everyday', 'common', 'basic', 'simple', 'relevant', 'important', 'key', 'main',
])

const NON_ALNUM = new JRegex('[^a-z0-9]+')

/** Split text into distinct, stemmed content words. */
function contentTokens(text: string): string[] {
  const normalized = InterviewRules.normalizeTranscript(text)
  const out: string[] = []
  const seen = new Set<string>()
  for (const w of NON_ALNUM.split(normalized)) {
    if (!(w.length >= 3 && !STOPWORDS.has(w))) continue
    const s = stem(w)
    if (!(s.length >= 3 && !STOPWORDS.has(s))) continue
    if (seen.has(s)) continue
    seen.add(s)
    out.push(s)
  }
  return out
}

function stem(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return word.slice(0, -3) + 'y'
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3)
  if (word.length > 5 && word.endsWith('ed')) return word.slice(0, -2)
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss') && !word.endsWith('us')) return word.slice(0, -1)
  return word
}

/** Build the rule for one objective: authored overrides, then the concept lexicon, then tokens. */
function ruleFor(objective: string, authored: JSONObject | null = null): ObjectiveRule {
  if (authored != null) return authoredRule(objective, authored)

  const matched = CONCEPTS.filter((it) => it.pattern.containsMatchIn(objective))
  const domains = [...new Set(matched.flatMap((it) => it.domains))]
  let minDomains: number
  if (domains.length === 0) {
    minDomains = 0
  } else {
    const declared = Math.max(...matched.map((it) => it.min))
    minDomains = Math.min(domains.length, Math.max(declared, Math.trunc((domains.length + 1) / 2)))
  }

  const tokens = contentTokens(objective)
  return objectiveRule({
    objective,
    domains,
    minDomains,
    tokens,
    minTokens: tokenThreshold(tokens.length),
  })
}

function tokenThreshold(tokenCount: number): number {
  if (tokenCount === 0) return 0
  if (tokenCount <= 2) return tokenCount
  return Math.min(4, Math.max(2, Math.trunc((tokenCount + 1) / 2)))
}

function authoredRule(objective: string, spec: JSONObject): ObjectiveRule {
  const domains = toStringList(spec.optJSONArray('domains'))
  const phrases = toStringList(spec.optJSONArray('keywords'))
  const tokens = phrases.length === 0 ? contentTokens(objective) : [...new Set(phrases.flatMap((it) => contentTokens(it)))]
  let minDomains: number
  if (domains.length === 0) minDomains = 0
  else if (spec.has('min_domains')) minDomains = coerceIn(spec.optInt('min_domains', 1), 1, domains.length)
  else minDomains = domains.length
  let minTokens: number
  if (tokens.length === 0) minTokens = 0
  else if (spec.has('min_keywords')) minTokens = coerceIn(spec.optInt('min_keywords', 1), 1, tokens.length)
  else minTokens = tokenThreshold(tokens.length)
  return objectiveRule({ objective, domains, minDomains, tokens, minTokens, authored: true })
}

function toStringList(arr: JSONArray | null): string[] {
  if (arr == null) return []
  const out: string[] = []
  for (let i = 0; i < arr.length(); i++) {
    const s = arr.optString(i, '')
    if (ktIsNotBlank(s)) out.push(s)
  }
  return out
}

/** Build rules for every objective in a case (with optional `objective_rules` overrides). */
function rulesFor(caseJson: string, objectives: readonly string[]): ObjectiveRule[] {
  const authoredByObjective = new Map<string, JSONObject>()
  try {
    const arr = new JSONObject(caseJson).optJSONArray('objective_rules')
    if (arr != null) {
      for (let i = 0; i < arr.length(); i++) {
        const entry = arr.optJSONObject(i)
        if (entry == null) continue
        const key = entry.optString('objective', '')
        if (!ktIsNotBlank(key)) continue
        authoredByObjective.set(key, entry)
      }
    }
  } catch {
    // runCatching: a malformed case keeps whatever was collected (nothing, for a parse failure).
  }
  return objectives.map((it) => ruleFor(it, authoredByObjective.get(it) ?? null))
}

interface LearnerTurnTokens { readonly index: number; readonly text: string; readonly tokens: ReadonlySet<string> }

/** Evaluate every rule against the current session state. */
function evaluate(
  rules: readonly ObjectiveRule[],
  tracker: CoverageTracker | null,
  transcript: ReadonlyArray<readonly [string, string]>,
): Map<string, CoverageEvidence> {
  if (rules.length === 0) return new Map()
  const learnerTurns: LearnerTurnTokens[] = rules.some((it) => it.tokens.length > 0)
    ? transcript
      .map((value, index) => ({ index, value }))
      .filter((it) => it.value[0] === 'doctor')
      .map(({ index, value }) => ({ index, text: value[1], tokens: new Set(contentTokens(value[1])) }))
    : []
  const out = new Map<string, CoverageEvidence>()
  for (const rule of rules) {
    const byDomain = evaluateDomains(rule, tracker)
    const byTokens = evaluateTokens(rule, learnerTurns)
    out.set(rule.objective, evidenceMergedWith(byDomain, byTokens))
  }
  return out
}

function evaluateDomains(rule: ObjectiveRule, tracker: CoverageTracker | null): CoverageEvidence {
  if (tracker == null || rule.domains.length === 0 || rule.minDomains <= 0) return coverageEvidence()
  const met = rule.domains.map((it) => tracker.evidenceFor(it)).filter((it) => evidenceIsMet(it))
  if (met.length < rule.minDomains) return coverageEvidence()

  // Stable descending sort by source, then take the strongest minDomains contributors.
  const contributors = [...met]
    .sort((a, b) => coverageSourceOrdinal(b.source) - coverageSourceOrdinal(a.source))
    .slice(0, rule.minDomains)
  const floor = minByOrNull(contributors, (it) => coverageSourceOrdinal(it.source))
  if (floor == null) return coverageEvidence()
  const newest = maxByOrNull(contributors, (it) => it.turnIndex) ?? floor
  return coverageEvidence({ source: floor.source, turnIndex: newest.turnIndex, quote: newest.quote })
}

const NEGATION = new JRegex(
  "\\b(?:not|never|no|don't|doesn't|didn't|won't|wouldn't|shouldn't|can't|cannot)\\b",
  IC,
)

function evaluateTokens(rule: ObjectiveRule, learnerTurns: readonly LearnerTurnTokens[]): CoverageEvidence {
  if (rule.tokens.length === 0 || rule.minTokens <= 0) return coverageEvidence()
  const wanted = new Set(rule.tokens)
  const seen = new Set<string>()
  for (const turn of learnerTurns) {
    const hits = new Set([...turn.tokens].filter((it) => wanted.has(it)))
    if (hits.size === 0) continue
    if (rule.authored && hits.size >= rule.minTokens) {
      const negated = NEGATION.containsMatchIn(turn.text)
      return coverageEvidence({
        source: negated ? CoverageSource.LEARNER_WEAK : CoverageSource.LEARNER_STRONG,
        turnIndex: turn.index,
        quote: CoverageSignals.shortQuote(turn.text),
      })
    }
    for (const h of hits) seen.add(h)
    if (seen.size >= rule.minTokens) {
      return coverageEvidence({
        source: CoverageSource.LEARNER_WEAK,
        turnIndex: turn.index,
        quote: CoverageSignals.shortQuote(turn.text),
      })
    }
  }
  return coverageEvidence()
}

export const CoverageEngine = {
  contentTokens,
  ruleFor,
  rulesFor,
  evaluate,
}
