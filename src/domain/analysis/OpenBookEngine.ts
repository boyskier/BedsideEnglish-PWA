// Port of analysis/OpenBookEngine.kt (Android HEAD fbb2da4e). HEAD adds `displayedLevel` over
// a39adacf (no golden impact); it is ported here too.
// "Open Book": the deliberate answer-sheet scaffold. Pure logic, derived from the case JSON.
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { distinctBy, isLowerCase, isUpperCase, ktIsBlank, ktTrim, sortedBy } from '@/lib/kt'
import { CoverageEngine, type ObjectiveRule } from './CoverageEngine'
import { JRegex } from './JRegex'

// ---- enums ----

export interface OpenBookLevel { readonly name: 'HIDDEN' | 'SHORTLIST' | 'DIAGNOSIS' | 'CHECKLIST' | 'SCRIPT'; readonly step: number }
const HIDDEN_L: OpenBookLevel = { name: 'HIDDEN', step: 0 }
const SHORTLIST_L: OpenBookLevel = { name: 'SHORTLIST', step: 1 }
const DIAGNOSIS_L: OpenBookLevel = { name: 'DIAGNOSIS', step: 2 }
const CHECKLIST_L: OpenBookLevel = { name: 'CHECKLIST', step: 3 }
const SCRIPT_L: OpenBookLevel = { name: 'SCRIPT', step: 4 }
const OPEN_BOOK_LEVEL_ENTRIES: readonly OpenBookLevel[] = [HIDDEN_L, SHORTLIST_L, DIAGNOSIS_L, CHECKLIST_L, SCRIPT_L]

function lastOrNull<T>(xs: readonly T[], pred: (x: T) => boolean): T | null {
  for (let i = xs.length - 1; i >= 0; i--) if (pred(xs[i])) return xs[i]
  return null
}

export const OpenBookLevel = {
  HIDDEN: HIDDEN_L,
  SHORTLIST: SHORTLIST_L,
  DIAGNOSIS: DIAGNOSIS_L,
  CHECKLIST: CHECKLIST_L,
  SCRIPT: SCRIPT_L,
  entries: OPEN_BOOK_LEVEL_ENTRIES,
  of(step: number): OpenBookLevel {
    return lastOrNull(OPEN_BOOK_LEVEL_ENTRIES, (it) => it.step <= step) ?? HIDDEN_L
  },
}

export interface ClosingLevel { readonly name: 'HIDDEN' | 'FRAME' | 'SCRIPT'; readonly step: number }
const C_HIDDEN: ClosingLevel = { name: 'HIDDEN', step: 0 }
const C_FRAME: ClosingLevel = { name: 'FRAME', step: 1 }
const C_SCRIPT: ClosingLevel = { name: 'SCRIPT', step: 2 }
const CLOSING_LEVEL_ENTRIES: readonly ClosingLevel[] = [C_HIDDEN, C_FRAME, C_SCRIPT]

export const ClosingLevel = {
  HIDDEN: C_HIDDEN,
  FRAME: C_FRAME,
  SCRIPT: C_SCRIPT,
  entries: CLOSING_LEVEL_ENTRIES,
  of(step: number): ClosingLevel {
    return lastOrNull(CLOSING_LEVEL_ENTRIES, (it) => it.step <= step) ?? C_HIDDEN
  },
}

export interface ClosingMove { readonly name: 'EXPLAIN' | 'PLAN' | 'SAFETY_NET' | 'TEACH_BACK'; readonly key: string }
const M_EXPLAIN: ClosingMove = { name: 'EXPLAIN', key: 'explain' }
const M_PLAN: ClosingMove = { name: 'PLAN', key: 'plan' }
const M_SAFETY_NET: ClosingMove = { name: 'SAFETY_NET', key: 'safety_net' }
const M_TEACH_BACK: ClosingMove = { name: 'TEACH_BACK', key: 'teach_back' }
const CLOSING_MOVE_ENTRIES: readonly ClosingMove[] = [M_EXPLAIN, M_PLAN, M_SAFETY_NET, M_TEACH_BACK]

