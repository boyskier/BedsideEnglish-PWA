// Port of analysis/PronunciationEngine.kt — blind-first pronunciation/intelligibility analysis.
//
// Network calls (GeminiService, AzureSpeechService and the Gemini model-fallback wrappers, all in
// api/ — group G) are reached through the injected [PronunciationProviders] interface below, whose
// members mirror the Kotlin call signatures used here. Everything else is a line-by-line port.
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { isCancellation, require } from '@/domain/api/JvmExceptions'
import { ktDouble, ktIsBlank, ktTrim } from '@/lib/kt'
import {
  IntelligibilityComparator,
  IntelligibilityOutcome,
  type CriticalMeaningDifference,
} from './IntelligibilityAssessment'
import { L1InterferenceCatalog } from './L1InterferenceCatalog'
import {
  javaDoubleCompare, ktAnyToString, ktCoerceInDouble, ktDoubleToInt, ktEqualsIgnoreCase, ktMapGet, ktTrimIndent,
  type KtAnyMap,
} from './KtStringCompat'

// ---- api/ surface this file needs (group G owns the implementations) ---------------------------

/** api/GeminiService.kt `DEFAULT_GEMINI_ANALYSIS_MODEL`. */
export const DEFAULT_GEMINI_ANALYSIS_MODEL = 'gemini-3.5-flash'

/** api/GeminiService.kt `GeminiService.InlineAudioPart`. */
export interface InlineAudioPart {
  bytes: Uint8Array
  mimeType: string
  label: string
}

/** api/GeminiService.kt `GeminiFallbackResult<T>`. */
export interface GeminiFallbackResult<T> {
  value: T
  modelUsed: string
}

/** api/AzureSpeechService.kt `AzureBlindTranscription`. */
export interface AzureBlindTranscription {
  text: string
  confidence: number
  uncertainWords: string[]
}

/** api/AzureSpeechService.kt `AzurePhonemeEvidence`. */
export interface AzurePhonemeEvidence {
  phoneme: string
  accuracy: number | null
}

/** api/AzureSpeechService.kt `AzureWordEvidence`. */
export interface AzureWordEvidence {
  word: string
  accuracy: number | null
  errorType: string
  startMs: number | null
  endMs: number | null
  phonemes: AzurePhonemeEvidence[]
}

/** api/AzureSpeechService.kt `AzurePronunciationEvidence`. */
export interface AzurePronunciationEvidence {
  recognizedText: string
  words: AzureWordEvidence[]
}

/**
 * The provider calls PronunciationEngine, SpeakingAttemptJudge and SpokenReviewJudge make, with
 * the Kotlin parameter order. Implementations wrap the api/ ports (GeminiService /
 * AzureSpeechService over an HttpTransport, and the withGemini*Fallback* wrappers).
 */
export interface PronunciationProviders {
  gemini: {
    generateContent(apiKey: string, model: string, prompt: string): Promise<string>
    generateContentWithAudio(apiKey: string, model: string, audioBytes: Uint8Array, sampleRate: number, prompt: string): Promise<string>
    generateContentWithAudioParts(
      apiKey: string,
      model: string,
      audioParts: InlineAudioPart[],
      prompt: string,
      responseSchema: JSONObject | null,
      readTimeoutMs: number | null,
    ): Promise<string>
  }
  azure: {
    transcribeBlind(subscriptionKey: string, region: string, audioBytes: Uint8Array, mimeType: string): Promise<AzureBlindTranscription>
    assessPronunciation(
      subscriptionKey: string,
      region: string,
      audioBytes: Uint8Array,
      referenceText: string,
      mimeType: string,
    ): Promise<AzurePronunciationEvidence>
  }
  withGeminiAudioFallback<T>(startModel: string, block: (model: string) => Promise<T>): Promise<T>
  withGeminiAudioFallbackTracked<T>(startModel: string, block: (model: string) => Promise<T>): Promise<GeminiFallbackResult<T>>
  withGeminiTextFallbackTracked<T>(startModel: string, block: (model: string) => Promise<T>): Promise<GeminiFallbackResult<T>>
}

// ---- data classes -------------------------------------------------------------------------------

export interface PronunciationCorrection {
  turnIndex: number | null
  original: string
  corrected: string
  explanation: string
  category: string
  severity: string
  confidence: number
  pattern: string
  startMs: number | null
  endMs: number | null
}

export function pronunciationCorrection(
  init: Pick<PronunciationCorrection, 'original' | 'corrected' | 'explanation'> & Partial<PronunciationCorrection>,
): PronunciationCorrection {
  return {
    turnIndex: null,
    category: 'pronunciation',
    severity: 'moderate',
    confidence: 1.0,
    pattern: 'other',
    startMs: null,
    endMs: null,
    ...init,
  }
}

export interface BlindIntelligibilityObservation {
  turnIndex: number
  expectedTranscript: string
  heardTranscript: string
  uncertainWords: string[]
  comprehensibility: number
  confidence: number
  criticalItemsClear: boolean
  wordMatchRate: number
  criticalDifferences: CriticalMeaningDifference[]
  outcome: IntelligibilityOutcome
  /** `val understood = outcome == COMFORTABLE`, fixed at construction like the Kotlin property. */
  readonly understood: boolean
}

export function blindIntelligibilityObservation(
  init: Omit<BlindIntelligibilityObservation, 'understood'>,
): BlindIntelligibilityObservation {
  return { ...init, understood: init.outcome === IntelligibilityOutcome.COMFORTABLE }
}

export interface PronunciationAnalysisResult {
  corrections: PronunciationCorrection[]
  blindObservations: BlindIntelligibilityObservation[]
  blindModelUsed: string
  diagnosticModelUsed: string
}

export function pronunciationAnalysisResult(
  corrections: PronunciationCorrection[],
  blindObservations: BlindIntelligibilityObservation[],
  blindModelUsed = '',
  diagnosticModelUsed = '',
): PronunciationAnalysisResult {
  return { corrections, blindObservations, blindModelUsed, diagnosticModelUsed }
}

