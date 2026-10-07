// VoiceManager.kt:1696-1733 and VoiceSessionSafety.kt reconnect constants.
// The caller owns the transport and clock; these functions decide retry timing and copy.
import { VoiceSessionSafety } from './VoiceSessionSafety'

export function delayBeforeReconnectAttempt(attempt: number): number {
  let delay = VoiceSessionSafety.RECONNECT_BASE_DELAY_MILLIS
  for (let remaining = Math.max(0, attempt - 1); remaining > 0; remaining--) {
    delay = Math.min(delay * 2, VoiceSessionSafety.RECONNECT_MAX_DELAY_MILLIS)
  }
  return delay
}

export function reconnectBackoffSchedule(): number[] {
  return Array.from(
    { length: VoiceSessionSafety.RECONNECT_MAX_ATTEMPTS },
    (_, index) => delayBeforeReconnectAttempt(index + 1),
  )
}

export function reconnectAttemptStatus(attempt: number): string {
  return `Connection lost — your transcript is safe. Retrying… (attempt ${attempt} of ${VoiceSessionSafety.RECONNECT_MAX_ATTEMPTS})`
}

export function reconnectExhaustedStatus(): string {
  return `Couldn't reconnect after ${VoiceSessionSafety.RECONNECT_MAX_ATTEMPTS} attempts. Your transcript is saved — end the session to analyze what you have.`
}

export function shouldRetryConnection(running: boolean, normalClosure: boolean, attempt: number): boolean {
  return running && !normalClosure && attempt < VoiceSessionSafety.RECONNECT_MAX_ATTEMPTS
}
