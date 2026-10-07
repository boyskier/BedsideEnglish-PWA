// Port of analysis/CoverageSignals.kt (Android HEAD fbb2da4e; unchanged since a39adacf).
// Android-only signal layer on top of InterviewRules: patient answers as first-class evidence and
// graded learner evidence tiers.
import { ktTrim } from '@/lib/kt'
import { InterviewRules, MatchStrength } from './InterviewRules'
import { JRegex } from './JRegex'

/**
 * Where a coverage tick came from, weakest to strongest. Declaration order *is* the precedence
 * order (Kotlin enum compareTo); use [coverageSourceOrdinal] to compare.
 */
export const CoverageSource = {
  NONE: 'NONE',
  LEARNER_WEAK: 'LEARNER_WEAK',
  PATIENT_VOLUNTEERED: 'PATIENT_VOLUNTEERED',
  LEARNER_STRONG: 'LEARNER_STRONG',
  MANUAL: 'MANUAL',
} as const
export type CoverageSource = (typeof CoverageSource)[keyof typeof CoverageSource]

/** Kotlin `CoverageSource.entries` in declaration order. */
export const COVERAGE_SOURCE_ENTRIES: readonly CoverageSource[] = [
  CoverageSource.NONE,
  CoverageSource.LEARNER_WEAK,
  CoverageSource.PATIENT_VOLUNTEERED,
  CoverageSource.LEARNER_STRONG,
  CoverageSource.MANUAL,
]

/** Kotlin `CoverageSource.ordinal`. */
export function coverageSourceOrdinal(s: CoverageSource): number {
  return COVERAGE_SOURCE_ENTRIES.indexOf(s)
}

/** Kotlin `CoverageSource.valueOf(name)` — throws IllegalArgumentException on an unknown name. */
export function coverageSourceValueOf(name: string): CoverageSource {
  const found = COVERAGE_SOURCE_ENTRIES.find((e) => e === name)
  if (found === undefined) throw new Error(`No enum constant com.example.medvoicetrainer.analysis.CoverageSource.${name}`)
  return found
}

/** One coverage tick plus the transcript line that justifies it. */
export interface CoverageEvidence {
  readonly source: CoverageSource
  /** Index into the session transcript, or -1 when the quote is not from a recorded turn. */
  readonly turnIndex: number
  readonly quote: string
}

export function coverageEvidence(init: Partial<CoverageEvidence> = {}): CoverageEvidence {
  return {
    source: init.source ?? CoverageSource.NONE,
    turnIndex: init.turnIndex ?? -1,
    quote: init.quote ?? '',
  }
}

/** Kotlin `CoverageEvidence.isMet`. */
export function evidenceIsMet(e: CoverageEvidence): boolean {
  return e.source !== CoverageSource.NONE
}

/** Kotlin `CoverageEvidence.isConfident`. */
export function evidenceIsConfident(e: CoverageEvidence): boolean {
  return e.source === CoverageSource.LEARNER_STRONG || e.source === CoverageSource.MANUAL
}

/** Kotlin `CoverageEvidence.mergedWith`: keep the stronger; ties keep the earlier (first) evidence. */
export function evidenceMergedWith(self: CoverageEvidence, other: CoverageEvidence): CoverageEvidence {
  return coverageSourceOrdinal(other.source) > coverageSourceOrdinal(self.source) ? other : self
}

/** Kotlin data-class equality for CoverageEvidence. */
export function evidenceEquals(a: CoverageEvidence, b: CoverageEvidence): boolean {
  return a.source === b.source && a.turnIndex === b.turnIndex && a.quote === b.quote
}

const IC = { ignoreCase: true }

const OPENING_STALE_AFTER_LEARNER_TURNS = 3

