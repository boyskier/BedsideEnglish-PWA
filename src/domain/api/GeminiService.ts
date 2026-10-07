// Port of api/GeminiService.kt (HEAD fbb2da4e, including the longForm audio change after a39adacf).
//
// Kotlin (GeminiService.kt)                         -> TS (this file)
//   DEFAULT_GEMINI_ANALYSIS_MODEL        :12        -> DEFAULT_GEMINI_ANALYSIS_MODEL
//   normalizeGeminiAnalysisModel         :27        -> normalizeGeminiAnalysisModel
//   containerizeInlineAudio / pcm16ToWavBytes :45/:56 -> containerizeInlineAudio / pcm16ToWavBytes
//   isGeminiAnalysisFallbackError(String?/Throwable) :92/:103 -> isGeminiAnalysisFallbackError (overloaded)
//   isGeminiQuotaError(String?/Throwable)  :113/:123 -> isGeminiQuotaError (overloaded)
//   GEMINI_FREE_TIER_MODEL_CHAIN / GEMINI_AUDIO_ANALYSIS_FALLBACKS / GEMINI_COVERAGE_MODEL_CHAIN
//   withGeminiModelFallback              :178       -> withGeminiModelFallback
//   withGeminiAudioFallback(Tracked) / withGeminiTextFallbackTracked :204-231
//   GeminiFallbackResult                 :209       -> GeminiFallbackResult
//   object GeminiService                 :233       -> class GeminiService (static pure members,
//                                                      instance network members over HttpTransport)
//     getBaseUrl :240, openJsonConnection :255, parseUsageMetadata :278, generateContent :286,
//     generateContentWithUsage :377, generateContentWithAudio :441, generateContentWithAudioParts :465,
//     synthesizeSpeech :597, trySynthesizeSpeech :610, isWav :678, unwrapWav :684,
//     evaluateSession :695, isValidJson :711, callAnalysisOnce :726,
//     evaluateSessionWithUsage :782, evaluatePromptsWithUsage :804
//
// Network: every request is POST https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent
// with headers `Content-Type: application/json` and `x-goog-api-key: <trimmed key>` (never `?key=`).
// Kotlin's `withContext(Dispatchers.IO)` is `withIo(this.job, ...)`: the Job bound via `withJob`.

import { JSONArray, JSONObject } from '@/lib/orgjson'
import { ktIsBlank, ktTrim, toIntOrNull } from '@/lib/kt'
import { ApiCostRecorder } from '@/domain/analysis/ApiCostRecorder'
import { CostTracker } from '@/domain/analysis/CostTracker'
import { EvalPromptBuilder } from '@/domain/analysis/EvalPromptBuilder'
import { ApiError, ApiFailureKind, ApiRequestException } from './ApiError'
import { HttpConnection } from './HttpConnection'
import { installedHttpTransport, type HttpTransport } from './HttpTransport'
import { androidBase64Decode, base64Encode, concatBytes, utf8Encode } from './JvmBytes'
import { IllegalArgumentException, JvmException, byteAt, isCancellation, messageOf } from './JvmExceptions'
import { withIo, type Job } from './KtCoroutines'
import { distinct, removePrefix } from './KtStrings'
import { llmUsage, type LlmUsage } from './LlmUsage'

export const DEFAULT_GEMINI_ANALYSIS_MODEL = 'gemini-3.5-flash'
const NETWORK_CONNECT_TIMEOUT_MS = 15_000
const NETWORK_READ_TIMEOUT_MS = 60_000
const AUDIO_READ_TIMEOUT_MS = 120_000
const LONG_FORM_AUDIO_READ_TIMEOUT_MS = 300_000
const AUDIO_MIN_READ_TIMEOUT_MS = 5_000

const RETIRED_GEMINI_ANALYSIS_MODELS: ReadonlySet<string> = new Set([
  'gemini-2.5-flash',
  'gemini-2.0-flash',
  'gemini-2.0-flash-001',
  'gemini-2.0-flash-exp',
  'gemini-2.0-flash-lite',
])

export function normalizeGeminiAnalysisModel(model: string): string {
  const normalized = removePrefix(ktTrim(model), 'models/')
  return normalized.length === 0 || RETIRED_GEMINI_ANALYSIS_MODELS.has(normalized) ? DEFAULT_GEMINI_ANALYSIS_MODEL : normalized
}

