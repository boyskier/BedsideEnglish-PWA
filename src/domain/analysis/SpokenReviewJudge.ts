// Port of analysis/SpokenReviewJudge.kt — audio judges for the spoken-review loops: Redo (the
// corrected sentence re-said after a session; reproducing the old error is a retry) and Transfer
// (the corrected form used in one new sentence for a fresh situation). Shares
// SpeakingAttemptJudge's pass/retry contract and failure slot; never throws.
import { ktIsBlank } from '@/lib/kt'
import { isCancellation } from '@/domain/api/JvmExceptions'
import { GeminiService, withGeminiAudioFallback } from '@/domain/api/GeminiService'
import { ktTrimIndent } from './KtStringCompat'
import { PronunciationEngine } from './PronunciationEngine'
import { SpeakingAttemptJudge, formatS, type SpeakingJudgment } from './SpeakingAttemptJudge'

const REDO_PROMPT = ktTrimIndent(`
        You are a clinical-English coach. The learner (native language: %s) made this mistake in a
        practice session and is now redoing it out loud:

        <old_mistake>
        %s
        </old_mistake>
        <target_sentence>
        %s
        </target_sentence>
        <pronunciation_focus>
        %s
        </pronunciation_focus>

        Listen to the audio and judge whether the learner produced the TARGET sentence — the
        corrected form — clearly enough that a patient or examiner would comfortably understand it.

        Rules:
        - Judge intelligibility and whether the correction landed, NOT accent. A clearly foreign
          accent still passes.
        - Small harmless word swaps that keep the corrected language point intact still pass.
        - If they slipped back into the old mistake (or the specific error the correction fixes),
          return "retry" and say exactly which words to change.
        - When pronunciation_focus is not blank, verify that specific sound/stress issue improved;
          context making the intended word guessable is not enough to pass the same audible error.
        - If the audio is silent, empty, or clearly not an attempt, return "retry" with feedback
          saying no clear attempt was heard.
        - On "pass": one short, encouraging sentence. On "retry": name at most 3 specific words
          with one concrete tip each.

        Return ONLY a valid JSON object, nothing else:
        {
          "verdict": "pass" | "retry",
          "feedback": "<one or two short sentences>",
          "focus_words": ["<word>", ...]
        }
    `)

const TRANSFER_PROMPT = ktTrimIndent(`
        You are a clinical-English coach running a TRANSFER drill: the learner (native language: %s)
        previously made a mistake, learned the corrected form, and must now use it in a NEW
        situation — proving they can retrieve it, not just recognise it.

        <situation>
        %s
        </situation>
        <target_form>
        %s
        </target_form>
        <their_old_mistake>
        %s
        </their_old_mistake>

        Listen to the audio: the learner responds to the situation with one sentence of their own
        that should use the target form (or a natural variant that keeps the same corrected
        language point — e.g. the same fixed grammar, article, or phrasing).

        Rules:
        - Judge two things only: (1) the target language point is used correctly, (2) the sentence
          is an understandable, plausible response to the situation. NOT accent, NOT eloquence.
        - Repeating the old mistake, or a sentence that dodges the target form entirely, is "retry".
        - A short sentence is fine. Creative variation that keeps the correction intact passes.
        - If the audio is silent, empty, or clearly not an attempt, return "retry" with feedback
          saying no clear attempt was heard.
        - On "pass": one short sentence on what worked. On "retry": one concrete tip and, at most,
          3 focus words.

        Return ONLY a valid JSON object, nothing else:
        {
          "verdict": "pass" | "retry",
          "feedback": "<one or two short sentences>",
          "focus_words": ["<word>", ...]
        }
    `)

async function judgeWithPrompt(
  apiKey: string, model: string, audioBytes: Uint8Array, sampleRate: number, prompt: string, gemini: GeminiService,
): Promise<SpeakingJudgment | null> {
  if (ktIsBlank(apiKey)) {
    SpeakingAttemptJudge.lastFailureReason = 'Gemini API key is not set'
    return null
  }
  if (audioBytes.length < SpeakingAttemptJudge.MIN_AUDIO_BYTES) {
    SpeakingAttemptJudge.lastFailureReason = 'Recording was too short to judge'
    return null
  }
  const audio = audioBytes.length > SpeakingAttemptJudge.MAX_AUDIO_BYTES ? audioBytes.slice(0, SpeakingAttemptJudge.MAX_AUDIO_BYTES) : audioBytes
  try {
    const raw = await withGeminiAudioFallback(model, (m) => gemini.generateContentWithAudio(apiKey, m, audio, sampleRate, prompt))
    const judged = SpeakingAttemptJudge.parseJudgment(raw)
    SpeakingAttemptJudge.lastFailureReason = judged == null ? "Gemini response wasn't a valid judgment" : null
    return judged
  } catch (e) {
    if (isCancellation(e)) throw e
    SpeakingAttemptJudge.lastFailureReason = e instanceof Error ? (e.message || e.name) : String(e)
    console.error('Spoken review judge call failed', e)
    return null
  }
}

export const SpokenReviewJudge = {
  buildRedoPrompt(l1Lang: string, original: string, target: string, focusHint = ''): string {
    return formatS(REDO_PROMPT, PronunciationEngine.l1Name(l1Lang), original.slice(0, 300), target.slice(0, 400), focusHint.slice(0, 500))
  },

  buildTransferPrompt(l1Lang: string, scenario: string, target: string, original: string): string {
    return formatS(TRANSFER_PROMPT, PronunciationEngine.l1Name(l1Lang), scenario.slice(0, 300), target.slice(0, 400), original.slice(0, 300))
  },

  judgeRedo(opts: {
    apiKey: string; model: string; audioBytes: Uint8Array; sampleRate?: number; targetText: string; originalText: string
    l1Lang?: string; focusHint?: string; gemini?: GeminiService
  }): Promise<SpeakingJudgment | null> {
    if (ktIsBlank(opts.targetText)) return Promise.resolve(null)
    return judgeWithPrompt(opts.apiKey, opts.model, opts.audioBytes, opts.sampleRate ?? 16_000,
      SpokenReviewJudge.buildRedoPrompt(opts.l1Lang ?? 'ko', opts.originalText, opts.targetText, opts.focusHint ?? ''),
      opts.gemini ?? GeminiService.shared)
  },

  judgeTransfer(opts: {
    apiKey: string; model: string; audioBytes: Uint8Array; sampleRate?: number; scenario: string; targetText: string
    originalText: string; l1Lang?: string; gemini?: GeminiService
  }): Promise<SpeakingJudgment | null> {
    if (ktIsBlank(opts.targetText) || ktIsBlank(opts.scenario)) return Promise.resolve(null)
    return judgeWithPrompt(opts.apiKey, opts.model, opts.audioBytes, opts.sampleRate ?? 16_000,
      SpokenReviewJudge.buildTransferPrompt(opts.l1Lang ?? 'ko', opts.scenario, opts.targetText, opts.originalText),
      opts.gemini ?? GeminiService.shared)
  },
}
