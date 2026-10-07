// Top-level non-Composable declarations of MainActivity.kt (HEAD fbb2da4e):
// `TurnState` + `deriveTurnState` (MainActivity.kt:85-103) and `modeForGenericPracticeCase`
// (MainActivity.kt:105-128).
import { KmleCpx } from '@/domain/analysis/KmleCpx'
import { ktTrim } from '@/lib/kt'
import type { ActiveSessionState } from '@/domain/ui/MainViewModelModels'

/**
 * Turn-state machine driving the live-session header badge and mic-bar copy. The app cannot tell
 * "the model is thinking" from "the model's audio is playing"; both are PATIENT_SPEAKING.
 */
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

export function deriveTurnState(
  activeSession: Pick<ActiveSessionState, 'voiceConnectionState' | 'microphoneState' | 'isAILoading'>,
  micMuted: boolean,
): TurnState {
  switch (activeSession.voiceConnectionState) {
    case 'CONNECTING': return TurnState.CONNECTING
    case 'USER_PAUSED': return TurnState.USER_PAUSED
    case 'RECONNECTING': return TurnState.PAUSED
    case 'FAILED':
    case 'CLOSED': return TurnState.FAILED
    case 'READY':
      if (activeSession.microphoneState === 'STARTING') return TurnState.CONNECTING
      if (activeSession.microphoneState === 'UNAVAILABLE') return TurnState.MIC_UNAVAILABLE
      if (micMuted) return TurnState.MUTED
      if (activeSession.isAILoading) return TurnState.PATIENT_SPEAKING
      return TurnState.YOUR_TURN
  }
}

/** Kotlin `Regex.escape` (Pattern.quote) as a JS pattern fragment. */
const regexEscape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\\/-]/g, '\\$&')

/**
 * The stored session mode for a case started from a generic practice entry point.
 * `fieldEquals` is `Regex("\"key\"\\s*:\\s*\"expected\"", IGNORE_CASE).containsMatchIn(caseJson)`:
 * Java `\s` is ASCII whitespace and IGNORE_CASE folds ASCII only, which JS `i` (no `u`) matches
 * for these ASCII keys/values.
 */
export function modeForGenericPracticeCase(caseId: string, caseJson: string): string {
  const id = ktTrim(caseId).toLowerCase()
  if (id === 'custom_case' || id.startsWith('custom_')) return 'custom'
  if (id.startsWith('lounge_')) return 'lounge'
  const fieldEquals = (key: string, expected: string): boolean =>
    new RegExp(`"${regexEscape(key)}"[ \\t\\n\\x0B\\f\\r]*:[ \\t\\n\\x0B\\f\\r]*"${regexEscape(expected)}"`, 'i').test(caseJson)
  if (fieldEquals('encounter_type', 'follow_up')) return 'follow_up'
  if (fieldEquals('session_mode', 'team_communication')) return 'team_communication'
  // Nursing sessions get their own stored mode so History can filter them.
  if (fieldEquals('session_mode', 'nursing')) return 'nursing'
  // Korean CPX: Korean-speaking patient and Korean grader, stored apart from English sessions.
  if (fieldEquals('session_mode', KmleCpx.SESSION_MODE)) return KmleCpx.SESSION_MODE
  if (fieldEquals('system', 'presentation') || fieldEquals('eval_template', 'case_presentation')) return 'presentation'
  if (fieldEquals('system', 'lounge') || fieldEquals('eval_template', 'lounge')) return 'lounge'
  if (fieldEquals('id', 'custom_case')) return 'custom'
  return 'encounter'
}