/** PronunciationAnalysisResult.acousticMetrics(): Kotlin mapOf -> insertion-ordered Map. */
export function acousticMetrics(result: PronunciationAnalysisResult): Map<string, unknown> {
  const blindObservations = result.blindObservations
  if (blindObservations.length === 0) return new Map()
  const understood = blindObservations.filter((it) => it.understood).length
  let overallOutcome: IntelligibilityOutcome
  if (blindObservations.some((it) => it.outcome === IntelligibilityOutcome.CRITICAL_MISMATCH)) {
    overallOutcome = IntelligibilityOutcome.CRITICAL_MISMATCH
  } else if (blindObservations.some((it) => it.outcome === IntelligibilityOutcome.COULD_NOT_ASSESS)) {
    overallOutcome = IntelligibilityOutcome.COULD_NOT_ASSESS
  } else if (blindObservations.some((it) => it.outcome === IntelligibilityOutcome.EFFORTFUL)) {
    overallOutcome = IntelligibilityOutcome.EFFORTFUL
  } else {
    overallOutcome = IntelligibilityOutcome.COMFORTABLE
  }
  let grade: string
  switch (overallOutcome) {
    case 'COMFORTABLE': grade = 'Comfortably understood by the blind AI listener'; break
    case 'EFFORTFUL': grade = 'Understood with some listener effort'; break
    case 'CRITICAL_MISMATCH': grade = 'A meaning-critical word sounded different'; break
    case 'COULD_NOT_ASSESS': grade = 'Some audio could not be assessed reliably'; break
  }
  return new Map<string, unknown>([
    ['acoustic_measured', true],
    ['acoustic_outcome', IntelligibilityOutcome.wireName(overallOutcome)],
    ['acoustic_grade', grade],
    ['blind_understood_turns', understood],
    ['blind_total_turns', blindObservations.length],
    ['blind_attention_turns', blindObservations.length - understood],
    ['blind_observations', [...blindObservations].sort((a, b) => a.turnIndex - b.turnIndex).map((observation) => new Map<string, unknown>([
      ['turn_index', observation.turnIndex],
      ['intended', observation.expectedTranscript],
      ['heard', observation.heardTranscript],
      ['outcome', IntelligibilityOutcome.wireName(observation.outcome)],
      ['uncertain_words', observation.uncertainWords],
      ['critical_differences', observation.criticalDifferences.map((difference) => new Map<string, unknown>([
        ['type', difference.type],
        ['expected', difference.expected],
        ['heard', difference.heard ?? ''],
      ]))],
    ]))],
    ['blind_model_used', result.blindModelUsed],
    ['diagnostic_model_used', result.diagnosticModelUsed],
    ['acoustic_principle',
      'The first AI listener wrote what it heard without seeing the script. ' +
        'Only then did the app compare intended meaning and diagnose likely blockers.'],
  ])
}

/**
 * Lazy source for one learner turn. Audio is kept on disk (IndexedDB in the PWA) until its batch
 * is sent; `loadAudio` may be synchronous or asynchronous.
 */
export interface PronunciationAudioSource {
  turnIndex: number
  transcriptText: string
  byteSize: number
  mimeType: string
  loadAudio: () => Uint8Array | Promise<Uint8Array>
}

export function pronunciationAudioSource(
  init: Pick<PronunciationAudioSource, 'turnIndex' | 'transcriptText' | 'byteSize' | 'loadAudio'> & Partial<PronunciationAudioSource>,
): PronunciationAudioSource {
  return { mimeType: 'audio/wav', ...init }
}

/** Kotlin Long.MAX_VALUE as the nearest JS number. */
export const LONG_MAX_VALUE = 9223372036854775807

/** Below this there is no realistic chance of a multimodal round-trip returning in time. */
const MIN_PRONUNCIATION_CALL_BUDGET_MS = 5_000

/** Monotonic millisecond clock (Kotlin System.nanoTime() / 1e6). */
export type MonotonicClock = () => number

const defaultClock: MonotonicClock = () =>
  typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()

/**
 * Wall-clock guard for the audio judges: checked *between* provider calls so completed batches are
 * kept. A null budget means "no limit".
 */
export class PronunciationTimeBudget {
  private readonly startedAt: number

  constructor(private readonly budgetMs: number | null, private readonly clock: MonotonicClock = defaultClock) {
    this.startedAt = clock()
  }

  remainingMs(): number {
    if (this.budgetMs === null) return LONG_MAX_VALUE
    // (System.nanoTime() - startedAt) / 1_000_000 is Long division (truncating).
    return this.budgetMs - Math.trunc(this.clock() - this.startedAt)
  }

  /** True when too little time is left to be worth starting another provider round-trip. */
  spent(minimumMs: number = MIN_PRONUNCIATION_CALL_BUDGET_MS): boolean {
    return this.remainingMs() < minimumMs
  }
}

// ---- PronunciationEngine ------------------------------------------------------------------------

/** Maximum raw audio bytes per request (a request-batch cap, not a session cap). */
const MAX_AUDIO_BYTES = 6 * 1024 * 1024
const MIN_AUDIO_BYTES = 3_200
const MAX_CORRECTIONS = 5
const MIN_CONFIDENCE = 0.75
const PATTERNS: ReadonlySet<string> = new Set([
  'r_l', 'f_p', 'th', 'final_consonant', 'consonant_cluster',
  'word_stress', 'sentence_stress', 'rhythm', 'intonation', 'linking_reduction',
  'inserted_vowel', 'vowel', 'other',
])

const SEVERITY_RANK: ReadonlyMap<string, number> = new Map([['major', 2], ['moderate', 1]])
const severityRank = (c: PronunciationCorrection): number => SEVERITY_RANK.get(c.severity) ?? 0

