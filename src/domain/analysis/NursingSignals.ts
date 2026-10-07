// Port of analysis/NursingSignals.kt (unchanged a39adacf → HEAD). Deterministic, transcript-only
// checks for a nursing session — no LLM involved.
//
// Regex translation (java.util.regex → JS, no `u` flag): `\b`, `\w`, `\W`, `\d` are ASCII in both
// (JDK 19+ semantics; see the port notes for the JDK<19/ICU `\b` caveat, which only differs when a
// non-ASCII letter touches a match). `IGNORE_CASE` without UNICODE_CASE → JS `i` without `u` (both
// fold ASCII only for these ASCII patterns). Java's non-MULTILINE `$` also matches before a final
// line terminator, spelled out explicitly where used. Kotlin `lowercase()` = JS toLowerCase().
import { intDiv, ktTrim } from '@/lib/kt'

export interface NursingSignalsCheck {
  id: string
  label: string
  passed: boolean
  detail: string
  tip: string
}

export interface NursingSignalsJargonHit { term: string; plain: string; count: number }

export class NursingSignalsResult {
  constructor(
    readonly checks: NursingSignalsCheck[],
    readonly jargon: NursingSignalsJargonHit[],
    /** Apology / hedge words and how often the learner used each. */
    readonly softeners: Map<string, number>,
    readonly learnerWords: number,
    readonly counterpartWords: number,
  ) {}

  /** Share of the spoken words that were the learner's, 0..1; null when nobody spoke. */
  get talkShare(): number | null {
    const total = this.learnerWords + this.counterpartWords
    return total > 0 ? this.learnerWords / total : null
  }

  get passedCount(): number {
    return this.checks.filter((it) => it.passed).length
  }
}

// Family / counterpart constants duplicated from NursingTrack to avoid an import cycle
// (NursingTrack imports NursingSignals); values are asserted equal in NursingTrack.test.ts.
const FAMILY_OET = 'OET role-play'
const FAMILY_HANDOVER = 'Handover & escalation'
const FAMILY_SPEAK_UP = 'Speak up for safety'
const FAMILY_INTERVIEW = 'Job interview'

/** Counterparts a nurse talks to in lay language. */
const LAY_COUNTERPARTS: ReadonlySet<string> = new Set(['patient', 'relative'])

/** Counterparts a nurse talks to as a colleague. */
const CLINICIAN_COUNTERPARTS: ReadonlySet<string> = new Set(['physician', 'nurse', 'pharmacist'])

/** Transcript roles that are the learner's own speech (app and desktop conventions). */
const LEARNER_ROLES: ReadonlySet<string> = new Set(['user', 'learner', 'doctor', 'nurse', 'candidate', 'you'])

function isLearnerRole(role: string): boolean {
  return LEARNER_ROLES.has(ktTrim(role).toLowerCase())
}

