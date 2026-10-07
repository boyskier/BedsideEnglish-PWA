// Port of analysis/CostTracker.kt — token counting and API cost tracking for a single session
// (analysis backend + voice backend).
//
// Kotlin (CostTracker.kt)                         -> TS (this file, `CostTracker.*`)
//   pricing constants              :17-82          -> CostTracker.CLAUDE_INPUT_PRICE_PER_1M ... SPEECH_CHARS_PER_SECOND
//   geminiAudioTokensPerSecond     :66             -> geminiAudioTokensPerSecond
//   estimateOpenaiOutputAudioTokens:84 (private)   -> estimateOpenaiOutputAudioTokens (module-private)
//   SessionCostReport              :90             -> class SessionCostReport (copy/equals/hashCode/toString)
//   LlmModelPricing/VoiceModelPricing :194/:203    -> interfaces + llmModelPricing/voiceModelPricing factories
//   VOICE_MODEL_PRICING            :223            -> VOICE_MODEL_PRICING
//   lookupVoiceModelPricing        :261            -> lookupVoiceModelPricing
//   voiceModelFamilyKey            :279 (private)  -> voiceModelFamilyKey (module-private)
//   computeVoiceCost               :285            -> computeVoiceCost
//   ALL_MODEL_PRICING              :305            -> ALL_MODEL_PRICING
//   lookupModelPricing             :348            -> lookupModelPricing
//   computeClaudeCost              :366            -> computeClaudeCost
//   computeAnalysisCost            :377            -> computeAnalysisCost
//   VoiceTurn / VoiceCostEstimate  :408/:411       -> interfaces + voiceTurn/voiceCostEstimate
//   systemPromptCharsFor           :431            -> systemPromptCharsFor
//   estimateGeminiLiveCost         :469            -> estimateGeminiLiveCost
//   walkLiveContext                :506 (private)  -> walkLiveContext (module-private)
//   computeGeminiVoiceCost         :551            -> computeGeminiVoiceCost
//   speechAudioTokens              :566 (private)  -> speechAudioTokens (module-private)
//   computeGeminiVoiceCostPythonParity :581        -> computeGeminiVoiceCostPythonParity
//   computeOpenaiVoiceCost         :591            -> computeOpenaiVoiceCost
//   round6                         :600 (private)  -> round6 (module-private; kotlin.math.round = rint)
//   buildReportFromSession         :616            -> buildReportFromSession
//   estimateTypicalSessionCostUsd  :759            -> estimateTypicalSessionCostUsd
//   estimateTypicalSessionCostFromSamples :785     -> estimateTypicalSessionCostFromSamples
//   typicalSessionFallbackCostUsd  :811 (private)  -> typicalSessionFallbackCostUsd (module-private)
//   formatReportText               :834            -> formatReportText
//
// Kotlin `Int` arithmetic wraps at 32 bits and `Double.toInt()` saturates; both are reproduced
// (iadd/isub/imul/dToInt) wherever an Int expression is evaluated.

import { JSONArray } from '@/lib/orgjson'
import { capitalizeFirst, intDiv, jFormat, ktDouble, ktIsBlank, ktIsNotBlank, ktTrim } from '@/lib/kt'
import { javaStringHash } from '@/lib/orgjson'
import type { SessionCostSample, SessionEntity } from '@/domain/db/Entities'
import { voiceApiUsage, VoiceApiUsages, type VoiceApiUsage } from '@/domain/voice/VoiceApiUsage'
import type { LlmUsage } from '@/domain/api/LlmUsage'
import { IllegalArgumentException, isCancellation } from '@/domain/api/JvmExceptions'
import { equalsIgnoreCase, removePrefix } from '@/domain/api/KtStrings'

const INT_MAX = 2147483647
const INT_MIN = -2147483648
const iadd = (a: number, b: number): number => (a + b) | 0
const isub = (a: number, b: number): number => (a - b) | 0
const imul = (a: number, b: number): number => Math.imul(a, b)
/** Kotlin `Double.toInt()`: truncates toward zero, saturates, NaN -> 0. */
const dToInt = (x: number): number => (Number.isNaN(x) ? 0 : x >= INT_MAX ? INT_MAX : x <= INT_MIN ? INT_MIN : Math.trunc(x) | 0)
/** Kotlin `Double.toLong()` (values here stay far inside +-2^53). */
const dToLong = (x: number): number => (Number.isNaN(x) ? 0 : Math.trunc(x))
const imax = (a: number, b: number): number => (a >= b ? a : b)
const imin = (a: number, b: number): number => (a <= b ? a : b)
const coerceAtLeast = (v: number, min: number): number => (v < min ? min : v)

/** kotlin.math.round(Double) == Math.rint: nearest integer, ties to even. */
function rint(x: number): number {
  if (!Number.isFinite(x)) return x
  const f = Math.floor(x)
  const diff = x - f
  if (diff < 0.5) return f
  if (diff > 0.5) return f + 1
  return f % 2 === 0 ? f : f + 1
}

function round6(v: number): number {
  return Number.isNaN(v) || !Number.isFinite(v) || v < 0.0 ? 0.0 : rint(v * 1_000_000) / 1_000_000
}

// Anthropic Claude pricing (per 1M tokens, USD) — claude-sonnet-4-6 (the analysis model).
const CLAUDE_INPUT_PRICE_PER_1M = 3.0
const CLAUDE_OUTPUT_PRICE_PER_1M = 15.0

// Non-Claude analysis (text) pricing (per 1M tokens, USD), approximate.
const GEMINI_ANALYSIS_INPUT_PRICE_PER_1M = 0.5
const GEMINI_ANALYSIS_OUTPUT_PRICE_PER_1M = 3.0
const OPENAI_ANALYSIS_INPUT_PRICE_PER_1M = 1.25
const OPENAI_ANALYSIS_OUTPUT_PRICE_PER_1M = 10.0

const ANALYSIS_PROVIDER_LABELS: ReadonlyMap<string, string> = new Map([
  ['claude', 'Claude API'],
  ['gemini', 'Gemini API'],
  ['openai', 'OpenAI API'],
  ['demo', 'Demo Mode (no API)'],
])

/** The Kotlin anonymous HashMap subclass whose `get` never returns null (CostTracker.kt:32). */
class DefaultingModelMap extends Map<string, string> {
  override get(key: string): string {
    return super.get(key) ?? 'claude-sonnet-4-6'
  }
}

const ANALYSIS_PROVIDER_MODELS: DefaultingModelMap = new DefaultingModelMap([
  ['claude', 'claude-sonnet-4-6'],
  ['gemini', 'gemini-3.5-flash'],
  ['openai', 'gpt-5.1'],
])