/**
 * generateContent inline audio only decodes container formats; raw `audio/pcm;rate=N` is wrapped
 * in a canonical 44-byte WAV header (mono, 16-bit) and relabelled `audio/wav`. Container formats
 * pass through untouched (same array instance, like Kotlin's `bytes to mimeType`).
 */
export function containerizeInlineAudio(bytes: Uint8Array, mimeType: string): [Uint8Array, string] {
  const mime = ktTrim(mimeType).toLowerCase()
  const isRawPcm = mime.startsWith('audio/pcm') || mime.startsWith('audio/l16') || mime.startsWith('audio/x-raw')
  if (!isRawPcm) return [bytes, mimeType]
  const m = /rate=(\d+)/.exec(mime)
  const sampleRate = (m ? toIntOrNull(m[1]) : null) ?? 16000
  return [pcm16ToWavBytes(bytes, sampleRate), 'audio/wav']
}

/** Wrap raw PCM16 mono in an in-memory WAV container (44-byte canonical header). */
function pcm16ToWavBytes(pcm: Uint8Array, sampleRate: number): Uint8Array {
  const rate = sampleRate > 0 ? sampleRate : 16000
  const byteRate = Math.trunc(Math.imul(Math.imul(rate, 1), 16) / 8) | 0
  const blockAlign = Math.trunc((1 * 16) / 8)
  const dataSize = pcm.length
  const out: number[] = []

  const writeLeInt = (v: number) => {
    out.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff)
  }
  const writeLeShort = (v: number) => {
    out.push(v & 0xff, (v >> 8) & 0xff)
  }
  const writeAscii = (s: string) => { for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i)) }

  writeAscii('RIFF')
  writeLeInt((36 + dataSize) | 0)
  writeAscii('WAVE')
  writeAscii('fmt ')
  writeLeInt(16) // PCM header size
  writeLeShort(1) // PCM format
  writeLeShort(1) // mono
  writeLeInt(rate)
  writeLeInt(byteRate)
  writeLeShort(blockAlign)
  writeLeShort(16) // bits per sample
  writeAscii('data')
  writeLeInt(dataSize)
  return concatBytes([Uint8Array.from(out), pcm])
}

function fallbackMessage(message: string | null | undefined): boolean {
  const msg = (message ?? '').toLowerCase()
  return msg.includes('http 404') ||
    msg.includes('not_found') ||
    msg.includes('not found') ||
    msg.includes('no longer available') ||
    msg.includes('429') ||
    msg.includes('resourceexhausted') ||
    msg.includes('quota')
}

/** Kotlin overloads: `(message: String?)` and `(error: Throwable)`. */
export function isGeminiAnalysisFallbackError(message: string | null | undefined): boolean
export function isGeminiAnalysisFallbackError(error: Error): boolean
export function isGeminiAnalysisFallbackError(arg: unknown): boolean {
  if (arg == null || typeof arg === 'string') return fallbackMessage(arg as string | null | undefined)
  const kind = arg instanceof ApiRequestException ? arg.kind : null
  return kind === ApiFailureKind.MODEL_UNAVAILABLE || kind === ApiFailureKind.QUOTA || fallbackMessage(messageOf(arg))
}

function quotaMessage(message: string | null | undefined): boolean {
  const msg = (message ?? '').toLowerCase()
  return msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('resourceexhausted') ||
    msg.includes('quota') ||
    msg.includes('rate limit') ||
    msg.includes('rate-limit')
}

/** True only for quota / rate-limit exhaustion. Kotlin overloads: `(message: String?)` and `(error: Throwable)`. */
export function isGeminiQuotaError(message: string | null | undefined): boolean
export function isGeminiQuotaError(error: Error): boolean
export function isGeminiQuotaError(arg: unknown): boolean {
  if (arg == null || typeof arg === 'string') return quotaMessage(arg as string | null | undefined)
  return ApiError.isQuota(arg) || quotaMessage(messageOf(arg))
}

/** Every current free-tier Gemini model, primary quality first (GeminiService.kt:126-145). */
export const GEMINI_FREE_TIER_MODEL_CHAIN: readonly string[] = [
  DEFAULT_GEMINI_ANALYSIS_MODEL, // gemini-3.5-flash
  'gemini-3.6-flash',
  'gemini-3.1-pro',
  'gemini-2.5-pro',
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash-lite',
]

