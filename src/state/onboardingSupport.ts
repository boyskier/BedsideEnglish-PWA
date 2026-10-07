// Small helpers for the ONB section of MainViewModel (kept out of the class so the per-area
// section only holds members). Not a Kotlin file.
import type { Job } from '@/domain/api/KtCoroutines'
import type { ProviderVerificationResult } from '@/domain/api/ModelsFetcher'

/** `ModelsFetcher.verifyAndFetchModels(provider, key)` run inside the verification Job. */
export interface ProviderKeyVerifier {
  verifyAndFetchModels(provider: string, key: string, job: Job): Promise<ProviderVerificationResult>
}

/** MainViewModel.kt:640 / :1478 — `coerceIn(0, 2)` of the wizard checkpoint. */
export function clampOnboardingStep(step: number): number {
  return Math.min(2, Math.max(0, Math.trunc(step)))
}
