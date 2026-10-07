// Port of analysis/InterviewRules.kt (Android HEAD fbb2da4e; unchanged since a39adacf).
// Shared deterministic text rules for clinical-history navigation. No network or model calls.
import { ktTrim } from '@/lib/kt'
import { JRegex } from './JRegex'

/** How confidently one learner turn matched a history domain. See [InterviewRules.studentDomainStrength]. */
export const MatchStrength = { NONE: 'NONE', WEAK: 'WEAK', STRONG: 'STRONG' } as const
export type MatchStrength = (typeof MatchStrength)[keyof typeof MatchStrength]

const IC = { ignoreCase: true }

const NEGATION_RE = new JRegex(
  "\\b(no|not|never|don'?t|doesn'?t|didn'?t|without|deny|denies|denied)\\b[^.!?]{0,30}$",
)

const QUESTION_START_RE = new JRegex(
  '(?:^|[.!?]\\s*)(?:what|when|where|which|who|why|how|any|no|do|does|did|have|has|had|' +
    'are|is|was|were|can|could|would|will|may|tell|describe|show|rate)\\b',
)

const PUNCTUATION_RE = new JRegex('[,;:()\\[\\]"]+')
const MEDITATION_RE = new JRegex('\\b(take|taking|on|any|regular|regularly)\\s+meditations?\\b')
const ENERGIES_RE = new JRegex('\\b(any|known|drug|medicine|medication)\\s+energies\\b')
const WHITESPACE_RE = new JRegex('\\s+')
const SO_YOU_RE = new JRegex('(?:^|\\bso\\s+)you\\b')
const YOUR_START_RE = new JRegex('^your\\b')
const LOWER_ALPHA_RUN_RE = new JRegex('[a-z]+')

/** Return stable, case-folded text while preserving sentence boundaries. */
function normalizeTranscript(text: string | null | undefined): string {
  let value = (text ?? '').normalize('NFKC')
  value = value.split('’').join("'").split('‘').join("'").split('`').join("'")
  value = value.split('–').join('-').split('—').join('-')
  value = value.toLowerCase()
  value = PUNCTUATION_RE.replace(value, ' ')
  // Conservative, context-bound ASR repairs.
  value = MEDITATION_RE.replace(value, (m) => `${m.groupValues[1]} medication`)
  value = ENERGIES_RE.replace(value, (m) => `${m.groupValues[1]} allergies`)
  value = ktTrim(WHITESPACE_RE.replace(value, ' '))
  return value
}

/** Boundary-light substring matching with optional negation filtering. */
function kwHit(text: string, keyword: string, respectNegation = true): boolean {
  if (text.length === 0 || keyword.length === 0) return false
  let from = 0
  for (;;) {
    const at = text.indexOf(keyword, from)
    if (at < 0) return false
    if (!respectNegation) return true
    const preceding = text.substring(Math.max(0, at - 40), at)
    if (!NEGATION_RE.containsMatchIn(preceding)) return true
    from = at + keyword.length
  }
}

function looksLikeStudentQuestion(text: string): boolean {
  return text.includes('?') ||
    QUESTION_START_RE.containsMatchIn(text) ||
    SO_YOU_RE.containsMatchIn(text) ||
    YOUR_START_RE.containsMatchIn(text)
}

/** Match a learner's clinical intent without rejecting negative questions. */
function studentKeywordHit(text: string, keyword: string): boolean {
  if (text.length === 0 || keyword.length === 0) return false
  return looksLikeStudentQuestion(text)
    ? kwHit(text, keyword, false)
    : kwHit(text, keyword, true)
}

/** Constrained fuzzy token match for long, distinctive ASR anchors only. */
function nearTerm(text: string, terms: readonly string[], threshold = 0.82): boolean {
  const tokens = LOWER_ALPHA_RUN_RE.findAll(text).map((m) => m.value)
  for (const term of terms) {
    if (text.includes(term)) return true
    if (term.length < 6) continue
    for (const token of tokens) {
      if (token.length < 5 || token[0] !== term[0] || Math.abs(token.length - term.length) > 2) continue
      if (similarityRatio(token, term) >= threshold) return true
    }
  }
  return false
}

/** Equivalent of difflib.SequenceMatcher(None, a, b).ratio(): 2*M / (len(a)+len(b)). */
function similarityRatio(a: string, b: string): number {
  const matches = matchingBlocksLength(a, b)
  const total = a.length + b.length
  return total === 0 ? 1.0 : (2.0 * matches) / total
}

