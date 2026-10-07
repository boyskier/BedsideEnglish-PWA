// Port of api/ClaudeService.kt.
//
// Kotlin (ClaudeService.kt)                -> TS (class ClaudeService over HttpTransport)
//   configureTimeouts            :15       -> openConnection (15 s connect / 60 s read)
//   generateContent              :20       -> generateContent
//   generateContentWithUsage     :73       -> generateContentWithUsage (maxTokens, temperature 0.1)
//   evaluateSession              :120      -> evaluateSession
//   evaluateSessionWithUsage     :135      -> evaluateSessionWithUsage
//   DEFAULT_MAX_TOKENS           :153      -> ClaudeService.DEFAULT_MAX_TOKENS
//   buildPayload                 :155      -> ClaudeService.buildPayload (static; golden-pinned)
//
// Network: POST https://api.anthropic.com/v1/messages with headers `Content-Type: application/json`,
// `x-api-key: <key as typed, untrimmed>`, `anthropic-version: 2023-06-01`. A browser calling
// Anthropic directly would additionally need `anthropic-dangerous-direct-browser-access: true`;
// that is a transport/gateway decision (docs/API_SECURITY.md), not added here.

import { JSONArray, JSONObject } from '@/lib/orgjson'
import { ktIsBlank, ktTrim } from '@/lib/kt'
import { ApiCostRecorder } from '@/domain/analysis/ApiCostRecorder'
import { CostTracker } from '@/domain/analysis/CostTracker'
import { EvalPromptBuilder } from '@/domain/analysis/EvalPromptBuilder'
import { ApiError } from './ApiError'
import { HttpConnection } from './HttpConnection'
import { installedHttpTransport, type HttpTransport } from './HttpTransport'
import { utf8Encode } from './JvmBytes'
import { IllegalArgumentException } from './JvmExceptions'
import { withIo, type Job } from './KtCoroutines'
import { llmUsage, type LlmUsage } from './LlmUsage'

const CONNECT_TIMEOUT_MS = 15_000
const READ_TIMEOUT_MS = 60_000
const MESSAGES_URL = 'https://api.anthropic.com/v1/messages'

export class ClaudeService {
  /** The long-standing output cap; Korean CPX grading passes a larger one explicitly. */
  static readonly DEFAULT_MAX_TOKENS = 4096

  constructor(private readonly transport: HttpTransport, private readonly job: Job | null = null) {}

  /** The Kotlin `object` singleton: this service over the process-wide installed transport. */
  static get shared(): ClaudeService {
    return new ClaudeService(installedHttpTransport())
  }

  withJob(job: Job | null): ClaudeService {
    return new ClaudeService(this.transport, job)
  }

  private openConnection(apiKey: string): HttpConnection {
    const conn = new HttpConnection(this.transport, MESSAGES_URL)
    conn.requestMethod = 'POST'
    conn.setRequestProperty('Content-Type', 'application/json')
    conn.setRequestProperty('x-api-key', apiKey)
    conn.setRequestProperty('anthropic-version', '2023-06-01')
    conn.connectTimeout = CONNECT_TIMEOUT_MS
    conn.readTimeout = READ_TIMEOUT_MS
    return conn
  }

  async generateContent(apiKey: string, model: string, prompt: string, systemPrompt: string | null = null): Promise<string> {
    return withIo(this.job, async () => {
      if (ktTrim(apiKey).length === 0) throw new IllegalArgumentException('Claude API key is empty.')

      const conn = this.openConnection(apiKey)
      const payload = ClaudeService.buildPayload(model, prompt, systemPrompt)
      conn.write(utf8Encode(payload.toString()))

      const responseCode = await conn.responseCode()
      if (responseCode === 200) {
        const responseText = await conn.inputText()
        const responseJson = new JSONObject(responseText)
        const meta = responseJson.optJSONObject('usage')
        if (meta !== null) {
          const input = meta.optInt('input_tokens', 0)
          const output = meta.optInt('output_tokens', 0)
          const cached = meta.optInt('cache_read_input_tokens', 0)
          ApiCostRecorder.record(
            'claude', model, 'generation', input, output,
            CostTracker.computeAnalysisCost('claude', input, output, cached, model),
            false,
          )
        }
        const contentArray = responseJson.optJSONArray('content')
        if (contentArray !== null && contentArray.length() > 0) return contentArray.getJSONObject(0).getString('text')
        throw ApiError.unexpectedResponse('Claude')
      } else {
        const errorText = (await conn.errorText()) ?? 'Unknown Error'
        throw ApiError.fromHttpResponse('Claude', responseCode, errorText)
      }
    })
  }

