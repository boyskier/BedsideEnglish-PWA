// Port of voice/WsolaStretcher.kt — time-domain playback-rate change (WSOLA).
//
// Float semantics: every Kotlin `Float` value/operation is reproduced with Math.fround / Float32Array
// storage (float32 add/mul computed in double then rounded is exact-equivalent to JVM float math);
// every `Double` stays a JS number. `corr += a * b` multiplies two Floats (float32 product) and
// accumulates into a Double, exactly like the Kotlin.
import { concatBytes } from './support'

const f = Math.fround

/** Kotlin `Float.roundToInt()` (Math.round(float): ties toward +Infinity; NaN throws). */
function floatRoundToInt(x: number): number {
  if (Number.isNaN(x)) throw new Error('Cannot round NaN value.')
  return Math.round(x) | 0
}

/** Kotlin `Float.toInt()` (truncate, NaN -> 0, saturate). */
function floatToInt(x: number): number {
  if (Number.isNaN(x)) return 0
  if (x >= 2147483647) return 2147483647
  if (x <= -2147483648) return -2147483648
  return Math.trunc(x) | 0
}

function copyOf(arr: Float32Array, capacity: number): Float32Array {
  const out = new Float32Array(capacity)
  out.set(arr.subarray(0, Math.min(arr.length, capacity)))
  return out
}

export class WsolaStretcher {
  private readonly sampleRate: number
  private speed: number = f(1.0)
  private readonly hop: number
  private readonly frame: number
  private readonly tol: number

  // Pending input samples live in inBuffer[0 until inCount]; capacity beyond inCount is scratch.
  private inBuffer: Float32Array = new Float32Array(0)
  private inCount = 0

  // The previous frame's second half, cross-faded into the next one.
  private readonly tail: Float32Array
  private hasTail = false

  // Synthesis output for the current process() call, reused between calls.
  private outBuffer: Float32Array = new Float32Array(0)
  private outCount = 0

  private pos: number = f(0)
  private closed = false

  private readonly fadeUp: Float32Array
  private readonly fadeDown: Float32Array

  /** Amplitude at or below which a sample counts as the padding finish() fed itself. */
  readonly FINISH_SILENCE_FLOOR = 8

  constructor(sampleRate: number) {
    if (!(sampleRate > 0)) {
      const e = new Error(`Invalid audio sample rate: ${sampleRate}`)
      e.name = 'IllegalArgumentException'
      throw e
    }
    this.sampleRate = sampleRate
    this.hop = sampleRate < 8000 ? Math.max(8, Math.trunc(sampleRate * 0.005)) : Math.max(32, Math.trunc(sampleRate * 0.015))
    this.frame = 2 * this.hop
    this.tol = sampleRate < 8000 ? Math.max(4, Math.trunc(sampleRate * 0.0025)) : Math.max(16, Math.trunc(sampleRate * 0.0075))
    this.tail = new Float32Array(this.hop)
    this.fadeUp = new Float32Array(this.hop)
    this.fadeDown = new Float32Array(this.hop)
    const piF = f(Math.PI)
    for (let i = 0; i < this.hop; i++) {
      // i.toFloat() / (hop - 1).toFloat() * PI.toFloat()
      const ramp = f(f(f(i) / f(this.hop - 1)) * piF)
      // 0.5f - 0.5f * cos(ramp)   (kotlin.math.cos(Float) = Math.cos(double).toFloat())
      this.fadeUp[i] = f(0.5 - f(0.5 * f(Math.cos(ramp))))
      this.fadeDown[i] = f(1.0 - this.fadeUp[i])
    }
  }

  // Read-only geometry views for the golden exporter (ledger LOG-29c).
  hopForGolden(): number { return this.hop }
  frameForGolden(): number { return this.frame }
  tolForGolden(): number { return this.tol }

  setSpeed(newSpeed: number): void {
    // Float.coerceIn(0.5f, 2.5f): NaN passes through (neither comparison is true).
    const x = f(newSpeed)
    const clamped = x < f(0.5) ? f(0.5) : x > f(2.5) ? f(2.5) : x
    // Math.round(Float * 100.0f) is Math.round(float) -> Int (NaN -> 0); the Int / 100.0f is a Float.
    const scaled = f(clamped * f(100.0))
    const rounded = Number.isNaN(scaled) ? 0 : Math.round(scaled)
    this.speed = f(rounded / f(100.0))
  }

  getSpeed(): number { return this.speed }

  close(): void {
    this.closed = true
    this.reset()
    // Only on close is it worth handing the working memory back.
    this.inBuffer = new Float32Array(0)
    this.outBuffer = new Float32Array(0)
  }

  isClosed(): boolean { return this.closed }

  process(data: Uint8Array): Uint8Array {
    if (this.closed || data.length === 0) return new Uint8Array(0)

    if (Math.abs(f(this.speed - f(1.0))) < f(0.001)) {
      const leftover = this.drainPassthrough()
      return concatBytes(leftover, data)
    }

    const pairCount = Math.trunc(data.length / 2)
    if (pairCount === 0) return new Uint8Array(0)

    this.ensureInCapacity(this.inCount + pairCount)
    let idx = this.inCount
    const maxByteIdx = pairCount * 2
    for (let i = 0; i < maxByteIdx; i += 2) {
      const low = data[i] & 0xff
      const high = ((data[i + 1] << 24) >> 24) << 8
      this.inBuffer[idx++] = (((high | low) << 16) >> 16)
    }
    this.inCount += pairCount

    return this.runWsola()
  }

