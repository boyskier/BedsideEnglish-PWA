// Port of analysis/AnalysisEngine.kt — provider dispatch for post-session analysis with a single
// transient-failure retry and a 120 s budget.
//
// Kotlin (AnalysisEngine.kt)            -> TS
//   sanitizeInstruction        :13      -> AnalysisEngine.sanitizeInstruction (static)
//   TRANSIENT_ERROR_MARKERS    :24      -> TRANSIENT_ERROR_MARKERS
//   isTransientError           :32      -> AnalysisEngine.isTransientError (static)
//   withTransientRetry         :42      -> withTransientRetry (instance-private; cancellable delay)
//   generateContent            :55      -> AnalysisEngine#generateContent
//   evaluateSession            :74      -> AnalysisEngine#evaluateSession
//   evaluatePromptsWithUsage   :102     -> AnalysisEngine#evaluatePromptsWithUsage
//   evaluateSessionWithUsage   :133     -> AnalysisEngine#evaluateSessionWithUsage
//
// Kotlin's `object AnalysisEngine` calls the provider singletons directly; here the three
// services (each over an injected HttpTransport) and the timer are constructor dependencies.
// `withTimeoutOrNull(120 s)` binds a child Job to the services (`withJob`), so — exactly as on
// Android — an in-flight request is never interrupted, but the timeout is observed as soon as it
// returns and any pending backoff delay is cut short.

import { ktTrim } from '@/lib/kt'
import { ApiError, ApiRequestException } from '@/domain/api/ApiError'
import { ClaudeService } from '@/domain/api/ClaudeService'
import { GeminiService } from '@/domain/api/GeminiService'
import { OpenAIService } from '@/domain/api/OpenAIService'
import type { LlmUsage } from '@/domain/api/LlmUsage'
import { JvmException, isCancellation, messageOf } from '@/domain/api/JvmExceptions'
import { REAL_SCHEDULER, delay, withTimeoutOrNull, type Job, type Scheduler } from '@/domain/api/KtCoroutines'
import { EvalPromptBuilder } from './EvalPromptBuilder'

// Providers surface transient overload as an error message rather than a typed exception, so this
// matches on message text (AnalysisEngine.kt:71-80).
const TRANSIENT_ERROR_MARKERS: readonly string[] = [
  '503', 'unavailable', 'overloaded', 'high demand', '429', 'too many requests',
  'resource_exhausted', 'timed out', 'timeout', 'connection reset', 'connection refused',
]
const MAX_TRANSIENT_RETRIES = 1
const RETRY_BACKOFF_MS = 1500
const SESSION_ANALYSIS_TIMEOUT_MS = 120_000
const TIMED_OUT_MESSAGE = 'Analysis timed out after two minutes. Your transcript is saved; please retry from History.'

export interface AnalysisServices {
  claude: ClaudeService
  openai: OpenAIService
  gemini: GeminiService
}

export class AnalysisEngine {
  static sanitizeInstruction(text: string | null | undefined): string | null {
    if (text == null) return null
    // Kotlin String.trim() (Char.isWhitespace)
    return ktTrim(text.split('@@SYSTEM_OVERRIDE@@').join(''))
  }

  /** internal: an exhausted provider fallback chain is never retried again from out here. */
  static isTransientError(e: unknown): boolean {
    if (e instanceof ApiRequestException && e.exhaustedFallbackChain) return false
    const lower = (messageOf(e) ?? '').toLowerCase()
    return ApiError.isTemporary(e) || TRANSIENT_ERROR_MARKERS.some((it) => lower.includes(it))
  }

  /** Timer used by the process-wide singleton (`AnalysisEngine.shared`). */
  static scheduler: Scheduler = REAL_SCHEDULER

  /** The Kotlin `object`: the engine over the singleton services (installed HttpTransport). */
  static get shared(): AnalysisEngine {
    return new AnalysisEngine(
      { claude: ClaudeService.shared, openai: OpenAIService.shared, gemini: GeminiService.shared },
      AnalysisEngine.scheduler,
    )
  }

