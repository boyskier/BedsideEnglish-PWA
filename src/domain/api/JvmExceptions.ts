// JVM exception classes the ported api/analysis code throws and catches by type.
//
// Not a Kotlin file: a helper owned by group G-api (candidate for promotion to src/lib/kt.ts).
// Kotlin code distinguishes failures with `is IOException`, `catch (e: CancellationException)`,
// `require(...)` (IllegalArgumentException) and `error(...)`/`check(...)` (IllegalStateException).
// These classes keep the same names so `instanceof` checks port one-to-one, and `javaName` keeps
// the fully-qualified class name that `Throwable.toString()` / `printStackTrace()` print.

/** java.lang.Exception. `message` is Kotlin's `Throwable.message` (null when constructed without one). */
export class JvmException extends Error {
  /** Kotlin `throwable.message` (nullable). JS `Error.message` is '' for a null message. */
  readonly kotlinMessage: string | null
  override readonly cause: unknown
  constructor(message?: string | null, cause?: unknown) {
    super(message ?? '')
    this.kotlinMessage = message ?? null
    this.cause = cause
    this.name = new.target.name
  }
  /** Fully-qualified Java class name (what `Throwable.toString()` prints). */
  get javaName(): string { return 'java.lang.Exception' }
}

/** java.lang.RuntimeException */
export class RuntimeException extends JvmException {
  override get javaName(): string { return 'java.lang.RuntimeException' }
}

/** java.lang.IllegalArgumentException — Kotlin `require(...)`. */
export class IllegalArgumentException extends RuntimeException {
  override get javaName(): string { return 'java.lang.IllegalArgumentException' }
}

/** java.lang.IllegalStateException — Kotlin `check(...)` / `error(...)`. */
export class IllegalStateException extends RuntimeException {
  override get javaName(): string { return 'java.lang.IllegalStateException' }
}

/** kotlin.NoSuchElementException (e.g. `List.first()` on an empty list). */
export class NoSuchElementException extends RuntimeException {
  override get javaName(): string { return 'java.util.NoSuchElementException' }
}

/** java.lang.ArrayIndexOutOfBoundsException (ByteArray index past the end). */
export class ArrayIndexOutOfBoundsException extends RuntimeException {
  override get javaName(): string { return 'java.lang.ArrayIndexOutOfBoundsException' }
}

/** Kotlin `ByteArray[i]` read: throws instead of JS `undefined` past the end. */
export function byteAt(bytes: Uint8Array, i: number): number {
  if (i < 0 || i >= bytes.length) throw new ArrayIndexOutOfBoundsException(`Index ${i} out of bounds for length ${bytes.length}`)
  return bytes[i]
}

/**
 * kotlinx.coroutines.CancellationException (java.util.concurrent.CancellationException). Every
 * Kotlin `catch (e: CancellationException) { throw e }` guard ports to `if (isCancellation(e)) throw e`.
 */
export class CancellationException extends IllegalStateException {
  override get javaName(): string { return 'java.util.concurrent.CancellationException' }
}

/** Kotlin's cancellation guard. A DOM/Node `AbortError` is the JS runtime's cancellation signal. */
export function isCancellation(e: unknown): boolean {
  return e instanceof CancellationException || (e instanceof Error && e.name === 'AbortError')
}

/** Kotlin `require(condition) { message }`. */
export function require(condition: boolean, message: () => string = () => 'Failed requirement.'): asserts condition {
  if (!condition) throw new IllegalArgumentException(message())
}

/** Kotlin `throwable.message` for any thrown value (null when absent). */
export function messageOf(e: unknown): string | null {
  if (e instanceof JvmException) return e.kotlinMessage
  if (e instanceof Error) return e.message
  return e == null ? null : String(e)
}
