// Learner-turn audio of a live session (MainViewModel.kt): `SessionAudioCapture` :313, the
// transcript serializer with clip metadata :3185, `parseLearnerAudioClips` :3199,
// `runPronunciationAnalysis` :3261 and the calibrate/merge step of finishSession :5459-5538.
//
// Android spools analysis WAVs under cacheDir; here they live in page memory for the session
// (`MemorySpoolFiles`) and are dropped when the session ends. Saved clips go to the IndexedDB
// learner-audio store through LearnerAudioStore, exactly as Say It takes do.
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { ktIsBlank } from '@/lib/kt'
import {
  PronunciationEngine, acousticMetrics, pronunciationAnalysisResult,
  type PronunciationAnalysisResult, type PronunciationAudioSource, type PronunciationProviders,
} from '@/domain/analysis/PronunciationEngine'
import { PronunciationEvidencePolicy } from '@/domain/analysis/PronunciationEvidencePolicy'
import {
  GeminiService, withGeminiAudioFallback, withGeminiAudioFallbackTracked, withGeminiTextFallbackTracked,
} from '@/domain/api/GeminiService'
import { AzureSpeechService } from '@/domain/api/AzureSpeechService'
import { isCancellation } from '@/domain/api/JvmExceptions'
import type { LearnerAudioClip, LearnerAudioStore } from '@/domain/voice/LearnerAudioStore'
import type { PronunciationSpoolFiles } from '@/domain/voice/PronunciationAudioStore'
import { EvaluationResult, SrsCorrection } from '@/domain/ui/MainViewModelModels'
import type { TranscriptPair } from '@/domain/analysis/SessionMapper'


/** MainViewModel.kt:62 */
export const PRONUNCIATION_ANALYSIS_BUDGET_MS = 45_000

/** The cacheDir stand-in for the pronunciation spool: gone with the page, cleaned per session. */
export class MemorySpoolFiles implements PronunciationSpoolFiles {
  private readonly files = new Map<string, Uint8Array>()
  async write(relativePath: string, bytes: Uint8Array): Promise<void> { this.files.set(relativePath, bytes) }
  async delete(relativePath: string): Promise<boolean> { return this.files.delete(relativePath) }
  async exists(relativePath: string): Promise<boolean> {
    if (this.files.has(relativePath)) return true
    const dir = relativePath + '/'
    for (const path of this.files.keys()) if (path.startsWith(dir)) return true
    return false
  }
  async listFiles(relativeDir: string): Promise<string[] | null> {
    const dir = relativeDir + '/'
    return [...this.files.keys()].filter((path) => path.startsWith(dir) && !path.slice(dir.length).includes('/'))
  }
  /** `File.isFile` + `File.readBytes()` */
  read(relativePath: string): Uint8Array | null { return this.files.get(relativePath) ?? null }
  get size(): number { return this.files.size }
}

/** MainViewModel.kt:313 — what one live session captured, owned by its generation. */
export class SessionAudioCapture {
  latestTranscript: readonly TranscriptPair[]
  readonly clips = new Map<number, LearnerAudioClip>()
  /** transcript index → spooled WAV path */
  readonly pronunciationFiles = new Map<number, string>()
  /** transcript index → why the on-device quality gate skipped that turn */
  readonly pronunciationQualityWarnings = new Map<number, string>()
  readonly jobs: Promise<void>[] = []
  /** `persistMutex`: one transcript write for this capture at a time, in order. */
  persistQueue: Promise<void> = Promise.resolve()

  constructor(
    readonly generation: number,
    readonly sessionId: number,
    initialTranscript: readonly TranscriptPair[],
    readonly saveLearnerClips: boolean,
    readonly analyzePronunciation: boolean,
  ) {
    this.latestTranscript = initialTranscript
  }
}