/** Same chain, reused for the inline-audio judges. */
export const GEMINI_AUDIO_ANALYSIS_FALLBACKS: readonly string[] = GEMINI_FREE_TIER_MODEL_CHAIN

/** Low-stakes chain: Flash-Lite first, no Pro tier (GeminiService.kt:154-169). */
export const GEMINI_COVERAGE_MODEL_CHAIN: readonly string[] = [
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash-lite',
  'gemini-3.6-flash',
  DEFAULT_GEMINI_ANALYSIS_MODEL,
]

/**
 * Run `block` against `startModel`, then fall through `fallbackChain` on a missing-model / quota
 * error. A non-fallback error is rethrown immediately; if every model is exhausted the last
 * fallback error is rethrown. distinct() keeps the first occurrence, so no model is tried twice.
 */
export async function withGeminiModelFallback<T>(
  startModel: string,
  fallbackChain: readonly string[],
  block: (model: string) => Promise<T>,
): Promise<T> {
  const models = distinct([normalizeGeminiAnalysisModel(startModel), ...fallbackChain])
  let lastFallbackError: unknown = null
  for (const model of models) {
    try {
      return await block(model)
    } catch (e) {
      if (isCancellation(e)) throw e
      if (isGeminiAnalysisFallbackError(e as Error)) {
        lastFallbackError = e
        continue
      }
      throw e
    }
  }
  throw lastFallbackError ?? new JvmException('No Gemini model in the fallback chain was available.')
}

/** Thin wrapper over withGeminiModelFallback kept for the audio-judge call sites. */
export function withGeminiAudioFallback<T>(startModel: string, block: (model: string) => Promise<T>): Promise<T> {
  return withGeminiModelFallback(startModel, GEMINI_AUDIO_ANALYSIS_FALLBACKS, block)
}

export interface GeminiFallbackResult<T> {
  value: T
  modelUsed: string
}

/** Same fallback policy, but preserves the actual model for auditability and trend validity. */
export function withGeminiAudioFallbackTracked<T>(startModel: string, block: (model: string) => Promise<T>): Promise<GeminiFallbackResult<T>> {
  return withGeminiModelFallback(startModel, GEMINI_AUDIO_ANALYSIS_FALLBACKS, async (model) => ({ value: await block(model), modelUsed: model }))
}

/** Text-only counterpart used after a specialist speech engine has produced structured evidence. */
export function withGeminiTextFallbackTracked<T>(startModel: string, block: (model: string) => Promise<T>): Promise<GeminiFallbackResult<T>> {
  return withGeminiModelFallback(startModel, GEMINI_COVERAGE_MODEL_CHAIN, async (model) => ({ value: await block(model), modelUsed: model }))
}

export interface InlineAudioPart {
  bytes: Uint8Array
  mimeType: string
  label: string
}
export const inlineAudioPart = (bytes: Uint8Array, mimeType: string, label = ''): InlineAudioPart => ({ bytes, mimeType, label })

/** One JSON-mode analysis attempt: (text, usage, finishReason). */
export type AnalysisAttempt = [text: string, usage: LlmUsage, finishReason: string]
export type AnalysisCall = (apiKey: string, model: string, prompt: string, systemPrompt: string) => Promise<AnalysisAttempt>

/** Audio-output-capable models tried in order for synthesizeSpeech (GeminiService.kt:570-582). */
const GEMINI_TTS_MODEL_CHAIN: readonly string[] = [
  'gemini-3.1-flash-tts-preview',
  DEFAULT_GEMINI_ANALYSIS_MODEL,
  'gemini-3.1-flash-lite',
  'gemini-3.6-flash',
]

/** Default narration framing for synthesizeSpeech. */
const DEFAULT_TTS_INSTRUCTION = 'Read this sentence clearly and naturally, as a doctor speaking to a patient.'

const GEMINI_MAX_OUTPUT_TOKENS = 32768

const EMPTY_KEY_MESSAGE = 'Gemini API key is empty. Please configure it in Settings.'

export class GeminiService {
  constructor(private readonly transport: HttpTransport, private readonly job: Job | null = null) {}

  /** The same service bound to a coroutine Job (the caller's `withTimeoutOrNull` scope). */
  /** The Kotlin `object` singleton: this service over the process-wide installed transport. */
  static get shared(): GeminiService {
    return new GeminiService(installedHttpTransport())
  }

  withJob(job: Job | null): GeminiService {
    return new GeminiService(this.transport, job)
  }

