// Port of api/ModelsFetcher.kt — zero-token key verification via each provider's GET models API,
// and the preset/filter lists for analysis and live-voice model pickers.
//
// Kotlin (ModelsFetcher.kt)            -> TS
//   ProviderStatus            :10      -> ProviderStatus (enum const + type)
//   ProviderVerificationResult :18     -> interface + providerVerificationResult factory
//   verifyAndFetchModels      :29      -> ModelsFetcher#verifyAndFetchModels (instance, over HttpTransport)
//   fetchGeminiModels         :53      -> fetchGeminiModels (GET .../v1beta/models, x-goog-api-key)
//   fetchOpenAiModels         :88      -> fetchOpenAiModels (GET api.openai.com/v1/models, Bearer)
//   fetchClaudeModels         :120     -> fetchClaudeModels (GET api.anthropic.com/v1/models, x-api-key + anthropic-version)
//   verificationFailure       :153     -> verificationFailure
//   filterAnalysisModels      :167     -> ModelsFetcher.filterAnalysisModels (static)
//   filterLiveVoiceModels     :220     -> ModelsFetcher.filterLiveVoiceModels (static)
// All three GETs use 8 s connect / 8 s read timeouts.

import { JSONArray, JSONObject } from '@/lib/orgjson'
import { capitalizeFirst, ifBlank, ktTrim } from '@/lib/kt'
import { ApiError, ApiFailureKind } from './ApiError'
import { HttpConnection } from './HttpConnection'
import { installedHttpTransport, type HttpTransport } from './HttpTransport'
import { isCancellation, messageOf } from './JvmExceptions'
import { withIo, type Job } from './KtCoroutines'
import { distinct, removePrefix } from './KtStrings'

export const ProviderStatus = {
  NOT_SET: 'NOT_SET',
  VERIFYING: 'VERIFYING',
  VERIFIED: 'VERIFIED',
  INVALID_KEY: 'INVALID_KEY',
  ERROR: 'ERROR',
} as const
export type ProviderStatus = (typeof ProviderStatus)[keyof typeof ProviderStatus]

export interface ProviderVerificationResult {
  status: ProviderStatus
  message: string
  availableModels: string[]
}

export const providerVerificationResult = (status: ProviderStatus, message = '', availableModels: string[] = []): ProviderVerificationResult =>
  ({ status, message, availableModels })