// Gemini Live pricing (per 1M tokens, USD) for the default Live model.
const GEMINI_TEXT_INPUT_PRICE_PER_1M = 0.75
const GEMINI_AUDIO_INPUT_PRICE_PER_1M = 3.0
const GEMINI_TEXT_OUTPUT_PRICE_PER_1M = 4.5
const GEMINI_AUDIO_OUTPUT_PRICE_PER_1M = 12.0

/** Audio tokens per second of 16 kHz PCM (see CostTracker.kt:51-63). */
const GEMINI_3X_AUDIO_SECONDS_TO_TOKENS = 32
const GEMINI_2X_AUDIO_SECONDS_TO_TOKENS = 25

const GEMINI_2X_FAMILY = /gemini-(1\.|2\.|2-|live-2)/

/** Audio tokens per second for a Live model id, defaulting to the current 3.x generation. */
function geminiAudioTokensPerSecond(model: string): number {
  const clean = removePrefix(ktTrim(model), 'models/').toLowerCase()
  if (clean.length === 0) return GEMINI_3X_AUDIO_SECONDS_TO_TOKENS
  if (GEMINI_2X_FAMILY.test(clean)) return GEMINI_2X_AUDIO_SECONDS_TO_TOKENS
  return GEMINI_3X_AUDIO_SECONDS_TO_TOKENS
}

// OpenAI Realtime pricing (per 1M tokens, USD) — gpt-4o-realtime-preview.
const OPENAI_AUDIO_INPUT_PRICE_PER_1M = 32.0
const OPENAI_AUDIO_OUTPUT_PRICE_PER_1M = 64.0
const OPENAI_TEXT_INPUT_PRICE_PER_1M = 4.0
const OPENAI_TEXT_OUTPUT_PRICE_PER_1M = 24.0
const OPENAI_AUDIO_SECONDS_TO_TOKENS = 32
const SPEECH_CHARS_PER_SECOND = 15

function estimateOpenaiOutputAudioTokens(outputChars: number): number {
  if (outputChars <= 0) return 0
  const estOutputSeconds = outputChars / SPEECH_CHARS_PER_SECOND
  return imax(dToInt(estOutputSeconds * OPENAI_AUDIO_SECONDS_TO_TOKENS), 1)
}

/** Kotlin `java.lang.Double.hashCode(value)`. */
function doubleHashCode(d: number): number {
  const view = new DataView(new ArrayBuffer(8))
  view.setFloat64(0, Number.isNaN(d) ? NaN : d)
  const hi = view.getInt32(0)
  const lo = view.getInt32(4)
  return (hi ^ lo) | 0
}

export interface SessionCostReportInit {
  sessionId?: number | null
  createdAt?: string
  mode?: string
  caseName?: string
  voiceBackend?: string
  durationSeconds?: number
  analysisProvider?: string
  analysisModel?: string
  claudeInputTokens?: number
  claudeOutputTokens?: number
  claudeCachedInputTokens?: number
  voiceAudioSeconds?: number
  voiceTranscriptChars?: number
  voiceEstimatedInputTokens?: number
  voiceEstimatedOutputTokens?: number
  claudeCostUsd?: number
  voiceCostUsd?: number
  totalCostUsd?: number
  notes?: string[]
}

/** CostTracker.SessionCostReport — a regular class with data-class-like members (CostTracker.kt:90). */
export class SessionCostReport {
  readonly sessionId: number | null
  readonly createdAt: string
  readonly mode: string
  readonly caseName: string
  readonly voiceBackend: string
  readonly durationSeconds: number
  readonly analysisProvider: string
  readonly analysisModel: string
  claudeInputTokens: number
  claudeOutputTokens: number
  claudeCachedInputTokens: number
  voiceAudioSeconds: number
  voiceTranscriptChars: number
  voiceEstimatedInputTokens: number
  voiceEstimatedOutputTokens: number
  claudeCostUsd: number
  voiceCostUsd: number
  totalCostUsd: number
  readonly notes: string[]

  constructor(init: SessionCostReportInit = {}) {
    this.sessionId = init.sessionId ?? null
    this.createdAt = init.createdAt ?? ''
    this.mode = init.mode ?? ''
    this.caseName = init.caseName ?? ''
    this.voiceBackend = init.voiceBackend ?? ''
    this.durationSeconds = init.durationSeconds ?? 0
    this.analysisProvider = init.analysisProvider ?? 'claude'
    this.analysisModel = init.analysisModel ?? ''
    this.claudeInputTokens = init.claudeInputTokens ?? 0
    this.claudeOutputTokens = init.claudeOutputTokens ?? 0
    this.claudeCachedInputTokens = init.claudeCachedInputTokens ?? 0
    this.voiceAudioSeconds = init.voiceAudioSeconds ?? 0
    this.voiceTranscriptChars = init.voiceTranscriptChars ?? 0
    this.voiceEstimatedInputTokens = init.voiceEstimatedInputTokens ?? 0
    this.voiceEstimatedOutputTokens = init.voiceEstimatedOutputTokens ?? 0
    this.claudeCostUsd = init.claudeCostUsd ?? 0.0
    this.voiceCostUsd = init.voiceCostUsd ?? 0.0
    this.totalCostUsd = init.totalCostUsd ?? 0.0
    this.notes = init.notes ?? []
  }

  /** Kotlin `copy(...)`: the notes list is always a fresh ArrayList (CostTracker.kt:111-140). */
  copy(overrides: SessionCostReportInit = {}): SessionCostReport {
    const base: SessionCostReportInit = {
      sessionId: this.sessionId,
      createdAt: this.createdAt,
      mode: this.mode,
      caseName: this.caseName,
      voiceBackend: this.voiceBackend,
      durationSeconds: this.durationSeconds,
      analysisProvider: this.analysisProvider,
      analysisModel: this.analysisModel,
      claudeInputTokens: this.claudeInputTokens,
      claudeOutputTokens: this.claudeOutputTokens,
      claudeCachedInputTokens: this.claudeCachedInputTokens,
      voiceAudioSeconds: this.voiceAudioSeconds,
      voiceTranscriptChars: this.voiceTranscriptChars,
      voiceEstimatedInputTokens: this.voiceEstimatedInputTokens,
      voiceEstimatedOutputTokens: this.voiceEstimatedOutputTokens,
      claudeCostUsd: this.claudeCostUsd,
      voiceCostUsd: this.voiceCostUsd,
      totalCostUsd: this.totalCostUsd,
      notes: [...this.notes],
    }
    const merged: SessionCostReportInit = { ...base }
    for (const [k, v] of Object.entries(overrides)) if (v !== undefined) (merged as Record<string, unknown>)[k] = v
    return new SessionCostReport({ ...merged, notes: [...(merged.notes ?? [])] })
  }

