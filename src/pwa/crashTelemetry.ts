// MainActivity.installCrashTelemetry for the browser: `window.onerror` / `unhandledrejection` are
// counted as Telemetry.trackError("uncaught", …) inside try/catch, and never cancel the platform's
// own error reporting (SHELL_NAVIGATION.md §8 "Crash telemetry → web").
import { Telemetry } from '@/domain/analysis/Telemetry'

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(typeof value === 'string' ? value : String(value))
}

export function installCrashTelemetry(target: EventTarget = window): () => void {
  const report = (value: unknown) => {
    try {
      console.error('Uncaught exception', value)
      Telemetry.trackError('uncaught', asError(value))
    } catch {
      // telemetry/logging must never block the error from being reported normally
    }
  }
  const onError = (e: Event) => report((e as ErrorEvent).error ?? (e as ErrorEvent).message)
  const onRejection = (e: Event) => report((e as PromiseRejectionEvent).reason)
  target.addEventListener('error', onError)
  target.addEventListener('unhandledrejection', onRejection)
  return () => {
    target.removeEventListener('error', onError)
    target.removeEventListener('unhandledrejection', onRejection)
  }
}