const EXTRA_PATIENT_EVIDENCE: ReadonlyMap<string, JRegex> = new Map<string, JRegex>([
  ['opening', new JRegex(
    "\\bi(?:'m| am)\\s+here\\s+(?:because|for|about|to)\\b" +
      '|\\bi\\s+came\\s+(?:in|here|to\\s+see)\\b' +
      "|\\bi(?:'ve| have)\\s+been\\s+(?:having|feeling|getting)\\b" +
      "|\\bi(?:'ve| have)\\s+(?:got|had)\\s+(?:a|an|this|some)\\b" +
      '|\\bi\\s+(?:have|feel|felt|keep)\\b.{0,30}\\b(?:pain|ache|sore|cough|fever|sick|dizzy|tired|trouble|problem|rash|nausea)\\b' +
      '|\\bmy\\s+\\w+\\s+(?:hurts?|aches?|has\\s+been|have\\s+been|is\\s+killing)\\b' +
      "|\\bit(?:'s| is)?\\s+(?:my|this)\\s+\\w+\\b.{0,20}\\b(?:doctor|again)\\b" +
      '|\\bthanks?\\s+for\\s+seeing\\s+me\\b' +
      '|\\bwell,?\\s+doctor\\b',
    IC,
  )],
  ['onset_duration', new JRegex(
    '\\b(?:a\\s+few\\s+|a\\s+couple\\s+of\\s+|several\\s+|\\d+\\s+)?' +
      '(?:minutes?|hours?|days?|weeks?|months?|years?)\\s+ago\\b' +
      '|\\b(?:this\\s+morning|this\\s+afternoon|last\\s+night|yesterday|overnight|' +
      'the\\s+day\\s+before\\s+yesterday|last\\s+(?:week|month|year))\\b' +
      '|\\bever\\s+since\\b' +
      '|\\bit\\s+(?:came|come)\\s+on\\b',
    IC,
  )],
  ['location', new JRegex(
    '\\b(?:over|down|up)\\s+here\\b' +
      '|\\b(?:left|right|lower|upper)\\s+(?:side|chest|abdomen|back|arm|leg|belly)\\b' +
      '|\\ball\\s+over\\s+my\\b' +
      '|\\bjust\\s+(?:below|above|behind|under)\\s+my\\b',
    IC,
  )],
  ['character', new JRegex(
    '\\b(?:aching|cramping|shooting|gnawing|heavy|tingling|numb|stinging|colicky)\\b' +
      '|\\bit\\s+feels\\s+like\\b' +
      '|\\blike\\s+(?:a|an)\\s+(?:band|weight|elephant|knife|vice)\\b',
    IC,
  )],
  ['aggravating', new JRegex(
    '\\b(?:worse|hurts?\\s+more|sets?\\s+it\\s+off|brings?\\s+it\\s+on)\\b' +
      '.{0,25}\\b(?:when|if|after|during|walking|moving|eating|lying|breathing|coughing|exercise)\\b' +
      '|\\bif\\s+i\\s+\\w+.{0,20}\\b(?:it\\s+gets\\s+worse|worse)\\b' +
      "|\\bcan(?:'t|not)\\s+\\w+\\s+without\\b",
    IC,
  )],
  ['relieving', new JRegex(
    '\\bnothing\\s+(?:really\\s+)?(?:helps?|works?|makes?\\s+it\\s+better)\\b' +
      '|\\b(?:resting|lying\\s+down|sitting|paracetamol|ibuprofen|antacids?|painkillers?)\\b' +
      '.{0,20}\\b(?:helps?|eases?|better)\\b' +
      '|\\b(?:helps?|eases?|better)\\b.{0,20}\\b(?:when\\s+i\\s+rest|if\\s+i\\s+rest|lying\\s+down)\\b' +
      '|\\bgoes?\\s+away\\s+(?:when|if|after)\\b',
    IC,
  )],
  ['progression', new JRegex(
    '\\b(?:on\\s+and\\s+off|comes?\\s+and\\s+goes?|all\\s+the\\s+time|non\\s*-?\\s*stop)\\b' +
      '|\\b(?:getting|got|been\\s+getting)\\s+(?:worse|better)\\b' +
      "|\\bit\\s+(?:hasn't|has\\s+not)\\s+changed\\b" +
      '|\\b(?:every|a\\s+few\\s+times)\\s+(?:day|night|hour|week)\\b',
    IC,
  )],
  ['associated_symptoms', new JRegex(
    '\\b(?:also|as\\s+well|too|along\\s+with\\s+that|on\\s+top\\s+of\\s+that)\\b.{0,40}' +
      '\\b(?:nausea|nauseous|vomit\\w*|sweat\\w*|dizz\\w*|fever|chills?|breathless\\w*|' +
      'short\\s+of\\s+breath|palpitations?|tired\\w*|weak\\w*|cough\\w*|headaches?|rash)\\b' +
      "|\\bi(?:'ve| have)\\s+(?:also\\s+)?been\\s+(?:feeling\\s+)?" +
      '(?:sick|nauseous|dizzy|sweaty|feverish|breathless|short\\s+of\\s+breath)\\b' +
      '|\\bno\\s+(?:other\\s+symptoms|nausea|fever|vomiting)\\b',
    IC,
  )],
  ['pmh', new JRegex(
    '\\b(?:high\\s+blood\\s+pressure|high\\s+cholesterol|heart\\s+(?:attack|failure)|' +
      'stroke|kidney\\s+disease|thyroid)\\b' +
      "|\\bi(?:'m| am)\\s+(?:otherwise\\s+)?(?:healthy|fit|well)\\b" +
      '|\\bno(?:thing)?\\s+(?:medical\\s+)?(?:problems?|conditions?|history)\\b' +
      '|\\bnever\\s+been\\s+(?:ill|in\\s+hospital|to\\s+hospital)\\b' +
      '|\\bmy\\s+(?:gp|doctor)\\s+(?:said|told\\s+me|put\\s+me\\s+on)\\b',
    IC,
  )],
  ['medications', new JRegex(
    '\\b(?:lisinopril|amlodipine|omeprazole|atorvastatin|simvastatin|ramipril|bisoprolol|' +
      'salbutamol|levothyroxine|warfarin|paracetamol|ibuprofen|antacids?|painkillers?)\\b' +
      "|\\bi\\s+don'?t\\s+take\\s+(?:any|anything|medication)\\b" +
      '|\\bno\\s+(?:regular\\s+)?(?:medications?|medicines?|tablets?|pills?)\\b' +
      '|\\bjust\\s+(?:the\\s+)?(?:one\\s+)?(?:tablet|pill|inhaler)\\b' +
      '|\\bover\\s+the\\s+counter\\b' +
      '|\\b(?:twice|once|three\\s+times)\\s+a\\s+day\\b',
    IC,
  )],
  ['allergies', new JRegex(
    '\\bno\\s+allergies\\b' +
      "|\\bi(?:'m| am)\\s+not\\s+allergic\\b" +
      '|\\bnone\\s+that\\s+i\\s+know\\s+of\\b' +
      '|\\bcomes?\\s+out\\s+in\\s+(?:a\\s+)?rash\\b',
    IC,
  )],
  ['smoking', new JRegex(
    '\\b(?:pack|packs|\\d+\\s+cigarettes?)\\s+a\\s+day\\b' +
      '|\\b(?:quit|gave\\s+up|stopped)\\s+(?:smoking|years\\s+ago)\\b' +
      '|\\bnever\\s+smoked\\b' +
      '|\\bsocial\\s+smoker\\b',
    IC,
  )],
  ['alcohol', new JRegex(
    '\\bi\\s+(?:drink|have)\\b.{0,25}\\b(?:beer|wine|pints?|glasses?|drinks?|spirits?)\\b' +
      '|\\b(?:a\\s+couple\\s+of|one\\s+or\\s+two|two\\s+or\\s+three)\\s+' +
      '(?:beers?|wines?|pints?|glasses?|drinks?)\\b' +
      '|\\bonly\\s+(?:socially|at\\s+weekends|on\\s+weekends)\\b' +
      "|\\bi\\s+don'?t\\s+drink\\b" +
      '|\\bteetotal\\b',
    IC,
  )],
  ['substances', new JRegex(
    "\\bi\\s+don'?t\\s+(?:use|touch|do)\\s+(?:drugs|anything)\\b" +
      '|\\bnever\\s+(?:used|taken)\\s+drugs\\b',
    IC,
  )],
  ['living_work', new JRegex(
    "\\bi(?:'m| am)\\s+(?:retired|unemployed|a\\s+student|self\\s*-?\\s*employed)\\b" +
      '|\\bi\\s+live\\s+(?:alone|with|at)\\b' +
      '|\\bi\\s+work\\s+(?:as|in|at|for)\\b' +
      '|\\bmy\\s+(?:children|kids|son|daughter|family)\\s+(?:live|help|are)\\b' +
      '|\\bon\\s+my\\s+own\\b',
    IC,
  )],
  ['family_hx', new JRegex(
    '\\bruns?\\s+in\\s+(?:the|my)\\s+family\\b' +
      '|\\bmy\\s+(?:mum|mom|dad|mother|father|brother|sister|gran|grandmother|grandfather)\\b' +
      '.{0,40}\\b(?:had|has|died|passed|got|diagnosed)\\b' +
      '|\\bno(?:body|\\s+one)\\s+in\\s+(?:the|my)\\s+family\\b' +
      '|\\bnothing\\s+(?:like\\s+that\\s+)?in\\s+(?:the|my)\\s+family\\b',
    IC,
  )],
  ['ideas', new JRegex(
    "\\b(?:maybe|perhaps|could)\\s+it(?:'s| is|\\s+be)\\b" +
      '|\\bi\\s+(?:reckon|assumed|figured|googled)\\b' +
      '|\\bi\\s+(?:have\\s+)?no\\s+idea\\s+what\\b' +
      '|\\bmy\\s+(?:wife|husband|friend|mum|mom)\\s+(?:thinks?|said)\\b',
    IC,
  )],
  ['concerns', new JRegex(
    '\\bis\\s+it\\s+(?:serious|cancer|my\\s+heart|dangerous|something\\s+bad)\\b' +
      '|\\bi\\s+keep\\s+thinking\\b' +
      '|\\bit\\s+(?:frightens|scares)\\s+me\\b' +
      '|\\bam\\s+i\\s+(?:going\\s+to\\s+be\\s+)?(?:ok|okay|alright|dying)\\b',
    IC,
  )],
  ['expectations', new JRegex(
    '\\bi\\s+(?:just\\s+)?(?:wanted|would\\s+like|was\\s+after)\\b' +
      '|\\bcan\\s+you\\s+(?:give|do|check|test|refer|prescribe)\\b' +
      '|\\bdo\\s+i\\s+need\\s+(?:a|an|any)\\b' +
      '|\\bi\\s+was\\s+told\\s+to\\s+come\\b',
    IC,
  )],
])