export const ClosingMove = {
  EXPLAIN: M_EXPLAIN,
  PLAN: M_PLAN,
  SAFETY_NET: M_SAFETY_NET,
  TEACH_BACK: M_TEACH_BACK,
  entries: CLOSING_MOVE_ENTRIES,
  of(key: string): ClosingMove | null {
    const k = ktTrim(key).toLowerCase()
    return CLOSING_MOVE_ENTRIES.find((it) => it.key === k) ?? null
  },
}

export interface OpenBookMicPolicy { readonly name: 'READING' | 'ALWAYS' | 'NEVER'; readonly key: string }
const P_READING: OpenBookMicPolicy = { name: 'READING', key: 'reading' }
const P_ALWAYS: OpenBookMicPolicy = { name: 'ALWAYS', key: 'always' }
const P_NEVER: OpenBookMicPolicy = { name: 'NEVER', key: 'never' }
const MIC_POLICY_ENTRIES: readonly OpenBookMicPolicy[] = [P_READING, P_ALWAYS, P_NEVER]

export const OpenBookMicPolicy = {
  READING: P_READING,
  ALWAYS: P_ALWAYS,
  NEVER: P_NEVER,
  entries: MIC_POLICY_ENTRIES,
  DEFAULT: P_READING,
  of(key: string | null | undefined): OpenBookMicPolicy {
    const k = key == null ? null : ktTrim(key).toLowerCase()
    return MIC_POLICY_ENTRIES.find((it) => it.key === k) ?? P_READING
  },
}

// ---- data classes ----

/** The blank a frame line leaves for the learner (Kotlin `ClosingLine.BLANK`). */
export const CLOSING_LINE_BLANK = '___'

export interface ClosingLine {
  readonly move: ClosingMove
  readonly say: string
  readonly point: string | null
  readonly chartNote: string | null
}

export function closingLine(init: { move: ClosingMove; say: string; point?: string | null; chartNote?: string | null }): ClosingLine {
  return { move: init.move, say: init.say, point: init.point ?? null, chartNote: init.chartNote ?? null }
}

/** Kotlin `ClosingLine.hasBlank`. */
export function closingLineHasBlank(line: ClosingLine): boolean {
  return line.say.includes(CLOSING_LINE_BLANK)
}

export interface OpenBookClosing {
  readonly lines: readonly ClosingLine[]
  /** True when a `teaching.closing` block supplied the content rather than it being derived. */
  readonly authored: boolean
}

/** Kotlin `OpenBookClosing.linesFor(move)`. */
export function closingLinesFor(closing: OpenBookClosing, move: ClosingMove): ClosingLine[] {
  return closing.lines.filter((it) => it.move === move)
}

/** Kotlin `OpenBookClosing.moves`: the moves with content, in ClosingMove order. */
export function closingMoves(closing: OpenBookClosing): ClosingMove[] {
  return CLOSING_MOVE_ENTRIES.filter((move) => closing.lines.some((it) => it.move === move))
}

export interface OpenBookAidsUsed {
  readonly level: number
  readonly closingLevel: number
  readonly briefed: boolean
}

export function openBookAidsUsed(init: Partial<OpenBookAidsUsed> = {}): OpenBookAidsUsed {
  return { level: init.level ?? 0, closingLevel: init.closingLevel ?? 0, briefed: init.briefed ?? false }
}

/** Kotlin `OpenBookAidsUsed.any`. */
export function openBookAidsAny(a: OpenBookAidsUsed): boolean {
  return a.level > 0 || a.closingLevel > 0 || a.briefed
}

export interface OpenBookAsk {
  readonly objective: string
  readonly say: string | null
  readonly domains: readonly string[]
  readonly keywords: readonly string[]
}

