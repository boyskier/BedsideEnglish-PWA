// The MainViewModel ops the LAB screens call (LABS_DEBRIEF.md §6.2, VM_OPERATIONS_B.md):
// Listening Lab narration / attempt / assistance / ratings (MainViewModel.kt:6948-7153) and the
// tutor's finalizeDebrief / finalizeStandaloneCoach (MainViewModel.kt:6355-6450). Kotlin launches
// each of them in viewModelScope; here each returns its promise and is tracked so tests can await
// `idle()`. Provider services, the analysis engine and the clock are injectable (`LabDeps`).
import { AnalysisEngine } from '@/domain/analysis/AnalysisEngine'
import { DebriefEngine, type DebriefInsights } from '@/domain/analysis/DebriefEngine'
import { PromptBuilder } from '@/domain/analysis/PromptBuilder'
import { GeminiService } from '@/domain/api/GeminiService'
import { OpenAIService } from '@/domain/api/OpenAIService'
import { isCancellation } from '@/domain/api/JvmExceptions'
import { ListeningAudioCache } from '@/domain/voice/ListeningAudioCache'
import { VoiceCatalog } from '@/domain/voice/VoiceCatalog'
import { ktIsBlank } from '@/lib/kt'
import { JSONArray, JSONObject } from '@/lib/orgjson'

export interface LabDeps {
  /** Wall clock (Date()) — the narration cache TTL. */
  now?: () => Date
  /** Provider services (tutor turns, dictation, narration); default the shared HTTP services. */
  gemini?: GeminiService
  openai?: OpenAIService
  /** Debrief insight extraction (AnalysisEngine.generateContent). */
  engine?: () => AnalysisEngine
}

/** The Repository surface these ops write. */
export interface LabRepository {
  recordListeningAttempt(args: {
    drillId: string; detailsCorrect: number; detailsTotal: number; category?: string | null; difficulty?: number
    skillTags?: string[]; replayCount?: number; cleanReplayCount?: number; repairStrategies?: string[]
    accent?: string | null; voiceName?: string | null; provider?: string | null; audioSource?: string | null
  }): Promise<number>
  updateListeningAssistance(attemptId: number, replayCount: number, cleanReplayCount: number, revealCount: number, repairStrategies: string[]): Promise<void>
  updateListeningRatings(attemptId: number, authenticity: number | null, accentMatch: number | null, naturalness: number | null): Promise<void>
  saveDebriefChat(id: number, chatJson: string): Promise<unknown>
  saveDebriefInsights(id: number, insightsJson: string): Promise<unknown>
  addDebriefCommitment(sessionId: number | null, text: string, focusArea?: string): Promise<number | null>
}

/** What the controller reads from the ViewModel. */
export interface LabHost {
  getApiKeyForBackend(backend: string): string
  getModelForBackend(backend: string): string
  readonly analysisBackend: { readonly value: string }
  /** MainViewModel.lastSessionId (owned by the feedback publish step). */
  lastSessionId(): number | null
}

/** MainViewModel.kt:6930 `data class ListeningNarration`. */
export interface ListeningNarration {
  pcm: Uint8Array
  sampleRate: number
  voiceName: string
  provider: string
  fromCache: boolean
}

export type ChatTurn = readonly [role: string, text: string]

/**
 * `Json.encodeToString(DebriefInsights.serializer(), insights)` with the default Json
 * (`encodeDefaults = false`): properties equal to their declared default are omitted, the rest are
 * written in declaration order.
 */
export function encodeDebriefInsights(insights: DebriefInsights): string {
  const out: Record<string, unknown> = {}
  if (insights.corrections.length > 0) {
    out.corrections = insights.corrections.map((c) => ({ original: c.original, corrected: c.corrected, explanation: c.explanation, category: c.category }))
  }
  if (insights.commitments.length > 0) out.commitments = insights.commitments.map((c) => ({ text: c.text, focus_area: c.focus_area }))
  if (insights.key_insights.length > 0) out.key_insights = [...insights.key_insights]
  if (insights.reflection_quality !== '') out.reflection_quality = insights.reflection_quality
  if (insights.reflection_summary !== '') out.reflection_summary = insights.reflection_summary
  if (insights.extracted_from_turns !== 0) out.extracted_from_turns = insights.extracted_from_turns
  return JSON.stringify(out)
}

