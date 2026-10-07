// Port of voice/VoiceApiUsage.kt — billable realtime usage reported by the provider.
// Kotlin Int fields: sums wrap at 32 bits (`| 0`) exactly like the JVM.
import { ktIsBlank } from '@/lib/kt'
import { equalsIgnoreCase } from './support'

export interface VoiceApiUsage {
  readonly provider: string
  readonly model: string
  readonly inputTextTokens: number
  readonly inputAudioTokens: number
  readonly outputTextTokens: number
  readonly outputAudioTokens: number
  readonly cachedInputTextTokens: number
  readonly cachedInputAudioTokens: number
  readonly thinkingTokens: number
}

/** Data-class constructor with the Kotlin defaults. */
export function voiceApiUsage(init: Pick<VoiceApiUsage, 'provider' | 'model'> & Partial<VoiceApiUsage>): VoiceApiUsage {
  return {
    provider: init.provider,
    model: init.model,
    inputTextTokens: init.inputTextTokens ?? 0,
    inputAudioTokens: init.inputAudioTokens ?? 0,
    outputTextTokens: init.outputTextTokens ?? 0,
    outputAudioTokens: init.outputAudioTokens ?? 0,
    cachedInputTextTokens: init.cachedInputTextTokens ?? 0,
    cachedInputAudioTokens: init.cachedInputAudioTokens ?? 0,
    thinkingTokens: init.thinkingTokens ?? 0,
  }
}

export const VoiceApiUsages = {
  /** `val inputTokens get() = inputTextTokens + inputAudioTokens` */
  inputTokens: (u: VoiceApiUsage): number => (u.inputTextTokens + u.inputAudioTokens) | 0,

  /** `val outputTokens get() = outputTextTokens + outputAudioTokens + thinkingTokens` */
  outputTokens: (u: VoiceApiUsage): number => (((u.outputTextTokens + u.outputAudioTokens) | 0) + u.thinkingTokens) | 0,

  /** `operator fun plus` — requires the same provider (ignoring case); later non-blank model wins. */
  plus(a: VoiceApiUsage, other: VoiceApiUsage): VoiceApiUsage {
    if (!equalsIgnoreCase(a.provider, other.provider)) {
      const e = new Error('Failed requirement.')
      e.name = 'IllegalArgumentException'
      throw e
    }
    return {
      ...a,
      model: ktIsBlank(other.model) ? a.model : other.model,
      inputTextTokens: (a.inputTextTokens + other.inputTextTokens) | 0,
      inputAudioTokens: (a.inputAudioTokens + other.inputAudioTokens) | 0,
      outputTextTokens: (a.outputTextTokens + other.outputTextTokens) | 0,
      outputAudioTokens: (a.outputAudioTokens + other.outputAudioTokens) | 0,
      cachedInputTextTokens: (a.cachedInputTextTokens + other.cachedInputTextTokens) | 0,
      cachedInputAudioTokens: (a.cachedInputAudioTokens + other.cachedInputAudioTokens) | 0,
      thinkingTokens: (a.thinkingTokens + other.thinkingTokens) | 0,
    }
  },
}