export function openBookAsk(init: { objective: string; say: string | null; domains?: readonly string[]; keywords?: readonly string[] }): OpenBookAsk {
  return { objective: init.objective, say: init.say, domains: init.domains ?? [], keywords: init.keywords ?? [] }
}

/** Everything Open Book can show for one case (Kotlin `OpenBookCard`, with its derived members). */
export class OpenBookCard {
  readonly caseId: string
  readonly diagnosis: string
  readonly oneLiner: string | null
  readonly shortlist: readonly string[]
  readonly mustAsk: readonly OpenBookAsk[]
  readonly redFlags: readonly string[]
  readonly closing: OpenBookClosing | null
  readonly authored: boolean
  /** The deepest level this particular case can actually serve. */
  readonly maxLevel: OpenBookLevel
  /** Where the first tap should land. */
  readonly firstLevel: OpenBookLevel

  constructor(init: {
    caseId: string
    diagnosis: string
    oneLiner: string | null
    shortlist: readonly string[]
    mustAsk: readonly OpenBookAsk[]
    redFlags: readonly string[]
    closing: OpenBookClosing | null
    authored: boolean
  }) {
    this.caseId = init.caseId
    this.diagnosis = init.diagnosis
    this.oneLiner = init.oneLiner
    this.shortlist = init.shortlist
    this.mustAsk = init.mustAsk
    this.redFlags = init.redFlags
    this.closing = init.closing
    this.authored = init.authored
    if (this.mustAsk.some((it) => !ktIsBlank(it.say))) this.maxLevel = SCRIPT_L
    else if (this.mustAsk.length > 0) this.maxLevel = CHECKLIST_L
    else this.maxLevel = DIAGNOSIS_L
    this.firstLevel = this.hasShortlist ? SHORTLIST_L : DIAGNOSIS_L
  }

  /** True when the shortlist offers a real choice. */
  get hasShortlist(): boolean { return this.shortlist.length >= 2 }

  /** True when the closing ladder has anything to open. */
  get hasClosing(): boolean { return this.closing != null && this.closing.lines.length > 0 }

  /** The next level up from [current], or null when this case has nothing further to give. */
  nextLevel(current: OpenBookLevel): OpenBookLevel | null {
    if (current === HIDDEN_L) return this.firstLevel
    return OPEN_BOOK_LEVEL_ENTRIES.find((it) => it.step > current.step && it.step <= this.maxLevel.step) ?? null
  }

  /** The next step up the closing ladder, or null when it is already fully open. */
  nextClosingLevel(current: ClosingLevel): ClosingLevel | null {
    if (!this.hasClosing) return null
    return CLOSING_LEVEL_ENTRIES.find((it) => it.step > current.step) ?? null
  }
}

// ---- engine ----

const IC = { ignoreCase: true }

const ASSESSMENT_LEAD_INS: readonly JRegex[] = [
  new JRegex('^clinical\\s+presentation\\s+(?:is\\s+)?highly\\s+suggestive\\s+of\\s+', IC),
  new JRegex('^clinical\\s+presentation\\s+(?:is\\s+)?(?:suggestive|consistent)\\s+(?:of|with)\\s+', IC),
  new JRegex('^condition\\s+highly\\s+suspicious\\s+for\\s+', IC),
  new JRegex('^(?:presentation|findings|picture)\\s+(?:is\\s+|are\\s+)?(?:most\\s+)?consistent\\s+with\\s+', IC),
  new JRegex('^(?:highly\\s+)?suspicious\\s+for\\s+', IC),
  new JRegex('^(?:most\\s+)?likely\\s+diagnosis\\s*:\\s*', IC),
  new JRegex('^(?:impression|assessment)\\s*:\\s*', IC),
]

const PLACEHOLDER_ASSESSMENT = new JRegex('^condition\\s+within\\s+.*\\s+scope\\.?$', IC)