  static getBaseUrl(model: string): string {
    return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`
  }

  /** JSON POST with the credential in `x-goog-api-key` instead of a `?key=` query parameter. */
  private openJsonConnection(url: string, apiKey: string): HttpConnection {
    const conn = new HttpConnection(this.transport, url)
    conn.requestMethod = 'POST'
    conn.setRequestProperty('Content-Type', 'application/json')
    conn.setRequestProperty('x-goog-api-key', ktTrim(apiKey))
    conn.connectTimeout = NETWORK_CONNECT_TIMEOUT_MS
    conn.readTimeout = NETWORK_READ_TIMEOUT_MS
    return conn
  }

  /** Normalize a `usageMetadata` block; thoughts are billed at the output rate (GeminiService.kt:266-284). */
  static parseUsageMetadata(usageMeta: JSONObject | null, model: string): LlmUsage {
    return llmUsage({
      inputTokens: usageMeta?.optInt('promptTokenCount', 0) ?? 0,
      outputTokens: ((usageMeta?.optInt('candidatesTokenCount', 0) ?? 0) + (usageMeta?.optInt('thoughtsTokenCount', 0) ?? 0)) | 0,
      cachedTokens: usageMeta?.optInt('cachedContentTokenCount', 0) ?? 0,
      modelUsed: model,
    })
  }

  private static textPayload(prompt: string, systemInstruction: string | null): JSONObject {
    const payload = new JSONObject()
    const contentsArray = new JSONArray()
    const contentObj = new JSONObject()
    const partsArray = new JSONArray()
    const partObj = new JSONObject()
    partObj.put('text', prompt)
    partsArray.put(partObj)
    contentObj.put('parts', partsArray)
    contentsArray.put(contentObj)
    payload.put('contents', contentsArray)

    if (systemInstruction !== null) {
      const systemInstructionObj = new JSONObject()
      const systemPartsArray = new JSONArray()
      const systemPartObj = new JSONObject()
      systemPartObj.put('text', systemInstruction)
      systemPartsArray.put(systemPartObj)
      systemInstructionObj.put('parts', systemPartsArray)
      payload.put('systemInstruction', systemInstructionObj)
    }

    // Generation config (force JSON if we are evaluating or doing structured tasks)
    const generationConfig = new JSONObject()
    if (prompt.includes('JSON') || prompt.includes('json')) {
      generationConfig.put('responseMimeType', 'application/json')
    }
    payload.put('generationConfig', generationConfig)
    return payload
  }

  async generateContent(apiKey: string, model: string, prompt: string, systemInstruction: string | null = null): Promise<string> {
    return withIo(this.job, async () => {
      if (ktTrim(apiKey).length === 0) throw new IllegalArgumentException(EMPTY_KEY_MESSAGE)

      const conn = this.openJsonConnection(GeminiService.getBaseUrl(model), apiKey)
      const payload = GeminiService.textPayload(prompt, systemInstruction)
      conn.write(utf8Encode(payload.toString()))

      const responseCode = await conn.responseCode()
      if (responseCode === 200) {
        const responseText = await conn.inputText()
        const responseJson = new JSONObject(responseText)
        const meta = responseJson.optJSONObject('usageMetadata')
        if (meta !== null) {
          const input = meta.optInt('promptTokenCount', 0)
          const output = (meta.optInt('candidatesTokenCount', 0) + meta.optInt('thoughtsTokenCount', 0)) | 0
          const cached = meta.optInt('cachedContentTokenCount', 0)
          ApiCostRecorder.record(
            'gemini', model, 'generation', input, output,
            CostTracker.computeAnalysisCost('gemini', input, output, cached, model),
            false,
          )
        }

        // candidates[0].content.parts[0].text
        const candidates = responseJson.getJSONArray('candidates')
        if (candidates.length() > 0) {
          const firstCandidate = candidates.getJSONObject(0)
          const content = firstCandidate.getJSONObject('content')
          const parts = content.getJSONArray('parts')
          if (parts.length() > 0) return parts.getJSONObject(0).getString('text')
        }
        throw ApiError.unexpectedResponse('Gemini')
      } else {
        const errorText = (await conn.errorText()) ?? 'No error details available'
        throw ApiError.fromHttpResponse('Gemini', responseCode, errorText)
      }
    })
  }

  /** Same as generateContent but also returns normalized token usage for cost tracking. */
  async generateContentWithUsage(apiKey: string, model: string, prompt: string, systemInstruction: string | null = null): Promise<[string, LlmUsage]> {
    return withIo(this.job, async () => {
      if (ktTrim(apiKey).length === 0) throw new IllegalArgumentException(EMPTY_KEY_MESSAGE)

      const conn = this.openJsonConnection(GeminiService.getBaseUrl(model), apiKey)
      const payload = GeminiService.textPayload(prompt, systemInstruction)
      conn.write(utf8Encode(payload.toString()))

      const responseCode = await conn.responseCode()
      if (responseCode === 200) {
        const responseText = await conn.inputText()
        const responseJson = new JSONObject(responseText)

        const usage = GeminiService.parseUsageMetadata(responseJson.optJSONObject('usageMetadata'), model)

        const candidates = responseJson.getJSONArray('candidates')
        if (candidates.length() > 0) {
          const content = candidates.getJSONObject(0).getJSONObject('content')
          const parts = content.getJSONArray('parts')
          if (parts.length() > 0) return [parts.getJSONObject(0).getString('text'), usage] as [string, LlmUsage]
        }
        throw ApiError.unexpectedResponse('Gemini')
      } else {
        const errorText = (await conn.errorText()) ?? 'No error details available'
        throw ApiError.fromHttpResponse('Gemini', responseCode, errorText)
      }
    })
  }

  /** generateContent with one inline audio blob + a text prompt, for audio-grounded analysis. */
  generateContentWithAudio(
    apiKey: string,
    model: string,
    audioBytes: Uint8Array,
    sampleRate: number,
    prompt: string,
    mimeType: string | null = null,
  ): Promise<string> {
    return this.generateContentWithAudioParts(
      apiKey,
      model,
      [inlineAudioPart(audioBytes, mimeType ?? `audio/pcm;rate=${sampleRate}`)],
      prompt,
    )
  }

  /**
   * JSON-mode generateContent request with ordered, labelled audio parts. `readTimeoutMs` is the
   * caller's remaining budget (clamped to 5..120 s); `longForm` (a whole recorded conversation)
   * raises the read timeout to 300 s and the output cap to 16384 tokens.
   */
  async generateContentWithAudioParts(
    apiKey: string,
    model: string,
    audioParts: readonly InlineAudioPart[],
    prompt: string,
    responseSchema: JSONObject | null = null,
    readTimeoutMs: number | null = null,
    longForm = false,
  ): Promise<string> {
    return withIo(this.job, async () => {
      if (ktTrim(apiKey).length === 0) throw new IllegalArgumentException(EMPTY_KEY_MESSAGE)
      if (audioParts.length === 0) throw new IllegalArgumentException('At least one audio part is required.')

      const normalizedModel = normalizeGeminiAnalysisModel(model)
      const conn = this.openJsonConnection(GeminiService.getBaseUrl(normalizedModel), apiKey)
      conn.connectTimeout = 30_000
      conn.readTimeout = longForm
        ? LONG_FORM_AUDIO_READ_TIMEOUT_MS
        : readTimeoutMs !== null
          ? Math.min(Math.max(readTimeoutMs, AUDIO_MIN_READ_TIMEOUT_MS), AUDIO_READ_TIMEOUT_MS)
          : AUDIO_READ_TIMEOUT_MS

      const payload = new JSONObject()
      const partsArray = new JSONArray()

      // Put the task first, then preserve label/audio order for exact turn grounding.
      partsArray.put(new JSONObject().put('text', prompt))
      for (const part of audioParts) {
        if (!ktIsBlank(part.label)) partsArray.put(new JSONObject().put('text', part.label))
        // generateContent can't decode raw PCM; wrap it in WAV (see containerizeInlineAudio).
        const [sendBytes, sendMime] = containerizeInlineAudio(part.bytes, part.mimeType)
        partsArray.put(
          new JSONObject().put(
            'inlineData',
            new JSONObject()
              .put('mimeType', sendMime)
              .put('data', base64Encode(sendBytes)),
          ),
        )
      }

      const contentObj = new JSONObject()
      contentObj.put('parts', partsArray)
      payload.put('contents', new JSONArray().put(contentObj))
      const generationConfig = new JSONObject()
        .put('responseMimeType', 'application/json')
        .put('maxOutputTokens', longForm ? 16_384 : 4096)
        .put('temperature', 0.1)
      if (responseSchema !== null) generationConfig.put('responseSchema', responseSchema)
      payload.put('generationConfig', generationConfig)

      conn.write(utf8Encode(payload.toString()))

      const responseCode = await conn.responseCode()
      if (responseCode === 200) {
        const responseText = await conn.inputText()
        const responseJson = new JSONObject(responseText)
        const meta = responseJson.optJSONObject('usageMetadata')
        if (meta !== null) {
          const usage = llmUsage({
            inputTokens: meta.optInt('promptTokenCount', 0),
            outputTokens: (meta.optInt('candidatesTokenCount', 0) + meta.optInt('thoughtsTokenCount', 0)) | 0,
            cachedTokens: meta.optInt('cachedContentTokenCount', 0),
            modelUsed: normalizedModel,
          })
          ApiCostRecorder.record(
            'gemini',
            normalizedModel,
            'audio_analysis',
            usage.inputTokens,
            usage.outputTokens,
            CostTracker.computeAnalysisCost('gemini', usage.inputTokens, usage.outputTokens, usage.cachedTokens, normalizedModel),
            false,
          )
        }
        const candidates = responseJson.getJSONArray('candidates')
        if (candidates.length() > 0) {
          const parts = candidates.getJSONObject(0).getJSONObject('content').getJSONArray('parts')
          if (parts.length() > 0) return parts.getJSONObject(0).getString('text')
        }
        throw ApiError.unexpectedResponse('Gemini')
      } else {
        const errorText = (await conn.errorText()) ?? 'No error details available'
        throw ApiError.fromHttpResponse('Gemini', responseCode, errorText)
      }
    })
  }

  /**
   * Synthesize speech via Gemini's audio-output modality. Returns [audio bytes, sample rate], or
   * null if every model in GEMINI_TTS_MODEL_CHAIN fails. A WAV container is unwrapped; otherwise
   * raw PCM16 at 24 kHz is assumed.
   */
  async synthesizeSpeech(
    apiKey: string,
    text: string,
    voiceName: string | null = null,
    instruction: string = DEFAULT_TTS_INSTRUCTION,
  ): Promise<[Uint8Array, number] | null> {
    return withIo(this.job, async () => {
      if (ktTrim(apiKey).length === 0) return null
      for (const model of GEMINI_TTS_MODEL_CHAIN) {
        const result = await this.trySynthesizeSpeech(apiKey, model, text, voiceName, instruction)
        if (result !== null) return result
      }
      return null
    })
  }

  private async trySynthesizeSpeech(
    apiKey: string,
    model: string,
    text: string,
    voiceName: string | null,
    instruction: string,
  ): Promise<[Uint8Array, number] | null> {
    try {
      const conn = this.openJsonConnection(GeminiService.getBaseUrl(model), apiKey)

      const payload = new JSONObject()
      const contentObj = new JSONObject()
      const partObj = new JSONObject()
      partObj.put('text', `${instruction} Output ONLY the audio for this text, absolutely nothing else: ${text}`)
      contentObj.put('parts', new JSONArray().put(partObj))
      payload.put('contents', new JSONArray().put(contentObj))
      const generationConfig = new JSONObject()
      generationConfig.put('responseModalities', new JSONArray().put('AUDIO'))
      if (!ktIsBlank(voiceName)) {
        const speechConfig = new JSONObject().put(
          'voiceConfig',
          new JSONObject().put('prebuiltVoiceConfig', new JSONObject().put('voiceName', voiceName)),
        )
        generationConfig.put('speechConfig', speechConfig)
      }
      payload.put('generationConfig', generationConfig)

      conn.write(utf8Encode(payload.toString()))

      if ((await conn.responseCode()) !== 200) return null
      const responseText = await conn.inputText()
      const responseJson = new JSONObject(responseText)
      const meta = responseJson.optJSONObject('usageMetadata')
      if (meta !== null) {
        const input = meta.optInt('promptTokenCount', 0)
        const output = meta.optInt('candidatesTokenCount', 0)
        const rates: [number, number] = model === 'gemini-3.1-flash-tts-preview' ? [1.0, 20.0] : [1.5, 9.0]
        ApiCostRecorder.record('gemini', model, 'tts', input, output, (input * rates[0] + output * rates[1]) / 1_000_000.0, false)
      }
      const candidates = responseJson.optJSONArray('candidates')
      if (candidates === null) return null
      if (candidates.length() === 0) return null
      const parts = candidates.getJSONObject(0).optJSONObject('content')?.optJSONArray('parts') ?? null
      if (parts === null) return null
      for (let i = 0; i < parts.length(); i++) {
        const inlineData = parts.getJSONObject(i).optJSONObject('inlineData')
        if (inlineData === null) continue
        const data = inlineData.optString('data', '')
        if (data.length === 0) continue
        const audioBytes = androidBase64Decode(data)
        return GeminiService.isWav(audioBytes) ? GeminiService.unwrapWav(audioBytes) : [audioBytes, 24000]
      }
      return null
    } catch (e) {
      if (isCancellation(e)) throw e
      return null
    }
  }

  /** internal: pinned by the golden harness. */
  static isWav(bytes: Uint8Array): boolean {
    return bytes.length > 44 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 &&
      bytes[2] === 0x46 && bytes[3] === 0x46
  }

  /** internal: pinned by the golden harness. Canonical 44-byte header; assumes no extra chunks. */
  static unwrapWav(bytes: Uint8Array): [Uint8Array, number] {
    const leInt = (offset: number) => (byteAt(bytes, offset) & 0xff) |
      ((byteAt(bytes, offset + 1) & 0xff) << 8) |
      ((byteAt(bytes, offset + 2) & 0xff) << 16) |
      ((byteAt(bytes, offset + 3) & 0xff) << 24)
    const sampleRate = leInt(24)
    const frames = bytes.length > 44 ? bytes.slice(44, bytes.length) : new Uint8Array(0)
    return [frames, sampleRate]
  }

  async evaluateSession(
    apiKey: string,
    model: string,
    transcript: string,
    caseJson: string,
    nativeLanguage: string,
    analysisDomain: string = EvalPromptBuilder.DOMAIN_CLINICAL,
    rubricContext = '',
  ): Promise<string> {
    const [systemPrompt, prompt] = EvalPromptBuilder.buildEvalPrompts(transcript, caseJson, nativeLanguage, analysisDomain, rubricContext)
    return this.generateContent(apiKey, model, prompt, systemPrompt)
  }

  /** internal: pinned by the golden harness. JSONObject(text), else JSONArray(text). */
  static isValidJson(text: string): boolean {
    try {
      new JSONObject(text)
      return true
    } catch (e) {
      if (isCancellation(e)) throw e
      try {
        new JSONArray(text)
        return true
      } catch (e2) {
        if (isCancellation(e2)) throw e2
        return false
      }
    }
  }

  /** One JSON-mode analysis call; returns (text, usage, finishReason). Does not retry. */
  private async callAnalysisOnce(apiKey: string, model: string, prompt: string, systemPrompt: string): Promise<AnalysisAttempt> {
    return withIo(this.job, async () => {
      const conn = this.openJsonConnection(GeminiService.getBaseUrl(model), apiKey)

      const payload = new JSONObject()
      const contentObj = new JSONObject()
      const partObj = new JSONObject()
      partObj.put('text', prompt)
      contentObj.put('parts', new JSONArray().put(partObj))
      payload.put('contents', new JSONArray().put(contentObj))

      const systemInstructionObj = new JSONObject()
      systemInstructionObj.put('parts', new JSONArray().put(new JSONObject().put('text', systemPrompt)))
      payload.put('systemInstruction', systemInstructionObj)

      const generationConfig = new JSONObject()
      generationConfig.put('maxOutputTokens', GEMINI_MAX_OUTPUT_TOKENS)
      generationConfig.put('responseMimeType', 'application/json')
      generationConfig.put('temperature', 0.1)
      payload.put('generationConfig', generationConfig)

      conn.write(utf8Encode(payload.toString()))

      const responseCode = await conn.responseCode()
      if (responseCode !== 200) {
        const errorText = (await conn.errorText()) ?? 'No error details available'
        throw ApiError.fromHttpResponse('Gemini', responseCode, errorText)
      }

      const responseText = await conn.inputText()
      const responseJson = new JSONObject(responseText)

      const usage = GeminiService.parseUsageMetadata(responseJson.optJSONObject('usageMetadata'), model)

      const candidates = responseJson.optJSONArray('candidates')
      if (candidates === null || candidates.length() === 0) return ['', usage, ''] as AnalysisAttempt
      const firstCandidate = candidates.getJSONObject(0)
      const finishReason = firstCandidate.optString('finishReason', '')
      const parts = firstCandidate.optJSONObject('content')?.optJSONArray('parts') ?? null
      const text = parts !== null && parts.length() > 0 ? parts.getJSONObject(0).optString('text', '') : ''
      return [ktTrim(text), usage, finishReason] as AnalysisAttempt
    })
  }

  /**
   * Ported from _call_gemini: a response that stops mid-JSON is retried once, then the walk falls
   * through to the next model; if every model returns broken JSON the longest attempt is returned.
   * A 404/429/quota error skips to the next model rather than retrying it.
   */
  async evaluateSessionWithUsage(
    apiKey: string,
    model: string,
    transcript: string,
    caseJson: string,
    nativeLanguage: string,
    analysisDomain: string = EvalPromptBuilder.DOMAIN_CLINICAL,
    rubricContext = '',
  ): Promise<[string, LlmUsage]> {
    const [systemPrompt, prompt] = EvalPromptBuilder.buildEvalPrompts(transcript, caseJson, nativeLanguage, analysisDomain, rubricContext)
    return this.evaluatePromptsWithUsage(apiKey, model, systemPrompt, prompt)
  }

  /** The chain walk itself, given prompts that are already built (internal; golden-pinned via `call`). */
  async evaluatePromptsWithUsage(
    apiKey: string,
    model: string,
    systemPrompt: string,
    prompt: string,
    call: AnalysisCall = (key, m, p, sp) => this.callAnalysisOnce(key, m, p, sp),
  ): Promise<[string, LlmUsage]> {
    const modelsToTry = distinct([normalizeGeminiAnalysisModel(model), ...GEMINI_FREE_TIER_MODEL_CHAIN])
    let bestRaw = ''
    let bestUsage: LlmUsage | null = null
    let lastFallbackError: unknown = null
    // Google bills every attempt; discarded attempts accumulate here and are folded into the result.
    let discardedUsage = llmUsage({ modelUsed: normalizeGeminiAnalysisModel(model) })
    const discard = (usage: LlmUsage) => {
      discardedUsage = {
        ...discardedUsage,
        inputTokens: (discardedUsage.inputTokens + usage.inputTokens) | 0,
        outputTokens: (discardedUsage.outputTokens + usage.outputTokens) | 0,
        cachedTokens: (discardedUsage.cachedTokens + usage.cachedTokens) | 0,
      }
    }
    const withDiscarded = (usage: LlmUsage): LlmUsage => ({
      ...usage,
      inputTokens: (usage.inputTokens + discardedUsage.inputTokens) | 0,
      outputTokens: (usage.outputTokens + discardedUsage.outputTokens) | 0,
      cachedTokens: (usage.cachedTokens + discardedUsage.cachedTokens) | 0,
    })

    for (const m of modelsToTry) {
      let brokeOutToNextModel = false
      for (let retry = 0; retry < 2; retry++) {
        try {
          const [rawText, usage, finishReason] = await call(apiKey, m, prompt, systemPrompt)
          let problem: string
          if (finishReason === 'MAX_TOKENS') problem = `hit the ${GEMINI_MAX_OUTPUT_TOKENS}-token output limit`
          else if (finishReason.length > 0 && finishReason !== 'STOP') problem = `stopped early (${finishReason})`
          else if (!GeminiService.isValidJson(rawText)) problem = 'returned incomplete JSON despite finishing normally'
          else problem = ''
          if (problem.length === 0) {
            // Any earlier salvage candidate was also a billed call.
            if (bestUsage !== null) discard(bestUsage)
            return [rawText, withDiscarded(usage)]
          }
          if (rawText.length > bestRaw.length) {
            // The previous best is now a discarded attempt in its own right.
            if (bestUsage !== null) discard(bestUsage)
            bestRaw = rawText
            bestUsage = usage
          } else {
            discard(usage)
          }
          if (retry === 0) continue
          brokeOutToNextModel = true
        } catch (e) {
          if (isCancellation(e)) throw e
          if (isGeminiAnalysisFallbackError(e as Error)) {
            lastFallbackError = e
            brokeOutToNextModel = true
          } else {
            throw e
          }
        }
        if (brokeOutToNextModel) break
      }
    }

    if (bestRaw.length > 0) return [bestRaw, withDiscarded(bestUsage ?? llmUsage())]
    if (lastFallbackError !== null) throw ApiError.allModelsUnavailable()
    throw new JvmException('Gemini fallback list is empty.')
  }
}