  equals(other: unknown): boolean {
    if (this === other) return true
    if (!(other instanceof SessionCostReport)) return false
    return this.sessionId === other.sessionId &&
      this.createdAt === other.createdAt &&
      this.mode === other.mode &&
      this.caseName === other.caseName &&
      this.voiceBackend === other.voiceBackend &&
      this.durationSeconds === other.durationSeconds &&
      this.analysisProvider === other.analysisProvider &&
      this.analysisModel === other.analysisModel &&
      this.claudeInputTokens === other.claudeInputTokens &&
      this.claudeOutputTokens === other.claudeOutputTokens &&
      this.claudeCachedInputTokens === other.claudeCachedInputTokens &&
      this.voiceAudioSeconds === other.voiceAudioSeconds &&
      this.voiceTranscriptChars === other.voiceTranscriptChars &&
      this.voiceEstimatedInputTokens === other.voiceEstimatedInputTokens &&
      this.voiceEstimatedOutputTokens === other.voiceEstimatedOutputTokens &&
      this.claudeCostUsd === other.claudeCostUsd &&
      this.voiceCostUsd === other.voiceCostUsd &&
      this.totalCostUsd === other.totalCostUsd &&
      this.notes.length === other.notes.length && this.notes.every((n, i) => n === other.notes[i])
  }

  hashCode(): number {
    let result = this.sessionId ?? 0
    result = iadd(imul(31, result), javaStringHash(this.createdAt))
    result = iadd(imul(31, result), javaStringHash(this.mode))
    result = iadd(imul(31, result), javaStringHash(this.caseName))
    result = iadd(imul(31, result), javaStringHash(this.voiceBackend))
    result = iadd(imul(31, result), this.durationSeconds)
    result = iadd(imul(31, result), javaStringHash(this.analysisProvider))
    result = iadd(imul(31, result), javaStringHash(this.analysisModel))
    result = iadd(imul(31, result), this.claudeInputTokens)
    result = iadd(imul(31, result), this.claudeOutputTokens)
    result = iadd(imul(31, result), this.claudeCachedInputTokens)
    result = iadd(imul(31, result), this.voiceAudioSeconds)
    result = iadd(imul(31, result), this.voiceTranscriptChars)
    result = iadd(imul(31, result), this.voiceEstimatedInputTokens)
    result = iadd(imul(31, result), this.voiceEstimatedOutputTokens)
    result = iadd(imul(31, result), doubleHashCode(this.claudeCostUsd))
    result = iadd(imul(31, result), doubleHashCode(this.voiceCostUsd))
    result = iadd(imul(31, result), doubleHashCode(this.totalCostUsd))
    let listHash = 1
    for (const n of this.notes) listHash = iadd(imul(31, listHash), javaStringHash(n))
    result = iadd(imul(31, result), listHash)
    return result
  }

  toString(): string {
    return `SessionCostReport(sessionId=${this.sessionId ?? 'null'}, createdAt='${this.createdAt}', mode='${this.mode}', caseName='${this.caseName}', voiceBackend='${this.voiceBackend}', durationSeconds=${this.durationSeconds}, analysisProvider='${this.analysisProvider}', analysisModel='${this.analysisModel}', claudeInputTokens=${this.claudeInputTokens}, claudeOutputTokens=${this.claudeOutputTokens}, claudeCachedInputTokens=${this.claudeCachedInputTokens}, voiceAudioSeconds=${this.voiceAudioSeconds}, voiceTranscriptChars=${this.voiceTranscriptChars}, voiceEstimatedInputTokens=${this.voiceEstimatedInputTokens}, voiceEstimatedOutputTokens=${this.voiceEstimatedOutputTokens}, claudeCostUsd=${ktDouble(this.claudeCostUsd)}, voiceCostUsd=${ktDouble(this.voiceCostUsd)}, totalCostUsd=${ktDouble(this.totalCostUsd)}, notes=[${this.notes.join(', ')}])`
  }
}

export interface LlmModelPricing {
  provider: string
  displayName: string
  inputPricePer1M: number
  outputPricePer1M: number
  cachePricePer1M: number | null
  aliases: string[]
}

export function llmModelPricing(
  provider: string, displayName: string, inputPricePer1M: number, outputPricePer1M: number,
  cachePricePer1M: number | null = null, aliases: string[] = [],
): LlmModelPricing {
  return { provider, displayName, inputPricePer1M, outputPricePer1M, cachePricePer1M, aliases }
}

export interface VoiceModelPricing {
  provider: string
  aliases: string[]
  textInputPricePer1M: number
  audioInputPricePer1M: number
  textOutputPricePer1M: number
  audioOutputPricePer1M: number
  cachedTextInputPricePer1M: number
  cachedAudioInputPricePer1M: number
}

export function voiceModelPricing(
  provider: string, aliases: string[], textInputPricePer1M: number, audioInputPricePer1M: number,
  textOutputPricePer1M: number, audioOutputPricePer1M: number,
  cachedTextInputPricePer1M = 0.0, cachedAudioInputPricePer1M = 0.0,
): VoiceModelPricing {
  return {
    provider, aliases, textInputPricePer1M, audioInputPricePer1M, textOutputPricePer1M,
    audioOutputPricePer1M, cachedTextInputPricePer1M, cachedAudioInputPricePer1M,
  }
}

/** Standard paid-tier list prices, verified against provider pricing on 2026-07-24 (CostTracker.kt:223). */
const VOICE_MODEL_PRICING: readonly VoiceModelPricing[] = [
  voiceModelPricing('gemini', ['gemini-3.1-flash-live-preview', 'gemini-3.1-flash-live'], 0.75, 3.0, 4.5, 12.0, 0.075, 0.3),
  voiceModelPricing(
    'gemini',
    ['gemini-2.5-flash-native-audio-preview-12-2025', 'gemini-2.5-flash-native-audio', 'gemini-2.5-flash-live', 'gemini-live-2.5-flash'],
    0.5, 3.0, 2.0, 12.0, 0.05, 0.3,
  ),
  voiceModelPricing('openai', ['gpt-realtime-2.1', 'gpt-realtime-2'], 4.0, 32.0, 24.0, 64.0, 0.4, 0.4),
  voiceModelPricing('openai', ['gpt-4o-realtime-preview'], 5.0, 40.0, 20.0, 80.0, 2.5, 2.5),
]

/** Charges nothing, for backends that genuinely cost nothing (mock) or are unrecognized. */
const FREE_VOICE_PRICING = voiceModelPricing('none', [], 0.0, 0.0, 0.0, 0.0)