const DDX_MARKER = new JRegex('\\bDD?x\\b\\s*:\\s*', IC)

const PLAN_LEAD_IN = new JRegex('^[^:.]{0,120}?\\b(?:plan|protocol|management|approach|regimen)\\b[^:]{0,120}?:\\s*', IC)

const PLAN_HEADER_SENTENCE = new JRegex(
  '^(?:evidence-based\\s+)?[^.:]{0,120}?\\b(?:plan|protocol|management|approach|regimen)\\b' +
    '[^.:]{0,40}?\\bfor\\b[^.:]{0,160}$',
  IC,
)

const TRAILING_ENUMERATOR = new JRegex('[\\s:.-]*\\b\\d{1,2}$')

const SENTENCE_END = new JRegex('\\.(?=\\s+[A-Z(0-9]|\\s*$)')

const PLAN_BOILERPLATE: readonly JRegex[] = [
  new JRegex('\\bConsult specialist if symptoms worsen\\.?', IC),
  new JRegex('\\bRefer to specialty team and provide comprehensive patient counseling\\.?', IC),
  new JRegex('\\bCounsel patient\\.?', IC),
]

const PLAN_FILLER = new JRegex('\\s+right now\\b', IC)

const CHART_NOTE_MAX = 180

const RED_FLAG_RATIONALE = new JRegex('\\s*[—–-]{1,2}\\s*[^—–]*$')

const EXAMINER_HEDGE = new JRegex('\\s*,?\\s*until proven otherwise\\.?$', IC)

const DX_SENTENCE_END = new JRegex('\\.(?=\\s+[A-Z(]|\\s*$)')

/** Kotlin `trimEnd(vararg chars)`. */
function trimEndChars(s: string, chars: string): string {
  let b = s.length
  while (b > 0 && chars.includes(s[b - 1])) b--
  return s.slice(0, b)
}

/** Kotlin `substringBeforeLast(delimiter)`: the whole string when the delimiter is absent. */
function substringBeforeLast(s: string, delimiter: string): string {
  const i = s.lastIndexOf(delimiter)
  return i < 0 ? s : s.slice(0, i)
}

/** Kotlin `substringBefore(delimiter)`. */
function substringBefore(s: string, delimiter: string): string {
  const i = s.indexOf(delimiter)
  return i < 0 ? s : s.slice(0, i)
}

function isSupportedMode(mode: string): boolean {
  return mode === 'encounter'
}

/** The card for [caseJson], or null when this case has no diagnosis to reveal. */
function cardFor(caseJson: string): OpenBookCard | null {
  let root: JSONObject
  try {
    root = new JSONObject(ktIsBlank(caseJson) ? '{}' : caseJson)
  } catch {
    return null
  }
  const teaching = root.optJSONObject('teaching')
  const assessment = root.optJSONObject('reference_soap')?.optString('assessment', '') ?? ''

  const teachingDx = teaching == null ? null : ktTrim(teaching.optString('diagnosis', ''))
  const diagnosis = (teachingDx != null && teachingDx.length > 0 ? teachingDx : null) ?? extractDiagnosis(assessment)
  if (diagnosis == null) return null

  let differentials = teaching != null ? stringList(teaching, 'differentials') : []
  if (differentials.length === 0) differentials = extractDifferentials(assessment)

  let mustAsk = teaching != null ? asksFrom(teaching.optJSONArray('must_ask')) : []
  if (mustAsk.length === 0) mustAsk = asksFrom(root.optJSONArray('objective_cues'))

  const oneLinerRaw = teaching == null ? null : ktTrim(teaching.optString('one_liner', ''))
  const oneLiner = oneLinerRaw == null ? null : oneLinerRaw.length === 0 ? null : oneLinerRaw
  const redFlags = teaching != null ? stringList(teaching, 'red_flags') : []

  return new OpenBookCard({
    caseId: root.optString('id', ''),
    diagnosis,
    oneLiner,
    shortlist: shortlistFor(root.optString('id', ''), diagnosis, differentials),
    mustAsk,
    redFlags,
    closing: closingFrom(
      teaching?.optJSONObject('closing') ?? null,
      diagnosis,
      oneLiner,
      redFlags,
      root.optJSONObject('reference_soap')?.optString('plan', '') ?? '',
    ),
    authored: teaching != null,
  })
}

