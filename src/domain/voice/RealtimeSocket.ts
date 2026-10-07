// Transport seam for the realtime voice clients (not a Kotlin file). GeminiLiveClient.kt and
// OpenAIRealtimeClient.kt drive OkHttp's WebSocket + WebSocketListener and coroutine timers; the
// ports drive these interfaces instead, so all protocol logic stays in the domain layer and the
// browser-runtime agent supplies a `WebSocket`-backed [RealtimeSocketFactory] and a real
// [TimerScheduler].
//
// Contract the runtime implementation must honor (it is what OkHttp guarantees the Kotlin code):
//  - `newWebSocket` returns immediately; listener callbacks are always delivered asynchronously,
//    never re-entrantly from inside `newWebSocket`, `send`, `close` or `cancel`.
//  - `send` returns false (and drops the frame) once the socket is closing/closed or failed.
//  - A server-initiated close is reported as `onClosing(code, reason)`; the client acks it with
//    `close(1000, null)`, after which `onClosed` may follow. A network error or `cancel()`
//    yields `onFailure`. A binary frame is decoded as UTF-8 and delivered to `onMessage`
//    (okio `ByteString.utf8()`; see `utf8Decode` in ./support).
//  - `upgradeTimeoutMillis` bounds only the HTTP/TLS upgrade (OkHttp `callTimeout`).

export interface RealtimeSocket {
  /** OkHttp `WebSocket.send(text)`: false when the frame could not be enqueued. */
  send(text: string): boolean
  /** OkHttp `WebSocket.close(code, reason)`: initiates a graceful close. */
  close(code: number, reason: string | null): boolean
  /** OkHttp `WebSocket.cancel()`: immediately and violently release the socket. */
  cancel(): void
}

export interface RealtimeSocketResponse {
  readonly code: number
  readonly message: string
}

export interface RealtimeSocketListener {
  onOpen(socket: RealtimeSocket): void
  onMessage(socket: RealtimeSocket, text: string): void
  onClosing(socket: RealtimeSocket, code: number, reason: string): void
  onClosed(socket: RealtimeSocket, code: number, reason: string): void
  onFailure(socket: RealtimeSocket, error: unknown, response: RealtimeSocketResponse | null): void
}

export interface RealtimeSocketRequest {
  readonly url: string
  /** Request headers in insertion order (e.g. OpenAI's Authorization / OpenAI-Beta). */
  readonly headers: ReadonlyArray<readonly [string, string]>
  /** OkHttp `callTimeout` for the upgrade, when the Kotlin client set one. */
  readonly upgradeTimeoutMillis?: number
}

export interface RealtimeSocketFactory {
  /** OkHttp `OkHttpClient.newWebSocket(request, listener)`. May throw synchronously. */
  newWebSocket(request: RealtimeSocketRequest, listener: RealtimeSocketListener): RealtimeSocket
}

export interface TimerHandle {
  cancel(): void
}

/** Coroutine `delay` + `launch` for the setup watchdog. */
export interface TimerScheduler {
  schedule(delayMillis: number, task: () => void): TimerHandle
}

export const realTimerScheduler: TimerScheduler = {
  schedule(delayMillis: number, task: () => void): TimerHandle {
    const id = setTimeout(task, delayMillis)
    return { cancel: () => clearTimeout(id) }
  },
}

/** `Throwable.message ?: javaClass.simpleName` for an unknown thrown value. */
export function throwableReason(error: unknown): string {
  if (error instanceof Error) return error.message.length > 0 ? error.message : error.name
  if (error == null) return 'Throwable'
  return String(error)
}