  /** Same as generateContent but also returns normalized token usage for cost tracking. */
  async generateContentWithUsage(
    apiKey: string,
    model: string,
    prompt: string,
    systemPrompt: string | null = null,
    maxTokens: number = ClaudeService.DEFAULT_MAX_TOKENS,
  ): Promise<[string, LlmUsage]> {
    return withIo(this.job, async () => {
      if (ktTrim(apiKey).length === 0) throw new IllegalArgumentException('Claude API key is empty.')

      const conn = this.openConnection(apiKey)
      const payload = ClaudeService.buildPayload(model, prompt, systemPrompt, 0.1, maxTokens)
      conn.write(utf8Encode(payload.toString()))

      const responseCode = await conn.responseCode()
      if (responseCode === 200) {
        const responseText = await conn.inputText()
        const responseJson = new JSONObject(responseText)
        const contentArray = responseJson.optJSONArray('content')
        const usageJson = responseJson.optJSONObject('usage')
        const usage = llmUsage({
          inputTokens: usageJson?.optInt('input_tokens', 0) ?? 0,
          outputTokens: usageJson?.optInt('output_tokens', 0) ?? 0,
          cachedTokens: usageJson?.optInt('cache_read_input_tokens', 0) ?? 0,
          modelUsed: model,
        })
        if (contentArray !== null && contentArray.length() > 0) {
          return [contentArray.getJSONObject(0).getString('text'), usage] as [string, LlmUsage]
        }
        throw ApiError.unexpectedResponse('Claude')
      } else {
        const errorText = (await conn.errorText()) ?? 'Unknown Error'
        throw ApiError.fromHttpResponse('Claude', responseCode, errorText)
      }
    })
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
    const [systemPrompt, promptText] = EvalPromptBuilder.buildEvalPrompts(transcript, caseJson, nativeLanguage, analysisDomain, rubricContext)
    return this.generateContent(apiKey, model, promptText, systemPrompt)
  }

  /** Same as evaluateSession but also returns normalized token usage for cost tracking. */
  async evaluateSessionWithUsage(
    apiKey: string,
    model: string,
    transcript: string,
    caseJson: string,
    nativeLanguage: string,
    analysisDomain: string = EvalPromptBuilder.DOMAIN_CLINICAL,
    rubricContext = '',
  ): Promise<[string, LlmUsage]> {
    const [systemPrompt, promptText] = EvalPromptBuilder.buildEvalPrompts(transcript, caseJson, nativeLanguage, analysisDomain, rubricContext)
    return this.generateContentWithUsage(apiKey, model, promptText, systemPrompt)
  }

  /** internal in Kotlin (golden-pinned): the Messages API request body. */
  static buildPayload(
    model: string,
    prompt: string,
    systemPrompt: string | null,
    temperature: number | null = null,
    maxTokens: number = ClaudeService.DEFAULT_MAX_TOKENS,
  ): JSONObject {
    const payload = new JSONObject()
    payload.put('model', model)
    payload.put('max_tokens', maxTokens)
    if (temperature !== null) payload.put('temperature', temperature < 0.0 ? 0.0 : temperature > 1.0 ? 1.0 : temperature)
    if (!ktIsBlank(systemPrompt)) payload.put('system', systemPrompt)

    const messagesArray = new JSONArray()
    const messageObj = new JSONObject()
    messageObj.put('role', 'user')
    messageObj.put('content', prompt)
    messagesArray.put(messageObj)
    payload.put('messages', messagesArray)
    return payload
  }
}
