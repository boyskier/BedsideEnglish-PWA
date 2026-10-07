// Port of analysis/SpeakingAttemptJudge.kt — judges one short speaking attempt against the
// intelligibility principle ("comfortably understood, not native-sounding"). A target-blind
// listener pass decides pass/fail through IntelligibilityComparator; coaching is a second,
// optional call. Never throws: failures return null and set `lastFailureReason`.
//
// Services are injected (Kotlin used the process-wide GeminiService/AzureSpeechService objects);
// the defaults are the `.shared` instances over the installed HttpTransport.
import { JSONObject } from '@/lib/orgjson'
import { ktIsBlank, ktTrim } from '@/lib/kt'
import { isCancellation } from '@/domain/api/JvmExceptions'
import {
  GeminiService, withGeminiAudioFallback, withGeminiAudioFallbackTracked, withGeminiTextFallbackTracked,
} from '@/domain/api/GeminiService'
import { AzureSpeechService } from '@/domain/api/AzureSpeechService'
import { AudioEffects } from '@/domain/voice/AudioEffects'
import { ktTrimIndent } from './KtStringCompat'
import { PhraseBlanks } from './PhraseBlanks'
import { PronunciationEngine, blindIntelligibilityObservation, pronunciationAudioSource } from './PronunciationEngine'
import {
  IntelligibilityComparator, IntelligibilityOutcome, type CriticalMeaningDifference,
} from './IntelligibilityAssessment'

export interface SpeakingJudgment {
  pass: boolean
  feedback: string
  focusWords: string[]
  outcome: IntelligibilityOutcome
  intendedText: string
  heardTranscript: string
  uncertainWords: string[]
  criticalDifferences: CriticalMeaningDifference[]
}

/** `SpeakingJudgment(...)` with the Kotlin defaults (outcome follows `pass`). */
export function speakingJudgment(init: Pick<SpeakingJudgment, 'pass' | 'feedback'> & Partial<SpeakingJudgment>): SpeakingJudgment {
  return {
    focusWords: [],
    outcome: init.pass ? IntelligibilityOutcome.COMFORTABLE : IntelligibilityOutcome.EFFORTFUL,
    intendedText: '',
    heardTranscript: '',
    uncertainWords: [],
    criticalDifferences: [],
    ...init,
  }
}

export interface BlindAttemptObservation {
  heardTranscript: string
  uncertainWords: string[]
  comprehensibility: number
  criticalItemsClear: boolean
  confidence: number
}

const MIN_AUDIO_BYTES = 8_000
const MAX_AUDIO_BYTES = 16_000 * 2 * 60

const COACHING_PROMPT = ktTrimIndent(`
        You are a conservative pronunciation coach. A separate AI listener already transcribed
        the audio WITHOUT seeing the target. Do not change that transcript or decide pass/fail.

        Intended sentence:
        <target>%s</target>

        Blind listener heard:
        <heard>%s</heard>

        Blind listener uncertainty:
        %s

        Learner's native language: %s
        %s

        Give one short actionable tip for the smallest pronunciation, stress, or rhythm change
        likely to make the differing/uncertain words easier to catch. Do not coach accent toward
        native-likeness. Name at most 3 focus words.

        Return ONLY:
        {
          "verdict": "retry",
          "feedback": "<one or two short sentences>",
          "focus_words": ["<word>", ...]
        }
    `)

/** Kotlin `String.format` with only `%s` placeholders, filled in order. */
export function formatS(template: string, ...values: string[]): string {
  let i = 0
  return template.replace(/%s/g, () => values[i++] ?? '')
}

function stripFence(raw: string): string {
  let text = ktTrim(raw)
  if (text.startsWith('```')) {
    const parts = text.split('```')
    text = parts.length > 1 ? parts[1] : text
    if (text.startsWith('json')) text = text.substring(4)
  }
  return text
}

const errorText = (e: unknown) => (e instanceof Error ? (e.message || e.name) : String(e))

function autoFeedback(outcome: IntelligibilityOutcome, listener: 'blind listener' | 'listener'): string {
  switch (outcome) {
    case 'COMFORTABLE': return 'The blind listener heard the intended message comfortably.'
    case 'EFFORTFUL': return 'The message was partly understood, but some words required listener effort.'
    case 'CRITICAL_MISMATCH': return 'A meaning-critical word sounded different to the blind listener.'
    case 'COULD_NOT_ASSESS': return `The ${listener} could not assess this recording reliably. Try again closer to the microphone.`
  }
}

function distinct(values: readonly string[]): string[] {
  return [...new Set(values)]
}