/** One finding per target, worst first, capped at MAX_CORRECTIONS. */
function rankCorrections(findings: readonly PronunciationCorrection[]): PronunciationCorrection[] {
  // groupBy (first-seen key order) -> maxWithOrNull (a later element wins only when strictly greater)
  const groups = new Map<string, PronunciationCorrection[]>()
  for (const f of findings) {
    const key = normalizeWords(f.corrected)
    const g = groups.get(key)
    if (g) g.push(f)
    else groups.set(key, [f])
  }
  const best: PronunciationCorrection[] = []
  for (const sameTarget of groups.values()) {
    let max: PronunciationCorrection | null = null
    for (const e of sameTarget) {
      if (max === null) { max = e; continue }
      const cmp = (severityRank(max) - severityRank(e)) || javaDoubleCompare(max.confidence, e.confidence)
      if (cmp < 0) max = e
    }
    if (max !== null) best.push(max)
  }
  return best
    .sort((a, b) => (severityRank(b) - severityRank(a)) || javaDoubleCompare(b.confidence, a.confidence))
    .slice(0, MAX_CORRECTIONS)
}

function blindResponseSchema(): JSONObject {
  return new JSONObject()
    .put('type', 'ARRAY')
    .put('maxItems', 12)
    .put(
      'items',
      new JSONObject()
        .put('type', 'OBJECT')
        .put(
          'properties',
          new JSONObject()
            .put('turn_index', new JSONObject().put('type', 'INTEGER'))
            .put('heard_transcript', new JSONObject().put('type', 'STRING'))
            .put(
              'uncertain_words',
              new JSONObject()
                .put('type', 'ARRAY')
                .put('items', new JSONObject().put('type', 'STRING')),
            )
            .put(
              'comprehensibility',
              new JSONObject().put('type', 'INTEGER').put('minimum', 1).put('maximum', 5),
            )
            .put('critical_items_clear', new JSONObject().put('type', 'BOOLEAN'))
            .put(
              'confidence',
              new JSONObject().put('type', 'NUMBER').put('minimum', 0).put('maximum', 1),
            ),
        )
        .put(
          'required',
          new JSONArray([
            'turn_index', 'heard_transcript', 'uncertain_words',
            'comprehensibility', 'critical_items_clear', 'confidence',
          ]),
        ),
    )
}

function responseSchema(): JSONObject {
  return new JSONObject()
    .put('type', 'ARRAY')
    .put('maxItems', 3)
    .put(
      'items',
      new JSONObject()
        .put('type', 'OBJECT')
        .put(
          'properties',
          new JSONObject()
            .put('turn_index', new JSONObject().put('type', 'INTEGER'))
            .put('target', new JSONObject().put('type', 'STRING'))
            .put('heard_as', new JSONObject().put('type', 'STRING'))
            .put('issue', new JSONObject().put('type', 'STRING'))
            .put('coaching_tip', new JSONObject().put('type', 'STRING'))
            .put('severity', new JSONObject().put('type', 'STRING').put('enum', new JSONArray(['moderate', 'major'])))
            .put('confidence', new JSONObject().put('type', 'NUMBER').put('minimum', 0).put('maximum', 1))
            .put('pattern', new JSONObject().put('type', 'STRING').put('enum', new JSONArray([...PATTERNS])))
            .put('start_ms', new JSONObject().put('type', 'INTEGER').put('minimum', 0))
            .put('end_ms', new JSONObject().put('type', 'INTEGER').put('minimum', 0)),
        )
        .put(
          'required',
          new JSONArray([
            'turn_index', 'target', 'heard_as', 'issue', 'coaching_tip',
            'severity', 'confidence', 'pattern', 'start_ms', 'end_ms',
          ]),
        ),
    )
}

function l1Name(l1Lang: string): string {
  return L1InterferenceCatalog.profile(l1Lang)?.name ?? 'unknown'
}

function buildIndexedUserTranscript(transcript: readonly KtAnyMap[]): string {
  const lines: string[] = []
  transcript.forEach((turn, index) => {
    if (ktMapGet(turn, 'role') !== 'user') return
    lines.push(`[turn ${index}] ${ktAnyToString(ktMapGet(turn, 'text')) ?? ''}`)
  })
  return lines.join('\n')
}

function parseTurnIndex(item: JSONObject, transcript: readonly KtAnyMap[]): number | null {
  if (!item.has('turn_index') || item.isNull('turn_index')) return null
  const index = item.optInt('turn_index', -1)
  if (index < 0 || index >= transcript.length) return null
  return ktMapGet(transcript[index], 'role') === 'user' ? index : null
}

/** Kotlin `associateBy`: a later element with the same key replaces the earlier value. */
function associateByTurn<T extends { turnIndex: number }>(xs: readonly T[]): Map<number, T> {
  const m = new Map<number, T>()
  for (const x of xs) m.set(x.turnIndex, x)
  return m
}

/** Stable sortedBy { it.turnIndex }. */
const byTurn = <T extends { turnIndex: number }>(xs: readonly T[]): T[] => [...xs].sort((a, b) => a.turnIndex - b.turnIndex)

/** Greedy ordered batches preserve all turns while bounding each inline request. */
function batchSources(sources: readonly PronunciationAudioSource[], maxBytes: number = MAX_AUDIO_BYTES): PronunciationAudioSource[][] {
  require(maxBytes > 0)
  const batches: PronunciationAudioSource[][] = []
  let current: PronunciationAudioSource[] = []
  let currentBytes = 0
  for (const source of byTurn(sources)) {
    if (source.byteSize < MIN_AUDIO_BYTES || ktIsBlank(source.transcriptText)) continue
    if (current.length > 0 && currentBytes + source.byteSize > maxBytes) {
      batches.push(current)
      current = []
      currentBytes = 0
    }
    current.push(source)
    currentBytes += source.byteSize
  }
  if (current.length > 0) batches.push(current)
  return batches
}

const isEverydayDomain = (domain: string): boolean => {
  const d = domain.toLowerCase()
  return d === 'everyday' || d === 'survival'
}

