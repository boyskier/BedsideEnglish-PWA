// Pure decision logic of MainActivity.kt ActiveSessionView (L85-104 TurnState/deriveTurnState,
// L1305-1352 modeLabels + clock, L1672-1690 clock text, L2242-2290 hint fallback, L2994-3180
// checklist rows/labels). Kept free of React so every rule is unit-tested on its own.
import { JSONObject } from '@/lib/orgjson'
import { KmleCpx } from '@/domain/analysis/KmleCpx'
import { CoverageSource } from '@/domain/analysis/CoverageSignals'
import { SceneTransitionType, type SceneTransitionType as SceneType } from '@/domain/voice/SceneTransition'
import { MicrophoneState, VoiceConnectionState } from '@/domain/voice/VoiceClient'
import { checklistItemIsConfident, checklistItemIsMet, checklistItemSource, type ActiveSessionState, type ChecklistItem } from '@/domain/ui/MainViewModelModels'

type T = (key: string) => string

/** MainActivity.kt:85 — one enum drives the header badge and the mic bar. */
export const TurnState = {
  CONNECTING: 'CONNECTING',
  YOUR_TURN: 'YOUR_TURN',
  PATIENT_SPEAKING: 'PATIENT_SPEAKING',
  MUTED: 'MUTED',
  MIC_UNAVAILABLE: 'MIC_UNAVAILABLE',
  USER_PAUSED: 'USER_PAUSED',
  PAUSED: 'PAUSED',
  FAILED: 'FAILED',
} as const
export type TurnState = (typeof TurnState)[keyof typeof TurnState]

/** MainActivity.kt:96 deriveTurnState — first match wins. */
export function deriveTurnState(s: Pick<ActiveSessionState, 'voiceConnectionState' | 'microphoneState' | 'isAILoading'>, micMuted: boolean): TurnState {
  switch (s.voiceConnectionState) {
    case VoiceConnectionState.CONNECTING: return TurnState.CONNECTING
    case VoiceConnectionState.USER_PAUSED: return TurnState.USER_PAUSED
    case VoiceConnectionState.RECONNECTING: return TurnState.PAUSED
    case VoiceConnectionState.FAILED:
    case VoiceConnectionState.CLOSED: return TurnState.FAILED
    case VoiceConnectionState.READY:
      if (s.microphoneState === MicrophoneState.STARTING) return TurnState.CONNECTING
      if (s.microphoneState === MicrophoneState.UNAVAILABLE) return TurnState.MIC_UNAVAILABLE
      if (micMuted) return TurnState.MUTED
      if (s.isAILoading) return TurnState.PATIENT_SPEAKING
      return TurnState.YOUR_TURN
  }
}

/** The badge background, as a token-based CSS class suffix (AccentAmber@.28, SuccessGreen@.22 …). */
export type BadgeTone = 'amber' | 'green' | 'white' | 'danger'

/** Modes whose counterpart is not a patient ("🔵 Partner speaking", ODDITY LIVE-8). */
export const PARTNER_MODES: ReadonlySet<string> = new Set([
  'interview', 'teachback', 'survival', 'listening', 'lounge', 'presentation', 'team_communication', 'nursing',
])

/** TurnStateBadge (MainActivity.kt:2891) text and background. */
export function turnStateBadge(state: TurnState, partnerIsPatient: boolean, t: T): { text: string; tone: BadgeTone } {
  switch (state) {
    case TurnState.CONNECTING: return { text: '… ' + t('Connecting'), tone: 'amber' }
    case TurnState.YOUR_TURN: return { text: '🟢 ' + t('Your turn'), tone: 'green' }
    case TurnState.PATIENT_SPEAKING: return { text: '🔵 ' + t(partnerIsPatient ? 'Patient speaking' : 'Partner speaking'), tone: 'white' }
    case TurnState.MUTED: return { text: '🔇 ' + t('Muted'), tone: 'white' }
    case TurnState.USER_PAUSED: return { text: '⏸ ' + t('Paused'), tone: 'amber' }
    case TurnState.PAUSED: return { text: '⟳ ' + t('Reconnecting'), tone: 'amber' }
    case TurnState.FAILED: return { text: '! ' + t('Unavailable'), tone: 'danger' }
    case TurnState.MIC_UNAVAILABLE: return { text: '! ' + t('Type instead'), tone: 'amber' }
  }
}

/** Mic-bar label and sub-line (MainActivity.kt:2440-2449); YOUR_TURN's sub-line is replaced by the waveform. */
export function micBarCopy(state: TurnState, t: T): [string, string] {
  switch (state) {
    case TurnState.CONNECTING: return [t('Connecting to patient…'), t('You can type while the connection finishes')]
    case TurnState.MUTED: return [t("Muted — patient can't hear you"), t('Tap to unmute')]
    case TurnState.USER_PAUSED: return [t('Session paused'), t('API connection is closed while paused')]
    case TurnState.PAUSED: return [t('Mic paused'), t('Resumes automatically when reconnected')]
    case TurnState.FAILED: return [t('Voice unavailable'), t('End this session and try again')]
    case TurnState.MIC_UNAVAILABLE: return [t('Microphone unavailable'), t('Use Type instead')]
    case TurnState.PATIENT_SPEAKING: return [t('Speak to interrupt'), t('The patient can hear you the moment you talk')]
    case TurnState.YOUR_TURN: return [t('Listening to you…'), t('Tap the mic to mute')]
  }
}