/** "gemini-2.5-flash-native-audio-preview-12-2025" -> "gemini-2.5"; used for fuzzy matching. */
function voiceModelFamilyKey(model: string): string {
  const m = /^([a-z]+)[-.]?(\d+(?:\.\d+)?)/.exec(model)
  return m ? `${m[1]}-${m[2]}` : model
}

function lookupVoiceModelPricing(provider: string, model: string): VoiceModelPricing {
  const clean = removePrefix(ktTrim(model), 'models/').toLowerCase()
  const forProvider = VOICE_MODEL_PRICING.filter((it) => equalsIgnoreCase(it.provider, provider))
  if (forProvider.length === 0) return FREE_VOICE_PRICING
  const exact = forProvider.find((pricing) => pricing.aliases.some((alias) => clean === alias || clean.startsWith(`${alias}-`)))
  if (exact !== undefined) return exact
  // Family heuristic for ids the alias list has not caught up with yet.
  if (clean.length > 0) {
    const cleanFamily = voiceModelFamilyKey(clean)
    const family = forProvider.find((pricing) => pricing.aliases.some((alias) => voiceModelFamilyKey(alias) === cleanFamily))
    if (family !== undefined) return family
  }
  return forProvider[0]
}

/** List-price cost from provider-reported realtime token modalities. */
function computeVoiceCost(usage: VoiceApiUsage): number {
  const pricing = lookupVoiceModelPricing(usage.provider, usage.model)
  const cachedText = imin(coerceAtLeast(usage.cachedInputTextTokens, 0), coerceAtLeast(usage.inputTextTokens, 0))
  const cachedAudio = imin(coerceAtLeast(usage.cachedInputAudioTokens, 0), coerceAtLeast(usage.inputAudioTokens, 0))
  const costPerMillion =
    coerceAtLeast(isub(usage.inputTextTokens, cachedText), 0) * pricing.textInputPricePer1M +
    coerceAtLeast(isub(usage.inputAudioTokens, cachedAudio), 0) * pricing.audioInputPricePer1M +
    cachedText * pricing.cachedTextInputPricePer1M +
    cachedAudio * pricing.cachedAudioInputPricePer1M +
    iadd(usage.outputTextTokens, usage.thinkingTokens) * pricing.textOutputPricePer1M +
    usage.outputAudioTokens * pricing.audioOutputPricePer1M
  return round6(costPerMillion / 1_000_000)
}

const ALL_MODEL_PRICING: readonly LlmModelPricing[] = [
  // --- Anthropic Claude (2026 & Legacy) ---
  llmModelPricing('claude', 'Claude Sonnet 5', 3.0, 15.0, 0.3, ['claude-sonnet-5', 'claude-5-sonnet', 'claude-sonnet-5-20260620']),
  llmModelPricing('claude', 'Claude Opus 4.8', 5.0, 25.0, 0.5, ['claude-opus-4-8', 'claude-4-8-opus']),
  llmModelPricing('claude', 'Claude Fable 5', 10.0, 50.0, 1.0, ['claude-fable-5']),
  llmModelPricing('claude', 'Claude Haiku 4.5', 1.0, 5.0, 0.1, ['claude-haiku-4-5']),
  llmModelPricing('claude', 'Claude 3.7 Sonnet', 3.0, 15.0, 0.3, ['claude-3-7-sonnet-20250219', 'claude-3-7-sonnet-latest']),
  llmModelPricing('claude', 'Claude 3.5 Sonnet', 3.0, 15.0, 0.3, ['claude-3-5-sonnet-20241022', 'claude-3-5-sonnet-latest', 'claude-sonnet-4-6']),
  llmModelPricing('claude', 'Claude 3.5 Haiku', 0.8, 4.0, 0.08, ['claude-3-5-haiku-20241022', 'claude-3-5-haiku-latest']),
  llmModelPricing('claude', 'Claude 3 Opus', 15.0, 75.0, 1.5, ['claude-3-opus-20240229', 'claude-3-opus-latest']),

  // --- Google Gemini (2026 & Legacy) ---
  llmModelPricing('gemini', 'Gemini 3.6 Flash', 1.5, 7.5, 0.15, ['gemini-3.6-flash']),
  llmModelPricing('gemini', 'Gemini 3.5 Flash', 1.5, 9.0, 0.15, ['gemini-3.5-flash']),
  llmModelPricing('gemini', 'Gemini 3.5 Pro', 2.5, 15.0, 0.25, ['gemini-3.5-pro']),
  llmModelPricing('gemini', 'Gemini 3.5 Flash-Lite', 0.3, 2.5, 0.03, ['gemini-3.5-flash-lite']),
  llmModelPricing('gemini', 'Gemini 3.1 Pro', 2.0, 12.0, 0.2, ['gemini-3.1-pro']),
  llmModelPricing('gemini', 'Gemini 3 Flash', 0.5, 3.0, 0.05, ['gemini-3-flash']),
  llmModelPricing('gemini', 'Gemini 3.1 Flash-Lite', 0.25, 1.5, 0.025, ['gemini-3.1-flash-lite']),
  llmModelPricing('gemini', 'Gemini 3.1 Flash TTS', 0.5, 10.0, 0.05, ['gemini-3.1-flash-tts-preview']),
  llmModelPricing('gemini', 'Gemini 2.5 Pro', 2.5, 15.0, 0.625, ['gemini-2.5-pro']),
  llmModelPricing('gemini', 'Gemini 2.5 Flash', 1.5, 9.0, 0.375, ['gemini-2.5-flash']),
  llmModelPricing('gemini', 'Gemini 2.5 Flash-Lite', 0.1, 0.4, 0.025, ['gemini-2.5-flash-lite']),
  llmModelPricing('gemini', 'Gemini 2.0 Flash', 0.1, 0.4, 0.025, ['gemini-2.0-flash', 'gemini-2.0-flash-exp', 'gemini-2.0-flash-001']),
  llmModelPricing('gemini', 'Gemini 2.0 Flash-Lite', 0.075, 0.3, 0.01875, ['gemini-2.0-flash-lite', 'gemini-2.0-flash-lite-preview-02-05']),
  llmModelPricing('gemini', 'Gemini 1.5 Pro', 1.25, 5.0, 0.3125, ['gemini-1.5-pro', 'gemini-1.5-pro-latest']),
  llmModelPricing('gemini', 'Gemini 1.5 Flash', 0.075, 0.3, 0.01875, ['gemini-1.5-flash', 'gemini-1.5-flash-latest']),

  // --- OpenAI (2026 & Legacy) ---
  llmModelPricing('openai', 'GPT-5.6 Sol', 5.0, 30.0, 0.5, ['gpt-5.6-sol', 'gpt-5.6']),
  llmModelPricing('openai', 'GPT-5.6 Terra', 2.5, 15.0, 0.25, ['gpt-5.6-terra']),
  llmModelPricing('openai', 'GPT-5.6 Luna', 1.0, 6.0, 0.1, ['gpt-5.6-luna']),
  llmModelPricing('openai', 'o3 Reasoning', 2.0, 8.0, 1.0, ['o3', 'o3-2026']),
  llmModelPricing('openai', 'o3-pro', 20.0, 80.0, 10.0, ['o3-pro']),
  llmModelPricing('openai', 'GPT-5.1', 1.25, 10.0, 0.125, ['gpt-5.1', 'gpt-5']),
  llmModelPricing('openai', 'GPT-4o', 2.5, 10.0, 1.25, ['gpt-4o', 'gpt-4o-2024-08-06', 'gpt-4o-2024-11-20', 'gpt-4o-latest']),
  llmModelPricing('openai', 'GPT-4o mini', 0.15, 0.6, 0.075, ['gpt-4o-mini', 'gpt-4o-mini-2024-07-18']),
  llmModelPricing('openai', 'o1 Reasoning', 15.0, 60.0, 7.5, ['o1', 'o1-2024-12-17', 'o1-preview']),
  llmModelPricing('openai', 'o1-mini', 1.1, 4.4, 0.55, ['o1-mini', 'o1-mini-2024-09-12']),
  llmModelPricing('openai', 'o3-mini', 1.1, 4.4, 0.55, ['o3-mini', 'o3-mini-2025-01-31']),
  llmModelPricing('openai', 'GPT-4 Turbo', 10.0, 30.0, 5.0, ['gpt-4-turbo', 'gpt-4-turbo-2024-04-09']),
]