function buildBlindPrompt(sources: readonly PronunciationAudioSource[], domain: string): string {
  const setting = isEverydayDomain(domain) ? 'everyday conversation' : 'medical or professional conversation'
  const labels = sources.map((it) => `[turn ${it.turnIndex}]`).join(', ')
  return ktTrimIndent(`
            Act as a careful first-time listener in ${setting}. You do NOT have a reference
            transcript and must not guess from a presumed script. The attached audio clips are
            labelled ${labels}.

            For every clip:
            - Write exactly what you believe you heard in heard_transcript.
            - Put uncertain or guessed words in uncertain_words.
            - Rate comprehensibility from 1 (very hard) to 5 (effortless).
            - critical_items_clear is false if any medication, dose, number, negation,
              laterality, time, name, or other meaning-critical item is hard to hear. You do not
              know the intended wording, so judge clarity only; do not claim meaning was preserved.
            - confidence describes your confidence in this blind listening judgment.
            - Do not comment on accent and do not repair grammar.

            Return only the requested JSON array, one item per labelled turn.
        `)
}

/** Strips a ``` fence the way the Kotlin parsers do (split("```").getOrElse(1), optional "json"). */
function stripFence(raw: string): string {
  let text = ktTrim(raw)
  if (text.startsWith('```')) {
    const parts = text.split('```')
    text = parts.length > 1 ? parts[1] : text
    if (text.startsWith('json')) text = text.substring(4)
  }
  return text
}

function parseBlindResponse(raw: string, sources: readonly PronunciationAudioSource[]): BlindIntelligibilityObservation[] {
  const text = stripFence(raw)
  let items: JSONArray
  try {
    items = new JSONArray(ktTrim(text))
  } catch {
    return []
  }
  const sourceByTurn = associateByTurn(sources)
  const out: BlindIntelligibilityObservation[] = []
  for (let i = 0; i < items.length(); i++) {
    const item = items.optJSONObject(i)
    if (item === null) continue
    const turnIndex = item.optInt('turn_index', -1)
    const source = sourceByTurn.get(turnIndex)
    if (source === undefined) continue
    const rawHeard = ktTrim(item.optString('heard_transcript'))
    const confidence = item.optDouble('confidence', 0.0)
    const comprehensibility = item.optInt('comprehensibility', 0)
    if (!(confidence >= 0.0 && confidence <= 1.0) || comprehensibility < 1 || comprehensibility > 5) continue
    let heard: string
    if (ktIsBlank(rawHeard)) {
      if (comprehensibility === 1) heard = '[No reliable words heard]'
      else continue
    } else {
      heard = rawHeard
    }
    const array = item.optJSONArray('uncertain_words')
    const uncertain: string[] = []
    if (array !== null) {
      for (let index = 0; index < array.length(); index++) {
        const w = ktTrim(array.optString(index))
        if (!ktIsBlank(w)) uncertain.push(w)
      }
    }
    const uncertainCapped = uncertain.slice(0, 12)
    const criticalItemsClear = item.has('critical_items_clear')
      ? item.optBoolean('critical_items_clear', false)
      // Backward-compatible parser for responses from an in-flight older prompt.
      : item.optBoolean('critical_meaning_preserved', false)
    const assessment = IntelligibilityComparator.assess(
      source.transcriptText,
      heard,
      uncertainCapped,
      comprehensibility,
      confidence,
      criticalItemsClear,
    )
    out.push(blindIntelligibilityObservation({
      turnIndex,
      expectedTranscript: source.transcriptText.slice(0, 900),
      heardTranscript: heard.slice(0, 900),
      uncertainWords: uncertainCapped,
      comprehensibility,
      confidence,
      criticalItemsClear,
      wordMatchRate: assessment.wordMatchRate,
      criticalDifferences: assessment.criticalDifferences,
      outcome: assessment.outcome,
    }))
  }
  return out
}

/** One-line instruction to localise coaching prose (not the target word) into the learner's L1. */
function coachingLanguageNote(explanationLanguage: string): string {
  return ktIsBlank(explanationLanguage)
    ? ''
    : '\n- Write the issue and coaching_tip text in the learner\'s native language ' +
      `(${explanationLanguage}). Keep target, heard_as, and pattern in English.`
}

function buildBatchPrompt(
  sources: readonly PronunciationAudioSource[],
  l1Lang: string,
  domain: string,
  blindObservations: readonly BlindIntelligibilityObservation[] = [],
  explanationLanguage = '',
): string {
  const everyday = isEverydayDomain(domain)
  const setting = everyday ? 'practical everyday English' : 'medical or professional English'
  const l1 = l1Name(l1Lang)
  const focus = L1InterferenceCatalog.profile(l1Lang)?.pronunciationFocus ??
    'segmental clarity, word stress, and rhythm'
  const blindByTurn = associateByTurn(blindObservations)
  const indexed = sources.map((it) => {
    const blind = blindByTurn.get(it.turnIndex)
    return `[turn ${it.turnIndex}] expected: ${it.transcriptText.slice(0, 700)}\n` +
      `  blind listener heard: ${(blind?.heardTranscript ?? '').slice(0, 700)}\n` +
      `  blind uncertainty: ${blind?.uncertainWords?.join(', ') ?? ''}`
  }).join('\n')
  return ktTrimIndent(`
            You are a conservative pronunciation and intelligibility coach for ${setting}.
            The learner's first language is ${l1}. Treat L1 patterns only as hypotheses, never as
            evidence by themselves. A separate first-pass listener transcribed each audio clip
            without seeing the expected words. Use that blind evidence before diagnosing cause.

            <transcript>
            ${indexed}
            </transcript>

            Listen to every labelled clip and report only acoustically clear issues
            that could impede comfortable understanding. Pay special attention to ${focus}, while
            allowing any harmless non-native accent. Do not infer an error from spelling or L1.

            Rules:
            - The target must be an exact word or short phrase present in that turn's transcript.
            - Set turn_index only to one of the supplied labels.
            - confidence is your confidence that the issue is audible, not confidence in the text.
            - Omit confidence below ${ktDouble(MIN_CONFIDENCE)} and omit minor/accent-only differences.
            - The target must be missing, changed, or explicitly uncertain in the blind transcript,
              OR the blind comprehensibility score must be 3 or lower. Otherwise omit it.
            - heard_as is a short plain-English approximation of what made it confusing.
            - coaching_tip must be actionable: a target-specific mouth cue, stress cue, or rhythm cue.
            - pattern must be one of: ${[...PATTERNS].join('|')}.
            - start_ms and end_ms bound the shortest useful replay window for the target in this
              clip. Include a little surrounding context; keep the window under 8 seconds.
            - Return at most 3 findings from this batch. Return [] when evidence is insufficient.${coachingLanguageNote(explanationLanguage)}

            Return ONLY a JSON array:
            [{
              "turn_index": 12,
              "target": "metoprolol",
              "heard_as": "met-pro-lol, with the middle syllable swallowed",
              "issue": "The unstressed middle syllable was not audible.",
              "coaching_tip": "Say meh-TOE-pro-lol; keep four syllables and stress TOE.",
              "severity": "moderate|major",
              "confidence": 0.0,
              "pattern": "word_stress",
              "start_ms": 1200,
              "end_ms": 2800
            }]
        `)
}