class SpeakingAttemptJudgeImpl {
  readonly MIN_AUDIO_BYTES = MIN_AUDIO_BYTES
  readonly MAX_AUDIO_BYTES = MAX_AUDIO_BYTES
  /** Best-effort diagnostic for the most recent failure (shared with SpokenReviewJudge). */
  lastFailureReason: string | null = null

  buildBlindPrompt(): string {
    return ktTrimIndent(`
        Act as a careful first-time listener to one short English utterance. You do NOT have a
        reference script. Write only what the audio itself supports; do not repair grammar and do
        not guess a likely sentence from context.

        Judge intelligibility, not accent. A clearly non-native accent is fine when the words are
        comfortable to understand.

        Return ONLY this JSON object:
        {
          "heard_transcript": "<exactly what you believe you heard>",
          "uncertain_words": ["<uncertain or guessed word>", ...],
          "comprehensibility": 1,
          "critical_items_clear": true,
          "confidence": 0.0
        }

        comprehensibility is 1 (not assessable/very hard) through 5 (effortless).
        critical_items_clear is false if a medication, name, number, dose, negation, side, or time
        is hard to hear. You do not know the intended wording, so judge clarity only.
    `)
  }

  buildCoachingPrompt(targetText: string, heardTranscript: string, uncertainWords: readonly string[], l1Lang: string, focusBlock: string): string {
    const uncertainty = uncertainWords.join(', ')
    return formatS(
      COACHING_PROMPT,
      PhraseBlanks.describedForPrompt(targetText).slice(0, 400),
      heardTranscript.slice(0, 400),
      ktIsBlank(uncertainty) ? '(none)' : uncertainty,
      PronunciationEngine.l1Name(l1Lang),
      focusBlock,
    )
  }

  async judge(opts: {
    apiKey: string
    model: string
    audioBytes: Uint8Array
    sampleRate?: number
    targetText: string
    l1Lang?: string
    focusHint?: string
    strict?: boolean
    gemini?: GeminiService
  }): Promise<SpeakingJudgment | null> {
    const { apiKey, model, audioBytes, targetText } = opts
    const sampleRate = opts.sampleRate ?? 16_000
    const l1Lang = opts.l1Lang ?? 'ko'
    const focusHint = opts.focusHint ?? ''
    const strict = opts.strict ?? false
    const gemini = opts.gemini ?? GeminiService.shared
    if (ktIsBlank(apiKey) || ktIsBlank(targetText)) {
      this.lastFailureReason = 'Gemini API key is not set'
      return null
    }
    if (audioBytes.length < MIN_AUDIO_BYTES) {
      this.lastFailureReason = 'Recording was too short to judge'
      return null
    }
    const openEnded = PhraseBlanks.hasBlank(targetText)
    const referenceText = openEnded ? PhraseBlanks.comparisonTarget(targetText) : ktTrim(targetText)
    if (ktIsBlank(referenceText)) {
      this.lastFailureReason = 'This phrase has no fixed words to grade'
      return null
    }
    const bounded = audioBytes.length > MAX_AUDIO_BYTES ? audioBytes.slice(0, MAX_AUDIO_BYTES) : audioBytes
    const audio = strict ? AudioEffects.telephoneBandlimit(bounded, sampleRate) : bounded
    try {
      const blindCall = await withGeminiAudioFallbackTracked(model, (m) => gemini.generateContentWithAudio(apiKey, m, audio, sampleRate, this.buildBlindPrompt()))
      const blind = this.parseBlindObservation(blindCall.value)
      if (blind == null) {
        this.lastFailureReason = "Gemini response wasn't a valid blind transcript"
        return null
      }
      const assessment = IntelligibilityComparator.assess(
        referenceText, blind.heardTranscript, blind.uncertainWords, blind.comprehensibility, blind.confidence,
        blind.criticalItemsClear, strict, openEnded,
      )
      const focusBlock = ktIsBlank(focusHint)
        ? 'There is no preselected sound target; coach the clearest listening blocker.'
        : `Earlier coaching focus (a hypothesis, not the verdict): ${focusHint.slice(0, 500)}`
      let coaching: SpeakingJudgment | null = null
      if (assessment.outcome !== IntelligibilityOutcome.COMFORTABLE) {
        try {
          const prompt = this.buildCoachingPrompt(targetText, blind.heardTranscript, blind.uncertainWords, l1Lang, focusBlock)
          const raw = await withGeminiAudioFallback(blindCall.modelUsed, (m) => gemini.generateContentWithAudio(apiKey, m, audio, sampleRate, prompt))
          coaching = this.parseJudgment(raw)
        } catch (e) {
          if (isCancellation(e)) throw e
          coaching = null
        }
      }
      this.lastFailureReason = null
      const coachingFeedback = coaching?.feedback
      return speakingJudgment({
        pass: assessment.comfortablyUnderstood,
        feedback: coachingFeedback != null && !ktIsBlank(coachingFeedback) ? coachingFeedback : autoFeedback(assessment.outcome, 'blind listener'),
        focusWords: distinct([
          ...assessment.criticalDifferences.flatMap((d) => [d.expected, d.heard ?? '']).filter((w) => !(ktIsBlank(w) || w === '(none)')),
          ...(coaching?.focusWords ?? []),
          ...blind.uncertainWords,
        ]).slice(0, 3),
        outcome: assessment.outcome,
        intendedText: targetText,
        heardTranscript: blind.heardTranscript,
        uncertainWords: blind.uncertainWords,
        criticalDifferences: assessment.criticalDifferences,
      })
    } catch (e) {
      if (isCancellation(e)) throw e
      this.lastFailureReason = errorText(e)
      console.error('Speaking attempt judge call failed', e)
      return null
    }
  }

