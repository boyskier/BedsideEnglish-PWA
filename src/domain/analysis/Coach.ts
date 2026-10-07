// Port of analysis/Coach.kt (group B2-srs).
//
// First-run guidance content: one-time primer setting keys, the "How it works" tour catalog, and
// the first-30-seconds opening scaffold line. Settings I/O stays with the caller (MainViewModel's
// isCoachPrimerSeen/markCoachPrimerSeen), exactly as in Kotlin.
import { ktIsBlank, ktTrim } from '@/lib/kt'

/** Coach.PracticeModeInfo — [title]/[description] are i18n keys, not display text. */
export interface PracticeModeInfo {
  emoji: string
  title: string
  description: string
}

export function practiceModeInfo(emoji: string, title: string, description: string): PracticeModeInfo {
  return { emoji, title, description }
}

/** Kotlin `substringAfter(delimiter, missingDelimiterValue)`. */
function substringAfter(s: string, delimiter: string, missing: string): string {
  const i = s.indexOf(delimiter)
  return i === -1 ? missing : s.slice(i + delimiter.length)
}

/** Kotlin `substringBefore(delimiter)` (missing delimiter -> the whole string). */
function substringBefore(s: string, delimiter: string): string {
  const i = s.indexOf(delimiter)
  return i === -1 ? s : s.slice(0, i)
}

export const Coach = {
  KEY_AUDIO_PREFLIGHT: 'coach_audio_preflight_done',
  KEY_SESSION_TIP: 'coach_session_tip_seen',
  KEY_FEEDBACK_EXPLAINER: 'coach_feedback_explainer_seen',
  KEY_OPENING_SCAFFOLD: 'coach_opening_scaffold_seen',

  // One-time, first-run "what's in each tab" coach-mark tour.
  KEY_HOME_TOUR: 'coach_home_tour_seen',

  // --- Early-learning UX (first live session support) ---
  KEY_FIRST_LIVE_SPEAK_OPTIONAL: 'coach_first_live_speak_optional_seen',
  KEY_FIRST_COST_PRIMER: 'coach_first_cost_primer_seen',
  KEY_REMINDER_OPTIN: 'coach_reminder_optin_seen',

  /** Coach.kt:46 — (emoji, title key, description key) for each practice surface. */
  practiceModes(): PracticeModeInfo[] {
    return [
      practiceModeInfo('🩺', 'coach.mode.encounter.title', 'coach.mode.encounter.desc'),
      practiceModeInfo('📋', 'coach.mode.exam.title', 'coach.mode.exam.desc'),
      practiceModeInfo('🎓', 'coach.mode.teachback.title', 'coach.mode.teachback.desc'),
      practiceModeInfo('💼', 'coach.mode.interview.title', 'coach.mode.interview.desc'),
      practiceModeInfo('☕', 'coach.mode.lounge.title', 'coach.mode.lounge.desc'),
      practiceModeInfo('🌍', 'coach.mode.survival.title', 'coach.mode.survival.desc'),
      practiceModeInfo('🛠', 'coach.mode.custom.title', 'coach.mode.custom.desc'),
    ]
  },

  /** Coach.kt:57 — i18n keys for the practice-loop steps of the "How it works" tour. */
  practiceLoopSteps(): string[] {
    return ['coach.loop.step1', 'coach.loop.step2', 'coach.loop.step3', 'coach.loop.step4']
  },

  /** Coach.kt:66 — typed Demo gets typing instructions instead of microphone instructions. */
  firstSessionTipKey(typedDemo = false): string {
    return typedDemo ? 'coach.session_tip_typed' : 'coach.session_tip'
  },

  /**
   * Coach.kt:78 — the first-30-seconds opening line. [translate] resolves the greeting template
   * and localized fallback name for the caller's current UI language.
   */
  openingScaffoldLine(caseName: string, translate: (key: string) => string): string {
    // caseName is conventionally "Chief complaint — Patient label (age/sex)"; fall back to
    // the whole string when a case doesn't follow that convention.
    const afterDash = ktTrim(substringAfter(caseName, '—', caseName))
    const beforeParen = ktTrim(substringBefore(afterDash, '('))
    const greetingName = ktIsBlank(beforeParen) ? translate('coach.opening_scaffold.fallback_name') : beforeParen
    return translate('coach.opening_scaffold.greeting').replaceAll('{name}', () => greetingName)
  },

  /** i18n key for the post-first-feedback explainer banner. */
  FEEDBACK_EXPLAINER_KEY: 'coach.feedback_explainer',

  HEADPHONES_TITLE_KEY: 'preflight.headphones_title',
  HEADPHONES_BODY_KEY: 'preflight.headphones_body',
  MIC_CHECK_TITLE_KEY: 'preflight.mic_title',
  MIC_CHECK_BODY_KEY: 'preflight.mic_body',
  FLOW_TITLE_KEY: 'preflight.flow_title',
  FLOW_BODY_KEY: 'preflight.flow_body',

  /** Matches mic_check.py's "we heard you" threshold. */
  MIC_OK_PEAK: 200.0,
  MIC_METER_SECONDS: 6,
} as const