/** Kotlin `List<String>.sorted()` (natural String order = UTF-16 code units). */
const sortedStrings = (xs: readonly string[]): string[] => [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

function verificationFailure(provider: string, code: number, rawError: string): ProviderVerificationResult {
  const failure = ApiError.fromHttpResponse(provider, code, rawError)
  const status = failure.kind === ApiFailureKind.AUTHENTICATION ? ProviderStatus.INVALID_KEY : ProviderStatus.ERROR
  return providerVerificationResult(status, messageOf(failure) ?? '')
}

function filterAnalysisModels(provider: string, allModels: readonly string[]): string[] {
  switch (ktTrim(provider).toLowerCase()) {
    case 'gemini': {
      const filtered = allModels.filter((m) => {
        const lower = m.toLowerCase()
        return !lower.includes('embedding') &&
          !lower.includes('aqa') &&
          !lower.includes('imagen') &&
          !lower.includes('veo') &&
          !lower.includes('realtime') &&
          !lower.includes('live') &&
          !lower.includes('tts') &&
          !lower.includes('audio') &&
          !lower.includes('image') &&
          !lower.includes('transcribe') &&
          !lower.includes('omni') &&
          !lower.startsWith('gemini-2.0-') &&
          (lower.includes('gemini') || lower.includes('gemma'))
      })
      const presets = [
        'gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-3.1-pro-preview',
        'gemini-2.5-pro', 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-2.5-flash-lite',
      ]
      return distinct([...presets, ...filtered])
    }
    case 'openai': {
      const filtered = allModels.filter((m) => {
        const lower = m.toLowerCase()
        return !lower.includes('realtime') &&
          !lower.includes('audio') &&
          !lower.includes('whisper') &&
          !lower.includes('dall-e') &&
          !lower.includes('embedding') &&
          !lower.includes('tts') &&
          !lower.includes('babbage') &&
          !lower.includes('davinci') &&
          (lower.startsWith('gpt-') || lower.startsWith('o1') || lower.startsWith('o3') || lower.startsWith('chatgpt-'))
      })
      const presets = ['gpt-5.1', 'gpt-5.6-sol', 'gpt-5.6-luna']
      return distinct([...presets, ...filtered])
    }
    case 'claude': {
      const filtered = allModels.filter((m) => m.toLowerCase().includes('claude'))
      const presets = ['claude-sonnet-5', 'claude-opus-4-8', 'claude-haiku-4-5']
      return distinct([...presets, ...filtered])
    }
    default:
      return []
  }
}

function filterLiveVoiceModels(provider: string, allModels: readonly string[]): string[] {
  switch (ktTrim(provider).toLowerCase()) {
    case 'gemini': {
      const filtered = allModels.filter((m) => {
        const lower = m.toLowerCase()
        return (lower.includes('live') || lower.includes('native-audio') || lower.includes('bidi') || lower.includes('realtime')) &&
          !lower.includes('translate') && !lower.includes('transcribe') && !lower.includes('tts') &&
          !lower.startsWith('gemini-2.0-')
      })
      const presets = ['gemini-3.8-live', 'gemini-3.8-live-extended-thinking', 'gemini-3.1-flash-live-preview']
      return distinct([...presets, ...filtered])
    }
    case 'openai': {
      const filtered = allModels.filter((m) => {
        const lower = m.toLowerCase()
        return lower.includes('realtime') || lower.includes('voice')
      })
      const presets = ['gpt-realtime-2.1', 'gpt-4o-realtime-preview']
      return distinct([...presets, ...filtered])
    }
    default:
      return []
  }
}

export class ModelsFetcher {
  static readonly filterAnalysisModels = filterAnalysisModels
  static readonly filterLiveVoiceModels = filterLiveVoiceModels

  constructor(private readonly transport: HttpTransport, private readonly job: Job | null = null) {}

  /** The Kotlin `object` singleton: this service over the process-wide installed transport. */
  static get shared(): ModelsFetcher {
    return new ModelsFetcher(installedHttpTransport())
  }

  withJob(job: Job | null): ModelsFetcher {
    return new ModelsFetcher(this.transport, job)
  }

  /** Verify API key and fetch available model IDs with zero token cost using GET models API. */
  async verifyAndFetchModels(provider: string, apiKey: string): Promise<ProviderVerificationResult> {
    return withIo(this.job, async () => {
      const cleanKey = ktTrim(apiKey)
      if (cleanKey.length === 0) return providerVerificationResult(ProviderStatus.NOT_SET)

      try {
        switch (ktTrim(provider).toLowerCase()) {
          case 'gemini': return await this.fetchGeminiModels(cleanKey)
          case 'openai': return await this.fetchOpenAiModels(cleanKey)
          case 'claude': return await this.fetchClaudeModels(cleanKey)
          default: return providerVerificationResult(ProviderStatus.ERROR, `Unknown provider: ${provider}`)
        }
      } catch (e) {
        if (isCancellation(e)) throw e
        const displayName = ifBlank(capitalizeFirst(ktTrim(provider)), () => 'AI provider')
        const failure = ApiError.fromProviderMessage(displayName, messageOf(e) ?? '')
        if (failure.kind === ApiFailureKind.AUTHENTICATION) {
          return providerVerificationResult(ProviderStatus.INVALID_KEY, messageOf(failure) ?? '')
        }
        return providerVerificationResult(ProviderStatus.ERROR, messageOf(failure) ?? '')
      }
    })
  }

  private async fetchGeminiModels(apiKey: string): Promise<ProviderVerificationResult> {
    // Keep credentials out of the URL; Gemini accepts x-goog-api-key.
    const conn = new HttpConnection(this.transport, 'https://generativelanguage.googleapis.com/v1beta/models')
    conn.requestMethod = 'GET'
    conn.setRequestProperty('x-goog-api-key', apiKey)
    conn.connectTimeout = 8000
    conn.readTimeout = 8000

    const code = await conn.responseCode()
    if (code === 200) {
      const responseText = await conn.inputText()
      const json = new JSONObject(responseText)
      const modelsArray = json.optJSONArray('models') ?? new JSONArray()
      const modelsList: string[] = []
      for (let i = 0; i < modelsArray.length(); i++) {
        const item = modelsArray.optJSONObject(i)
        if (item === null) continue
        const rawName = item.optString('name', '')
        const cleanName = removePrefix(rawName, 'models/')
        if (cleanName.length > 0) modelsList.push(cleanName)
      }
      return providerVerificationResult(ProviderStatus.VERIFIED, `Verified (${modelsList.length} models found)`, sortedStrings(modelsList))
    }
    const err = (await conn.errorText()) ?? `HTTP ${code}`
    return verificationFailure('Gemini', code, err)
  }

  private async fetchOpenAiModels(apiKey: string): Promise<ProviderVerificationResult> {
    const conn = new HttpConnection(this.transport, 'https://api.openai.com/v1/models')
    conn.requestMethod = 'GET'
    conn.setRequestProperty('Authorization', `Bearer ${apiKey}`)
    conn.connectTimeout = 8000
    conn.readTimeout = 8000

    const code = await conn.responseCode()
    if (code === 200) {
      return this.idList(await conn.inputText())
    }
    const err = (await conn.errorText()) ?? `HTTP ${code}`
    return verificationFailure('OpenAI', code, err)
  }

  private async fetchClaudeModels(apiKey: string): Promise<ProviderVerificationResult> {
    const conn = new HttpConnection(this.transport, 'https://api.anthropic.com/v1/models')
    conn.requestMethod = 'GET'
    conn.setRequestProperty('x-api-key', apiKey)
    conn.setRequestProperty('anthropic-version', '2023-06-01')
    conn.connectTimeout = 8000
    conn.readTimeout = 8000

    const code = await conn.responseCode()
    if (code === 200) {
      return this.idList(await conn.inputText())
    }
    const err = (await conn.errorText()) ?? `HTTP ${code}`
    return verificationFailure('Claude', code, err)
  }

  /** The `data[].id` parse shared verbatim by fetchOpenAiModels and fetchClaudeModels. */
  private idList(responseText: string): ProviderVerificationResult {
    const json = new JSONObject(responseText)
    const dataArray = json.optJSONArray('data') ?? new JSONArray()
    const modelsList: string[] = []
    for (let i = 0; i < dataArray.length(); i++) {
      const item = dataArray.optJSONObject(i)
      if (item === null) continue
      const id = item.optString('id', '')
      if (id.length > 0) modelsList.push(id)
    }
    return providerVerificationResult(ProviderStatus.VERIFIED, `Verified (${modelsList.length} models found)`, sortedStrings(modelsList))
  }
}