/** Terms a patient or relative is unlikely to understand, with the plain-English phrase. */
const JARGON: ReadonlyArray<readonly [RegExp, string]> = ([
  ['NPO', 'nothing to eat or drink'],
  ['PRN', 'only when you need it'],
  ['void|voiding|voided', 'pass urine (pee)'],
  ['ambulate|ambulating|ambulation', 'walk / get up and walk'],
  ['mobili[sz]e|mobili[sz]ing|mobili[sz]ation', 'get up and move around'],
  ['hypertension|hypertensive', 'high blood pressure'],
  ['hypotension|hypotensive', 'low blood pressure'],
  ['hypoglyc(a)?emia|hypoglyc(a)?emic', 'low blood sugar'],
  ['hyperglyc(a)?emia|hyperglyc(a)?emic', 'high blood sugar'],
  ['subcutaneous(ly)?|sub-q|subcut', 'under the skin'],
  ['o?edema|o?edematous', 'swelling'],
  ['dyspn(o)?ea', 'shortness of breath'],
  ['analgesia|analgesics?', 'pain relief / painkillers'],
  ['anticoagulants?|anticoagulation', 'blood thinner'],
  ['antiemetics?', 'anti-sickness medicine'],
  ['b\\.?i\\.?d\\.?', 'twice a day'],
  ['t\\.?i\\.?d\\.?', 'three times a day'],
  ['q\\.?i\\.?d\\.?', 'four times a day'],
  ['vitals|vital signs', 'your checks (blood pressure, pulse, temperature)'],
  ['obs', 'your checks (blood pressure, pulse, temperature)'],
  ['sats|oxygen saturation', 'the oxygen level in your blood'],
  ['prognosis', 'what we expect to happen'],
  ['benign', 'not cancer'],
  ['malignant|malignancy', 'cancer'],
  ['contraindicated|contraindication', 'not safe to use with'],
  ['adverse (effects?|reactions?|events?)', 'side effects'],
  ['titrate|titrating|titration', 'adjust the dose step by step'],
  ['sputum', 'phlegm'],
  ['defecate|defecation', 'open your bowels (poo)'],
  ['micturition', 'passing urine'],
  ['renal', 'kidney'],
  ['hepatic', 'liver'],
  ['cardiac', 'heart'],
  ['myocardial infarction', 'heart attack'],
  ['cerebrovascular accident|CVA', 'stroke'],
  ['pyrexia|pyrexial|febrile', 'fever / a high temperature'],
  ['tachycardi(a|c)', 'a fast heart rate'],
  ['bradycardi(a|c)', 'a slow heart rate'],
  ['comorbidit(y|ies)', 'other health conditions'],
  ['DVT|deep vein thrombosis', 'a blood clot in the leg'],
  ['UTI', 'a bladder (urine) infection'],
  ['NSAIDs?', 'anti-inflammatory painkillers such as ibuprofen'],
  ['postprandial', 'after meals'],
  ['nil by mouth', 'nothing to eat or drink'],
  ['idiopathic', "we don't know the cause"],
  ['nosocomial', 'caught in hospital'],
  ['emesis', 'vomiting (being sick)'],
  ['pruritus', 'itching'],
  ['lesion', 'sore / patch / spot'],
  ['aspirat(e|ion)', 'breathe food or liquid into your lungs'],
  ['hemorrhage|haemorrhage', 'bleeding'],
  ['sutures', 'stitches'],
  ['incontinen(ce|t)', 'leaking urine (or bowel)'],
  ['dysphagia', 'difficulty swallowing'],
] as const).map(([pattern, plain]) => [new RegExp(`\\b(?:${pattern})\\b`, 'gi'), plain] as const)

/** Words that follow a term when the speaker is already explaining it. */
const EXPLAINED_AFTER = /^\W{0,3}(,[ \t\n\x0B\f\r]*)?(which means|that means|meaning|in other words|that is|i\.e\.|basically|or in plain|— |- )/i

/**
 * Java non-MULTILINE `$` (Pattern.Dollar): end of input, before a final line terminator, or before
 * a final "
" — but never between that "" and "
".
 */
const JAVA_END = '(?:$|(?=[\r\u0085\u2028\u2029]$)|(?<!\r)(?=\n$)|(?=\r\n$))'
const EXPLAINED_BEFORE = new RegExp(
  '(we call (it|this|that)|called|the medical (word|term) (for this )?is|doctors call (it|this))\\W{0,3}' + JAVA_END,
  'i',
)

/** Apology and hedge words a nurse overuses when speaking up in a second language. */
const SOFTENERS = [
  'sorry', 'maybe', 'just', 'i think', 'a little', 'a bit', 'kind of', 'sort of',
  'perhaps', "if it's okay", 'if possible', 'i guess',
]

/** Java `Regex.escape` (Pattern.quote) for use inside a JS pattern. */
const regexEscape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\\/-]/g, '\\$&')