function lookupModelPricing(model: string): LlmModelPricing | null {
  const cleanModel = removePrefix(ktTrim(model), 'models/').toLowerCase()
  if (cleanModel.length === 0) return null
  // An exact alias match must win regardless of list order before the prefix heuristic.
  const exact = ALL_MODEL_PRICING.find((pricing) => pricing.aliases.some((it) => it.toLowerCase() === cleanModel))
  if (exact !== undefined) return exact
  return ALL_MODEL_PRICING.find((pricing) => pricing.aliases.some((alias) =>
    cleanModel.startsWith(alias.toLowerCase()) || alias.toLowerCase().startsWith(cleanModel))) ?? null
}

/** Cached tokens billed at 10% of input price. */
function computeClaudeCost(inputTokens: number, outputTokens: number, cachedTokens = 0): number {
  const cleanInput = imax(0, inputTokens)
  const cleanOutput = imax(0, outputTokens)
  const cleanCached = imin(imax(0, cachedTokens), cleanInput)
  const nonCached = imax(0, isub(cleanInput, cleanCached))
  const cost = nonCached * CLAUDE_INPUT_PRICE_PER_1M / 1_000_000 +
    cleanCached * CLAUDE_INPUT_PRICE_PER_1M * 0.1 / 1_000_000 +
    cleanOutput * CLAUDE_OUTPUT_PRICE_PER_1M / 1_000_000
  return round6(cost)
}

function computeAnalysisCost(provider: string, inputTokens: number, outputTokens: number, cachedTokens = 0, model = ''): number {
  const cleanInput = imax(0, inputTokens)
  const cleanOutput = imax(0, outputTokens)
  const cleanCached = imin(imax(0, cachedTokens), cleanInput)
  const lowerProvider = provider.toLowerCase()
  if (lowerProvider.includes('_local') || lowerProvider.includes('local_') || lowerProvider === 'unsupported' || lowerProvider.includes('unsupported_')) {
    throw new IllegalArgumentException(`Unsupported analysis provider: ${provider}`)
  }
  if (ktIsNotBlank(model)) {
    const pricing = lookupModelPricing(model)
    if (pricing !== null) {
      const nonCached = imax(0, isub(cleanInput, cleanCached))
      const cacheRate = pricing.cachePricePer1M ?? pricing.inputPricePer1M * 0.1
      const cost = nonCached * pricing.inputPricePer1M / 1_000_000 +
        cleanCached * cacheRate / 1_000_000 +
        cleanOutput * pricing.outputPricePer1M / 1_000_000
      return round6(cost)
    }
  }
  switch (lowerProvider) {
    case 'gemini':
      return round6((cleanInput * GEMINI_ANALYSIS_INPUT_PRICE_PER_1M + cleanOutput * GEMINI_ANALYSIS_OUTPUT_PRICE_PER_1M) / 1_000_000)
    case 'openai':
      return round6((cleanInput * OPENAI_ANALYSIS_INPUT_PRICE_PER_1M + cleanOutput * OPENAI_ANALYSIS_OUTPUT_PRICE_PER_1M) / 1_000_000)
    default:
      return computeClaudeCost(cleanInput, cleanOutput, cleanCached)
  }
}

/** One ordered conversation turn, as persisted in `SessionEntity.rawTranscript`. */
export interface VoiceTurn {
  role: string
  text: string
}
export const voiceTurn = (role: string, text: string): VoiceTurn => ({ role, text })

/** Estimated billable usage for a voice session the provider never reported usage for. */
export interface VoiceCostEstimate {
  costUsd: number
  inputTokens: number
  outputTokens: number
}
export const voiceCostEstimate = (costUsd: number, inputTokens: number, outputTokens: number): VoiceCostEstimate =>
  ({ costUsd, inputTokens, outputTokens })

const AI_TURN_ROLES: ReadonlySet<string> = new Set(['patient', 'interviewer'])

/** PromptBuilder.buildSystemPrompt's own instruction text, before the case JSON is appended. */
const BASE_SYSTEM_PROMPT_CHARS = 1_400
/** BASE_SYSTEM_PROMPT_CHARS plus the ~4.6 KB average case JSON (CostTracker.kt:427). */
const DEFAULT_SYSTEM_PROMPT_CHARS = BASE_SYSTEM_PROMPT_CHARS + 4_600
const PROMPT_CHARS_PER_TOKEN = 4

/** System-instruction size for a session whose case JSON we actually have on hand. */
function systemPromptCharsFor(caseJson: string | null | undefined): number {
  // "{}" is SessionEntity.rawCaseJson's default for sessions that never carried a case.
  const len = caseJson == null ? null : caseJson.length
  const caseChars = len !== null && len > 2 ? len : null
  if (caseChars === null) return DEFAULT_SYSTEM_PROMPT_CHARS
  return iadd(BASE_SYSTEM_PROMPT_CHARS, caseChars)
}

/** Ceiling on the context Live re-bills each turn (sliding-window compression). */
const GEMINI_LIVE_CONTEXT_WINDOW_TOKENS = 32_000

/** Learner+AI seconds per exchange, for estimating turn count when no transcript is available. */
const TYPICAL_EXCHANGE_SECONDS = 20

