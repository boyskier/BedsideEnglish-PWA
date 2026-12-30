// PWA-ONLY usage measurement (DRIFT_LOG 2026-11-14): why a practice session failed to start.
//
// `session_start_failed` carries only these enum values, never the error message, stack or key.
//   reason        mic_permission | connection | other
//   failure_kind  ApiFailureKind in lower case (authentication, quota, network, ...) when known
import { ApiFailureKind, ApiRequestException } from '@/domain/api/ApiError'
import { IOException } from '@/domain/api/HttpTransport'

export type SessionStartFailureReason = 'mic_permission' | 'connection' | 'other'

const MIC_ERROR_NAMES = new Set(['NotAllowedError', 'SecurityError', 'NotFoundError', 'NotReadableError', 'OverconstrainedError'])

export function sessionStartFailureParams(error: unknown): { reason: SessionStartFailureReason; failure_kind?: string } {
  if (error instanceof ApiRequestException) {
    return { reason: 'connection', failure_kind: error.kind.toLowerCase() }
  }
  const name = typeof error === 'object' && error !== null && 'name' in error ? String((error as { name: unknown }).name) : ''
  if (MIC_ERROR_NAMES.has(name)) return { reason: 'mic_permission' }
  if (error instanceof IOException || name === 'NetworkError' || (error instanceof TypeError && /fetch|network/i.test(error.message))) {
    return { reason: 'connection', failure_kind: ApiFailureKind.NETWORK.toLowerCase() }
  }
  return { reason: 'other' }
}
