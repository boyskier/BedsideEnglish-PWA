// Port of api/OpenAIService.kt.
//
// Kotlin (OpenAIService.kt)                -> TS (class OpenAIService over HttpTransport)
//   configureTimeouts            :15       -> 15 s connect / 60 s read on the chat calls
//   generateContent              :20       -> generateContent
//   generateContentWithUsage     :96       -> generateContentWithUsage
//   transcribeAudio              :161      -> transcribeAudio (multipart; boundary from injected clock)
//   synthesizeSpeech             :211      -> synthesizeSpeech (tts-1, raw PCM16 24 kHz)
//   wavDurationSeconds           :249      -> wavDurationSeconds (module-private)
//   evaluateSession(WithUsage)   :263/:278 -> evaluateSession / evaluateSessionWithUsage
//
// Network: POST https://api.openai.com/v1/chat/completions | /v1/audio/transcriptions |
// /v1/audio/speech with `Authorization: Bearer <key as typed>`. transcribeAudio and
// synthesizeSpeech set no timeouts in Kotlin (HttpURLConnection default 0 = infinite).

import { JSONArray, JSONObject } from '@/lib/orgjson'
import { ktTrim } from '@/lib/kt'
import { ApiCostRecorder } from '@/domain/analysis/ApiCostRecorder'
import { CostTracker } from '@/domain/analysis/CostTracker'
import { EvalPromptBuilder } from '@/domain/analysis/EvalPromptBuilder'
import { ApiError } from './ApiError'
import { HttpConnection } from './HttpConnection'
import { installedHttpTransport, type HttpTransport } from './HttpTransport'
import { utf8Encode } from './JvmBytes'
import { IllegalArgumentException, JvmException } from './JvmExceptions'
import { withIo, type Job } from './KtCoroutines'
import { llmUsage, type LlmUsage } from './LlmUsage'

const CONNECT_TIMEOUT_MS = 15_000
const READ_TIMEOUT_MS = 60_000
const CHAT_URL = 'https://api.openai.com/v1/chat/completions'

function wavDurationSeconds(bytes: Uint8Array): number {
  if (bytes.length < 44) return 0.0
  const littleEndianInt = (offset: number): number => {
    if (offset + 3 >= bytes.length) return 0
    return (bytes[offset] & 0xff) |
      ((bytes[offset + 1] & 0xff) << 8) |
      ((bytes[offset + 2] & 0xff) << 16) |
      ((bytes[offset + 3] & 0xff) << 24)
  }
  const byteRate = littleEndianInt(28)
  const dataBytes = littleEndianInt(40)
  return byteRate > 0 && dataBytes > 0 ? dataBytes / byteRate : 0.0
}

/** Kotlin `Double.toInt()` (truncate, saturate, NaN -> 0). */
const dToInt = (x: number): number => (Number.isNaN(x) ? 0 : x >= 2147483647 ? 2147483647 : x <= -2147483648 ? -2147483648 : Math.trunc(x) | 0)

export class OpenAIService {
  constructor(
    private readonly transport: HttpTransport,
    private readonly job: Job | null = null,
    /** System.currentTimeMillis(), for the multipart boundary. */
    private readonly nowMillis: () => number = () => Date.now(),
  ) {}

  /** The Kotlin `object` singleton: this service over the process-wide installed transport. */
  static get shared(): OpenAIService {
    return new OpenAIService(installedHttpTransport())
  }

  withJob(job: Job | null): OpenAIService {
    return new OpenAIService(this.transport, job, this.nowMillis)
  }

  private openChatConnection(apiKey: string): HttpConnection {
    const conn = new HttpConnection(this.transport, CHAT_URL)
    conn.requestMethod = 'POST'
    conn.setRequestProperty('Content-Type', 'application/json')
    conn.setRequestProperty('Authorization', `Bearer ${apiKey}`)
    conn.connectTimeout = CONNECT_TIMEOUT_MS
    conn.readTimeout = READ_TIMEOUT_MS
    return conn
  }