function speechAudioTokens(chars: number, tokensPerSecond: number): number {
  if (chars <= 0) return 0
  return imax(dToInt((chars / SPEECH_CHARS_PER_SECOND) * tokensPerSecond), 1)
}

/**
 * The billing walk: for each model response, Google charges the system instruction plus every
 * audio token accumulated so far (capped by the sliding window), then the response's own audio at
 * the output rate, which in turn becomes context for the next turn.
 */
function walkLiveContext(
  aiTurnAudioTokens: readonly number[],
  durationSeconds: number,
  tokensPerSecond: number,
  systemPromptChars: number,
  pricing: VoiceModelPricing,
): VoiceCostEstimate {
  const systemTokens = intDiv(imax(0, systemPromptChars), PROMPT_CHARS_PER_TOKEN)
  // Every second of the session is streamed to the provider, spread evenly over the turns.
  const micTokensPerExchange = dToLong(durationSeconds * tokensPerSecond / aiTurnAudioTokens.length)

  let contextAudio = 0
  let billedTextInput = 0
  let billedAudioInput = 0
  let billedAudioOutput = 0
  for (const responseTokens of aiTurnAudioTokens) {
    contextAudio += micTokensPerExchange
    billedTextInput += systemTokens
    billedAudioInput += Math.min(contextAudio, GEMINI_LIVE_CONTEXT_WINDOW_TOKENS)
    billedAudioOutput += responseTokens
    contextAudio += responseTokens
  }

  const cost = (
    billedTextInput * pricing.textInputPricePer1M +
    billedAudioInput * pricing.audioInputPricePer1M +
    billedAudioOutput * pricing.audioOutputPricePer1M
  ) / 1_000_000
  return voiceCostEstimate(
    round6(cost),
    Math.min(billedTextInput + billedAudioInput, INT_MAX) | 0,
    Math.min(billedAudioOutput, INT_MAX) | 0,
  )
}

/**
 * Estimate a Gemini Live session's bill from its transcript and wall-clock duration: context is
 * re-billed every turn, and the mic streams continuously (CostTracker.kt:450-468).
 */
function estimateGeminiLiveCost(
  turns: readonly VoiceTurn[],
  durationSeconds: number,
  model = '',
  systemPromptChars: number = DEFAULT_SYSTEM_PROMPT_CHARS,
): VoiceCostEstimate {
  if (durationSeconds <= 0) return voiceCostEstimate(0.0, 0, 0)
  const pricing = lookupVoiceModelPricing('gemini', model)
  const tokensPerSecond = geminiAudioTokensPerSecond(model)

  let aiTurnTokens = turns
    .filter((it) => AI_TURN_ROLES.has(it.role.toLowerCase()))
    .map((it) => speechAudioTokens(it.text.length, tokensPerSecond))
  if (aiTurnTokens.length === 0) {
    // A session with a duration but no AI turns still had the model listening and answering.
    const assumedExchanges = imax(1, intDiv(durationSeconds, TYPICAL_EXCHANGE_SECONDS))
    // Half the wall clock is the model talking, in a conversation with no transcript.
    const perTurnSeconds = durationSeconds / 2.0 / assumedExchanges
    aiTurnTokens = Array.from({ length: assumedExchanges }, () => imax(1, dToInt(perTurnSeconds * tokensPerSecond)))
  }

  return walkLiveContext(aiTurnTokens, durationSeconds, tokensPerSecond, systemPromptChars, pricing)
}

/** Pre-session projection from a duration and a lump total of AI-spoken characters (CostTracker.kt:542). */
function computeGeminiVoiceCost(durationSeconds: number, outputChars: number, model = ''): number {
  if (durationSeconds <= 0) return 0.0
  if (outputChars < 0) throw new IllegalArgumentException(`outputChars cannot be negative: ${outputChars}`)
  const tokensPerSecond = geminiAudioTokensPerSecond(model)
  const exchanges = imax(1, intDiv(durationSeconds, TYPICAL_EXCHANGE_SECONDS))
  const tokensPerTurn = speechAudioTokens(intDiv(outputChars, exchanges), tokensPerSecond)
  return walkLiveContext(
    Array.from({ length: exchanges }, () => tokensPerTurn),
    durationSeconds,
    tokensPerSecond,
    DEFAULT_SYSTEM_PROMPT_CHARS,
    lookupVoiceModelPricing('gemini', model),
  ).costUsd
}

/**
 * The original single-pass formula ported from `app/analysis/cost_tracker.py`, preserved *only*
 * for CostTrackerGoldenTest's frozen vectors. Do not price anything with this.
 */
function computeGeminiVoiceCostPythonParity(durationSeconds: number, outputChars: number): number {
  if (durationSeconds <= 0) return 0.0
  if (outputChars < 0) throw new IllegalArgumentException(`outputChars cannot be negative: ${outputChars}`)
  const inputTokens = imul(durationSeconds, GEMINI_2X_AUDIO_SECONDS_TO_TOKENS)
  const outputTokens = speechAudioTokens(outputChars, GEMINI_2X_AUDIO_SECONDS_TO_TOKENS)
  const cost = inputTokens * GEMINI_AUDIO_INPUT_PRICE_PER_1M / 1_000_000 +
    outputTokens * GEMINI_AUDIO_OUTPUT_PRICE_PER_1M / 1_000_000
  return round6(cost)
}

function computeOpenaiVoiceCost(durationSeconds: number, outputChars: number): number {
  if (durationSeconds <= 0) return 0.0
  const inputTokens = imul(durationSeconds, OPENAI_AUDIO_SECONDS_TO_TOKENS)
  const outputTokens = estimateOpenaiOutputAudioTokens(outputChars)
  const cost = inputTokens * OPENAI_AUDIO_INPUT_PRICE_PER_1M / 1_000_000 +
    outputTokens * OPENAI_AUDIO_OUTPUT_PRICE_PER_1M / 1_000_000
  return round6(cost)
}

/**
 * Build a SessionCostReport from a persisted session (CostTracker.kt:602-747). `analysisUsage` is
 * the normalized usage of the provider call just completed, preferred over the stored columns.
 */