function matchingBlocksLength(a: string, b: string): number {
  if (a.length === 0 || b.length === 0) return 0
  const [start, len] = longestMatch(a, 0, a.length, b, 0, b.length)
  if (len === 0) return 0
  let total = len
  total += matchingBlocksLength(a.substring(0, start[0]), b.substring(0, start[1]))
  total += matchingBlocksLength(a.substring(start[0] + len), b.substring(start[1] + len))
  return total
}

function longestMatch(a: string, aLo: number, aHi: number, b: string, bLo: number, bHi: number): [[number, number], number] {
  let bestI = aLo
  let bestJ = bLo
  let bestSize = 0
  let j2len = new Map<number, number>()
  for (let i = aLo; i < aHi; i++) {
    const newJ2Len = new Map<number, number>()
    for (let j = bLo; j < bHi; j++) {
      if (a[i] === b[j]) {
        const k = (j2len.get(j - 1) ?? 0) + 1
        newJ2Len.set(j, k)
        if (k > bestSize) {
          bestI = i - k + 1
          bestJ = j - k + 1
          bestSize = k
        }
      }
    }
    j2len = newJ2Len
  }
  return [[bestI, bestJ], bestSize]
}

// Strong intent patterns deliberately require a phrase or a pair of clinical anchors.
const DOMAIN_PATTERNS: ReadonlyMap<string, JRegex> = new Map<string, JRegex>([
  ['opening', new JRegex(
    "\\bwhat(?:'s)?(?:\\s+\\w+){0,3}\\s+(?:brings|brought)\\s+you\\b" +
      "|\\bwhat(?:'s|\\s+has|\\s+is)?\\s+brought\\s+you\\s+(?:in|here)\\b" +
      '|\\bhow\\s+(?:can|may|could)\\s+i\\s+help\\s+you\\b' +
      '|\\bwhat\\s+can\\s+i\\s+do\\s+for\\s+you\\b' +
      '|\\bwhat(?:\\s+\\w+){0,3}\\s+seems\\s+to\\s+be\\s+(?:the\\s+)?(?:main\\s+)?(?:problem|matter)\\b' +
      '|\\btell\\s+me.{0,25}\\b(?:brought\\s+you|going\\s+on|problem|symptoms?)\\b' +
      '|\\breason.{0,18}\\b(?:visit|came|come|here)\\b',
    IC,
  )],
  ['onset_duration', new JRegex(
    '\\bhow\\s+long\\b' +
      '|\\bfor\\s+how\\s+many\\s+(?:hours?|days?|weeks?|months?|years?)\\b' +
      '|\\bwhen\\b.{0,30}\\b(?:did|has|have|does|was|were|start|begin|began|occur|happen|first|notice)\\b' +
      '|\\bsince\\s+when\\b' +
      '|\\bfirst.{0,18}\\b(?:notice|feel|occur|happen|start|begin|began)\\b' +
      '|\\b(?:come|came)\\s+on\\b' +
      '|\\b(?:sudden|suddenly|gradual|gradually).{0,18}\\b(?:start|begin|onset|come|came)\\b' +
      '|\\bduration\\b',
    IC,
  )],
  ['location', new JRegex(
    '\\bwhere(?:\\s+exactly)?\\b.{0,25}\\b(?:pain|hurt|ache|feel|located|discomfort|symptom)\\b' +
      '|\\b(?:show|point).{0,18}\\bwhere\\b' +
      '|\\bwhich\\s+(?:part|side|area)\\b',
    IC,
  )],
  ['character', new JRegex(
    '\\bdescribe\\b.{0,25}\\b(?:pain|ache|discomfort|feeling|sensation|it)\\b' +
      '|\\bwhat.{0,18}\\b(?:feel|feels|feeling)\\s+like\\b' +
      '|\\bwhat\\s+(?:kind|type|sort|quality).{0,18}\\b(?:pain|ache|discomfort|sensation|it)\\b' +
      '|\\bis\\s+it.{0,12}\\b(?:sharp|dull|burning|stabbing|throbbing|crushing|squeezing|tight)\\b' +
      '|\\b(?:is|does).{0,18}\\b(?:pain|it).{0,12}\\b(?:sharp|dull|burning|stabbing|throbbing|crushing|squeezing|tight|throb)\\w*\\b' +
      '|\\b(?:pain|it).{0,12}\\b(?:sharp|dull|burning|stabbing|throbbing|crushing|squeezing|tight|throb)\\w*\\b' +
      '|\\b(?:sharp|dull|burning|stabbing|throbbing|crushing|squeezing|pressure|tightness)\\b' +
      '.{0,15}\\b(?:pain|sensation|feeling|chest|it)\\b',
    IC,
  )],
  ['severity', new JRegex(
    '\\b(?:scale|rate|score|level).{0,20}\\b(?:pain|it|this|discomfort|symptom|severity)\\b' +
      '|\\b(?:zero|one|1)\\s*(?:to|through|-)\\s*(?:ten|10)\\b' +
      '|\\b(?:out\\s+of|over)\\s+(?:ten|10)\\b' +
      '|\\bten\\s+being\\s+(?:the\\s+)?worst\\b' +
      '|\\bhow\\s+(?:bad|severe|intense|painful)\\b',
    IC,
  )],
  ['radiation', new JRegex(
    '\\b(?:radiat\\w*|spread|travel|move|go)\\b.{0,25}\\b(?:anywhere|else|arm|back|jaw|neck|shoulder)\\b' +
      '|\\b(?:anywhere|arm|back|jaw|neck|shoulder)\\b.{0,18}\\b(?:spread|travel|move|go)\\b',
    IC,
  )],
  ['aggravating', new JRegex(
    '\\b(?:make|makes|making).{0,22}\\b(?:worse|bad)\\b' +
      '|\\b(?:worsen|aggravat\\w*|trigger|bring\\s+it\\s+on)\\b' +
      '|\\bworse\\s+(?:when|with|after|during|on)\\b' +
      '|\\bwhat.{0,18}\\bmakes?\\s+it\\s+worse\\b',
    IC,
  )],
  ['relieving', new JRegex(
    '\\b(?:make|makes|making).{0,22}\\b(?:better|easier)\\b' +
      '|\\b(?:reliev\\w*|ease\\w*|improv\\w*).{0,18}\\b(?:it|pain|symptoms?)?\\b' +
      '|\\bbetter\\s+(?:when|with|after|during|on)\\b' +
      '|\\b(?:anything|what).{0,18}\\bhelp(?:s|ed)?\\b' +
      '|\\bdoes.{0,22}\\bhelp(?:s|ed)?\\b' +
      '|\\b(?:rest|medicine|medication|tablet|pill).{0,12}\\b(?:help|ease|better|reliev)\\w*\\b',
    IC,
  )],
  ['aggravating_relieving', new JRegex(
    '\\b(?:make|makes|making).{0,22}\\b(?:better|worse|easier)\\b' +
      '|\\b(?:worsen|aggravat\\w*|trigger|reliev\\w*|ease\\w*|improv\\w*)\\b' +
      '|\\b(?:anything|what).{0,18}\\bhelp(?:s|ed)?\\b',
    IC,
  )],
  ['progression', new JRegex(
    '\\b(?:getting|becoming).{0,10}\\b(?:worse|better|more|less)\\b' +
      '|\\b(?:constant|intermittent|continuous)\\b' +
      '|\\b(?:come|comes|coming)\\s+and\\s+go\\b' +
      '|\\b(?:on\\s+and\\s+off|all\\s+the\\s+time|how\\s+often)\\b' +
      '|\\bchanged?.{0,18}\\b(?:since|over\\s+time)\\b',
    IC,
  )],
  ['associated_symptoms', new JRegex(
    '\\bany\\s+(?:other|else|additional)\\s+(?:symptoms?|problems?|issues?|complaints?|discomforts?)\\b' +
      '|\\banything\\s+else\\b' +
      '|\\balong\\s+with\\b' +
      '|\\bat\\s+the\\s+same\\s+time\\b' +
      '|\\balso\\s+(?:notice\\w*|feel|felt|experience\\w*|have|had)\\b' +
      '|\\b(?:any|have\\s+you\\s+had|do\\s+you\\s+have).{0,12}' +
      '\\b(?:nausea|vomit\\w*|sweat\\w*|dizz\\w*|fever|breathless\\w*|shortness\\s+of\\s+breath|palpitations?)\\b',
    IC,
  )],
  ['pmh', new JRegex(
    '\\b(?:past|previous|medical|health).{0,12}\\b(?:history|conditions?|problems?|issues?)\\b' +
      '|\\b(?:have|has|had|were|was|ever|you).{0,20}\\bdiagnos\\w*\\b' +
      '|\\botherwise\\s+(?:fit|healthy|well)\\b' +
      '|\\b(?:any|ever\\s+had|previous).{0,15}\\b(?:operations?|surger\\w*|hospital\\s+stays?|hospitali[sz]\\w*)\\b',
    IC,
  )],
  ['medications', new JRegex(
    '\\b(?:take|taking|use|using|on|prescribed).{0,18}\\b(?:medications?|medicines?|tablets?|pills?|prescriptions?|inhalers?|supplements?)\\b' +
      '|\\b(?:medications?|medicines?|tablets?|pills?|prescriptions?|inhalers?|supplements?).{0,18}\\b(?:take|taking|use|using|regular|currently|daily)\\b' +
      '|\\btake\\s+anything\\s+(?:regular|regularly|daily)\\b' +
      '|\\bon\\s+anything\\s+(?:regular|regularly|at\\s+the\\s+moment|currently)\\b',
    IC,
  )],
  ['allergies', new JRegex(
    '\\ballerg\\w*\\b' +
      '|\\b(?:reactions?|react|sensitive|sensitivity|intoleran\\w*).{0,18}\\b(?:medicines?|medications?|drugs?|antibiotics?|penicillin)\\b' +
      '|\\b(?:medicines?|medications?|drugs?|antibiotics?|penicillin).{0,18}\\b(?:reactions?|react|sensitive|sensitivity|intoleran\\w*)\\b',
    IC,
  )],
  ['smoking', new JRegex('\\b(?:smoke|smoking|smoker|cigarettes?|tobacco|vape|vaping)\\b', IC)],
  ['alcohol', new JRegex(
    '\\b(?:alcohol|beer|wine|spirits?|units?\\s+(?:a|per)\\s+week)\\b' +
      '|\\b(?:drink|drinking).{0,12}\\b(?:alcohol|beer|wine|spirits?)\\b',
    IC,
  )],
  ['substances', new JRegex(
    '\\b(?:recreational|illicit|street).{0,10}\\bdrugs?\\b' +
      '|\\b(?:cannabis|marijuana|cocaine|heroin)\\b',
    IC,
  )],
  ['living_work', new JRegex(
    '\\bwho\\s+do\\s+you\\s+live\\s+with\\b' +
      '|\\bdo\\s+you\\s+live\\s+(?:alone|with)\\b' +
      '|\\b(?:what|which).{0,10}\\b(?:work|job|occupation|line\\s+of\\s+work)\\b' +
      '|\\bwhat\\s+do\\s+you\\s+do\\s+for\\s+(?:work|a\\s+living)\\b',
    IC,
  )],
  ['family_hx', new JRegex(
    '\\bfamily\\s+history\\b' +
      '|\\brun(?:s)?\\s+in\\s+(?:your|the)\\s+family\\b' +
      '|\\b(?:mother|father|parent|brother|sister|sibling|relative|family).{0,28}' +
      '\\b(?:disease|condition|illness|cancer|diabetes|heart|stroke|died|diagnos\\w*)\\b' +
      '|\\banyone\\s+in\\s+your\\s+family\\b',
    IC,
  )],
  ['social_hx', new JRegex(
    '\\b(?:smoke|smoking|alcohol|cigarettes?|tobacco|vape)\\b' +
      '|\\bwho\\s+do\\s+you\\s+live\\s+with\\b' +
      '|\\bwhat\\s+do\\s+you\\s+do\\s+for\\s+(?:work|a\\s+living)\\b',
    IC,
  )],
  ['ideas', new JRegex(
    '\\bwhat\\s+do\\s+you\\s+think\\b.{0,28}\\b(?:caus\\w*|going\\s+on|might\\s+be)\\b' +
      '|\\bany\\s+idea.{0,20}\\b(?:caus\\w*|might\\s+be|going\\s+on)\\b',
    IC,
  )],
  ['concerns', new JRegex(
    '\\b(?:anything|what).{0,18}\\b(?:worried|worry|concerned|concerns?|afraid|scared)\\b' +
      '|\\bwhat\\s+worries\\s+you\\b',
    IC,
  )],
  ['expectations', new JRegex(
    '\\bwhat\\s+(?:were|are)\\s+you\\s+hoping\\b' +
      '|\\bwhat\\s+would\\s+you\\s+like\\b' +
      '|\\bhow\\s+can\\s+(?:we|i)\\s+help\\s+today\\b',
    IC,
  )],
  ['summary_closing', new JRegex(
    "\\b(?:summari[sz]e|to\\s+sum\\s+up|recap|let\\s+me\\s+make\\s+sure|so\\s+far\\s+you(?:'ve|\\s+have)\\s+told\\s+me)\\b" +
      '|\\bbefore\\s+we\\s+finish\\b.{0,25}\\banything\\s+else\\b',
    IC,
  )],
])