/** Build the closing script: the authored `teaching.closing` block, otherwise a derived script. */
function closingFrom(
  authoredClosing: JSONObject | null,
  diagnosis: string,
  oneLiner: string | null,
  redFlags: readonly string[],
  plan: string,
): OpenBookClosing {
  if (authoredClosing != null) {
    const lines = CLOSING_MOVE_ENTRIES.flatMap((move) => closingLinesFrom(authoredClosing, move))
    if (lines.length > 0) return { lines, authored: true }
  }

  const hedgeStripped = ktTrim(EXAMINER_HEDGE.replace(ktTrim(diagnosis), ''))
  const spokenDiagnosis = hedgeStripped.length === 0 ? diagnosis : hedgeStripped
  const lines: ClosingLine[] = [
    closingLine({
      move: M_EXPLAIN,
      say: `Based on what you've told me, I think this is ${spokenDiagnosis}.`,
    }),
    closingLine({
      move: M_EXPLAIN,
      say: `In plain words, that means ${CLOSING_LINE_BLANK}.`,
      point: 'Explain what the diagnosis means in everyday, patient-friendly English.',
      chartNote: oneLiner,
    }),
    closingLine({
      move: M_PLAN,
      say: `The next step is ${CLOSING_LINE_BLANK}, and that will tell us more.`,
      chartNote: chartPlanNote(plan),
    }),
    closingLine({
      move: M_PLAN,
      say: 'Does that sound alright to you?',
    }),
  ]

  let flag: string | null = null
  for (const rf of redFlags) {
    const s = spokenRedFlag(rf)
    if (s != null) { flag = s; break }
  }
  lines.push(closingLine({
    move: M_SAFETY_NET,
    say: flag != null
      ? `If you get ${flag}, don't wait — come back, or go straight to the emergency department.`
      : 'If it gets worse, or anything worries you, come back, or go straight to the ' +
        'emergency department.',
  }))
  lines.push(closingLine({
    move: M_TEACH_BACK,
    say: 'Just so I know I\'ve explained it clearly — how would you tell your family what ' +
      'we found today?',
  }))
  return { lines, authored: false }
}

/** Cut a `reference_soap.plan` down to a chart note worth glancing at, or null. */
function chartPlanNote(plan: string): string | null {
  let text = PLAN_LEAD_IN.replace(ktTrim(plan), '')
  for (const boilerplate of PLAN_BOILERPLATE) text = boilerplate.replace(text, '')
  text = ktTrim(PLAN_FILLER.replace(text, ''))
  if (text.length === 0) return null

  for (;;) {
    const end = SENTENCE_END.find(text)
    const first = ktTrim(end == null ? text : text.substring(0, end.start))
    if (end == null || !PLAN_HEADER_SENTENCE.matches(first)) {
      text = first
      break
    }
    text = ktTrim(text.substring(end.last + 1))
    if (text.length === 0) return null
  }

  text = ktTrim(trimEndChars(ktTrim(TRAILING_ENUMERATOR.replace(text, '')), '.,;:'))
  if (text.length < 8) return null
  if (text.length <= CHART_NOTE_MAX) return text
  return trimEndChars(substringBeforeLast(text.slice(0, CHART_NOTE_MAX), ' '), ',;') + '…'
}

