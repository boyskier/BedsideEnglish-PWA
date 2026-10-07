// Port of api/AzureSpeechService.kt — blind STT and word/phoneme pronunciation evidence from the
// Azure Speech short-audio REST endpoint.
//
// Kotlin (AzureSpeechService.kt)              -> TS
//   AzureBlindTranscription / AzurePhonemeEvidence / AzureWordEvidence / AzurePronunciationEvidence :13-41
//                                              -> interfaces of the same names
//   normalizeRegion             :48            -> AzureSpeechService.normalizeRegion
//   endpoint                    :54            -> AzureSpeechService.endpoint
//   pronunciationAssessmentHeader :62          -> AzureSpeechService.pronunciationAssessmentHeader
//   transcribeBlind             :77            -> transcribeBlind (instance, over HttpTransport)
//   assessPronunciation         :94            -> assessPronunciation
//   postAudio                   :119 (private) -> postAudio
//   parseBlindResponse          :158           -> AzureSpeechService.parseBlindResponse
//   parsePronunciationResponse  :196           -> AzureSpeechService.parsePronunciationResponse
//   scoreFrom / azureWavBytes / estimatedWavSeconds / safeError :261-293 -> module-private functions
//
// Network: POST https://<region>.stt.speech.microsoft.com/speech/recognition/conversation/
// cognitiveservices/v1?language=<urlencoded>&format=detailed with headers
// `Ocp-Apim-Subscription-Key: <trimmed key>`, `Content-Type: audio/wav; codecs=audio/pcm; samplerate=16000`,
// `Accept: application/json`, and for assessment `Pronunciation-Assessment: <base64 JSON>`.
// Timeouts 20 s connect / 45 s read.

import { JSONObject } from '@/lib/orgjson'
import { ifBlank, ktIsBlank, ktIsNotBlank, ktTrim } from '@/lib/kt'
import { ApiError } from './ApiError'
import { containerizeInlineAudio } from './GeminiService'
import { HttpConnection } from './HttpConnection'
import { installedHttpTransport, type HttpTransport } from './HttpTransport'
import { base64Encode, urlEncode, utf8Encode } from './JvmBytes'
import { IllegalStateException, require } from './JvmExceptions'
import { withIo, type Job } from './KtCoroutines'
import { distinct } from './KtStrings'

export interface AzureBlindTranscription {
  text: string
  confidence: number
  uncertainWords: string[]
}

export interface AzurePhonemeEvidence {
  phoneme: string
  accuracy: number | null
}

export interface AzureWordEvidence {
  word: string
  accuracy: number | null
  errorType: string
  startMs: number | null
  endMs: number | null
  phonemes: AzurePhonemeEvidence[]
}

/**
 * Deliberately excludes Azure's overall PronScore/FluencyScore/CompletenessScore/ProsodyScore:
 * the specialist response only locates a listening blocker after blind STT has already failed.
 */
export interface AzurePronunciationEvidence {
  recognizedText: string
  words: AzureWordEvidence[]
}

const BLIND_MAX_SECONDS = 60
const DIAGNOSTIC_MAX_SECONDS = 30
const REGION_PATTERN = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/

/** Kotlin `Long / 10_000L` then `.toInt()` (wraps like the JVM narrowing conversion). */
const longDivToInt = (v: number, d: number): number => Number(BigInt.asIntN(32, BigInt(Math.trunc(v / d))))

function normalizeRegion(region: string): string {
  const normalized = ktTrim(region).toLowerCase()
  require(REGION_PATTERN.test(normalized), () => 'Azure Speech region is invalid')
  return normalized
}

function endpoint(region: string, language = 'en-US'): string {
  const safeRegion = normalizeRegion(region)
  const safeLanguage = urlEncode(language)
  return `https://${safeRegion}.stt.speech.microsoft.com/` +
    'speech/recognition/conversation/cognitiveservices/v1' +
    `?language=${safeLanguage}&format=detailed`
}

function pronunciationAssessmentHeader(referenceText: string): string {
  const config = new JSONObject()
    .put('ReferenceText', referenceText.slice(0, 1_000))
    .put('GradingSystem', 'HundredMark')
    .put('Granularity', 'Phoneme')
    .put('Dimension', 'Comprehensive')
    .put('EnableMiscue', true)
    .put('EnableProsodyAssessment', false)
    .put('PhonemeAlphabet', 'IPA')
    .put('NBestPhonemeCount', 3)
  return base64Encode(utf8Encode(config.toString()))
}

/** java.lang.Double.compare (what maxByOrNull's Comparable<Double> uses): -0.0 < 0.0, NaN largest. */
function javaDoubleCompare(a: number, b: number): number {
  if (a < b) return -1
  if (a > b) return 1
  const an = Number.isNaN(a)
  const bn = Number.isNaN(b)
  if (an || bn) return an === bn ? 0 : an ? 1 : -1
  const az = Object.is(a, -0)
  const bz = Object.is(b, -0)
  return az === bz ? 0 : az ? -1 : 1
}