  // Static entry points with the Kotlin `AnalysisEngine.xxx(...)` call shape.
  static generateContent(backend: string, apiKey: string, model: string, prompt: string, systemInstruction: string | null = null): Promise<string> {
    return AnalysisEngine.shared.generateContent(backend, apiKey, model, prompt, systemInstruction)
  }

  static evaluateSession(
    backend: string, apiKey: string, model: string, transcript: string, caseJson: string, nativeLanguage: string,
    analysisDomain: string = EvalPromptBuilder.DOMAIN_CLINICAL, rubricContext = '',
  ): Promise<string> {
    return AnalysisEngine.shared.evaluateSession(backend, apiKey, model, transcript, caseJson, nativeLanguage, analysisDomain, rubricContext)
  }

  static evaluatePromptsWithUsage(
    backend: string, apiKey: string, model: string, systemPrompt: string, userPrompt: string, maxOutputTokens = 8192,
  ): Promise<[string, LlmUsage]> {
    return AnalysisEngine.shared.evaluatePromptsWithUsage(backend, apiKey, model, systemPrompt, userPrompt, maxOutputTokens)
  }

  static evaluateSessionWithUsage(
    backend: string, apiKey: string, model: string, transcript: string, caseJson: string, nativeLanguage: string,
    analysisDomain: string = EvalPromptBuilder.DOMAIN_CLINICAL, rubricContext = '',
  ): Promise<[string, LlmUsage]> {
    return AnalysisEngine.shared.evaluateSessionWithUsage(backend, apiKey, model, transcript, caseJson, nativeLanguage, analysisDomain, rubricContext)
  }

  constructor(
    private readonly services: AnalysisServices,
    private readonly scheduler: Scheduler = REAL_SCHEDULER,
  ) {}

  private async withTransientRetry<T>(job: Job | null, block: () => Promise<T>): Promise<T> {
    let attempt = 0
    for (;;) {
      try {
        return await block()
      } catch (e) {
        if (isCancellation(e)) throw e
        if (attempt >= MAX_TRANSIENT_RETRIES || !AnalysisEngine.isTransientError(e)) throw e
        attempt++
        await delay(RETRY_BACKOFF_MS * attempt, job, this.scheduler)
      }
    }
  }

  async generateContent(
    backend: string,
    apiKey: string,
    model: string,
    prompt: string,
    systemInstruction: string | null = null,
  ): Promise<string> {
    const cleanPrompt = AnalysisEngine.sanitizeInstruction(prompt) ?? ''
    const cleanSys = AnalysisEngine.sanitizeInstruction(systemInstruction)
    const { claude, openai, gemini } = this.services
    return this.withTransientRetry(null, () => {
      switch (backend) {
        case 'claude': return claude.generateContent(apiKey, model, cleanPrompt, cleanSys)
        case 'openai': return openai.generateContent(apiKey, model, cleanPrompt, cleanSys)
        case 'gemini': return gemini.generateContent(apiKey, model, cleanPrompt, cleanSys)
        default: return gemini.generateContent(apiKey, model, cleanPrompt, cleanSys)
      }
    })
  }

  async evaluateSession(
    backend: string,
    apiKey: string,
    model: string,
    transcript: string,
    caseJson: string,
    nativeLanguage: string,
    analysisDomain: string = EvalPromptBuilder.DOMAIN_CLINICAL,
    rubricContext = '',
  ): Promise<string> {
    const cleanTranscript = AnalysisEngine.sanitizeInstruction(transcript) ?? ''
    const cleanRubric = AnalysisEngine.sanitizeInstruction(rubricContext) ?? ''
    const { claude, openai, gemini } = this.services
    return this.withTransientRetry(null, () => {
      switch (backend) {
        case 'claude': return claude.evaluateSession(apiKey, model, cleanTranscript, caseJson, nativeLanguage, analysisDomain, cleanRubric)
        case 'openai': return openai.evaluateSession(apiKey, model, cleanTranscript, caseJson, nativeLanguage, analysisDomain, cleanRubric)
        case 'gemini': return gemini.evaluateSession(apiKey, model, cleanTranscript, caseJson, nativeLanguage, analysisDomain, cleanRubric)
        default: return gemini.evaluateSession(apiKey, model, cleanTranscript, caseJson, nativeLanguage, analysisDomain, cleanRubric)
      }
    })
  }