/** modeLabels (MainActivity.kt:1305): learner label, partner label, composer placeholder, finish button. */
export function modeLabels(mode: string, isSampleScenario: boolean, t: T): [string, string, string, string] {
  if (isSampleScenario) return [t('demo.sample.doctor_label'), t('demo.sample.patient_label'), '', t('demo.sample.finish')]
  switch (mode) {
    case 'interview': return [t('CANDIDATE (YOU)'), t('INTERVIEWER'), t('Answer the interview question…'), t('FINISH INTERVIEW & SCORE')]
    case 'teachback': return [t('TEACHER (YOU)'), t('LEARNER'), t('Explain the idea in plain English…'), t('FINISH TEACH-BACK & SCORE')]
    case 'survival':
    case 'listening': return [t('YOU'), t('CONVERSATION PARTNER'), t('Respond naturally…'), t('FINISH PRACTICE & SCORE')]
    case 'lounge': return [t('YOU'), t('CONVERSATION PARTNER'), t('Continue the conversation…'), t('FINISH CONVERSATION & SCORE')]
    case 'follow_up': return [t('DOCTOR (YOU)'), t('RETURNING PATIENT'), t('Review progress since the last visit…'), t('FINISH FOLLOW-UP & SCORE')]
    case 'presentation': return [t('PRESENTER (YOU)'), t('ATTENDING'), t('Present the case…'), t('FINISH PRESENTATION & SCORE')]
    case 'team_communication': return [t('CLINICIAN (YOU)'), t('TEAM MEMBER'), t('Give your structured message…'), t('FINISH & SCORE')]
    case 'nursing': return [t('NURSE (YOU)'), t('THE OTHER PERSON'), t('Speak as the nurse…'), t('FINISH & SCORE')]
    case KmleCpx.SESSION_MODE: return ['학생의사 (나)', '환자', '환자에게 말하기…', '진료 종료 및 채점']
    case 'exam': return [t('CANDIDATE (YOU)'), t('EXAMINER / PATIENT'), t('Respond to the station…'), t('FINISH STATION & SCORE')]
    default: return [t('DOCTOR (YOU)'), t('PATIENT'), t('Ask about symptoms, pain, concerns…'), t('FINISH ENCOUNTER & SCORE')]
  }
}

/** "Patient is responding…" — partner label lower-cased with the first char upper-cased. */
export function typingIndicatorText(partnerLabel: string, t: T): string {
  const lower = partnerLabel.toLowerCase()
  return (lower.length === 0 ? lower : lower[0].toUpperCase() + lower.slice(1)) + ' ' + t('is responding…')
}

/** Station length in seconds: only nursing and kmle_cpx cases with `station_minutes`. */
export function stationSeconds(mode: string, caseJson: string): number {
  if (mode !== 'nursing' && mode !== KmleCpx.SESSION_MODE) return 0
  try { return new JSONObject(caseJson).optInt('station_minutes', 0) * 60 } catch { return 0 }
}

/**
 * MainActivity.kt:1330 — elapsed session seconds excluding user-pause time (reconnecting counts).
 * Parse failure → 0.
 */
export function elapsedSeconds(s: Pick<ActiveSessionState, 'createdAt' | 'totalPausedMillis' | 'pausedAtMillis'>, nowMs: number): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(s.createdAt)
  if (!m) return 0
  const start = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime()
  const currentPause = s.pausedAtMillis != null ? Math.max(0, nowMs - s.pausedAtMillis) : 0
  return Math.max(0, Math.trunc((nowMs - start - s.totalPausedMillis - currentPause) / 1000))
}

const pad2 = (n: number) => String(n).padStart(2, '0')

/** The header clock line and whether it is drawn in the #FFD54F alert colour. */
export function clockLine(mode: string, elapsed: number, station: number, t: T): { text: string; alert: boolean } {
  const isKmle = mode === KmleCpx.SESSION_MODE
  const overStation = station > 0 && elapsed >= station
  const lastTwoMinutes = isKmle && station > 0 && !overStation && elapsed >= station - 120
  const text = `${isKmle ? 'CPX' : mode.toUpperCase()} · ${pad2(Math.trunc(elapsed / 60))}:${pad2(elapsed % 60)}` +
    (station > 0 ? ` / ${pad2(Math.trunc(station / 60))}:00` : '') +
    (overStation ? ' · ' + (isKmle ? '시험 종료' : t('TIME — wrap up')) : lastTwoMinutes ? ' · 종료 2분 전' : '')
  return { text, alert: overStation || lastTwoMinutes }
}