/** MainViewModel.serializeTranscript: each turn, plus its clip path and duration when one exists. */
export function serializeTranscript(transcript: readonly TranscriptPair[], clips: ReadonlyMap<number, LearnerAudioClip> = new Map()): string {
  const arr = new JSONArray()
  transcript.forEach(([role, text], index) => {
    const turn = new JSONObject().put('role', role).put('text', text)
    const clip = clips.get(index)
    if (clip != null) {
      turn.put('learner_audio_path', clip.relativePath)
      turn.put('learner_audio_duration_ms', clip.durationMs)
    }
    arr.put(turn)
  })
  return arr.toString()
}

/** MainViewModel.parseLearnerAudioClips: clip metadata of a stored transcript (empty on any error). */
export function parseLearnerAudioClips(rawTranscript: string): Map<number, LearnerAudioClip> {
  const out = new Map<number, LearnerAudioClip>()
  try {
    const turns = new JSONArray(ktIsBlank(rawTranscript) ? '[]' : rawTranscript)
    for (let index = 0; index < turns.length(); index++) {
      const turn = turns.optJSONObject(index)
      if (turn == null) continue
      const path = turn.optString('learner_audio_path')
      if (!ktIsBlank(path)) out.set(index, { relativePath: path, durationMs: turn.optLong('learner_audio_duration_ms', 0) })
    }
    return out
  } catch {
    return new Map()
  }
}

/** The provider chain the engine calls, over the shared HTTP services. */
export function pronunciationProviders(gemini: GeminiService = GeminiService.shared, azure: AzureSpeechService = AzureSpeechService.shared): PronunciationProviders {
  return {
    gemini: {
      generateContent: (apiKey, model, prompt) => gemini.generateContent(apiKey, model, prompt),
      generateContentWithAudio: (apiKey, model, audioBytes, sampleRate, prompt) => gemini.generateContentWithAudio(apiKey, model, audioBytes, sampleRate, prompt),
      generateContentWithAudioParts: (apiKey, model, audioParts, prompt, responseSchema, readTimeoutMs) =>
        gemini.generateContentWithAudioParts(apiKey, model, audioParts, prompt, responseSchema, readTimeoutMs),
    },
    azure: {
      transcribeBlind: (key, region, audioBytes, mimeType) => azure.transcribeBlind(key, region, audioBytes, mimeType),
      assessPronunciation: (key, region, audioBytes, referenceText, mimeType) => azure.assessPronunciation(key, region, audioBytes, referenceText, mimeType),
    },
    withGeminiAudioFallback,
    withGeminiAudioFallbackTracked,
    withGeminiTextFallbackTracked,
  }
}

export interface PronunciationRunArgs {
  sources: readonly PronunciationAudioSource[]
  analysisDomain: string
  azureKey: string
  azureRegion: string
  geminiKey: string
  geminiModel: string
  nativeLanguage: string
  explanationLanguage: string
  providers: PronunciationProviders
  /** Monotonic millis (System.nanoTime analog). */
  now: () => number
}

/**
 * MainViewModel.runPronunciationAnalysis: Azure first when configured (kept only if it measured
 * something), else Gemini, sharing one 45 s budget. Always resolves — empty when nothing usable
 * came back — so the merge path is the same whether the pass succeeded, partly succeeded or failed.
 */
export async function runPronunciationAnalysis(args: PronunciationRunArgs): Promise<PronunciationAnalysisResult> {
  const empty = pronunciationAnalysisResult([], [])
  if (args.sources.length === 0) return empty
  const startedAt = args.now()
  const remainingBudgetMs = () => PRONUNCIATION_ANALYSIS_BUDGET_MS - (args.now() - startedAt)
  try {
    let azureResult: PronunciationAnalysisResult | null = null
    if (!ktIsBlank(args.azureKey) && !ktIsBlank(args.azureRegion)) {
      try {
        const result = await PronunciationEngine.analyzePronunciationSegmentsWithAzureDetailed({
          azureKey: args.azureKey, azureRegion: args.azureRegion, sources: args.sources, l1Lang: args.nativeLanguage,
          domain: args.analysisDomain, geminiApiKey: args.geminiKey, geminiModel: args.geminiModel,
          explanationLanguage: args.explanationLanguage, budgetMs: remainingBudgetMs(),
        }, args.providers, args.now)
        azureResult = result.blindObservations.length > 0 ? result : null
      } catch (e) {
        if (isCancellation(e)) throw e
        azureResult = null
      }
    }
    if (azureResult != null) return azureResult
    if (ktIsBlank(args.geminiKey)) return empty
    return await PronunciationEngine.analyzePronunciationSegmentsDetailed({
      apiKey: args.geminiKey, sources: args.sources, l1Lang: args.nativeLanguage, domain: args.analysisDomain,
      model: args.geminiModel, explanationLanguage: args.explanationLanguage, budgetMs: remainingBudgetMs(),
    }, args.providers, args.now)
  } catch (e) {
    if (isCancellation(e)) throw e
    return empty
  }
}