/** Turn an authored red flag into something sayable mid-sentence, or null. */
function spokenRedFlag(redFlag: string): string | null {
  let text = trimEndChars(ktTrim(RED_FLAG_RATIONALE.replace(ktTrim(redFlag), '')), '.,;')
  if (text.length < 3) text = trimEndChars(ktTrim(redFlag), '.,;')
  if (text.length < 3) return null
  // Only decapitalise an ordinary word — "ECG changes" and "BP over 180" must keep their caps.
  if (text.length > 1 && isUpperCase(text[0]) && isLowerCase(text[1])) {
    // Char.lowercaseChar() maps one UTF-16 unit to one (JS may expand, e.g. U+0130 -> "i̇").
    text = text[0].toLowerCase()[0] + text.substring(1)
  }
  return text
}

/** Whether the sheet should be holding the microphone muted right now. */
function shouldHoldMic(policy: OpenBookMicPolicy, level: OpenBookLevel, closingLevel: ClosingLevel): boolean {
  switch (policy.name) {
    case 'NEVER': return false
    case 'ALWAYS': return true
    case 'READING': return level.step < CHECKLIST_L.step && closingLevel === C_HIDDEN
  }
}

/** The level the sheet actually shows: a briefed session reads at least at CHECKLIST (HEAD-only). */
function displayedLevel(level: OpenBookLevel, briefed: boolean): OpenBookLevel {
  return briefed && level.step < CHECKLIST_L.step ? CHECKLIST_L : level
}

/** Whether session setup must pause for the neutral practice-focus choice. */
function shouldGateBriefing(
  cardAvailable: boolean,
  alreadyBriefed: boolean,
  hasSeedTranscript: boolean,
  usesLiveMicrophone: boolean,
): boolean {
  return cardAvailable && !alreadyBriefed && !hasSeedTranscript && usesLiveMicrophone
}

/** A pre-existing manual mute means Open Book must not claim ownership of the mic. */
function shouldLeaveMicUnmanaged(micMuted: boolean, heldByOpenBook: boolean): boolean {
  return micMuted && !heldByOpenBook
}

/** Per-specialty memory describes the latest reveal, not the deepest reveal ever observed. */
function rememberedLevelAfterReveal(_previous: number, revealed: number): number {
  return OpenBookLevel.of(revealed).step
}

/** Read one move's authored lines, accepting either a single object or an array of them. */
function closingLinesFrom(root: JSONObject, move: ClosingMove): ClosingLine[] {
  const raw = root.opt(move.key)
  let entries: JSONObject[]
  if (raw instanceof JSONArray) {
    entries = []
    for (let i = 0; i < raw.length(); i++) {
      const o = raw.optJSONObject(i)
      if (o != null) entries.push(o)
    }
  } else if (raw instanceof JSONObject) {
    entries = [raw]
  } else {
    entries = []
  }
  const out: ClosingLine[] = []
  for (const entry of entries) {
    const say = ktTrim(entry.optString('say', ''))
    if (say.length === 0) continue
    const point = ktTrim(entry.optString('point', ''))
    const chart = ktTrim(entry.optString('chart_note', ''))
    out.push(closingLine({
      move,
      say,
      point: point.length === 0 ? null : point,
      chartNote: chart.length === 0 ? null : chart,
    }))
  }
  return out
}

/** Pull the disease name out of a `reference_soap.assessment`, or null for placeholders. */
function extractDiagnosis(assessment: string): string | null {
  let text = ktTrim(assessment)
  if (text.length === 0 || PLACEHOLDER_ASSESSMENT.matches(text)) return null
  for (const lead of ASSESSMENT_LEAD_INS) {
    const stripped = lead.replace(text, '')
    if (stripped !== text) {
      text = ktTrim(stripped)
      break
    }
  }
  const ddx = DDX_MARKER.find(text)
  if (ddx != null) text = text.substring(0, ddx.start)
  const end = DX_SENTENCE_END.find(text)
  if (end != null) text = text.substring(0, end.start)
  text = ktTrim(trimEndChars(ktTrim(text), '.,;:'))
  if (text.length < 3) return null
  return PLACEHOLDER_ASSESSMENT.matches(text) ? null : text
}