/** True when the patient's turn supplies this domain's information (ported or extra rules). */
function patientEvidence(key: string, text: string): boolean {
  if (InterviewRules.patientDomainEvidence(key, text)) return true
  const extra = EXTRA_PATIENT_EVIDENCE.get(key)
  if (extra == null) return false
  const value = InterviewRules.normalizeTranscript(text)
  return value.length > 0 && extra.containsMatchIn(value)
}

/** Grade one learner turn against one domain. */
function learnerSource(key: string, text: string, keywords: readonly string[] = []): CoverageSource {
  switch (InterviewRules.studentDomainStrength(key, text, keywords)) {
    case MatchStrength.STRONG: return CoverageSource.LEARNER_STRONG
    case MatchStrength.WEAK: return CoverageSource.LEARNER_WEAK
    case MatchStrength.NONE: return CoverageSource.NONE
  }
}

const WS_RUN = new JRegex('\\s+')

/** Trim a transcript line to one checklist row, cutting at a word boundary. */
function shortQuote(text: string, limit = 90): string {
  const clean = WS_RUN.replace(ktTrim(text), ' ')
  if (clean.length <= limit) return clean
  // Kotlin `take(n)` rejects a negative count.
  if (limit < 0) throw new Error(`Requested character count ${limit} is less than zero.`)
  const cut = clean.slice(0, limit)
  const lastSpace = cut.lastIndexOf(' ')
  return ktTrimEnd(lastSpace > Math.trunc(limit / 2) ? cut.slice(0, lastSpace) : cut) + '…'
}

/** Kotlin `String.trimEnd()` (Char.isWhitespace). */
function ktTrimEnd(s: string): string {
  const t = ktTrim('x' + s)
  return t.slice(1)
}

export const CoverageSignals = {
  OPENING_STALE_AFTER_LEARNER_TURNS,
  EXTRA_PATIENT_EVIDENCE,
  patientEvidence,
  learnerSource,
  shortQuote,
}