const FUZZY_TERMS: ReadonlyMap<string, readonly string[]> = new Map<string, readonly string[]>([
  ['radiation', ['radiate', 'radiating', 'radiation']],
  ['severity', ['severity', 'intensity']],
  ['pmh', ['diagnosed', 'condition', 'operation', 'hospitalised', 'hospitalized']],
  ['medications', ['medication', 'medicine', 'prescription', 'supplement']],
  ['allergies', ['allergy', 'allergies', 'allergic', 'sensitivity']],
  ['smoking', ['smoking', 'cigarette', 'tobacco']],
  ['family_hx', ['family', 'relative']],
])

// Collision guards (compiled per call in Kotlin; compiled once here, same patterns).
const GUARD_ALCOHOL_EVERYDAY = new JRegex('\\b(?:coffee|tea|water|juice)\\b')
const GUARD_ALCOHOL_REAL = new JRegex('\\b(?:alcohol|beer|wine|spirits?)\\b')
const GUARD_MEDS_REACTION = new JRegex('\\b(?:reactions?|allerg\\w*|sensitive|sensitivity)\\b')
const GUARD_MEDS_TAKING = new JRegex('\\b(?:take|taking|use|using|on|regular|current)\\b')
const GUARD_CHAR_WORK = new JRegex('\\bpressure\\s+at\\s+work\\b')
const GUARD_CHAR_CLINICAL = new JRegex('\\b(?:pain|chest|symptom|discomfort)\\b')
const GUARD_PMH_EXPLAIN = new JRegex('\\b(?:explain|discuss)\\s+(?:the\\s+)?diagnosis\\b')
const GUARD_PMH_PERSONAL = new JRegex('\\b(?:you|your|ever|history)\\b')