// Java `\s` inside these patterns is ASCII whitespace; JS `\s` is wider, so it is spelled out.
const INTRODUCTION = new RegExp(
  "\\b(my name is|my name's|calling from|" +
    "(i'?m|i am|this is) [a-z]+,? (the|a|your|one of the) ([a-z]+ )?(nurses?|rn)\\b|" +
    "(i'?m|i am) (the|a|your|one of the) ([a-z]+ )?(nurses?|rn)\\b|" +
    "(i'?m|i am|this is) (?!a |an |the |it |that |just |really |very |not |so )[a-z]+ (from|on|calling)\\b)",
)
const TEACH_BACK = new RegExp(
  '(in your own words|tell me (back )?(what|how) you|show me how|can you show me|walk me through|' +
    'explain (it|that|this) back|repeat (it|that|this) back|tell me back|what will you do (if|when)|' +
    'what would you do (if|when)|just to (make sure|check) (i|that i) (explained|was clear)|' +
    "can you tell me what you('ll| will) (do|watch for|look out for))",
)
const CLOSED_UNDERSTANDING = /(do you understand|does that make sense|is that (clear|ok|okay)|got it\?)/
const EMPATHY = new RegExp(
  '(i (can )?(understand|see|hear) (that |how |why |you|this|it)|that must (be|feel)|' +
    "(it'?s|that'?s) (completely |totally |very |perfectly )?(normal|understandable|natural)|" +
    "i'?m (so |really |very )?sorry (to hear|that you|you'?re|for)|sounds (really |very |quite )?" +
    '(hard|difficult|stressful|frightening|scary|worrying|tough|overwhelming|frustrating)|' +
    'you (seem|sound) (worried|upset|anxious|frustrated|scared)|i can imagine|' +
    "(it'?s|that'?s) a lot to (take in|deal with|handle))",
)
const INVITE_QUESTIONS = new RegExp(
  "(any questions|what questions|anything (else )?you('d| would) like to (ask|know)|anything else i can|" +
    'is there anything (else )?(you|that)|questions (for me|about)|feel free to ask|do you have any (other )?(questions|concerns))',
)
const OPEN_PERSPECTIVE = new RegExp(
  '(what do you (know|understand|think)|what have you (been told|heard|read)|what (worries|concerns|scares|bothers) you|' +
    'how (are|do) you feel(ing)? about|tell me (more )?about|what are you (most )?(worried|concerned)|' +
    "what matters (most )?to you|what would you like|how has (this|it) been|what'?s your (biggest )?(worry|concern))",
)
const SIGNPOSTING = new RegExp(
  "(first(ly)?,? (i'?d|i would|let me|let'?s|we)|now (i'?d|i would|let me|let'?s)|next,? (i'?d|i would|let me|let'?s|we)|" +
    'before we (finish|go|end)|to (sum|summari[sz]e)|let me (just )?summari[sz]e|so,? to recap|' +
    "i'?d like to (talk|explain|go over|ask) (about|you)|moving on|let'?s (talk|move) (about|on))",
)
const PURPOSE = new RegExp(
  "(calling (about|because|regarding|to)|i'?m (calling|paging|ringing)|the reason (i'?m|for my) (calling|call)|" +
    "i'?m (worried|concerned)|my concern is|i have a concern|i need (you|to)|i'?d like to (report|escalate|discuss)|" +
    "(he|she|they)'?s? (deteriorating|getting worse)|i'?m not comfortable|urgent)",
)
const REQUEST = new RegExp(
  '(can you (please )?(come|see|review|assess|order|check|give|change|hold|stop|clarify|confirm|increase|decrease|call|look)|' +
    'could you (please )?(come|see|review|assess|order|check|give|change|hold|stop|clarify|confirm|increase|decrease|call|look)|' +
    "i need you to|i'?d like you to|would you (be able to |please )?(come|see|review|assess|order|check|give|change|hold|stop|clarify|confirm)|" +
    "i'?m (asking|requesting)|i('d| would) like (an?|to request)|please (come|review|see|reassess|hold)|" +
    'i need (an?|the) (order|review|reassignment|change)|can we (hold|stop|change|reassign|get))',
)
const READ_BACK = new RegExp(
  "(read (it |that |this )?back|let me repeat|let me confirm|to confirm|just to confirm|confirming|i'?ll repeat|" +
    "so that'?s|so you want|so,? to be clear|you'?d like me to|you want me to|is that correct|is that right)",
)
const URGENCY = new RegExp(
  '(right now|now\\b|right away|immediately|urgent(ly)?|as soon as possible|asap|stat\\b|within (the next )?\\d+|' +
    "within (the next )?(ten|fifteen|five|twenty|thirty) minutes|straight away|can'?t wait)",
)
const SAFETY_LANGUAGE = new RegExp(
  "(i'?m (really |very )?concerned|i am (really |very )?concerned|i'?m (really |very )?uncomfortable|" +
    "i am (really |very )?uncomfortable|safety (issue|concern|risk)|not safe|unsafe|i (don'?t|do not) feel (comfortable|safe)|" +
    "i need (you )?to stop|we need to stop|i can'?t give (this|that|it))",
)
const STAR_RESULT = new RegExp(
  '(as a result|the (result|outcome) was|in the end|resulted in|which led to|that led to|i learned|' +
    'i learnt|what i learned|the patient (was|recovered|went)|afterwards|since then)',
)
const ASKED_QUESTION = new RegExp(
  "(can i ask|could i ask|i('d| would) like to ask|may i ask|what (does|do|is|are|would|kind)|how (does|do|is|are|many|long)|" +
    'do you (have|offer)|is there|are there|\\?)',
)

