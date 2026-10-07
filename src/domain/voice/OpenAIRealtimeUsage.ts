// Port of voice/OpenAIRealtimeClient.kt parseOpenAIRealtimeUsage (L561) — exact modality token
// buckets from OpenAI Realtime's `response.done` usage. The rest of OpenAIRealtimeClient (the
// WebRTC/WebSocket session) is ported with the live voice runtime.
import { JSONObject } from '@/lib/orgjson'
import { voiceApiUsage, type VoiceApiUsage } from './VoiceApiUsage'

const atLeast0 = (n: number) => Math.max(n, 0)

export function parseOpenAIRealtimeUsage(event: JSONObject, model: string): VoiceApiUsage | null {
  const usage = event.optJSONObject('response')?.optJSONObject('usage') ?? event.optJSONObject('usage')
  if (usage == null) return null
  const inputDetails = usage.optJSONObject('input_token_details') ?? usage.optJSONObject('inputTokenDetails') ?? new JSONObject()
  const outputDetails = usage.optJSONObject('output_token_details') ?? usage.optJSONObject('outputTokenDetails') ?? new JSONObject()
  const inputTotal = atLeast0(usage.optInt('input_tokens', usage.optInt('inputTokens', 0)))
  const outputTotal = atLeast0(usage.optInt('output_tokens', usage.optInt('outputTokens', 0)))
  const inputAudio = atLeast0(inputDetails.optInt('audio_tokens', inputDetails.optInt('audioTokens', 0)))
  const explicitInputText = inputDetails.optInt('text_tokens', inputDetails.optInt('textTokens', -1))
  const inputText = explicitInputText >= 0 ? explicitInputText : (inputTotal - inputAudio) | 0
  const outputAudio = atLeast0(outputDetails.optInt('audio_tokens', outputDetails.optInt('audioTokens', 0)))
  const explicitOutputText = outputDetails.optInt('text_tokens', outputDetails.optInt('textTokens', -1))
  const outputText = explicitOutputText >= 0 ? explicitOutputText : (outputTotal - outputAudio) | 0
  const cachedTotal = atLeast0(inputDetails.optInt('cached_tokens', inputDetails.optInt('cachedTokens', 0)))
  const cachedDetails = inputDetails.optJSONObject('cached_tokens_details') ?? inputDetails.optJSONObject('cachedTokensDetails') ?? new JSONObject()
  const cachedAudio = atLeast0(cachedDetails.optInt('audio_tokens', cachedDetails.optInt('audioTokens', 0)))
  const cachedText = atLeast0((cachedTotal - cachedAudio) | 0)
  const reasoning = atLeast0(outputDetails.optInt('reasoning_tokens', outputDetails.optInt('reasoningTokens', 0)))
  return voiceApiUsage({
    provider: 'openai',
    model,
    inputTextTokens: atLeast0(inputText),
    inputAudioTokens: inputAudio,
    outputTextTokens: atLeast0((outputText - reasoning) | 0),
    outputAudioTokens: outputAudio,
    cachedInputTextTokens: cachedText,
    cachedInputAudioTokens: cachedAudio,
    thinkingTokens: reasoning,
  })
}