/** The differential a hand-written assessment already lists after "DDx:" (capped at four). */
function extractDifferentials(assessment: string): string[] {
  const match = DDX_MARKER.find(assessment)
  if (match == null) return []
  const items = substringBefore(assessment.substring(match.last + 1), '\n')
    .split(/[,;]/)
    .map((it) => ktTrim(trimEndChars(ktTrim(it), '.')))
    .filter((it) => it.length >= 3 && it.length <= 60)
  return [...new Set(items)].slice(0, 4)
}

/** The level-1 candidate list, ordered by a stable hash of the case id. */
function shortlistFor(caseId: string, diagnosis: string, differentials: readonly string[]): string[] {
  const candidates = distinctBy(
    [diagnosis, ...differentials].map((it) => ktTrim(it)).filter((it) => it.length > 0),
    (it) => it.toLowerCase(),
  ).slice(0, 4)
  if (candidates.length < 2) return candidates
  return sortedBy(candidates, (it) => stableOrderKey(caseId, it))
}

/** Objectives for the level-3 checklist, in card order. */
function mustAskObjectives(card: OpenBookCard): string[] {
  return card.mustAsk.map((it) => it.objective)
}

/** Compile the checklist into [CoverageEngine] rules so the sheet's rows tick themselves. */
function rulesFor(card: OpenBookCard): ObjectiveRule[] {
  return card.mustAsk.map((ask) => {
    if (ask.domains.length === 0 && ask.keywords.length === 0) {
      return CoverageEngine.ruleFor(ask.objective)
    }
    const spec = new JSONObject()
      .put('domains', new JSONArray([...ask.domains]))
      .put('keywords', new JSONArray([...ask.keywords]))
    if (ask.domains.length > 0) spec.put('min_domains', 1)
    if (ask.keywords.length > 0) spec.put('min_keywords', 1)
    return CoverageEngine.ruleFor(ask.objective, spec)
  })
}

/** Deterministic ordering key: Int arithmetic with 32-bit overflow, like the Kotlin loop. */
function stableOrderKey(seed: string, item: string): number {
  let hash = 17
  const s = `${seed}|${item.toLowerCase()}`
  for (let i = 0; i < s.length; i++) {
    hash = (Math.imul(hash, 31) + s.charCodeAt(i)) | 0
  }
  return hash
}

function asksFrom(array: JSONArray | null): OpenBookAsk[] {
  if (array == null) return []
  const out: OpenBookAsk[] = []
  for (let index = 0; index < array.length(); index++) {
    const entry = array.optJSONObject(index)
    if (entry == null) continue
    const objective = ktTrim(entry.optString('objective', ''))
    if (objective.length === 0) continue
    const say = ktTrim(entry.optString('say', ''))
    out.push(openBookAsk({
      objective,
      say: say.length === 0 ? null : say,
      domains: stringList(entry, 'domains'),
      keywords: stringList(entry, 'keywords'),
    }))
  }
  return out
}

function stringList(root: JSONObject, key: string): string[] {
  const array = root.optJSONArray(key)
  if (array == null) return []
  const out: string[] = []
  for (let i = 0; i < array.length(); i++) {
    const s = array.optString(i, null as unknown as string) as string | null
    const t = s == null ? null : ktTrim(s)
    if (t != null && t.length > 0) out.push(t)
  }
  return out
}

export const OpenBookEngine = {
  isSupportedMode,
  cardFor,
  closingFrom,
  chartPlanNote,
  spokenRedFlag,
  shouldHoldMic,
  displayedLevel,
  shouldGateBriefing,
  shouldLeaveMicUnmanaged,
  rememberedLevelAfterReveal,
  extractDiagnosis,
  extractDifferentials,
  shortlistFor,
  mustAskObjectives,
  rulesFor,
}