export class LabController {
  private readonly pending = new Set<Promise<unknown>>()
  private readonly now: () => Date
  readonly gemini: GeminiService
  readonly openai: OpenAIService

  constructor(private readonly host: LabHost, private readonly repo: LabRepository, private readonly deps: LabDeps = {}) {
    this.now = deps.now ?? (() => new Date())
    this.gemini = deps.gemini ?? GeminiService.shared
    this.openai = deps.openai ?? OpenAIService.shared
  }

  /** Resolves once every launched op has settled. */
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending])
  }

  /** viewModelScope.launch: run in the background; provider payloads stay out of diagnostics. */
  private launch(block: () => Promise<void>): Promise<void> {
    const p = block().catch((e: unknown) => { if (!isCancellation(e)) console.error('LAB op failed') })
    this.pending.add(p)
    void p.finally(() => this.pending.delete(p))
    return p
  }

  private engine(): AnalysisEngine {
    return this.deps.engine?.() ?? AnalysisEngine.shared
  }

  // @android MainViewModel.synthesizeListeningNarration
  /**
   * One drill's transcript in the chosen accent/gender via Gemini TTS, reusing a clip cached for
   * (drillId, accent, gender) within the cache TTL; null without a Gemini key or on failure.
   */
  async synthesizeListeningNarration(drillId: string, text: string, accent: string, genderPreference: string): Promise<ListeningNarration | null> {
    if (ktIsBlank(text)) return null
    const apiKey = this.host.getApiKeyForBackend('gemini')
    if (ktIsBlank(apiKey)) return null

    const cacheKey = { drillId, accent, genderPreference }
    const cached = ListeningAudioCache.get(cacheKey, this.now().getTime())
    if (cached != null) return { pcm: cached.pcm, sampleRate: cached.sampleRate, voiceName: cached.voiceName, provider: 'gemini', fromCache: true }

    const gender = VoiceCatalog.parseGender(genderPreference)
    const voice = VoiceCatalog.voiceForKey('gemini', `${drillId}|${accent}|${genderPreference}`, gender)
    const instruction = PromptBuilder.narrationInstruction(accent)
    let synthesized: [Uint8Array, number] | null
    try {
      synthesized = await this.gemini.synthesizeSpeech(apiKey, text, voice.name, instruction)
    } catch (e) {
      if (isCancellation(e)) throw e
      synthesized = null
    }
    if (synthesized == null) return null
    const [pcm, sampleRate] = synthesized
    ListeningAudioCache.put(cacheKey, { pcm, sampleRate, voiceName: voice.name }, this.now().getTime())
    return { pcm, sampleRate, voiceName: voice.name, provider: 'gemini', fromCache: false }
  }

  // @android MainViewModel.saveListeningAttempt
  /** Record the committed attempt (assistance split + next interval) and report its row id. */
  saveListeningAttempt(args: {
    drillId: string; category: string | null; difficulty: number; skillTags?: string[]; score: number; total: number
    replayCount?: number; cleanReplayCount?: number; repairStrategies?: string[]; accent?: string | null
    voiceName?: string | null; provider?: string | null; audioSource?: string | null; onSaved?: (id: number) => void
  }): Promise<void> {
    return this.launch(async () => {
      const attemptId = await this.repo.recordListeningAttempt({
        drillId: args.drillId,
        detailsCorrect: args.score,
        detailsTotal: args.total,
        category: args.category,
        difficulty: args.difficulty,
        skillTags: args.skillTags ?? [],
        replayCount: args.replayCount ?? 0,
        cleanReplayCount: args.cleanReplayCount ?? 0,
        repairStrategies: args.repairStrategies ?? [],
        accent: args.accent ?? null,
        voiceName: args.voiceName ?? null,
        provider: args.provider ?? null,
        audioSource: args.audioSource ?? null,
      })
      args.onSaved?.(attemptId)
    })
  }

  // @android MainViewModel.logListeningAssistance
  /** Post-commit help (reveal, further replays) without touching the frozen unaided evidence. */
  logListeningAssistance(attemptId: number, replayCount: number, cleanReplayCount: number, revealCount: number, repairStrategies: readonly string[]): Promise<void> {
    return this.launch(() => this.repo.updateListeningAssistance(attemptId, replayCount, cleanReplayCount, revealCount, [...repairStrategies]))
  }

  // @android MainViewModel.saveListeningRatings
  saveListeningRatings(attemptId: number, authenticity: number | null, accentMatch: number | null, naturalness: number | null): Promise<void> {
    return this.launch(() => this.repo.updateListeningRatings(attemptId, authenticity, accentMatch, naturalness))
  }

  private extractInsights(chatHistory: readonly ChatTurn[]): Promise<DebriefInsights> | null {
    const backend = this.host.analysisBackend.value
    const apiKey = this.host.getApiKeyForBackend(backend)
    if (apiKey.length === 0) return null
    const model = this.host.getModelForBackend(backend)
    const engine = this.engine()
    return DebriefEngine.extractDebriefInsights(backend, apiKey, model, chatHistory, null,
      (b, k, m, prompt) => engine.generateContent(b, k, m, prompt))
  }

  // @android MainViewModel.finalizeDebrief
  /**
   * Post-session tutor close: save the chat on the just-finished session row (best effort), then —
   * if the learner engaged enough and the analysis backend has a key — extract insights, save them
   * on the row and add each commitment (fuzzy dedup + open-set cap). No SRS rows are written
   * (ODDITY LAB-6).
   */
  finalizeDebrief(chatHistory: readonly ChatTurn[], kickoffMessage: string): Promise<void> {
    const sessionId = this.host.lastSessionId()
    if (sessionId == null) return Promise.resolve()
    if (chatHistory.length === 0) return Promise.resolve()
    const chat = [...chatHistory]
    return this.launch(async () => {
      const arr = new JSONArray()
      for (const [role, text] of chat) arr.put(new JSONObject().put('role', role).put('text', text))
      try {
        await this.repo.saveDebriefChat(sessionId, arr.toString())
      } catch (e) {
        if (isCancellation(e)) throw e
        // best-effort — don't block the user leaving the screen
      }
      if (!DebriefEngine.worthExtracting(chat, kickoffMessage)) return
      try {
        const pendingInsights = this.extractInsights(chat)
        if (pendingInsights == null) return
        const insights = await pendingInsights
        await this.repo.saveDebriefInsights(sessionId, encodeDebriefInsights(insights))
        for (const c of insights.commitments) await this.repo.addDebriefCommitment(sessionId, c.text, c.focus_area)
      } catch (e) {
        if (isCancellation(e)) throw e
        // Insight extraction is a supplementary enhancement — never blocks the user.
      }
    })
  }

  // @android MainViewModel.finalizeStandaloneCoach
  /**
   * Standalone coach close: never touches a session row; when worth extracting and a key exists,
   * extracted commitments are added with a null session id.
   */
  finalizeStandaloneCoach(chatHistory: readonly ChatTurn[]): Promise<void> {
    if (chatHistory.length === 0) return Promise.resolve()
    if (!DebriefEngine.worthExtracting(chatHistory, '')) return Promise.resolve()
    const chat = [...chatHistory]
    return this.launch(async () => {
      try {
        const pendingInsights = this.extractInsights(chat)
        if (pendingInsights == null) return
        const insights = await pendingInsights
        for (const c of insights.commitments) await this.repo.addDebriefCommitment(null, c.text, c.focus_area)
      } catch (e) {
        if (isCancellation(e)) throw e
        // Coaching-side enrichment is supplementary — never blocks the user.
      }
    })
  }
}