function buildReportFromSession(session: SessionEntity, analysisUsage: LlmUsage | null = null): SessionCostReport {
  const storedTokensPresent = session.claudeInputTokens > 0 || session.claudeOutputTokens > 0 || session.claudeCostUsd > 0.0
  const usedRealAnalysisApi = analysisUsage !== null || storedTokensPresent
  let modelUsed: string
  if (analysisUsage !== null && !ktIsBlank(analysisUsage.modelUsed)) modelUsed = analysisUsage.modelUsed
  else if (!ktIsBlank(session.analysisModel)) modelUsed = session.analysisModel as string
  else modelUsed = ''
  let provider: string
  if (!usedRealAnalysisApi) provider = 'demo'
  else if (ktIsNotBlank(modelUsed)) provider = lookupModelPricing(modelUsed)?.provider ?? 'claude'
  else provider = 'claude'
  const report = new SessionCostReport({
    sessionId: session.id,
    createdAt: session.createdAt,
    mode: session.mode,
    caseName: session.caseName,
    voiceBackend: session.voiceBackend,
    durationSeconds: session.durationSeconds,
    analysisProvider: provider,
    analysisModel: modelUsed,
  })

  if (analysisUsage !== null) {
    report.claudeInputTokens = analysisUsage.inputTokens
    report.claudeOutputTokens = analysisUsage.outputTokens
    report.claudeCachedInputTokens = analysisUsage.cachedTokens
  } else if (usedRealAnalysisApi) {
    // Trust the counts MainViewModel already persisted on the session row.
    report.claudeInputTokens = session.claudeInputTokens
    report.claudeOutputTokens = session.claudeOutputTokens
    report.claudeCachedInputTokens = session.claudeCachedTokens
  } else {
    report.notes.push('Analysis was skipped — no API key was used, so no analysis cost was incurred.')
  }

  report.claudeCostUsd = usedRealAnalysisApi
    ? computeAnalysisCost(
      report.analysisProvider,
      report.claudeInputTokens,
      report.claudeOutputTokens,
      report.claudeCachedInputTokens,
      report.analysisModel,
    )
    : 0.0

  // Voice backend costs: the ordered turn list is what the Gemini estimator needs.
  let transcriptTurns: VoiceTurn[] = []
  try {
    const turns = new JSONArray(session.rawTranscript)
    for (let i = 0; i < turns.length(); i++) {
      const turn = turns.optJSONObject(i)
      if (turn === null) continue
      transcriptTurns.push(voiceTurn(turn.optString('role'), turn.optString('text', '')))
    }
  } catch (e) {
    if (isCancellation(e)) throw e
    transcriptTurns = []
  }
  const transcriptChars = transcriptTurns
    .filter((it) => AI_TURN_ROLES.has(it.role.toLowerCase()))
    .reduce((sum, it) => iadd(sum, it.text.length), 0)
  report.voiceTranscriptChars = transcriptChars
  report.voiceAudioSeconds = report.durationSeconds

  const storedVoiceUsage = voiceApiUsage({
    provider: report.voiceBackend.toLowerCase(),
    model: session.voiceModel ?? '',
    inputTextTokens: session.voiceInputTextTokens,
    inputAudioTokens: session.voiceInputAudioTokens,
    outputTextTokens: session.voiceOutputTextTokens,
    outputAudioTokens: session.voiceOutputAudioTokens,
    cachedInputTextTokens: session.voiceCachedInputTextTokens,
    cachedInputAudioTokens: session.voiceCachedInputAudioTokens,
    thinkingTokens: session.voiceThinkingTokens,
  })
  switch (report.voiceBackend.toLowerCase()) {
    case 'gemini':
      if (session.voiceUsageExact) {
        report.voiceEstimatedInputTokens = VoiceApiUsages.inputTokens(storedVoiceUsage)
        report.voiceEstimatedOutputTokens = VoiceApiUsages.outputTokens(storedVoiceUsage)
        report.voiceCostUsd = computeVoiceCost(storedVoiceUsage)
      } else {
        const estimate = estimateGeminiLiveCost(
          transcriptTurns,
          report.durationSeconds,
          session.voiceModel ?? '',
          systemPromptCharsFor(session.rawCaseJson),
        )
        report.voiceEstimatedInputTokens = estimate.inputTokens
        report.voiceEstimatedOutputTokens = estimate.outputTokens
        report.voiceCostUsd = estimate.costUsd
        report.notes.push(
          'Estimated voice cost — the provider reported no usage metadata for this ' +
            "session, so this models Live's per-turn context re-processing rather " +
            'than measuring it. Check Google AI Studio for the billed amount.',
        )
      }
      break
    case 'openai':
      if (session.voiceUsageExact) {
        report.voiceEstimatedInputTokens = VoiceApiUsages.inputTokens(storedVoiceUsage)
        report.voiceEstimatedOutputTokens = VoiceApiUsages.outputTokens(storedVoiceUsage)
        report.voiceCostUsd = computeVoiceCost(storedVoiceUsage)
      } else {
        report.voiceEstimatedInputTokens = imul(report.durationSeconds, OPENAI_AUDIO_SECONDS_TO_TOKENS)
        report.voiceEstimatedOutputTokens = estimateOpenaiOutputAudioTokens(report.voiceTranscriptChars)
        report.voiceCostUsd = computeOpenaiVoiceCost(report.durationSeconds, report.voiceTranscriptChars)
        report.notes.push('Estimated voice cost — provider usage metadata was not stored for this session.')
      }
      break
    default:
      report.notes.push(`Voice backend '${report.voiceBackend}' (mock) — no cost.`)
  }

  report.totalCostUsd = round6(report.claudeCostUsd + report.voiceCostUsd)
  return report
}

/** Kotlin `sortedByDescending { it.createdAt }.take(10)` (stable). */
function recentTen<T extends { createdAt: string }>(xs: readonly T[]): T[] {
  return [...xs].sort((a, b) => (b.createdAt < a.createdAt ? -1 : b.createdAt > a.createdAt ? 1 : 0)).slice(0, 10)
}

const sumCosts = (xs: readonly { totalCostUsd: number }[]): number => xs.reduce((s, it) => s + it.totalCostUsd, 0.0)

/**
 * Ballpark "what would a typical session cost me" figure shown before a live session. Returns the
 * USD estimate and whether it came from the learner's own history (CostTracker.kt:749-782).
 */
function estimateTypicalSessionCostUsd(
  recentSessions: readonly SessionEntity[],
  voiceBackend: string,
  analysisBackend: string,
  analysisModel: string,
  voiceModel = '',
): [number, boolean] {
  // Excludes sessions cancelled before analysis (voice-only cost would understate a full session).
  const historical = recentTen(recentSessions.filter((it) =>
    equalsIgnoreCase(it.voiceBackend, voiceBackend) && it.totalCostUsd > 0.0 && it.rawEvalJson !== null))
  if (historical.length > 0) return [sumCosts(historical) / historical.length, true]
  return [typicalSessionFallbackCostUsd(voiceBackend, analysisBackend, analysisModel, voiceModel), false]
}