/** finishSession: turns the on-device quality gate skipped are named at the end of the summary. */
export function withAudioQualityNote(evaluation: EvaluationResult, warnings: ReadonlyMap<number, string>): EvaluationResult {
  if (warnings.size === 0) return evaluation
  const reasons = [...new Set(warnings.values())].slice(0, 2).join(' ')
  return evaluation.copy({
    summaryFeedback: evaluation.summaryFeedback +
      `\n\nPronunciation note: ${warnings.size} learner turn(s) were skipped by the ` +
      `on-device audio-quality check. ${reasons}`,
  })
}

/** finishSession: fold the pronunciation pass into the evaluation (corrections + acoustic metrics). */
export function mergePronunciationAnalysis(
  evaluation: EvaluationResult,
  analysis: PronunciationAnalysisResult,
  intelligibilityMetrics: ReadonlyMap<string, unknown>,
): EvaluationResult {
  const communicationMetrics = new Map<string, unknown>([...intelligibilityMetrics, ...acousticMetrics(analysis)])
  const intelligibility = communicationMetrics.size > 0 ? communicationMetrics : null
  if (analysis.corrections.length === 0) return evaluation.copy({ intelligibility })

  const category = (pattern: string) => `pronunciation:${pattern}`
  const merged = [...evaluation.corrections, ...analysis.corrections.map((it) => new SrsCorrection(it.original, it.corrected, it.explanation, {
    category: category(it.pattern), turnIndex: it.turnIndex, confidence: it.confidence, feedbackType: 'error', evidenceSource: 'audio',
    patternId: PronunciationEvidencePolicy.evidenceKey(category(it.pattern), it.corrected), audioStartMs: it.startMs, audioEndMs: it.endMs,
  }))]
  const correctionsArray = new JSONArray(ktIsBlank(evaluation.rawCorrectionsJson) ? '[]' : evaluation.rawCorrectionsJson)
  for (const pc of analysis.corrections) {
    const row = new JSONObject()
      .put('original', pc.original)
      .put('corrected', pc.corrected)
      .put('explanation', pc.explanation)
      .put('category', category(pc.pattern))
      .put('feedback_type', 'error')
      .put('confidence', pc.confidence)
      .put('evidence_source', 'audio')
      .put('pattern_id', PronunciationEvidencePolicy.evidenceKey(category(pc.pattern), pc.corrected))
      .put('decision', 'pending')
    if (pc.startMs != null) row.put('start_ms', pc.startMs)
    if (pc.endMs != null) row.put('end_ms', pc.endMs)
    if (pc.turnIndex != null) row.put('turn_index', pc.turnIndex)
    correctionsArray.put(row)
  }
  return evaluation.copy({ corrections: merged, rawCorrectionsJson: correctionsArray.toString(), intelligibility })
}

/** What the runtime needs to capture, save and analyse learner audio. */
export interface LiveAudioDeps {
  /** The IndexedDB-backed clip store; null on settings-only doubles (no clips are saved). */
  learnerAudioStore(): LearnerAudioStore | null
  /** Provider chain for the pronunciation pass (tests inject fakes). */
  pronunciationProviders?(): PronunciationProviders
  /** Monotonic clock for the 45 s analysis budget. */
  monotonicNow?(): number
}
