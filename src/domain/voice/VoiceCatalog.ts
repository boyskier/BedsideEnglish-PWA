// Port of voice/VoiceCatalog.kt — prebuilt voice pools per provider, gender constraints.
import { JSONObject } from '@/lib/orgjson'
import { ktTrim } from '@/lib/kt'
import { javaStringHash } from '@/lib/orgjson'
import { defaultKtRandom, floorMod, ktRandomElement, type KtRandom } from './support'

/** (VoiceCatalog.kt:13) */
export const VoiceGender = { MALE: 'MALE', FEMALE: 'FEMALE' } as const
export type VoiceGender = (typeof VoiceGender)[keyof typeof VoiceGender]

/** `data class VoiceOption(val name: String, val gender: VoiceGender)` */
export interface VoiceOption {
  readonly name: string
  readonly gender: VoiceGender
}
export const voiceOption = (name: string, gender: VoiceGender): VoiceOption => ({ name, gender })

const GEMINI_VOICES: readonly VoiceOption[] = [
  voiceOption('Zephyr', 'FEMALE'),
  voiceOption('Puck', 'MALE'),
  voiceOption('Charon', 'MALE'),
  voiceOption('Kore', 'FEMALE'),
  voiceOption('Fenrir', 'MALE'),
  voiceOption('Leda', 'FEMALE'),
  voiceOption('Orus', 'MALE'),
  voiceOption('Aoede', 'FEMALE'),
  voiceOption('Callirrhoe', 'FEMALE'),
  voiceOption('Autonoe', 'FEMALE'),
  voiceOption('Enceladus', 'MALE'),
  voiceOption('Iapetus', 'MALE'),
  voiceOption('Umbriel', 'MALE'),
  voiceOption('Algieba', 'MALE'),
  voiceOption('Despina', 'FEMALE'),
  voiceOption('Erinome', 'FEMALE'),
  voiceOption('Algenib', 'MALE'),
  voiceOption('Rasalgethi', 'MALE'),
  voiceOption('Laomedeia', 'FEMALE'),
  voiceOption('Achernar', 'FEMALE'),
  voiceOption('Alnilam', 'MALE'),
  voiceOption('Schedar', 'MALE'),
  voiceOption('Gacrux', 'FEMALE'),
  voiceOption('Pulcherrima', 'FEMALE'),
  voiceOption('Achird', 'MALE'),
  voiceOption('Zubenelgenubi', 'MALE'),
  voiceOption('Vindemiatrix', 'FEMALE'),
  voiceOption('Sadachbia', 'MALE'),
  voiceOption('Sadaltager', 'MALE'),
  voiceOption('Sulafat', 'FEMALE'),
]

const OPENAI_VOICES: readonly VoiceOption[] = [
  voiceOption('alloy', 'MALE'),
  voiceOption('ash', 'MALE'),
  voiceOption('ballad', 'MALE'),
  voiceOption('cedar', 'MALE'),
  voiceOption('coral', 'FEMALE'),
  voiceOption('echo', 'MALE'),
  voiceOption('marin', 'FEMALE'),
  voiceOption('sage', 'FEMALE'),
  voiceOption('shimmer', 'FEMALE'),
  voiceOption('verse', 'MALE'),
]

function parseGender(raw: string | null | undefined): VoiceGender | null {
  switch (raw == null ? null : ktTrim(raw).toLowerCase()) {
    case 'male':
    case 'm':
      return 'MALE'
    case 'female':
    case 'f':
      return 'FEMALE'
    default:
      return null
  }
}

export const VoiceCatalog = {
  GEMINI_VOICES,
  OPENAI_VOICES,

  voicesFor(provider: string): readonly VoiceOption[] {
    return provider === 'openai' ? OPENAI_VOICES : GEMINI_VOICES
  },

  /** Random voice for [provider], constrained to [gender] when given (falls back to the full pool). */
  randomVoice(provider: string, gender: VoiceGender | null = null, random: KtRandom = defaultKtRandom): VoiceOption {
    const pool = VoiceCatalog.voicesFor(provider)
    const candidates = gender != null ? pool.filter((it) => it.gender === gender) : pool
    return ktRandomElement(candidates.length === 0 ? pool : candidates, random)
  },

  /** Deterministic voice pick indexed by `seedKey.hashCode()` (Math.floorMod). */
  voiceForKey(provider: string, seedKey: string, gender: VoiceGender | null = null): VoiceOption {
    const pool = VoiceCatalog.voicesFor(provider)
    const filtered = gender != null ? pool.filter((it) => it.gender === gender) : pool
    const candidates = filtered.length === 0 ? pool : filtered
    const index = floorMod(javaStringHash(seedKey), candidates.length)
    return candidates[index]
  },

  parseGender,

  /**
   * The gender the session's voice should be constrained to: an Encounter/Follow-up case's own
   * `gender`, or a Survival case's `voice_gender_preference`; otherwise null. (VoiceCatalog.kt:225)
   */
  genderConstraintFor(mode: string, caseJson: string): VoiceGender | null {
    let json: JSONObject
    try {
      json = new JSONObject(caseJson)
    } catch {
      return null
    }
    let raw: string
    switch (mode) {
      case 'encounter':
      case 'follow_up':
        raw = json.optString('gender', '')
        break
      case 'survival':
        raw = json.optString('voice_gender_preference', '')
        break
      default:
        raw = ''
    }
    return parseGender(raw)
  },
}
