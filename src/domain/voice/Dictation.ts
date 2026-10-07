// Port of voice/Dictation.kt (push-to-talk speech-to-text for the Speaking Tutor / English Coach,
// LABS_DEBRIEF.md §3.3): PCM16 → WAV, provider choice (OpenAI key first, else Gemini) and the
// transcription call. The provider services are injected (the app passes the shared HTTP
// services; tests pass services over a fake transport). `synthesizeReply` and the silence-timeout
// helpers are not ported: nothing on Android calls them from the tutor (it speaks with device TTS).
import { ktIsNotBlank } from '@/lib/kt'
import { IllegalArgumentException, isCancellation } from '@/domain/api/JvmExceptions'
import { withGeminiAudioFallback, type GeminiService } from '@/domain/api/GeminiService'
import type { OpenAIService } from '@/domain/api/OpenAIService'

const DICTATION_SAMPLE_RATE = 16000
const MIN_DICTATION_SECONDS = 0.4
const MAX_DICTATION_BYTES = 16000 * 2 * 300 // ~5 min at 16 kHz PCM16

const TRANSCRIBE_INSTRUCTION =
  'Transcribe this audio recording verbatim. The speaker is a non-native ' +
  'English speaker (a medical professional) and may occasionally mix in ' +
  'words from their native language — transcribe those words as spoken. ' +
  'Return ONLY the transcription text with no commentary, no labels, and ' +
  'no quotation marks. If the audio contains no intelligible speech, ' +
  'return an empty string.'

export interface DictationServices {
  openai: Pick<OpenAIService, 'transcribeAudio'>
  gemini: Pick<GeminiService, 'generateContentWithAudio'>
}

/** Dictation.kt:32 — raw PCM16 mono in a canonical 44-byte WAV header. */
function pcm16ToWavBytes(pcm: Uint8Array, sampleRate: number = DICTATION_SAMPLE_RATE): Uint8Array {
  if (!(sampleRate > 0)) throw new IllegalArgumentException(`sampleRate must be positive: ${sampleRate}`)
  const byteRate = (sampleRate * 16) / 8
  const blockAlign = 2
  const dataSize = pcm.length
  const out = new Uint8Array(44 + dataSize)
  let o = 0
  const ascii = (s: string) => { for (let i = 0; i < s.length; i++) out[o++] = s.charCodeAt(i) }
  const leInt = (v: number) => { out[o++] = v & 0xff; out[o++] = (v >> 8) & 0xff; out[o++] = (v >> 16) & 0xff; out[o++] = (v >>> 24) & 0xff }
  const leShort = (v: number) => { out[o++] = v & 0xff; out[o++] = (v >> 8) & 0xff }
  ascii('RIFF')
  leInt((36 + dataSize) | 0)
  ascii('WAVE')
  ascii('fmt ')
  leInt(16) // PCM header size
  leShort(1) // PCM format
  leShort(1) // mono
  leInt(sampleRate)
  leInt(byteRate)
  leShort(blockAlign)
  leShort(16) // bits per sample
  ascii('data')
  leInt(dataSize)
  out.set(pcm, 44)
  return out
}

/** Dictation.kt:68 — OpenAI's transcription model first, else Gemini audio understanding. */
function resolveSttBackend(openAiApiKey: string, geminiApiKey: string): string | null {
  if (ktIsNotBlank(openAiApiKey)) return 'openai'
  if (ktIsNotBlank(geminiApiKey)) return 'gemini'
  return null
}

/**
 * Dictation.kt:75 — transcribe raw PCM16 mono speech. Throws IllegalArgumentException when the
 * take is shorter than 0.4 s or no STT key exists; a Gemini failure becomes "" (not an error).
 */
async function transcribePcm16(
  services: DictationServices,
  pcm: Uint8Array,
  openAiApiKey: string,
  geminiApiKey: string,
  sampleRate: number = DICTATION_SAMPLE_RATE,
  backend: string | null = null,
): Promise<string> {
  if (pcm.length === 0 || pcm.length < Math.trunc(MIN_DICTATION_SECONDS * sampleRate * 2)) {
    throw new IllegalArgumentException('Recording too short — hold the mic button and speak.')
  }
  const trimmed = pcm.length > MAX_DICTATION_BYTES ? pcm.slice(0, MAX_DICTATION_BYTES) : pcm
  const resolvedBackend = backend ?? resolveSttBackend(openAiApiKey, geminiApiKey)
  if (resolvedBackend == null) {
    throw new IllegalArgumentException('Voice input needs an OpenAI or Gemini API key for speech recognition. Add one in Preferences.')
  }
  const wavBytes = pcm16ToWavBytes(trimmed, sampleRate)
  if (resolvedBackend === 'openai') return services.openai.transcribeAudio(openAiApiKey, wavBytes)
  try {
    const text = await withGeminiAudioFallback('gemini-3.5-flash', (m) =>
      services.gemini.generateContentWithAudio(geminiApiKey, m, wavBytes, sampleRate, TRANSCRIBE_INSTRUCTION, 'audio/wav'))
    return text.trim()
  } catch (e) {
    if (isCancellation(e)) throw e
    return ''
  }
}

export const Dictation = {
  DICTATION_SAMPLE_RATE,
  MIN_DICTATION_SECONDS,
  MAX_DICTATION_BYTES,
  pcm16ToWavBytes,
  resolveSttBackend,
  transcribePcm16,
}