/** Early exit of Kotlin's `return null` inside `runCatching { ... }` (a non-local return from the function). */
class ReturnNull {}

function parseBlindResponse(raw: string): AzureBlindTranscription | null {
  try {
    const root = new JSONObject(raw)
    if (root.optString('RecognitionStatus', 'Success') !== 'Success') throw new ReturnNull()
    const nBest = root.optJSONArray('NBest')
    let best: JSONObject | null = null
    if (nBest !== null && nBest.length() > 0) {
      // (0 until n).mapNotNull(nBest::optJSONObject).maxByOrNull { Confidence } — first max wins.
      let bestScore = 0
      for (let i = 0; i < nBest.length(); i++) {
        const o = nBest.optJSONObject(i)
        if (o === null) continue
        const score = o.optDouble('Confidence', 0.0)
        if (best === null || javaDoubleCompare(bestScore, score) < 0) { best = o; bestScore = score }
      }
    }
    const text = ktTrim(
      ifBlank(
        ifBlank(best?.optString('Display') ?? '', () => best?.optString('Lexical') ?? ''),
        () => root.optString('DisplayText'),
      ),
    )
    if (ktIsBlank(text)) throw new ReturnNull()
    const c = best?.optDouble('Confidence', 0.0)
    const confidence = c !== undefined && c >= 0.0 && c <= 1.0 ? c : 0.0
    const collected: string[] = []
    const words = best?.optJSONArray('Words') ?? null
    if (words !== null) {
      for (let index = 0; index < words.length(); index++) {
        const word = words.optJSONObject(index)
        if (word === null) continue
        if (word.optDouble('Confidence', 1.0) < 0.65) {
          const w = ktTrim(word.optString('Word'))
          if (ktIsNotBlank(w)) collected.push(w)
        }
      }
    }
    const uncertainWords = distinct(collected).slice(0, 8)
    return { text, confidence, uncertainWords }
  } catch (e) {
    if (e instanceof ReturnNull) return null
    // runCatching catches every Throwable (cancellation included) and getOrNull() maps it to null.
    return null
  }
}

function scoreFrom(direct: JSONObject, nested: JSONObject | null, key: string): number | null {
  const nestedValue = nested === null ? null : nested.optDouble(key, NaN)
  const value = nestedValue !== null && !Number.isNaN(nestedValue)
    ? nestedValue
    : (() => { const d = direct.optDouble(key, NaN); return Number.isNaN(d) ? null : d })()
  return value !== null && value >= 0.0 && value <= 100.0 ? value : null
}

function parsePronunciationResponse(raw: string): AzurePronunciationEvidence | null {
  try {
    const root = new JSONObject(raw)
    if (root.optString('RecognitionStatus', 'Success') !== 'Success') throw new ReturnNull()
    const best = root.optJSONArray('NBest')?.optJSONObject(0) ?? null
    if (best === null) throw new ReturnNull()
    const recognized = ktTrim(best.optString('Display', root.optString('DisplayText')))
    const wordsJson = best.optJSONArray('Words')
    const words: AzureWordEvidence[] = []
    if (wordsJson !== null) {
      for (let index = 0; index < wordsJson.length(); index++) {
        const word = wordsJson.optJSONObject(index)
        if (word === null) continue
        const assessment = word.optJSONObject('PronunciationAssessment')
        const accuracy = scoreFrom(word, assessment, 'AccuracyScore')
        const errorType = assessment !== null
          ? assessment.optString('ErrorType', word.optString('ErrorType', 'None'))
          : word.optString('ErrorType', 'None')
        const offset = word.optLong('Offset', -1)
        const duration = word.optLong('Duration', -1)
        const startMs = offset >= 0 ? longDivToInt(offset, 10_000) : null
        const endMs = offset >= 0 && duration >= 0 ? longDivToInt(offset + duration, 10_000) : null
        const phonemesJson = word.optJSONArray('Phonemes')
        const phonemes: AzurePhonemeEvidence[] = []
        if (phonemesJson !== null) {
          for (let phonemeIndex = 0; phonemeIndex < phonemesJson.length(); phonemeIndex++) {
            const phoneme = phonemesJson.optJSONObject(phonemeIndex)
            if (phoneme === null) continue
            const phonemeAssessment = phoneme.optJSONObject('PronunciationAssessment')
            phonemes.push({
              phoneme: ktTrim(phoneme.optString('Phoneme')),
              accuracy: scoreFrom(phoneme, phonemeAssessment, 'AccuracyScore'),
            })
          }
        }
        const keptPhonemes = phonemes.filter((it) => ktIsNotBlank(it.phoneme))
        const displayWord = ktTrim(word.optString('Word'))
        if (ktIsNotBlank(displayWord)) {
          words.push({
            word: displayWord,
            accuracy,
            errorType: ifBlank(errorType, () => 'None'),
            startMs,
            endMs,
            phonemes: keptPhonemes,
          })
        }
      }
    }
    return { recognizedText: recognized, words }
  } catch (e) {
    if (e instanceof ReturnNull) return null
    return null
  }
}

