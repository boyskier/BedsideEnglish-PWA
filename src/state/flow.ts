// Minimal StateFlow / SharedFlow replacements for the ported ViewModel. Framework-free so
// store logic stays testable in node; React reads them through useFlow (src/state/useFlow.ts).

export type Unsubscribe = () => void

export interface StateFlow<T> {
  readonly value: T
  subscribe(listener: (value: T) => void): Unsubscribe
}

/** Kotlin MutableStateFlow: conflated, emits only when the value changes (Object.is / equals). */
export class MutableStateFlow<T> implements StateFlow<T> {
  private listeners = new Set<(value: T) => void>()
  constructor(private current: T, private readonly equals: (a: T, b: T) => boolean = Object.is) {}

  get value(): T { return this.current }
  set value(next: T) {
    if (this.equals(this.current, next)) return
    this.current = next
    for (const l of [...this.listeners]) l(next)
  }

  /** Kotlin `update { }` — atomic in a single-threaded JS runtime. */
  update(fn: (value: T) => T): void { this.value = fn(this.current) }

  compareAndSet(expect: T, next: T): boolean {
    if (!this.equals(this.current, expect)) return false
    this.value = next
    return true
  }

  subscribe(listener: (value: T) => void): Unsubscribe {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  asStateFlow(): StateFlow<T> { return this }
}

/** Kotlin MutableSharedFlow(extraBufferCapacity) for one-shot UI events (snackbars, navigation). */
export class MutableSharedFlow<T> {
  private listeners = new Set<(value: T) => void>()
  private buffer: T[] = []
  constructor(private readonly replayWhenNoCollector = true, private readonly capacity = 64) {}

  tryEmit(value: T): boolean {
    if (this.listeners.size === 0) {
      if (!this.replayWhenNoCollector) return false
      if (this.buffer.length >= this.capacity) this.buffer.shift()
      this.buffer.push(value)
      return true
    }
    for (const l of [...this.listeners]) l(value)
    return true
  }

  emit(value: T): Promise<void> { this.tryEmit(value); return Promise.resolve() }

  subscribe(listener: (value: T) => void): Unsubscribe {
    this.listeners.add(listener)
    const pending = this.buffer
    this.buffer = []
    for (const v of pending) listener(v)
    return () => { this.listeners.delete(listener) }
  }
}

/** Derived StateFlow (Kotlin `combine(...).stateIn(...)` / `map { }.stateIn(...)`). */
export function derived<T>(sources: StateFlow<unknown>[], compute: () => T, equals: (a: T, b: T) => boolean = Object.is): StateFlow<T> {
  const out = new MutableStateFlow<T>(compute(), equals)
  let subscribed = 0
  let unsubs: Unsubscribe[] = []
  return {
    get value() { return subscribed > 0 ? out.value : compute() },
    subscribe(listener) {
      if (subscribed++ === 0) {
        out.value = compute()
        unsubs = sources.map((s) => s.subscribe(() => { out.value = compute() }))
      }
      const off = out.subscribe(listener)
      return () => {
        off()
        if (--subscribed === 0) { unsubs.forEach((u) => u()); unsubs = [] }
      }
    },
  }
}

/** Structured-concurrency stand-in for viewModelScope: cancel all in-flight jobs on clear(). */
export class Scope {
  private controllers = new Set<AbortController>()
  private cleared = false

  launch(block: (signal: AbortSignal) => Promise<unknown> | unknown): Job {
    const ac = new AbortController()
    if (this.cleared) ac.abort()
    this.controllers.add(ac)
    const promise = (async () => {
      try { await block(ac.signal) } catch (e) {
        if (!(e instanceof CancellationError) && !ac.signal.aborted) throw e
      } finally { this.controllers.delete(ac) }
    })()
    const controllers = this.controllers
    return {
      cancel: () => ac.abort(),
      get isActive() { return !ac.signal.aborted && controllers.has(ac) },
      join: () => promise.catch(() => {}),
    }
  }

  clear(): void {
    this.cleared = true
    for (const c of this.controllers) c.abort()
    this.controllers.clear()
  }
}

export interface Job {
  cancel(): void
  readonly isActive: boolean
  join(): Promise<void>
}

export class CancellationError extends Error {
  constructor(message = 'Job was cancelled') { super(message); this.name = 'CancellationError' }
}

/** Throw if the job's signal was aborted (Kotlin ensureActive()). */
export function ensureActive(signal: AbortSignal): void {
  if (signal.aborted) throw new CancellationError()
}

/** Cancellable delay (kotlinx.coroutines.delay). */
export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new CancellationError()); return }
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    const onAbort = () => { clearTimeout(t); reject(new CancellationError()) }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
