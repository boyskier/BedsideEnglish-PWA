// The slice of kotlinx.coroutines the api/analysis ports observe: cooperative cancellation of a
// Job, cancellable `delay`, `withContext(Dispatchers.IO)`'s entry/exit cancellation checks, and
// `withTimeoutOrNull`.
//
// Not a Kotlin file: a helper owned by group G-api. The Kotlin services do blocking
// HttpURLConnection I/O inside `withContext(Dispatchers.IO)`, which a coroutine timeout cannot
// interrupt: the in-flight request runs to completion (or to its own socket timeout) and the
// cancellation is observed when withContext returns ("prompt cancellation"). `withIo` reproduces
// exactly that — it never aborts the transport call, it only checks the Job before and after it.
// Timers go through an injectable Scheduler so tests and the runtime can control the clock.

import { CancellationException } from './JvmExceptions'

export interface Scheduler {
  /** Run `fn` after `ms` milliseconds; returns a function that cancels the pending call. */
  schedule(ms: number, fn: () => void): () => void
}

/** Wall-clock scheduler (runtime default). */
export const REAL_SCHEDULER: Scheduler = {
  schedule(ms: number, fn: () => void): () => void {
    const handle = setTimeout(fn, ms)
    return () => clearTimeout(handle)
  },
}

/** kotlinx.coroutines.Job: cancellation state shared by one structured block of work. */
export class Job {
  private cause: CancellationException | null = null
  private readonly listeners = new Set<(cause: CancellationException) => void>()

  constructor(readonly parent: Job | null = null) {
    parent?.onCancel((c) => this.cancel(c))
  }

  get isActive(): boolean { return this.cause === null }

  cancel(cause: CancellationException = new CancellationException('Job was cancelled')): void {
    if (this.cause !== null) return
    this.cause = cause
    for (const l of [...this.listeners]) l(cause)
    this.listeners.clear()
  }

  /** Kotlin `ensureActive()`: throws the cancellation cause once cancelled. */
  ensureActive(): void {
    if (this.cause !== null) throw this.cause
  }

  /** Register a cancellation listener (called immediately if already cancelled). Returns an unregister function. */
  onCancel(listener: (cause: CancellationException) => void): () => void {
    if (this.cause !== null) { listener(this.cause); return () => {} }
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
}

/** Kotlin `delay(ms)`: returns immediately for ms <= 0, otherwise suspends and is cancellable. */
export function delay(ms: number, job: Job | null = null, scheduler: Scheduler = REAL_SCHEDULER): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  job?.ensureActive()
  return new Promise<void>((resolve, reject) => {
    let off: () => void = () => {}
    const cancelTimer = scheduler.schedule(ms, () => { off(); resolve() })
    if (job) off = job.onCancel((cause) => { cancelTimer(); reject(cause) })
  })
}

/**
 * `withContext(Dispatchers.IO) { block }` with prompt cancellation: the Job is checked on entry,
 * the block itself is never interrupted, and if the Job was cancelled meanwhile the caller sees
 * the CancellationException whatever the block produced (value or exception).
 */
export async function withIo<T>(job: Job | null, block: () => Promise<T>): Promise<T> {
  job?.ensureActive()
  let result: T
  try {
    result = await block()
  } catch (e) {
    job?.ensureActive()
    throw e
  }
  job?.ensureActive()
  return result
}

/** Marker cause for a timeout-triggered cancellation (kotlinx TimeoutCancellationException). */
export class TimeoutCancellationException extends CancellationException {
  override get javaName(): string { return 'kotlinx.coroutines.TimeoutCancellationException' }
}

/**
 * Kotlin `withTimeoutOrNull(ms) { block }`: runs `block` in a child Job that is cancelled when the
 * timer fires. Returns null when the block ends by that timeout (its own completion value is
 * discarded, as for any cancelled coroutine); any other exception propagates.
 */
export async function withTimeoutOrNull<T>(
  ms: number,
  block: (job: Job) => Promise<T>,
  scheduler: Scheduler = REAL_SCHEDULER,
  parent: Job | null = null,
): Promise<T | null> {
  if (ms <= 0) return null
  const job = new Job(parent)
  let timedOut = false
  const cancelTimer = scheduler.schedule(ms, () => {
    timedOut = true
    job.cancel(new TimeoutCancellationException(`Timed out waiting for ${ms} ms`))
  })
  try {
    const value = await block(job)
    if (timedOut) return null
    return value
  } catch (e) {
    if (timedOut && e instanceof CancellationException) return null
    throw e
  } finally {
    cancelTimer()
  }
}
