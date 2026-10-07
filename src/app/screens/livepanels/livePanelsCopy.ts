// Copy the live panels render without going through `t()` on Android (ODDITY LIVEP-4: correct
// English literals, kept in one catalog so they can be localized later), plus the English text of
// the translation keys Android builds at run time (`"openbook.closing.move.${move.key}"`), which
// the generated key catalog cannot enumerate. The bundled locale JSON still wins once it is loaded.

/** OpenBookSheet.kt:84 — chip suffix before the level step ("Open Book · Lv.2"). */
export const OPEN_BOOK_LEVEL_SUFFIX = ' · Lv.'

/** TeamCommunicationBrief.kt:181 — a case without `team_brief`. */
export const NO_LEARNER_BRIEFING = 'This scenario has no learner briefing. Please report this case.'

/** TeamCommunicationBrief.kt:112-124 — section titles, not passed through `t()`. */
export const TEAM_BRIEF_SECTIONS = {
  situation: 'Situation',
  background: 'Background',
  currentStatus: 'Current status',
  keyData: 'Key data',
  treatments: 'Already done / pending',
  request: 'Your task',
  mustIncludeOet: 'Tasks on your card (each one is scored)',
  mustIncludeInterview: 'What to show the interviewer',
  mustIncludeNursing: 'Tasks (each one is scored)',
  mustInclude: 'Include in your message',
} as const

/** PresentationSoapSheet.kt:53-58, :85 — section labels, not translated. */
export const SOAP_LABELS: ReadonlyArray<readonly [short: string, title: string, key: string]> = [
  ['S', 'Subjective', 'subjective'],
  ['O', 'Objective', 'objective'],
  ['A', 'Assessment', 'assessment'],
  ['P', 'Plan', 'plan'],
]
export const SOAP_WHOLE_NOTE_TITLE = 'SOAP note'

/** English for the run-time-built keys (assets/i18n/locales/en.json values). */
const RUNTIME_KEYS: Readonly<Record<string, string>> = {
  'openbook.title': 'Open Book',
  'openbook.closing.move.explain': 'Explain',
  'openbook.closing.move.plan': 'Plan',
  'openbook.closing.move.safety_net': 'Safety net',
  'openbook.closing.move.teach_back': 'Check it landed',
  'openbook.closing.point.explain': 'Name the problem, then say what it means in words the patient actually uses.',
  'openbook.closing.point.plan': 'One concrete next step, and what it will tell you. One is enough.',
  'openbook.closing.point.safety_net': 'What would make this urgent, and exactly what to do about it. Leaving this out is the most commonly marked-down omission.',
  'openbook.closing.point.teach_back': 'Hand the explaining back to the patient to check it landed. Never "do you understand?".',
}

/** `t(key)`, falling back to the English above while the bundled dictionary is not loaded yet. */
export function panelText(t: (key: string) => string, key: string): string {
  const text = t(key)
  return text === key ? RUNTIME_KEYS[key] ?? key : text
}