const WORD = /[A-Za-z0-9']+/g

/** Kotlin `Regex.containsMatchIn` for a non-global JS regex. */
const contains = (re: RegExp, s: string): boolean => re.test(s)

function countMatches(re: RegExp, s: string): number {
  let n = 0
  for (const _ of s.matchAll(re)) n++
  return n
}

function wordCount(text: string): number {
  return countMatches(WORD, text)
}

function countPhrase(lower: string, phrase: string): number {
  return countMatches(new RegExp('\\b' + regexEscape(phrase) + '\\b', 'g'), lower)
}

function countWord(lower: string, word: string): number {
  return countMatches(new RegExp("(?<![\\w'])" + regexEscape(word) + "(?![\\w'])", 'g'), lower)
}

/** The counterpart a case omitted, inferred from its family (older cases predate the field). */
function inferCounterpart(taskFamily: string): string {
  switch (ktTrim(taskFamily)) {
    case FAMILY_HANDOVER:
    case FAMILY_SPEAK_UP: return 'physician'
    case FAMILY_INTERVIEW: return 'interviewer'
    default: return 'patient'
  }
}

function findUnexplainedJargon(learnerTurns: readonly string[]): NursingSignalsJargonHit[] {
  const counts = new Map<string, [string, number]>()
  for (const turn of learnerTurns) {
    for (const [regex, plainPhrase] of JARGON) {
      for (const match of turn.matchAll(regex)) {
        const first = match.index ?? 0
        const lastExclusive = first + match[0].length
        const beforeFull = turn.substring(0, first)
        const before = beforeFull.substring(Math.max(0, beforeFull.length - 40))
        const after = turn.substring(lastExclusive).substring(0, 30)
        if (contains(EXPLAINED_AFTER, after) || contains(EXPLAINED_BEFORE, before)) continue
        const term = match[0].toLowerCase()
        const [plain, n] = counts.get(term) ?? [plainPhrase, 0]
        counts.set(term, [plain, n + 1])
      }
    }
  }
  return [...counts.entries()].map(([term, v]) => ({ term, plain: v[0], count: v[1] }))
}

function analyze(
  transcript: ReadonlyArray<readonly [string, string]>,
  taskFamily: string,
  counterpart: string,
  urgency = '',
): NursingSignalsResult {
  const learnerTurns = transcript.filter((it) => isLearnerRole(it[0])).map((it) => ktTrim(it[1])).filter((it) => it.length > 0)
  const counterpartTurns = transcript.filter((it) => !isLearnerRole(it[0])).map((it) => ktTrim(it[1])).filter((it) => it.length > 0)
  const learnerText = learnerTurns.join(' \n ')
  const lower = learnerText.toLowerCase()
  const opening = learnerTurns.slice(0, 2).join(' ').toLowerCase()
  const learnerWords = wordCount(learnerText)
  const counterpartWords = counterpartTurns.reduce((a, it) => a + wordCount(it), 0)

  const family = ktTrim(taskFamily)
  const whoRaw = ktTrim(counterpart).toLowerCase()
  const who = whoRaw.length === 0 ? inferCounterpart(family) : whoRaw
  const lay = LAY_COUNTERPARTS.has(who)
  const clinician = CLINICIAN_COUNTERPARTS.has(who)
  const interview = who === 'interviewer' || family === FAMILY_INTERVIEW
  const oet = family === FAMILY_OET

  const jargon = lay && !interview ? findUnexplainedJargon(learnerTurns) : []
  const softeners = new Map<string, number>()
  for (const s of SOFTENERS) {
    const n = countPhrase(lower, s)
    if (n > 0) softeners.set(s, n)
  }

  const checks: NursingSignalsCheck[] = []
  if (learnerTurns.length === 0) {
    return new NursingSignalsResult([], [], new Map(), 0, counterpartWords)
  }

  if (!interview) {
    checks.push({
      id: 'introduced_self',
      label: 'Introduced yourself and your role',
      passed: contains(INTRODUCTION, opening),
      detail: contains(INTRODUCTION, opening) ? 'You said who you are at the start.'
        : 'Your first lines did not say who you are.',
      tip: clinician ? '"Hi, this is Mina, the nurse on 5 West, calling about Mr. Lee in room 12."'
        : '"Hello, my name is Mina, I\'m one of the nurses looking after you today."',
    })
  }

  if (lay && !interview) {
    const teachBack = contains(TEACH_BACK, lower)
    const closedCheck = contains(CLOSED_UNDERSTANDING, lower)
    checks.push({
      id: 'checked_understanding',
      label: 'Checked understanding with teach-back',
      passed: teachBack,
      detail: teachBack ? 'You asked them to explain or show it back.'
        : closedCheck ? 'You only asked a yes/no check ("Do you understand?") — people say yes even when they don\'t.'
          : 'You never checked what they understood.',
      tip: '"Just so I know I explained it clearly, can you tell me in your own words what you\'ll do at home?"',
    })
    const empathy = contains(EMPATHY, lower)
    checks.push({
      id: 'acknowledged_feelings',
      label: 'Acknowledged their feelings',
      passed: empathy,
      detail: empathy ? 'You named or validated their worry.' : 'No explicit acknowledgement of how they feel.',
      tip: '"It sounds like you\'re really worried about this — that\'s completely understandable."',
    })
    const invited = contains(INVITE_QUESTIONS, lower)
    checks.push({
      id: 'invited_questions',
      label: 'Invited their questions',
      passed: invited,
      detail: invited ? 'You gave them room to ask.' : 'You did not invite questions.',
      tip: '"What questions do you have for me?" (open) works better than "Any questions?"',
    })
    checks.push({
      id: 'plain_language',
      label: 'Used plain language (no unexplained jargon)',
      passed: jargon.length === 0,
      detail: jargon.length === 0 ? 'No unexplained medical jargon found.'
        : 'Unexplained: ' + jargon.map((it) => it.term).join(', '),
      tip: jargon.length > 0 ? `Say "${jargon[0].plain}" instead of "${jargon[0].term}".`
        : 'Keep explaining terms the moment you use them: "…your blood pressure is low, which means…"',
    })
  }

  if (oet) {
    const open = contains(OPEN_PERSPECTIVE, lower)
    checks.push({
      id: 'explored_perspective',
      label: 'Explored their perspective with an open question',
      passed: open,
      detail: open ? 'You asked what they know, think, or worry about.' : 'No open question about their own view or worry.',
      tip: '"What have you been told so far?" / "What worries you most about this?"',
    })
    const signposted = contains(SIGNPOSTING, lower)
    checks.push({
      id: 'signposted',
      label: 'Signposted the structure',
      passed: signposted,
      detail: signposted ? 'You told them where the conversation was going.' : 'Topic changes came without a signpost.',
      tip: '"First I\'d like to find out…, then I\'ll explain…" / "Before we finish, let me summarise."',
    })
    const total = learnerWords + counterpartWords
    const share = total > 0 ? learnerWords / total : null
    if (share != null) {
      const balanced = share >= 0.40 && share <= 0.75
      checks.push({
        id: 'balanced_talk',
        label: 'Balanced the conversation',
        passed: balanced,
        detail: `You spoke ${Math.trunc(share * 100)}% of the words. ` + (
          share > 0.75 ? 'That is a lecture — OET rewards letting the patient talk.'
            : share < 0.40 ? 'The patient did most of the talking — lead the conversation more.'
              : 'A good balance.'),
        tip: 'Aim for roughly half to two thirds of the talking; pause after each chunk of information.',
      })
    }
  }

  if (clinician && family !== FAMILY_INTERVIEW) {
    const purpose = contains(PURPOSE, opening)
    checks.push({
      id: 'purpose_up_front',
      label: "Stated why you're calling up front",
      passed: purpose,
      detail: purpose ? 'The reason for the call came in your first lines.' : 'The reason for the call was not in your first two turns.',
      tip: '"I\'m calling because I\'m worried about his blood pressure — it\'s dropped over the last two hours."',
    })
    const request = contains(REQUEST, lower)
    checks.push({
      id: 'specific_request',
      label: 'Made a specific request',
      passed: request,
      detail: request ? 'You asked for something concrete.' : 'You never said exactly what you need them to do.',
      tip: '"I need you to come and see him in the next 15 minutes."',
    })
    const readBack = contains(READ_BACK, lower)
    checks.push({
      id: 'closed_loop',
      label: 'Closed the loop (read-back / confirm)',
      passed: readBack,
      detail: readBack ? 'You confirmed what was agreed.' : 'You did not read back or confirm the plan.',
      tip: '"Let me read that back: … Is that correct?"',
    })
    if (family === FAMILY_HANDOVER && ktTrim(urgency).toLowerCase() === 'urgent') {
      const urgent = contains(URGENCY, lower)
      checks.push({
        id: 'urgency_explicit',
        label: 'Made the urgency explicit',
        passed: urgent,
        detail: urgent ? 'You said how soon you need them.' : 'You left the urgency for them to guess.',
        tip: '"I need you now" / "within the next 15 minutes" — not "when you get a chance".',
      })
    }
  }

  if (family === FAMILY_SPEAK_UP) {
    const cus = contains(SAFETY_LANGUAGE, lower)
    checks.push({
      id: 'safety_language',
      label: 'Used clear safety language (CUS)',
      passed: cus,
      detail: cus ? 'You named the concern as a safety issue.' : 'You never named it as a concern or safety issue.',
      tip: '"I\'m concerned… I\'m uncomfortable… this is a safety issue."',
    })
    const total = [...softeners.values()].reduce((a, b) => a + b, 0)
    const perHundred = learnerWords > 0 ? total * 100.0 / learnerWords : 0.0
    const sorry = softeners.get('sorry') ?? 0
    const calm = perHundred <= 4.0 && sorry < 3
    // sortedByDescending is stable: ties keep SOFTENERS order.
    const top = [...softeners.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4)
    checks.push({
      id: 'softeners',
      label: 'Kept apologies and hedges in check',
      passed: calm,
      detail: softeners.size === 0 ? 'No apologising or hedging.'
        : top.map(([k, v]) => `"${k}" ×${v}`).join(', '),
      tip: 'Replace "Sorry, maybe it\'s just me, but…" with "I\'m concerned about this order."',
    })
  }

  if (interview) {
    const iCount = countWord(lower, 'i') + countWord(lower, "i'm") + countWord(lower, "i've") + countWord(lower, 'my')
    const weCount = countWord(lower, 'we') + countWord(lower, "we're") + countWord(lower, "we've") + countWord(lower, 'our')
    const firstPerson = iCount >= weCount
    checks.push({
      id: 'first_person',
      label: 'Talked about your own actions',
      passed: firstPerson,
      detail: `"I"-words ×${iCount} vs "we"-words ×${weCount}.`,
      tip: 'Interviewers score what YOU did: "I noticed…, I escalated…, I taught…"',
    })
    const result = contains(STAR_RESULT, lower)
    checks.push({
      id: 'star_result',
      label: 'Finished your stories with a result',
      passed: result,
      detail: result ? 'You closed with an outcome or lesson.' : 'Your examples stopped before the outcome.',
      tip: '"As a result, … and what I learned was …"',
    })
    const asked = contains(ASKED_QUESTION, learnerTurns.slice(Math.max(0, learnerTurns.length - 3)).join(' ').toLowerCase())
    checks.push({
      id: 'asked_question',
      label: 'Asked the interviewer a question',
      passed: asked,
      detail: asked ? 'You asked about the role or team.' : 'You did not ask anything back.',
      tip: '"What does orientation look like for internationally educated nurses on this unit?"',
    })
    const substantive = learnerTurns.filter((it) => wordCount(it) >= 8)
    const average = substantive.length === 0 ? 0 : intDiv(substantive.reduce((a, it) => a + wordCount(it), 0), substantive.length)
    const goodLength = average >= 40 && average <= 220
    checks.push({
      id: 'answer_length',
      label: 'Gave full-length answers',
      passed: goodLength,
      detail: `Your answers averaged ${average} words. ` + (
        average < 40 ? 'Too short to show a real example.'
          : average > 220 ? 'Long enough to lose the interviewer — tighten to 1–2 minutes.'
            : 'About right (roughly 1–2 minutes each).'),
      tip: 'A behavioural answer: ~1 sentence Situation/Task, most of it Action, 1–2 sentences Result.',
    })
  }

  return new NursingSignalsResult(checks, jargon, softeners, learnerWords, counterpartWords)
}

export const NursingSignals = {
  LAY_COUNTERPARTS,
  CLINICIAN_COUNTERPARTS,
  JARGON,
  isLearnerRole,
  analyze,
  inferCounterpart,
  findUnexplainedJargon,
  wordCount,
}
