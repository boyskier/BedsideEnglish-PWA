// Port of api/LlmUsage.kt — normalized token usage from an analysis call.

export interface LlmUsage {
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  modelUsed: string
}

/** `LlmUsage(...)` with the Kotlin defaults (0, 0, 0, ""). */
export function llmUsage(init: Partial<LlmUsage> = {}): LlmUsage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    modelUsed: '',
    ...init,
  }
}