/** "Stuck? Question idea" with no picker options: the phase hint or the mode's canned line. */
export function continuationHint(mode: string, phaseHint: string, phaseHintCategory: string, t: T): { text: string; category: string } {
  if (phaseHint.trim().length !== 0) return { text: phaseHint, category: phaseHintCategory }
  switch (mode) {
    case 'interview': return { text: t('Could you give me a moment to structure my answer?'), category: '' }
    case 'listening':
    case 'lounge': return { text: t('Could you say that again more slowly, please?'), category: '' }
    case 'teachback': return { text: t('What part would you like me to explain another way?'), category: '' }
    case 'follow_up': return { text: t('How have things changed since your last visit?'), category: '' }
    default: return { text: t('Can you tell me more about what happened next?'), category: '' }
  }
}

/** LiveChecklistCard rows: all (authored order) or confident + possible + the first open item. */
export function checklistRows(checklist: readonly ChecklistItem[], showAll: boolean): ChecklistItem[] {
  if (showAll) return [...checklist]
  const met = checklist.filter((it) => checklistItemIsConfident(it))
  const possible = checklist.filter((it) => checklistItemIsMet(it) && !checklistItemIsConfident(it))
  const nextOpen = checklist.find((it) => !checklistItemIsMet(it))
  const seen = new Set<string>()
  return [...met, ...possible, ...(nextOpen ? [nextOpen] : [])].filter((it) => !seen.has(it.objective) && (seen.add(it.objective), true))
}

/** "CHECKLIST COVERAGE · {n} confirmed[ · {m} possible] · {size} total" */
export function checklistHeader(checklist: readonly ChecklistItem[], t: T): string {
  const confirmed = checklist.filter((it) => checklistItemIsConfident(it)).length
  const possible = checklist.filter((it) => checklistItemIsMet(it) && !checklistItemIsConfident(it)).length
  let out = t('CHECKLIST COVERAGE') + ' · ' + t('checklist.confirmed_count').replace('{n}', String(confirmed))
  if (possible > 0) out += ' · ' + t('checklist.possible_count').replace('{n}', String(possible))
  return out + ' · ' + checklist.length + ' ' + t('checklist.total_count')
}

export interface ChecklistRowLook {
  icon: 'Check' | 'QuestionMark' | 'RecordVoiceOver' | 'RadioButtonUnchecked'
  iconSize: number
  /** tint / bubble tokens */
  tone: 'success' | 'amber' | 'tertiary' | 'none'
  stateLabel: string
}

/** ChecklistRow (MainActivity.kt:3075) — the four evidence states plus the learner's own tick. */
export function checklistRowLook(item: ChecklistItem, t: T): ChecklistRowLook {
  switch (checklistItemSource(item)) {
    case CoverageSource.LEARNER_STRONG: return { icon: 'Check', iconSize: 11, tone: 'success', stateLabel: t('checklist.state.you_asked') }
    case CoverageSource.MANUAL: return { icon: 'Check', iconSize: 11, tone: 'success', stateLabel: t('checklist.state.marked_by_you') }
    case CoverageSource.LEARNER_WEAK: return { icon: 'QuestionMark', iconSize: 11, tone: 'amber', stateLabel: t('checklist.state.possibly_asked') }
    case CoverageSource.PATIENT_VOLUNTEERED: return { icon: 'RecordVoiceOver', iconSize: 11, tone: 'tertiary', stateLabel: t('checklist.state.patient_mentioned') }
    default: return { icon: 'RadioButtonUnchecked', iconSize: 8, tone: 'none', stateLabel: t('checklist.state.open') }
  }
}

/** Correction button label for an expanded checklist row. */
export function checklistCorrectionLabel(item: ChecklistItem, t: T): string {
  if (item.manualOverride != null) return t('checklist.correct.use_auto')
  return checklistItemIsMet(item) ? t('checklist.correct.didnt_ask') : t('checklist.correct.did_ask')
}

/** SceneTransitionChip icon per proposal type. */
export function sceneIcon(type: SceneType): string {
  switch (type) {
    case SceneTransitionType.MOVE: return '📍'
    case SceneTransitionType.TIME_SKIP: return '⏭️'
    case SceneTransitionType.NEW_CHARACTER: return '🧑'
    case SceneTransitionType.SOLO_ERRAND: return '🚶'
    default: return '↩️'
  }
}

/** The mic level at which the learner counts as speaking (Send-now recovery). */
export const SPEECH_ACTIVE_LEVEL = 0.006
/** Silence after speech before "No response? Send now" appears. */
export const SEND_TURN_RECOVERY_MS = 3_500
export const KMLE_ANNOUNCEMENT_MS = 8_000
export const KMLE_FINDING_MS = 10_000
