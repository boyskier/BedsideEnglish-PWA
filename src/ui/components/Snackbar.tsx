// Material3 SnackbarHostState + SnackbarHost. Like Compose, `showSnackbar` suspends (here: a
// Promise) until the snackbar is dismissed or its action is performed, and snackbars are shown
// one at a time in FIFO order. The host is a polite live region so the message is announced once.
import { useEffect, useState } from 'react'
import { Icon } from '../icons/Icon'

export type SnackbarDuration = 'Short' | 'Long' | 'Indefinite'
export type SnackbarResult = 'Dismissed' | 'ActionPerformed'

/** SnackbarDuration.toMillis for accessibility-less devices (Material3 SnackbarHost). */
export const SNACKBAR_DURATION_MS: Record<SnackbarDuration, number> = {
  Short: 4000,
  Long: 10000,
  Indefinite: Number.POSITIVE_INFINITY,
}

export interface SnackbarVisuals {
  message: string
  actionLabel?: string
  withDismissAction?: boolean
  duration?: SnackbarDuration
}

export interface SnackbarData {
  id: number
  visuals: Required<Pick<SnackbarVisuals, 'message' | 'withDismissAction' | 'duration'>> & { actionLabel?: string }
  performAction(): void
  dismiss(): void
}

type Listener = (current: SnackbarData | null) => void

export class SnackbarHostState {
  private queue: Array<{ data: SnackbarData }> = []
  private current: SnackbarData | null = null
  private listeners = new Set<Listener>()
  private nextId = 1

  get currentSnackbarData(): SnackbarData | null { return this.current }

  subscribe(l: Listener): () => void {
    this.listeners.add(l)
    return () => { this.listeners.delete(l) }
  }

  showSnackbar(visuals: SnackbarVisuals | string): Promise<SnackbarResult> {
    const v = typeof visuals === 'string' ? { message: visuals } : visuals
    return new Promise<SnackbarResult>((resolve) => {
      let settled = false
      const settle = (r: SnackbarResult) => {
        if (settled) return
        settled = true
        resolve(r)
        if (this.current === data) {
          this.current = null
          this.advance()
        } else {
          this.queue = this.queue.filter((q) => q.data !== data)
        }
      }
      const data: SnackbarData = {
        id: this.nextId++,
        visuals: {
          message: v.message,
          actionLabel: v.actionLabel,
          withDismissAction: v.withDismissAction ?? false,
          // Compose default: Short without an action, Indefinite with one.
          duration: v.duration ?? (v.actionLabel ? 'Indefinite' : 'Short'),
        },
        performAction: () => settle('ActionPerformed'),
        dismiss: () => settle('Dismissed'),
      }
      this.queue.push({ data })
      if (!this.current) this.advance()
    })
  }

  private advance() {
    const next = this.queue.shift()
    this.current = next ? next.data : null
    for (const l of [...this.listeners]) l(this.current)
  }
}

export interface SnackbarHostProps {
  hostState: SnackbarHostState
  className?: string
  /** Accessible name of the dismiss action (Material3 `Strings.SnackbarDismiss`). */
  dismissLabel?: string
}

export function SnackbarHost({ hostState, className, dismissLabel = 'Dismiss' }: SnackbarHostProps) {
  const [data, setData] = useState<SnackbarData | null>(hostState.currentSnackbarData)
  useEffect(() => {
    setData(hostState.currentSnackbarData)
    return hostState.subscribe(setData)
  }, [hostState])
  useEffect(() => {
    if (!data) return
    const ms = SNACKBAR_DURATION_MS[data.visuals.duration]
    if (!Number.isFinite(ms)) return
    const t = setTimeout(() => data.dismiss(), ms)
    return () => clearTimeout(t)
  }, [data])
  return (
    <div className={['md-snackbar-host', className ?? ''].filter(Boolean).join(' ')} role="status" aria-live="polite" aria-atomic="true">
      {data && (
        <div className="md-snackbar" key={data.id}>
          <span className="md-snackbar__message type-body-medium">{data.visuals.message}</span>
          {data.visuals.actionLabel && (
            <button type="button" className="md-snackbar__action type-label-large" onClick={() => data.performAction()}>
              {data.visuals.actionLabel}
            </button>
          )}
          {data.visuals.withDismissAction && (
            <button type="button" className="md-snackbar__dismiss" aria-label={dismissLabel} onClick={() => data.dismiss()}>
              <Icon name="Close" contentDescription={null} />
            </button>
          )}
        </div>
      )}
    </div>
  )
}