/** Projection-based equivalent used by Practice so opening the picker never loads session JSON. */
function estimateTypicalSessionCostFromSamples(
  recentSessions: readonly SessionCostSample[],
  voiceBackend: string,
  analysisBackend: string,
  analysisModel: string,
  voiceModel = '',
): [number, boolean] {
  const historical = recentTen(recentSessions.filter((it) =>
    equalsIgnoreCase(it.voiceBackend, voiceBackend) && it.totalCostUsd > 0.0 && it.analyzed))
  if (historical.length > 0) return [sumCosts(historical) / historical.length, true]
  return [typicalSessionFallbackCostUsd(voiceBackend, analysisBackend, analysisModel, voiceModel), false]
}

/** A 5-minute practice session with a modest AI transcript and one analysis call. */
function typicalSessionFallbackCostUsd(voiceBackend: string, analysisBackend: string, analysisModel: string, voiceModel: string): number {
  const typicalDurationSeconds = 300
  const typicalTranscriptChars = 900
  let voiceCost: number
  switch (voiceBackend.toLowerCase()) {
    case 'gemini': voiceCost = computeGeminiVoiceCost(typicalDurationSeconds, typicalTranscriptChars, voiceModel); break
    case 'openai': voiceCost = computeOpenaiVoiceCost(typicalDurationSeconds, typicalTranscriptChars); break
    default: voiceCost = 0.0
  }
  const analysisCost = equalsIgnoreCase(analysisBackend, 'demo')
    ? 0.0
    : computeAnalysisCost(analysisBackend, 2500, 900, 0, analysisModel)
  return round6(voiceCost + analysisCost)
}

const f6 = (d: number): string => jFormat('%.6f', d)

function formatReportText(report: SessionCostReport): string {
  const lines: string[] = [
    '='.repeat(60),
    '  Bedside English — Session API Cost Report',
    '='.repeat(60),
    `  Session ID: ${report.sessionId ?? 'null'}`,
    `  Date      : ${report.createdAt.slice(0, 19)}`,
    `  Mode      : ${capitalizeFirst(report.mode)}`,
    `  Case      : ${report.caseName}`,
    `  Backend   : ${report.voiceBackend}`,
    `  Duration  : ${intDiv(report.durationSeconds, 60)}m ${report.durationSeconds % 60}s`,
    '',
    `── ${ANALYSIS_PROVIDER_LABELS.get(report.analysisProvider) ?? 'Claude API'} (Post-Session Analysis) ──────────────────`,
    `  Model            : ${report.analysisModel.length === 0 ? ANALYSIS_PROVIDER_MODELS.get(report.analysisProvider) : report.analysisModel}`,
    `  Input tokens     : ${report.claudeInputTokens}`,
    `  Cached tokens    : ${report.claudeCachedInputTokens}`,
    `  Output tokens    : ${report.claudeOutputTokens}`,
    `  Cost             : $${f6(report.claudeCostUsd)}`,
    '',
  ]

  switch (report.voiceBackend.toLowerCase()) {
    case 'gemini':
      lines.push(
        '── Gemini Live (Voice Session) ─────────────────────────',
        '  Model            : Gemini Live (flash, native audio)',
        `  Audio seconds    : ${report.voiceAudioSeconds}s`,
        `  Est. input tokens: ${report.voiceEstimatedInputTokens}`,
        `  Est. output chars: ${report.voiceTranscriptChars}`,
        `  Cost (estimated) : $${f6(report.voiceCostUsd)}`,
        '',
      )
      break
    case 'openai':
      lines.push(
        '── OpenAI Realtime (Voice Session) ─────────────────────',
        '  Model            : gpt-4o-realtime-preview',
        `  Audio seconds    : ${report.voiceAudioSeconds}s`,
        `  Est. input tokens: ${report.voiceEstimatedInputTokens}`,
        `  Est. output tokens: ${report.voiceEstimatedOutputTokens}`,
        `  Cost (estimated) : $${f6(report.voiceCostUsd)}`,
        '',
      )
      break
    default:
      lines.push(
        `── Voice Backend: ${report.voiceBackend} (no cost) ────────────`,
        '',
      )
  }

  lines.push(
    '── Total ────────────────────────────────────────────────',
    `  TOTAL COST (USD) : $${f6(report.totalCostUsd)}`,
    '='.repeat(60),
  )

  if (report.notes.length > 0) {
    lines.push('\nNotes:')
    for (const note of report.notes) lines.push(`  * ${note}`)
  }

  return lines.join('\n')
}

export const CostTracker = {
  CLAUDE_INPUT_PRICE_PER_1M,
  CLAUDE_OUTPUT_PRICE_PER_1M,
  GEMINI_ANALYSIS_INPUT_PRICE_PER_1M,
  GEMINI_ANALYSIS_OUTPUT_PRICE_PER_1M,
  OPENAI_ANALYSIS_INPUT_PRICE_PER_1M,
  OPENAI_ANALYSIS_OUTPUT_PRICE_PER_1M,
  ANALYSIS_PROVIDER_LABELS,
  ANALYSIS_PROVIDER_MODELS,
  GEMINI_TEXT_INPUT_PRICE_PER_1M,
  GEMINI_AUDIO_INPUT_PRICE_PER_1M,
  GEMINI_TEXT_OUTPUT_PRICE_PER_1M,
  GEMINI_AUDIO_OUTPUT_PRICE_PER_1M,
  GEMINI_3X_AUDIO_SECONDS_TO_TOKENS,
  GEMINI_2X_AUDIO_SECONDS_TO_TOKENS,
  geminiAudioTokensPerSecond,
  OPENAI_AUDIO_INPUT_PRICE_PER_1M,
  OPENAI_AUDIO_OUTPUT_PRICE_PER_1M,
  OPENAI_TEXT_INPUT_PRICE_PER_1M,
  OPENAI_TEXT_OUTPUT_PRICE_PER_1M,
  OPENAI_AUDIO_SECONDS_TO_TOKENS,
  SPEECH_CHARS_PER_SECOND,
  SessionCostReport,
  VOICE_MODEL_PRICING,
  lookupVoiceModelPricing,
  computeVoiceCost,
  ALL_MODEL_PRICING,
  lookupModelPricing,
  computeClaudeCost,
  computeAnalysisCost,
  BASE_SYSTEM_PROMPT_CHARS,
  DEFAULT_SYSTEM_PROMPT_CHARS,
  PROMPT_CHARS_PER_TOKEN,
  systemPromptCharsFor,
  GEMINI_LIVE_CONTEXT_WINDOW_TOKENS,
  estimateGeminiLiveCost,
  computeGeminiVoiceCost,
  /** internal in Kotlin: golden-parity only. */
  computeGeminiVoiceCostPythonParity,
  computeOpenaiVoiceCost,
  buildReportFromSession,
  estimateTypicalSessionCostUsd,
  estimateTypicalSessionCostFromSamples,
  formatReportText,
}