/** Return whether a learner turn confidently covers one history domain. */
function studentDomainHit(key: string, text: string, keywords: readonly string[] = []): boolean {
  return studentDomainStrength(key, text, keywords) !== MatchStrength.NONE
}

/**
 * Android-only refinement of [studentDomainHit]: STRONG when a full intent phrase fired, WEAK
 * when only a bare keyword or a fuzzy ASR-tolerant term matched.
 */
function studentDomainStrength(key: string, text: string, keywords: readonly string[] = []): MatchStrength {
  const value = normalizeTranscript(text)
  if (value.length === 0) return MatchStrength.NONE

  if (key === 'alcohol' && GUARD_ALCOHOL_EVERYDAY.containsMatchIn(value) &&
    !GUARD_ALCOHOL_REAL.containsMatchIn(value)) return MatchStrength.NONE
  if (key === 'medications' && GUARD_MEDS_REACTION.containsMatchIn(value) &&
    !GUARD_MEDS_TAKING.containsMatchIn(value)) return MatchStrength.NONE
  if (key === 'character' && GUARD_CHAR_WORK.containsMatchIn(value) &&
    !GUARD_CHAR_CLINICAL.containsMatchIn(value)) return MatchStrength.NONE
  if (key === 'pmh' && GUARD_PMH_EXPLAIN.containsMatchIn(value) &&
    !GUARD_PMH_PERSONAL.containsMatchIn(value)) return MatchStrength.NONE

  const pattern = DOMAIN_PATTERNS.get(key)
  if (pattern != null && pattern.containsMatchIn(value)) {
    if (looksLikeStudentQuestion(value) || !NEGATION_RE.containsMatchIn(value)) return MatchStrength.STRONG
  }
  if (keywords.some((it) => it.length > 0 && studentKeywordHit(value, normalizeTranscript(it)))) return MatchStrength.WEAK
  const fuzzy = looksLikeStudentQuestion(value) &&
    FUZZY_TERMS.has(key) &&
    nearTerm(value, FUZZY_TERMS.get(key)!)
  return fuzzy ? MatchStrength.WEAK : MatchStrength.NONE
}