function azureWavBytes(audioBytes: Uint8Array, mimeType: string): Uint8Array {
  const [bytes, containerMime] = containerizeInlineAudio(audioBytes, mimeType)
  require(containerMime.toLowerCase().startsWith('audio/wav'), () => 'Azure Speech requires 16 kHz PCM WAV audio')
  return bytes
}

function estimatedWavSeconds(bytes: Uint8Array): number {
  const payloadBytes = Math.max(bytes.length - 44, 0)
  return Math.trunc((payloadBytes + 31_999) / 32_000)
}

/** Unused in Kotlin (private, no call site); ported for completeness. */
function safeError(raw: string): string {
  if (ktIsBlank(raw)) return 'No response details'
  let out: string
  try {
    const json = new JSONObject(raw)
    out = ifBlank(ifBlank(json.optString('message'), () => json.optJSONObject('error')?.optString('message') ?? ''), () => 'Request rejected')
  } catch {
    // runCatching { ... }.getOrDefault("Request rejected") — every Throwable maps to the default.
    out = 'Request rejected'
  }
  return out.slice(0, 300)
}

export class AzureSpeechService {
  static readonly normalizeRegion = normalizeRegion
  static readonly endpoint = endpoint
  static readonly pronunciationAssessmentHeader = pronunciationAssessmentHeader
  static readonly parseBlindResponse = parseBlindResponse
  static readonly parsePronunciationResponse = parsePronunciationResponse

  constructor(private readonly transport: HttpTransport, private readonly job: Job | null = null) {}

  /** The Kotlin `object` singleton: this service over the process-wide installed transport. */
  static get shared(): AzureSpeechService {
    return new AzureSpeechService(installedHttpTransport())
  }

  withJob(job: Job | null): AzureSpeechService {
    return new AzureSpeechService(this.transport, job)
  }

  async transcribeBlind(
    subscriptionKey: string,
    region: string,
    audioBytes: Uint8Array,
    mimeType = 'audio/wav',
    language = 'en-US',
  ): Promise<AzureBlindTranscription> {
    require(ktIsNotBlank(subscriptionKey), () => 'Azure Speech key is not set')
    const wav = azureWavBytes(audioBytes, mimeType)
    require(estimatedWavSeconds(wav) <= BLIND_MAX_SECONDS, () => "Recording exceeds Azure's 60-second short-audio limit")
    const parsed = parseBlindResponse(await this.postAudio(subscriptionKey, region, language, wav, null))
    if (parsed === null) throw new IllegalStateException('Azure Speech returned no reliable transcript')
    return parsed
  }

  async assessPronunciation(
    subscriptionKey: string,
    region: string,
    audioBytes: Uint8Array,
    referenceText: string,
    mimeType = 'audio/wav',
    language = 'en-US',
  ): Promise<AzurePronunciationEvidence> {
    require(ktIsNotBlank(subscriptionKey), () => 'Azure Speech key is not set')
    require(ktIsNotBlank(referenceText), () => 'Pronunciation reference text is empty')
    const wav = azureWavBytes(audioBytes, mimeType)
    require(estimatedWavSeconds(wav) <= DIAGNOSTIC_MAX_SECONDS, () => "Recording exceeds Azure's 30-second pronunciation-assessment limit")
    const parsed = parsePronunciationResponse(
      await this.postAudio(subscriptionKey, region, language, wav, pronunciationAssessmentHeader(referenceText)),
    )
    if (parsed === null) throw new IllegalStateException('Azure Speech returned no pronunciation details')
    return parsed
  }

  private postAudio(
    subscriptionKey: string,
    region: string,
    language: string,
    wavBytes: Uint8Array,
    pronunciationHeader: string | null,
  ): Promise<string> {
    return withIo(this.job, async () => {
      const connection = new HttpConnection(this.transport, endpoint(region, language))
      try {
        connection.requestMethod = 'POST'
        connection.connectTimeout = 20_000
        connection.readTimeout = 45_000
        connection.setRequestProperty('Ocp-Apim-Subscription-Key', ktTrim(subscriptionKey))
        connection.setRequestProperty('Content-Type', 'audio/wav; codecs=audio/pcm; samplerate=16000')
        connection.setRequestProperty('Accept', 'application/json')
        if (pronunciationHeader !== null) connection.setRequestProperty('Pronunciation-Assessment', pronunciationHeader)
        connection.write(wavBytes)
        const status = await connection.responseCode()
        const ok = status >= 200 && status <= 299
        const response = (ok ? await connection.inputText() : await connection.errorText()) ?? ''
        if (!ok) {
          // Never expose the provider's response body (it may be JSON) to UI callers.
          throw ApiError.fromHttpResponse('Azure Speech', status, response)
        }
        return response
      } finally {
        connection.disconnect()
      }
    })
  }
}

export const _testing = { estimatedWavSeconds, safeError, scoreFrom }