  async judgeWithAzure(opts: {
    azureKey: string
    azureRegion: string
    geminiApiKey: string
    geminiModel: string
    audioBytes: Uint8Array
    sampleRate?: number
    targetText: string
    l1Lang?: string
    focusHint?: string
    strict?: boolean
    azure?: AzureSpeechService
    gemini?: GeminiService
  }): Promise<SpeakingJudgment | null> {
    const { azureKey, azureRegion, geminiApiKey, geminiModel, audioBytes, targetText } = opts
    const sampleRate = opts.sampleRate ?? 16_000
    const l1Lang = opts.l1Lang ?? 'ko'
    const focusHint = opts.focusHint ?? ''
    const strict = opts.strict ?? false
    const azure = opts.azure ?? AzureSpeechService.shared
    const gemini = opts.gemini ?? GeminiService.shared
    if (ktIsBlank(azureKey) || ktIsBlank(azureRegion) || ktIsBlank(targetText)) return null
    if (audioBytes.length < MIN_AUDIO_BYTES) {
      this.lastFailureReason = 'Recording was too short to judge'
      return null
    }
    const openEnded = PhraseBlanks.hasBlank(targetText)
    const referenceText = openEnded ? PhraseBlanks.comparisonTarget(targetText) : ktTrim(targetText)
    if (ktIsBlank(referenceText)) {
      this.lastFailureReason = 'This phrase has no fixed words to grade'
      return null
    }
    try {
      const capped = audioBytes.length > MAX_AUDIO_BYTES ? audioBytes.slice(0, MAX_AUDIO_BYTES) : audioBytes
      const bounded = strict ? AudioEffects.telephoneBandlimit(capped, sampleRate) : capped
      const mimeType = `audio/pcm;rate=${sampleRate}`
      const blind = await azure.transcribeBlind(azureKey, azureRegion, bounded, mimeType)
      const comprehensibility =
        blind.confidence >= 0.88 && blind.uncertainWords.length === 0 ? 5
          : blind.confidence >= 0.72 && blind.uncertainWords.length <= 1 ? 4
            : blind.confidence >= 0.55 ? 3
              : blind.confidence > 0.0 ? 2
                : 1
      const criticalItemsClear = blind.confidence >= 0.72 && blind.uncertainWords.length <= 1
      const assessment = IntelligibilityComparator.assess(
        referenceText, blind.text, blind.uncertainWords, comprehensibility, blind.confidence, criticalItemsClear, strict, openEnded,
      )
      let specialistTip = ''
      const specialistFocus: string[] = []
      if (assessment.outcome !== IntelligibilityOutcome.COMFORTABLE && assessment.outcome !== IntelligibilityOutcome.COULD_NOT_ASSESS) {
        const source = pronunciationAudioSource({ turnIndex: 0, transcriptText: referenceText, byteSize: bounded.length, mimeType, loadAudio: () => bounded })
        const observation = blindIntelligibilityObservation({
          turnIndex: 0, expectedTranscript: referenceText, heardTranscript: blind.text, uncertainWords: blind.uncertainWords,
          comprehensibility, confidence: blind.confidence, criticalItemsClear,
          wordMatchRate: assessment.wordMatchRate, criticalDifferences: assessment.criticalDifferences, outcome: assessment.outcome,
        })
        let evidence = null
        try { evidence = await azure.assessPronunciation(azureKey, azureRegion, bounded, referenceText, mimeType) } catch (e) {
          if (isCancellation(e)) throw e
        }
        const corrections = evidence ? PronunciationEngine.correctionsFromAzureEvidence(source, observation, evidence) : []
        specialistTip = corrections[0]?.explanation ?? ''
        specialistFocus.push(...corrections.map((c) => c.corrected))
      }
      let coaching: SpeakingJudgment | null = null
      if (assessment.outcome !== IntelligibilityOutcome.COMFORTABLE && !ktIsBlank(geminiApiKey)) {
        try {
          let focusBlock = ''
          if (!ktIsBlank(specialistTip)) focusBlock += `Specialist speech evidence: ${specialistTip.slice(0, 500)}\n`
          if (!ktIsBlank(focusHint)) focusBlock += `Earlier coaching hypothesis: ${focusHint.slice(0, 300)}`
          if (ktIsBlank(focusBlock)) focusBlock = 'No additional specialist sound detail was available.'
          const prompt = this.buildCoachingPrompt(targetText, blind.text, blind.uncertainWords, l1Lang, focusBlock)
          const raw = (await withGeminiTextFallbackTracked(geminiModel, (m) => gemini.generateContent(geminiApiKey, m, prompt))).value
          coaching = this.parseJudgment(raw)
        } catch (e) {
          if (isCancellation(e)) throw e
          coaching = null
        }
      }
      this.lastFailureReason = null
      const coachingFeedback = coaching?.feedback
      return speakingJudgment({
        pass: assessment.comfortablyUnderstood,
        feedback: coachingFeedback != null && !ktIsBlank(coachingFeedback) ? coachingFeedback
          : !ktIsBlank(specialistTip) ? specialistTip
            : autoFeedback(assessment.outcome, 'listener'),
        focusWords: distinct([
          ...assessment.criticalDifferences.flatMap((d) => [d.expected, d.heard ?? '']),
          ...(coaching?.focusWords ?? []), ...specialistFocus, ...blind.uncertainWords,
        ].filter((w) => !(ktIsBlank(w) || w === '(none)'))).slice(0, 3),
        outcome: assessment.outcome,
        intendedText: targetText,
        heardTranscript: blind.text,
        uncertainWords: blind.uncertainWords,
        criticalDifferences: assessment.criticalDifferences,
      })
    } catch (e) {
      if (isCancellation(e)) throw e
      this.lastFailureReason = `Azure Speech: ${errorText(e)}`
      console.error('Azure speaking attempt judge failed', e)
      return null
    }
  }