// A patient can provide strong evidence even when the learner's ASR transcript is corrupt.
const PATIENT_EVIDENCE_PATTERNS: ReadonlyMap<string, JRegex> = new Map<string, JRegex>([
  ['onset_duration', new JRegex(
    '\\b(?:started|began|came\\s+on|since|for\\s+(?:about\\s+)?(?:a|one|two|three|few|several|\\d+)\\s+' +
      '(?:hours?|days?|weeks?|months?|years?))\\b',
    IC,
  )],
  ['location', new JRegex(
    '\\b(?:in|on|around)\\s+my\\s+(?:chest|abdomen|stomach|head|back|arm|leg|side|neck|throat)\\b' +
      '|\\bright\\s+here\\b',
    IC,
  )],
  ['character', new JRegex(
    '\\b(?:sharp|dull|burning|stabbing|throbbing|crushing|squeezing|tightness|pressure)\\b',
    IC,
  )],
  ['severity', new JRegex(
    '\\b(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten)\\s*(?:out\\s+of|over)\\s*(?:10|ten)\\b',
    IC,
  )],
  ['radiation', DOMAIN_PATTERNS.get('radiation')!],
  ['aggravating', new JRegex('\\b(?:worse|triggered|brought\\s+on)\\s+(?:when|with|after|by)\\b', IC)],
  ['relieving', new JRegex('\\b(?:better|eases?|helps?|relieved)\\s+(?:when|with|after|by)\\b|\\brest\\s+helps\\b', IC)],
  ['progression', DOMAIN_PATTERNS.get('progression')!],
  ['pmh', new JRegex(
    "\\b(?:diagnosed\\s+with|i\\s+have|i've\\s+got|had\\s+(?:an?\\s+)?operation|" +
      'never\\s+had\\s+(?:an?\\s+)?operation|hospitali[sz]ed|diabetes|hypertension|asthma|copd)\\b',
    IC,
  )],
  ['medications', new JRegex(
    "\\b(?:i\\s+(?:take|use)|i'm\\s+on|i\\s+am\\s+on|prescribed|metformin|aspirin|insulin|statin|inhaler)\\b",
    IC,
  )],
  ['allergies', new JRegex(
    '\\b(?:no\\s+known\\s+(?:drug\\s+)?allergies|not\\s+allergic|allergic\\s+to|allergy\\s+to|' +
      'reaction\\s+to\\s+(?:penicillin|medicine|medication|antibiotic))\\b',
    IC,
  )],
  ['smoking', new JRegex(
    "\\b(?:i\\s+(?:do\\s+not|don't|never|used\\s+to)?\\s*smoke|smoker|cigarettes?\\s+(?:a|per)\\s+day|vape)\\b",
    IC,
  )],
  ['alcohol', new JRegex(
    "\\b(?:i\\s+(?:do\\s+not|don't|never)?\\s*drink\\s+(?:alcohol|beer|wine)|" +
      'beer|wine|units?\\s+(?:a|per)\\s+week)\\b',
    IC,
  )],
  ['substances', new JRegex('\\b(?:cannabis|marijuana|cocaine|heroin|recreational\\s+drugs?)\\b', IC)],
  ['living_work', new JRegex('\\bi\\s+(?:live|work)\\b|\\bmy\\s+(?:job|work|husband|wife|partner)\\b', IC)],
  ['family_hx', new JRegex(
    '\\b(?:my\\s+(?:mother|father|parent|brother|sister)|family).{0,30}' +
      '\\b(?:disease|condition|cancer|diabetes|heart|stroke|died|diagnos\\w*)\\b',
    IC,
  )],
  ['ideas', new JRegex('\\bi\\s+(?:think|thought)\\b|\\bi\\s+wonder(?:ed|ing)?\\b', IC)],
  ['concerns', new JRegex('\\b(?:worried|scared|afraid|concerned|anxious)\\b', IC)],
  ['expectations', new JRegex('\\bi\\s+(?:was\\s+)?hoping\\b|\\bi\\s+(?:want|need)\\b', IC)],
])

function patientDomainEvidence(key: string, text: string): boolean {
  const value = normalizeTranscript(text)
  const pattern = PATIENT_EVIDENCE_PATTERNS.get(key)
  if (pattern == null) return false
  return value.length > 0 && pattern.containsMatchIn(value)
}

export const InterviewRules = {
  DOMAIN_PATTERNS,
  FUZZY_TERMS,
  PATIENT_EVIDENCE_PATTERNS,
  normalizeTranscript,
  kwHit,
  studentKeywordHit,
  studentDomainHit,
  studentDomainStrength,
  patientDomainEvidence,
}