  private ensureInCapacity(required: number): void {
    if (this.inBuffer.length >= required) return
    let capacity = this.inBuffer.length === 0 ? Math.max(required, this.frame * 4) : this.inBuffer.length
    while (capacity < required) capacity *= 2
    this.inBuffer = copyOf(this.inBuffer, capacity)
  }

  private ensureOutCapacity(required: number): void {
    if (this.outBuffer.length >= required) return
    let capacity = this.outBuffer.length === 0 ? Math.max(required, this.hop * 8) : this.outBuffer.length
    while (capacity < required) capacity *= 2
    this.outBuffer = copyOf(this.outBuffer, capacity)
  }

  private drainPassthrough(): Uint8Array {
    let out: Uint8Array
    if (this.inCount > 0) {
      const start = floatToInt(this.pos)
      out = start >= 0 && start < this.inCount
        ? this.floatArrayToShortBytes(this.inBuffer, start, this.inCount - start)
        : new Uint8Array(0)
    } else {
      out = new Uint8Array(0)
    }
    this.reset()
    return out
  }

  reset(): void {
    this.inCount = 0
    this.outCount = 0
    this.hasTail = false
    this.pos = f(0)
  }

  finish(): Uint8Array {
    if (this.closed) return new Uint8Array(0)
    if (Math.abs(f(this.speed - f(1.0))) < f(0.001)) {
      return this.drainPassthrough()
    }
    // Future silence lets WSOLA emit the final speech frame.
    const padding = new Uint8Array(Math.trunc(this.sampleRate / 8) * 2) // ~125ms of silence
    const outBytes = this.process(padding)
    this.reset()
    return this.trimSyntheticPadding(outBytes)
  }

  /** Drop the padding [finish] just fed itself, keeping a ~10 ms tail (ledger LOG-38). */
  trimSyntheticPadding(pcm: Uint8Array): Uint8Array {
    const sampleCount = Math.trunc(pcm.length / 2)
    if (sampleCount === 0) return new Uint8Array(0)
    let lastActive = -1
    for (let index = 0; index < sampleCount; index++) {
      const low = pcm[index * 2] & 0xff
      const high = (pcm[index * 2 + 1] << 24) >> 24
      const sample = ((((high << 8) | low) << 16) >> 16)
      if (Math.abs(sample) > this.FINISH_SILENCE_FLOOR) lastActive = index
    }
    if (lastActive < 0) return new Uint8Array(0)
    const tail = Math.max(1, Math.trunc(this.sampleRate / 100))
    const end = Math.min(sampleCount, lastActive + tail)
    return pcm.slice(0, end * 2)
  }

  private runWsola(): Uint8Array {
    this.outCount = 0
    const hop = this.hop
    const frame = this.frame
    const tol = this.tol

    for (;;) {
      const base = floatRoundToInt(this.pos)

      if (!this.hasTail) {
        if (base + frame > this.inCount) break
        // Emit the frame's first half and keep its second half as the next cross-fade tail.
        this.appendOut(this.inBuffer, base, hop)
        this.tail.set(this.inBuffer.subarray(base + hop, base + hop + hop), 0)
        this.hasTail = true

        this.pos = f(this.pos + f(hop * this.speed))
        continue
      }

      let lo = base - tol
      const hi = base + frame + tol
      if (lo < 0) lo = 0
      if (hi > this.inCount) break

      let bestOffset = 0
      let maxCorr = -Number.MAX_VALUE

      const searchLen = hi - lo - frame
      if (searchLen > 0) {
        for (let offset = 0; offset <= searchLen; offset++) {
          let corr = 0.0
          const segStart = lo + offset
          for (let i = 0; i < hop; i++) {
            corr += f(this.inBuffer[segStart + i] * this.tail[i])
          }
          if (corr > maxCorr) {
            maxCorr = corr
            bestOffset = offset
          }
        }
      }

      const start = lo + bestOffset
      this.ensureOutCapacity(this.outCount + hop)
      for (let i = 0; i < hop; i++) {
        this.outBuffer[this.outCount + i] = f(f(this.tail[i] * this.fadeDown[i]) + f(this.inBuffer[start + i] * this.fadeUp[i]))
      }
      this.outCount += hop
      // Only after the cross-fade has consumed the old tail.
      this.tail.set(this.inBuffer.subarray(start + hop, start + hop + hop), 0)

      this.pos = f(this.pos + f(hop * this.speed))
    }

    let keepFrom = floatToInt(this.pos) - tol
    if (keepFrom > 0) {
      keepFrom = Math.min(keepFrom, this.inCount)
      const remain = this.inCount - keepFrom
      // Compacted in place — copyWithin handles the overlapping move like System.arraycopy.
      this.inBuffer.copyWithin(0, keepFrom, keepFrom + remain)
      this.inCount = remain
      this.pos = f(this.pos - keepFrom)
    }

    if (this.outCount === 0) return new Uint8Array(0)
    return this.floatArrayToShortBytes(this.outBuffer, 0, this.outCount)
  }

  private appendOut(source: Float32Array, sourceOffset: number, length: number): void {
    this.ensureOutCapacity(this.outCount + length)
    this.outBuffer.set(source.subarray(sourceOffset, sourceOffset + length), this.outCount)
    this.outCount += length
  }

  private floatArrayToShortBytes(arr: Float32Array, offset: number, length: number): Uint8Array {
    const out = new Uint8Array(length * 2)
    let idx = 0
    for (let n = 0; n < length; n++) {
      let v = floatToInt(arr[offset + n])
      if (v > 32767) v = 32767
      if (v < -32768) v = -32768
      const s = (v << 16) >> 16
      out[idx++] = s & 0xff
      out[idx++] = (s >> 8) & 0xff
    }
    return out
  }
}