function normalizeWords(value: string): string {
  return ktTrim(value.toLowerCase().replace(/[^a-z0-9']+/g, ' ')).replace(/[ \t\n\x0B\f\r]+/g, ' ')
}

function transcriptContainsTarget(transcript: string, target: string): boolean {
  const haystack = normalizeWords(transcript)
  const needle = normalizeWords(target)
  return !ktIsBlank(needle) && ` ${haystack} `.includes(` ${needle} `)
}

// internal, not private: pins the threshold table that sets the Azure-path comprehensibility score.
function azureComprehensibility(confidence: number, uncertainCount: number): number {
  if (confidence >= 0.88 && uncertainCount === 0) return 5
  if (confidence >= 0.72 && uncertainCount <= 1) return 4
  if (confidence >= 0.55) return 3
  if (confidence > 0.0) return 2
  return 1
}

function looselyMatches(left: string, right: string): boolean {
  const a = normalizeWords(left)
  const b = normalizeWords(right)
  return !ktIsBlank(a) && !ktIsBlank(b) && (a === b || a.includes(b) || b.includes(a))
}

function correctionsFromAzureEvidence(
  source: PronunciationAudioSource,
  blind: BlindIntelligibilityObservation,
  evidence: AzurePronunciationEvidence,
): PronunciationCorrection[] {
  // A native-reference score is never enough to create a finding. Every returned item must
  // also be grounded in a word the blind listener missed, changed, or marked uncertain.
  if (blind.outcome === IntelligibilityOutcome.COMFORTABLE) return []
  const criticalTargets = blind.criticalDifferences
    .map((it) => it.expected)
    .filter((it) => it !== '(none)')
  const expectedTokens = normalizeWords(source.transcriptText).split(' ').filter((it) => it.length >= 3)
  const heardTokens = new Set(normalizeWords(blind.heardTranscript).split(' '))

  const mapped: PronunciationCorrection[] = []
  for (const word of evidence.words) {
    const target = ktTrim(word.word)
    if (!transcriptContainsTarget(source.transcriptText, target)) continue
    const specialistFoundIssue =
      !ktEqualsIgnoreCase(word.errorType, 'None') ||
      (word.accuracy !== null && word.accuracy < 65.0)
    if (!specialistFoundIssue) continue
    const groundedByBlind = blind.uncertainWords.some((it) => looselyMatches(it, target)) ||
      criticalTargets.some((it) => looselyMatches(it, target)) ||
      (
        expectedTokens.includes(normalizeWords(target)) &&
        !heardTokens.has(normalizeWords(target)) &&
        normalizeWords(target).length >= 4
      )
    if (!groundedByBlind) continue

    // phonemes.filter { accuracy != null }.minByOrNull { accuracy ?: 100.0 }?.phoneme?.takeIf { isNotBlank }
    let weakest: AzurePhonemeEvidence | null = null
    for (const p of word.phonemes) {
      if (p.accuracy === null) continue
      if (weakest === null || javaDoubleCompare(weakest.accuracy ?? 100.0, p.accuracy ?? 100.0) > 0) weakest = p
    }
    const weakestPhoneme = weakest !== null && !ktIsBlank(weakest.phoneme) ? weakest.phoneme : null
    let errorDescription: string
    switch (word.errorType.toLowerCase()) {
      case 'omission': errorDescription = 'The blind listener missed this word.'; break
      case 'insertion': errorDescription = 'An extra sound or word may have obscured the message.'; break
      case 'mispronunciation': errorDescription = 'The blind listener did not reliably identify this word.'; break
      default: errorDescription = 'This word was not reliably caught by the blind listener.'
    }
    const tip = weakestPhoneme !== null
      ? `Keep the /${weakestPhoneme}/ portion distinct, then say the whole word once at normal speed.`
      : 'Say the word once in a short phrase, keeping every syllable audible.'
    const replayWindow = word.startMs !== null && word.endMs !== null &&
      word.endMs > word.startMs && word.endMs - word.startMs <= 8_000
      ? [word.startMs, word.endMs] as const
      : null
    mapped.push(pronunciationCorrection({
      turnIndex: source.turnIndex,
      original: `Blind listener did not reliably catch: ${target}`,
      corrected: target,
      explanation: `${errorDescription} Tip: ${tip}`,
      severity: blind.outcome === IntelligibilityOutcome.CRITICAL_MISMATCH || ktEqualsIgnoreCase(word.errorType, 'Omission')
        ? 'major' : 'moderate',
      confidence: 0.80,
      pattern: 'other',
      startMs: replayWindow?.[0] ?? null,
      endMs: replayWindow?.[1] ?? null,
    }))
  }
  // .distinctBy { normalizeWords(it.corrected) }.take(3)
  const seen = new Set<string>()
  return mapped.filter((c) => {
    const k = normalizeWords(c.corrected)
    if (seen.has(k)) return false
    seen.add(k)
    return true
  }).slice(0, 3)
}

/** Prompt text for the Azure path's text-only coaching pass. */
function buildAzureTextCoachingPrompt(
  findings: readonly PronunciationCorrection[],
  observations: readonly BlindIntelligibilityObservation[],
  l1Lang: string,
  explanationLanguage = '',
): string {
  const blindByTurn = associateByTurn(observations)
  const evidence = findings.map((finding) => {
    const blind = finding.turnIndex === null ? undefined : blindByTurn.get(finding.turnIndex)
    return new JSONObject()
      .put('turn_index', finding.turnIndex)
      .put('target', finding.corrected)
      .put('blind_listener_heard', blind?.heardTranscript ?? '')
      .put('blind_outcome', blind === undefined ? '' : IntelligibilityOutcome.wireName(blind.outcome))
      .put('specialist_evidence', finding.explanation)
      .put('start_ms', finding.startMs ?? 0)
      .put('end_ms', finding.endMs ?? 0)
      .toString()
  }).join('\n')
  return ktTrimIndent(`
            You are an intelligibility coach. Audio has already been measured by blind speech
            recognition and a specialist pronunciation engine. You receive TEXT EVIDENCE ONLY.
            Do not decide pass/fail, add targets, or coach toward a native accent.

            Learner L1: ${l1Name(l1Lang)}
            Evidence, one JSON object per line:
            ${evidence}

            For each supplied target, give one concrete, brief action that can make that word
            easier for an ordinary listener to catch. Preserve turn_index, target, start_ms and
            end_ms exactly. Never mention a numeric pronunciation score. Use confidence 0.80.${coachingLanguageNote(explanationLanguage)}
            Return ONLY a JSON array with:
            turn_index, target, heard_as, issue, coaching_tip, severity (moderate|major),
            confidence, pattern, start_ms, end_ms.
        `)
}

/** Kotlin `runCatching { block() }.getOrNull()` (catches everything, cancellation included). */
async function runCatchingOrNull<T>(block: () => T | Promise<T>): Promise<T | null> {
  try {
    return await block()
  } catch {
    return null
  }
}

export interface AzureAnalysisOptions {
  azureKey: string
  azureRegion: string
  sources: readonly PronunciationAudioSource[]
  l1Lang?: string
  domain?: string
  geminiApiKey?: string
  geminiModel?: string
  explanationLanguage?: string
  budgetMs?: number | null
}

async function analyzePronunciationSegmentsWithAzureDetailed(
  options: AzureAnalysisOptions,
  providers: PronunciationProviders,
  clock: MonotonicClock = defaultClock,
): Promise<PronunciationAnalysisResult> {
  const {
    azureKey, azureRegion, sources, l1Lang = 'ko', geminiApiKey = '',
    geminiModel = DEFAULT_GEMINI_ANALYSIS_MODEL, explanationLanguage = '', budgetMs = null,
  } = options
  if (ktIsBlank(azureKey) || ktIsBlank(azureRegion)) {
    return pronunciationAnalysisResult([], [])
  }
  const budget = new PronunciationTimeBudget(budgetMs, clock)
  const observations: BlindIntelligibilityObservation[] = []
  const findings: PronunciationCorrection[] = []

  for (const source of byTurn(sources)) {
    // Turns already measured stay measured; only the unstarted ones are given up.
    if (budget.spent()) break
    if (source.byteSize < MIN_AUDIO_BYTES || ktIsBlank(source.transcriptText)) continue
    const loaded = await runCatchingOrNull(() => source.loadAudio())
    const bytes = loaded !== null && loaded.length >= MIN_AUDIO_BYTES ? loaded : null
    if (bytes === null) continue
    const blindResult = await providers.azure.transcribeBlind(azureKey, azureRegion, bytes, source.mimeType)
    const comprehensibility = azureComprehensibility(blindResult.confidence, blindResult.uncertainWords.length)
    const criticalItemsClear = blindResult.confidence >= 0.72 && blindResult.uncertainWords.length <= 1
    const assessment = IntelligibilityComparator.assess(
      source.transcriptText,
      blindResult.text,
      blindResult.uncertainWords,
      comprehensibility,
      blindResult.confidence,
      criticalItemsClear,
    )
    const observation = blindIntelligibilityObservation({
      turnIndex: source.turnIndex,
      expectedTranscript: source.transcriptText.slice(0, 900),
      heardTranscript: blindResult.text.slice(0, 900),
      uncertainWords: blindResult.uncertainWords,
      comprehensibility,
      confidence: blindResult.confidence,
      criticalItemsClear,
      wordMatchRate: assessment.wordMatchRate,
      criticalDifferences: assessment.criticalDifferences,
      outcome: assessment.outcome,
    })
    observations.push(observation)
    if (
      assessment.outcome !== IntelligibilityOutcome.COMFORTABLE &&
      assessment.outcome !== IntelligibilityOutcome.COULD_NOT_ASSESS
    ) {
      const specialistEvidence = await runCatchingOrNull(() =>
        providers.azure.assessPronunciation(azureKey, azureRegion, bytes, source.transcriptText, source.mimeType))
      if (specialistEvidence !== null) {
        findings.push(...correctionsFromAzureEvidence(source, observation, specialistEvidence))
      }
    }
  }

  let diagnosticModel = findings.length === 0 ? '' : 'azure-pronunciation-assessment'
  let finalFindings = findings
  // The coaching pass only rewrites tips onto findings Azure already produced, so skipping it
  // when the budget is gone costs polish, not evidence.
  if (findings.length > 0 && !ktIsBlank(geminiApiKey) && !budget.spent()) {
    const refined = (await runCatchingOrNull(async () => {
      const call = await providers.withGeminiTextFallbackTracked(geminiModel, (model) =>
        providers.gemini.generateContent(
          geminiApiKey,
          model,
          buildAzureTextCoachingPrompt(findings, observations, l1Lang, explanationLanguage),
        ))
      diagnosticModel += `+gemini-text:${call.modelUsed}`
      const sourceByTurn = associateByTurn(sources)
      const allowed = new Map<string, PronunciationCorrection>()
      for (const f of findings) allowed.set(`${f.turnIndex}:${normalizeWords(f.corrected)}`, f)
      const out: PronunciationCorrection[] = []
      for (const coached of parseBatchResponse(call.value, sources, observations)) {
        const original = allowed.get(`${coached.turnIndex}:${normalizeWords(coached.corrected)}`)
        if (original === undefined) continue
        const copy = { ...coached, original: original.original, startMs: original.startMs, endMs: original.endMs }
        if (copy.turnIndex !== null && sourceByTurn.has(copy.turnIndex)) out.push(copy)
      }
      return out
    })) ?? []
    if (refined.length > 0) finalFindings = [...refined]
  }

  return pronunciationAnalysisResult(
    rankCorrections(finalFindings),
    distinctByTurn(observations),
    'azure-speech-stt',
    diagnosticModel,
  )
}

/** distinctBy { it.turnIndex } (first occurrence wins). */
function distinctByTurn(xs: readonly BlindIntelligibilityObservation[]): BlindIntelligibilityObservation[] {
  const seen = new Set<number>()
  return xs.filter((x) => {
    if (seen.has(x.turnIndex)) return false
    seen.add(x.turnIndex)
    return true
  })
}

const SEVERITIES: ReadonlySet<string> = new Set(['moderate', 'major'])

function parseBatchResponse(
  raw: string,
  sources: readonly PronunciationAudioSource[],
  blindObservations: readonly BlindIntelligibilityObservation[] = [],
): PronunciationCorrection[] {
  const text = stripFence(raw)
  const sourceByTurn = associateByTurn(sources)
  const blindByTurn = associateByTurn(blindObservations)
  let items: JSONArray
  try {
    items = new JSONArray(ktTrim(text))
  } catch {
    return []
  }
  const out: PronunciationCorrection[] = []
  for (let i = 0; i < items.length(); i++) {
    const item = items.optJSONObject(i)
    if (item === null) continue
    const turnIndex = item.optInt('turn_index', -1)
    const source = sourceByTurn.get(turnIndex)
    if (source === undefined) continue
    const target = ktTrim(item.optString('target', item.optString('word', '')))
    const heardAs = ktTrim(item.optString('heard_as', ''))
    const issue = ktTrim(item.optString('issue', ''))
    const tip = ktTrim(item.optString('coaching_tip', item.optString('correction', '')))
    const severity = ktTrim(item.optString('severity', '')).toLowerCase()
    const confidence = item.optDouble('confidence', 0.0)
    const pattern = ktTrim(item.optString('pattern', 'other')).toLowerCase()
    const startMs = item.optInt('start_ms', -1)
    const endMs = item.optInt('end_ms', -1)
    const normalizedTarget = normalizeWords(target)

    if (!transcriptContainsTarget(source.transcriptText, target)) continue
    if (!SEVERITIES.has(severity) || confidence < MIN_CONFIDENCE) continue
    if (!PATTERNS.has(pattern)) continue
    if (ktIsBlank(issue) || ktIsBlank(tip)) continue
    const replayWindow = startMs >= 0 &&
      endMs > startMs &&
      endMs - startMs <= 8_000 &&
      endMs <= 120_000
      ? [startMs, endMs] as const
      : null
    const blind = blindByTurn.get(turnIndex)
    if (blind !== undefined) {
      const targetHeardClearly = transcriptContainsTarget(blind.heardTranscript, target)
      const targetMarkedUncertain = blind.uncertainWords.some((it) =>
        normalizeWords(it).includes(normalizedTarget) || normalizedTarget.includes(normalizeWords(it)))
      if (
        targetHeardClearly &&
        !targetMarkedUncertain &&
        blind.comprehensibility > 3 &&
        blind.outcome === IntelligibilityOutcome.COMFORTABLE
      ) {
        continue
      }
    }

    const original = !ktIsBlank(heardAs) && normalizeWords(heardAs) !== normalizedTarget
      ? `${target} (sounded like: ${heardAs})`
      : `Unclear pronunciation of: ${target}`
    const confidencePercent = ktDoubleToInt(ktCoerceInDouble(confidence, 0.0, 1.0) * 100)
    out.push(pronunciationCorrection({
      turnIndex,
      original,
      // The practice target stays normal orthography so TTS and SRS ask the
      // learner to say the word, not to read an explanatory phonetic sentence.
      corrected: target,
      explanation: `[Pronunciation - ${severity} - ${confidencePercent}% confidence] ${issue} Tip: ${tip}`,
      severity,
      confidence: ktCoerceInDouble(confidence, 0.0, 1.0),
      pattern,
      startMs: replayWindow?.[0] ?? null,
      endMs: replayWindow?.[1] ?? null,
    }))
  }
  return out
}

export interface GeminiAnalysisOptions {
  apiKey: string
  sources: readonly PronunciationAudioSource[]
  l1Lang?: string
  domain?: string
  model?: string
  explanationLanguage?: string
  budgetMs?: number | null
}

async function analyzePronunciationSegments(
  options: Omit<GeminiAnalysisOptions, 'explanationLanguage' | 'budgetMs'>,
  providers: PronunciationProviders,
  clock: MonotonicClock = defaultClock,
): Promise<PronunciationCorrection[]> {
  return (await analyzePronunciationSegmentsDetailed({
    apiKey: options.apiKey,
    sources: options.sources,
    l1Lang: options.l1Lang,
    domain: options.domain,
    model: options.model,
  }, providers, clock)).corrections
}

async function analyzePronunciationSegmentsDetailed(
  options: GeminiAnalysisOptions,
  providers: PronunciationProviders,
  clock: MonotonicClock = defaultClock,
): Promise<PronunciationAnalysisResult> {
  const {
    apiKey, sources, l1Lang = 'ko', domain = 'clinical', model = DEFAULT_GEMINI_ANALYSIS_MODEL,
    explanationLanguage = '', budgetMs = null,
  } = options
  if (ktIsBlank(apiKey)) return pronunciationAnalysisResult([], [])
  const budget = new PronunciationTimeBudget(budgetMs, clock)
  const findings: PronunciationCorrection[] = []
  const observations: BlindIntelligibilityObservation[] = []
  let blindModelUsed = ''
  let diagnosticModelUsed = ''
  for (const batch of batchSources(sources)) {
    // Each batch costs two multimodal round-trips. Stop before starting one we cannot
    // finish, and keep every batch already folded into `findings`/`observations`.
    if (budget.spent()) break
    const loaded: [PronunciationAudioSource, InlineAudioPart][] = []
    for (const source of batch) {
      const bytes = await runCatchingOrNull(() => source.loadAudio())
      if (bytes !== null && bytes.length >= MIN_AUDIO_BYTES) {
        loaded.push([source, {
          bytes,
          mimeType: source.mimeType,
          label: `Unscripted learner audio for [turn ${source.turnIndex}]`,
        }])
      }
    }
    if (loaded.length === 0) continue
    const loadedSources = loaded.map((it) => it[0])
    const parts = loaded.map((it) => it[1])
    let blindCall: GeminiFallbackResult<string>
    try {
      blindCall = await providers.withGeminiAudioFallbackTracked(model, (m) =>
        providers.gemini.generateContentWithAudioParts(
          apiKey, m, parts, buildBlindPrompt(loadedSources, domain), blindResponseSchema(), budget.remainingMs(),
        ))
    } catch (e) {
      if (isCancellation(e)) throw e
      continue
    }
    blindModelUsed = blindCall.modelUsed
    const batchObservations = parseBlindResponse(blindCall.value, loadedSources)
    // A reference-aware judge must not run when the blind evidence is missing; otherwise
    // expected-text priming recreates the old false-confidence path.
    if (batchObservations.length === 0) continue
    observations.push(...batchObservations)
    // Keep the blind evidence already paid for when the budget ran out on it.
    if (budget.spent()) break

    let diagnosticCall: GeminiFallbackResult<string>
    try {
      diagnosticCall = await providers.withGeminiAudioFallbackTracked(blindCall.modelUsed, (m) =>
        providers.gemini.generateContentWithAudioParts(
          apiKey, m, parts,
          buildBatchPrompt(loadedSources, l1Lang, domain, batchObservations, explanationLanguage),
          responseSchema(), budget.remainingMs(),
        ))
    } catch (e) {
      if (isCancellation(e)) throw e
      continue
    }
    diagnosticModelUsed = diagnosticCall.modelUsed
    findings.push(...parseBatchResponse(diagnosticCall.value, loadedSources, batchObservations))
  }

  return pronunciationAnalysisResult(
    rankCorrections(findings),
    distinctByTurn(observations),
    blindModelUsed,
    diagnosticModelUsed,
  )
}

export interface SingleBufferAnalysisOptions {
  apiKey: string
  audioBytes: Uint8Array
  transcript: readonly KtAnyMap[]
  l1Lang?: string
  sampleRate?: number
  domain?: string
  model?: string
}

/** Backward-compatible single-buffer entry point used by focused speaking checks/tests. */
async function analyzePronunciation(
  options: SingleBufferAnalysisOptions,
  providers: PronunciationProviders,
  clock: MonotonicClock = defaultClock,
): Promise<PronunciationCorrection[]> {
  const {
    apiKey, audioBytes, transcript, l1Lang = 'ko', sampleRate = 16000, domain = 'clinical',
    model = DEFAULT_GEMINI_ANALYSIS_MODEL,
  } = options
  if (audioBytes.length < MIN_AUDIO_BYTES || ktIsBlank(apiKey)) return []
  const userTurns: [number, KtAnyMap][] = []
  transcript.forEach((turn, index) => { if (ktMapGet(turn, 'role') === 'user') userTurns.push([index, turn]) })
  if (userTurns.length === 0) return []
  const bounded = audioBytes.length > MAX_AUDIO_BYTES ? audioBytes.slice(0, MAX_AUDIO_BYTES) : audioBytes
  const combinedText = userTurns.map(([, t]) => ktAnyToString(ktMapGet(t, 'text')) ?? '').join(' ')
  const firstIndex = userTurns[0][0]
  return analyzePronunciationSegments({
    apiKey,
    sources: [pronunciationAudioSource({
      turnIndex: firstIndex,
      transcriptText: combinedText,
      byteSize: bounded.length,
      mimeType: `audio/pcm;rate=${sampleRate}`,
      loadAudio: () => bounded,
    })],
    l1Lang,
    domain,
    model,
  }, providers, clock)
}

export const PronunciationEngine = {
  MAX_AUDIO_BYTES,
  MIN_AUDIO_BYTES,
  MAX_CORRECTIONS,
  MIN_CONFIDENCE,
  PATTERNS,
  rankCorrections,
  blindResponseSchema,
  responseSchema,
  l1Name,
  buildIndexedUserTranscript,
  parseTurnIndex,
  batchSources,
  buildBlindPrompt,
  parseBlindResponse,
  coachingLanguageNote,
  buildBatchPrompt,
  azureComprehensibility,
  correctionsFromAzureEvidence,
  buildAzureTextCoachingPrompt,
  analyzePronunciationSegmentsWithAzureDetailed,
  parseBatchResponse,
  analyzePronunciationSegments,
  analyzePronunciationSegmentsDetailed,
  analyzePronunciation,
}