  parseBlindObservation(raw: string): BlindAttemptObservation | null {
    const text = stripFence(raw)
    try {
      const obj = new JSONObject(ktTrim(text))
      const rawHeard = ktTrim(obj.optString('heard_transcript', ''))
      const comprehensibility = obj.optInt('comprehensibility', 0)
      const confidence = obj.optDouble('confidence', -1.0)
      if (!(comprehensibility >= 1 && comprehensibility <= 5) || !(confidence >= 0.0 && confidence <= 1.0)) return null
      let heard: string
      if (ktIsBlank(rawHeard)) {
        if (comprehensibility === 1) heard = '[No reliable words heard]'
        else return null
      } else {
        heard = rawHeard
      }
      const uncertain: string[] = []
      const array = obj.optJSONArray('uncertain_words')
      if (array != null) {
        for (let index = 0; index < array.length(); index++) {
          const w = ktTrim(array.optString(index))
          if (!ktIsBlank(w)) uncertain.push(w)
        }
      }
      return {
        heardTranscript: heard.slice(0, 500),
        uncertainWords: uncertain.slice(0, 8),
        comprehensibility,
        criticalItemsClear: obj.optBoolean('critical_items_clear', false),
        confidence,
      }
    } catch (e) {
      if (isCancellation(e)) throw e
      return null
    }
  }

  parseJudgment(raw: string): SpeakingJudgment | null {
    const text = ktTrim(stripFence(raw))
    try {
      const obj = new JSONObject(text)
      const verdict = ktTrim(obj.optString('verdict', '')).toLowerCase()
      if (verdict !== 'pass' && verdict !== 'retry') return null
      const focus: string[] = []
      const arr = obj.optJSONArray('focus_words')
      if (arr != null) {
        for (let i = 0; i < arr.length(); i++) {
          const w = ktTrim(arr.optString(i))
          if (w.length > 0) focus.push(w)
        }
      }
      return speakingJudgment({ pass: verdict === 'pass', feedback: ktTrim(obj.optString('feedback', '')), focusWords: focus.slice(0, 3) })
    } catch (e) {
      if (isCancellation(e)) throw e
      return null
    }
  }
}

export const SpeakingAttemptJudge = new SpeakingAttemptJudgeImpl()