  private static chatPayload(model: string, prompt: string, systemPrompt: string | null): JSONObject {
    const payload = new JSONObject()
    payload.put('model', model)

    if (prompt.includes('JSON') || prompt.includes('json') || systemPrompt?.includes('JSON') === true) {
      payload.put('response_format', new JSONObject().put('type', 'json_object'))
    }

    const messagesArray = new JSONArray()
    if (systemPrompt !== null) {
      const systemMessageObj = new JSONObject()
      systemMessageObj.put('role', 'system')
      systemMessageObj.put('content', systemPrompt)
      messagesArray.put(systemMessageObj)
    }
    const userMessageObj = new JSONObject()
    userMessageObj.put('role', 'user')
    userMessageObj.put('content', prompt)
    messagesArray.put(userMessageObj)
    payload.put('messages', messagesArray)
    return payload
  }

  async generateContent(apiKey: string, model: string, prompt: string, systemPrompt: string | null = null): Promise<string> {
    return withIo(this.job, async () => {
      if (ktTrim(apiKey).length === 0) throw new IllegalArgumentException('OpenAI API key is empty.')

      const conn = this.openChatConnection(apiKey)
      const payload = OpenAIService.chatPayload(model, prompt, systemPrompt)
      conn.write(utf8Encode(payload.toString()))

      const responseCode = await conn.responseCode()
      if (responseCode === 200) {
        const responseText = await conn.inputText()
        const responseJson = new JSONObject(responseText)
        const meta = responseJson.optJSONObject('usage')
        if (meta !== null) {
          const input = meta.optInt('prompt_tokens', 0)
          const output = meta.optInt('completion_tokens', 0)
          const cached = meta.optJSONObject('prompt_tokens_details')?.optInt('cached_tokens', 0) ?? 0
          ApiCostRecorder.record(
            'openai', model, 'generation', input, output,
            CostTracker.computeAnalysisCost('openai', input, output, cached, model),
            false,
          )
        }
        const choicesArray = responseJson.optJSONArray('choices')
        if (choicesArray !== null && choicesArray.length() > 0) {
          const messageObj = choicesArray.getJSONObject(0).optJSONObject('message')
          if (messageObj === null) throw new JvmException('Empty content in response')
          return messageObj.getString('content')
        }
        throw ApiError.unexpectedResponse('OpenAI')
      } else {
        const errorText = (await conn.errorText()) ?? 'Unknown Error'
        throw ApiError.fromHttpResponse('OpenAI', responseCode, errorText)
      }
    })
  }

  /** Same as generateContent but also returns normalized token usage (cachedTokens is always 0 here, as in Kotlin). */
  async generateContentWithUsage(apiKey: string, model: string, prompt: string, systemPrompt: string | null = null): Promise<[string, LlmUsage]> {
    return withIo(this.job, async () => {
      if (ktTrim(apiKey).length === 0) throw new IllegalArgumentException('OpenAI API key is empty.')

      const conn = this.openChatConnection(apiKey)
      const payload = OpenAIService.chatPayload(model, prompt, systemPrompt)
      conn.write(utf8Encode(payload.toString()))

      const responseCode = await conn.responseCode()
      if (responseCode === 200) {
        const responseText = await conn.inputText()
        const responseJson = new JSONObject(responseText)
        const usageJson = responseJson.optJSONObject('usage')
        const usage = llmUsage({
          inputTokens: usageJson?.optInt('prompt_tokens', 0) ?? 0,
          outputTokens: usageJson?.optInt('completion_tokens', 0) ?? 0,
          cachedTokens: 0,
          modelUsed: model,
        })
        const choicesArray = responseJson.optJSONArray('choices')
        if (choicesArray !== null && choicesArray.length() > 0) {
          const messageObj = choicesArray.getJSONObject(0).optJSONObject('message')
          if (messageObj === null) throw new JvmException('Empty content in response')
          const content = messageObj.getString('content')
          return [content, usage] as [string, LlmUsage]
        }
        throw ApiError.unexpectedResponse('OpenAI')
      } else {
        const errorText = (await conn.errorText()) ?? 'Unknown Error'
        throw ApiError.fromHttpResponse('OpenAI', responseCode, errorText)
      }
    })
  }