  /**
   * Run an analysis whose prompts the caller built itself (the Korean CPX grader). Same timeout
   * and transient-retry behaviour as evaluateSessionWithUsage; Gemini goes through the model chain.
   */
  async evaluatePromptsWithUsage(
    backend: string,
    apiKey: string,
    model: string,
    systemPrompt: string,
    userPrompt: string,
    maxOutputTokens = 8192,
  ): Promise<[string, LlmUsage]> {
    const cleanUser = AnalysisEngine.sanitizeInstruction(userPrompt) ?? ''
    const cleanSystem = AnalysisEngine.sanitizeInstruction(systemPrompt) ?? ''
    const result = await withTimeoutOrNull(SESSION_ANALYSIS_TIMEOUT_MS, (job) => {
      const claude = this.services.claude.withJob(job)
      const openai = this.services.openai.withJob(job)
      const gemini = this.services.gemini.withJob(job)
      return this.withTransientRetry(job, () => {
        switch (backend) {
          case 'claude': return claude.generateContentWithUsage(apiKey, model, cleanUser, cleanSystem, maxOutputTokens)
          case 'openai': return openai.generateContentWithUsage(apiKey, model, cleanUser, cleanSystem)
          default: return gemini.evaluatePromptsWithUsage(apiKey, model, cleanSystem, cleanUser)
        }
      })
    }, this.scheduler)
    if (result === null) throw new JvmException(TIMED_OUT_MESSAGE)
    return result
  }

  /**
   * Same as evaluateSession but also returns normalized token usage (CostTracker prices the session
   * from these exact counts). `analysisDomain` branches the requested JSON schema.
   */
  async evaluateSessionWithUsage(
    backend: string,
    apiKey: string,
    model: string,
    transcript: string,
    caseJson: string,
    nativeLanguage: string,
    analysisDomain: string = EvalPromptBuilder.DOMAIN_CLINICAL,
    rubricContext = '',
  ): Promise<[string, LlmUsage]> {
    const cleanTranscript = AnalysisEngine.sanitizeInstruction(transcript) ?? ''
    const cleanRubric = AnalysisEngine.sanitizeInstruction(rubricContext) ?? ''
    const result = await withTimeoutOrNull(SESSION_ANALYSIS_TIMEOUT_MS, (job) => {
      const claude = this.services.claude.withJob(job)
      const openai = this.services.openai.withJob(job)
      const gemini = this.services.gemini.withJob(job)
      return this.withTransientRetry(job, () => {
        switch (backend) {
          case 'claude': return claude.evaluateSessionWithUsage(apiKey, model, cleanTranscript, caseJson, nativeLanguage, analysisDomain, cleanRubric)
          case 'openai': return openai.evaluateSessionWithUsage(apiKey, model, cleanTranscript, caseJson, nativeLanguage, analysisDomain, cleanRubric)
          case 'gemini': return gemini.evaluateSessionWithUsage(apiKey, model, cleanTranscript, caseJson, nativeLanguage, analysisDomain, cleanRubric)
          default: return gemini.evaluateSessionWithUsage(apiKey, model, cleanTranscript, caseJson, nativeLanguage, analysisDomain, cleanRubric)
        }
      })
    }, this.scheduler)
    if (result === null) throw new JvmException(TIMED_OUT_MESSAGE)
    return result
  }
}

