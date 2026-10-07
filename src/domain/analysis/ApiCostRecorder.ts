// Port of analysis/ApiCostRecorder.kt — durable ledger for billable API calls that are not the
// main session analysis or the Live socket.
//
// ApiCostRecorder.initialize  ApiCostRecorder.kt:19 -> ApiCostRecorder.initialize(sink, clock?)
// ApiCostRecorder.record      ApiCostRecorder.kt:27 -> ApiCostRecorder.record(...)
//
// Android binds a Room AppDatabase from a Context; the PWA injects the one DAO method this object
// uses (`insertApiUsageEvent`) and the wall clock. Like the Kotlin singleton, `record` is a no-op
// until `initialize` has run, and the insert is fire-and-forget on a supervisor scope.

import { apiUsageEventEntity, type ApiUsageEventEntity } from '@/domain/db/Entities'

/** The AppDao method ApiCostRecorder calls. */
export interface ApiUsageEventSink {
  insertApiUsageEvent(event: ApiUsageEventEntity): Promise<unknown>
}

let database: ApiUsageEventSink | null = null
let clock: () => number = () => Date.now()
let uncaught: (e: unknown) => void = (e) => { queueMicrotask(() => { throw e }) }
const pending = new Set<Promise<unknown>>()

/** SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US).format(Date()) in the device time zone. */
function formatLocalTimestamp(ms: number): string {
  const d = new Date(ms)
  const p = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${p(d.getFullYear(), 4)}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

const coerceAtLeast = (v: number, min: number): number => (v < min ? min : v)

export const ApiCostRecorder = {
  /**
   * Kotlin `initialize(context)` binds the database once (first call wins). `now` and
   * `onUncaughtError` are PWA injection points (wall clock; where a failed insert goes — on
   * Android an exception in the supervisor scope reaches the uncaught-exception handler).
   */
  initialize(sink: ApiUsageEventSink, now?: () => number, onUncaughtError?: (e: unknown) => void): void {
    if (database === null) {
      database = sink
      if (now) clock = now
      if (onUncaughtError) uncaught = onUncaughtError
    }
  },

  record(
    provider: string,
    model: string,
    operation: string,
    inputTokens: number,
    outputTokens: number,
    costUsd: number,
    estimated: boolean,
  ): void {
    const db = database
    if (db === null) return
    const job = Promise.resolve().then(() => db.insertApiUsageEvent(
      apiUsageEventEntity({
        createdAt: formatLocalTimestamp(clock()),
        provider,
        model,
        operation,
        inputTokens: coerceAtLeast(inputTokens, 0),
        outputTokens: coerceAtLeast(outputTokens, 0),
        costUsd: coerceAtLeast(costUsd, 0.0),
        estimated,
      }),
    )).catch((e) => uncaught(e))
    pending.add(job)
    void job.finally(() => pending.delete(job))
  },

  /** Test/runtime hook: wait for the fire-and-forget inserts launched so far. */
  async awaitPending(): Promise<void> {
    await Promise.all([...pending])
  },

  /** Test hook: forget the bound database (the Kotlin singleton lives for the process). */
  resetForTests(): void {
    database = null
    clock = () => Date.now()
    uncaught = (e) => { queueMicrotask(() => { throw e }) }
    pending.clear()
  },
}