  /** Transcribe a WAV audio clip to text using gpt-4o-mini-transcribe (estimated usage recorded). */
  async transcribeAudio(apiKey: string, wavBytes: Uint8Array): Promise<string> {
    return withIo(this.job, async () => {
      if (ktTrim(apiKey).length === 0) throw new IllegalArgumentException('OpenAI API key is empty.')
      const boundary = `----MedVoiceTrainerBoundary${this.nowMillis()}`
      const conn = new HttpConnection(this.transport, 'https://api.openai.com/v1/audio/transcriptions')
      conn.requestMethod = 'POST'
      conn.setRequestProperty('Authorization', `Bearer ${apiKey}`)
      conn.setRequestProperty('Content-Type', `multipart/form-data; boundary=${boundary}`)

      const writeField = (name: string, value: string) => {
        conn.write(utf8Encode(`--${boundary}\r\n`))
        conn.write(utf8Encode(`Content-Disposition: form-data; name="${name}"\r\n\r\n`))
        conn.write(utf8Encode(`${value}\r\n`))
      }
      writeField('model', 'gpt-4o-mini-transcribe')
      conn.write(utf8Encode(`--${boundary}\r\n`))
      conn.write(utf8Encode('Content-Disposition: form-data; name="file"; filename="dictation.wav"\r\n'))
      conn.write(utf8Encode('Content-Type: audio/wav\r\n\r\n'))
      conn.write(wavBytes)
      conn.write(utf8Encode(`\r\n--${boundary}--\r\n`))

      const responseCode = await conn.responseCode()
      if (responseCode === 200) {
        const responseText = await conn.inputText()
        const transcript = ktTrim(new JSONObject(responseText).optString('text', ''))
        const seconds = wavDurationSeconds(wavBytes)
        const inputTokens = Math.max(dToInt(seconds * 10.0), 0)
        const outputTokens = Math.max(Math.trunc(transcript.length / 4), 0)
        ApiCostRecorder.record(
          'openai',
          'gpt-4o-mini-transcribe',
          'transcription',
          inputTokens,
          outputTokens,
          (inputTokens * 1.25 + outputTokens * 5.0) / 1_000_000.0,
          // This endpoint does not return usage metadata in its JSON response.
          true,
        )
        return transcript
      } else {
        const errorText = (await conn.errorText()) ?? 'Unknown Error'
        throw ApiError.fromHttpResponse('OpenAI', responseCode, errorText)
      }
    })
  }

  /** Synthesize speech via tts-1, returning raw PCM16 mono bytes at 24 kHz. */
  async synthesizeSpeech(apiKey: string, text: string, voice = 'onyx'): Promise<Uint8Array> {
    return withIo(this.job, async () => {
      if (ktTrim(apiKey).length === 0) throw new IllegalArgumentException('OpenAI API key is empty.')
      const conn = new HttpConnection(this.transport, 'https://api.openai.com/v1/audio/speech')
      conn.requestMethod = 'POST'
      conn.setRequestProperty('Authorization', `Bearer ${apiKey}`)
      conn.setRequestProperty('Content-Type', 'application/json')

      const payload = new JSONObject()
      payload.put('model', 'tts-1')
      payload.put('voice', voice)
      payload.put('input', text)
      payload.put('response_format', 'pcm')

      conn.write(utf8Encode(payload.toString()))

      const responseCode = await conn.responseCode()
      if (responseCode === 200) {
        const audio = await conn.inputBytes()
        ApiCostRecorder.record(
          'openai',
          'tts-1',
          'tts',
          0,
          0,
          text.length * 15.0 / 1_000_000.0,
          // tts-1 is billed directly per character; the request text is the exact metric.
          false,
        )
        return audio
      } else {
        const errorText = (await conn.errorText()) ?? 'Unknown Error'
        throw ApiError.fromHttpResponse('OpenAI', responseCode, errorText)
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
}

export const _testing = { wavDurationSeconds }
