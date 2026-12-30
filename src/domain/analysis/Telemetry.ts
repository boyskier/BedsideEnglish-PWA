// Port of analysis/Telemetry.kt — anonymous, explicit opt-in usage telemetry.
//
// Privacy contract (unchanged): only a fixed event name plus small scalar properties chosen at the
// call site; never audio, transcripts, feedback text, API keys, names or free text.
// Silent unless ALL hold: endpoint AND key configured, consent == "granted", not dev mode.
//
// Android-only pieces are injected through `TelemetryPlatform`:
//  - HttpURLConnection POST            -> `transport` (api/HttpTransport via HttpConnection)
//  - UUID.randomUUID()                 -> `randomUuid()`
//  - Locale.getDefault().country       -> `defaultCountry()`
//  - java.util.Date() (isoNow)         -> `nowMs()`
//  - Throwable.stackTrace / javaClass  -> `errorLocation(exc)` / `exc.name`
// The coroutine `Channel(capacity = 200)` + worker is a small bounded channel + async drain loop
// with the same semantics: `trySend` hands straight to a waiting worker, otherwise buffers up to
// 200 items and drops the rest; a `null` sentinel ends the worker.

import { HttpConnection } from '@/domain/api/HttpConnection'
import { NO_NETWORK_TRANSPORT, type HttpTransport } from '@/domain/api/HttpTransport'
import { utf8Encode } from '@/domain/api/JvmBytes'
import { JSONObject } from '@/lib/orgjson'
import { trackUsageEvent } from '@/pwa/usageAnalytics'

/** Telemetry.kt:35 */
export const TelemetryConfig = {
  // Empty by default: a hard no-op until the maintainer fills these in for public release.
  endpoint: '',
  apiKey: '',
  DEFAULT_CONSENT: 'denied' as const,
  APP_VERSION: '1.0.0' as const,
}

export interface TelemetryPlatform {
  /** Carries the HttpURLConnection POST (api/HttpTransport). */
  transport: HttpTransport
  /** `UUID.randomUUID().toString()` (dashed form; the caller strips the dashes). */
  randomUuid(): string
  /** `Locale.getDefault().country` ("" when unknown). */
  defaultCountry(): string
  /** Wall clock in epoch millis. */
  nowMs(): number
  /** "File:line" of the first app frame of `exc`'s stack, or of its first frame; null if none. */
  errorLocation(exc: Error): string | null
  /** The `os` common property (Kotlin hard-codes "android"). */
  osFamily: string
}

function defaultErrorLocation(exc: Error): string | null {
  const lines = (exc.stack ?? '').split('\n').slice(1)
  const frames = lines.map((l) => /([^/\\\s()]+):(\d+):\d+\)?\s*$/.exec(l)).filter((m): m is RegExpExecArray => m !== null)
  const app = frames.find((m) => !m[1].includes('node_modules'))
  const f = app ?? frames[0]
  return f ? `${f[1]}:${f[2]}` : null
}

export const defaultTelemetryPlatform: TelemetryPlatform = {
  transport: NO_NETWORK_TRANSPORT,
  randomUuid: () => globalThis.crypto.randomUUID(),
  defaultCountry: () => {
    const lang = typeof navigator !== 'undefined' ? navigator.language : ''
    const region = /^[a-zA-Z]{2,3}[-_]([a-zA-Z]{2}|\d{3})\b/.exec(lang)
    return region ? region[1].toUpperCase() : ''
  },
  nowMs: () => Date.now(),
  errorLocation: defaultErrorLocation,
  osFamily: 'android',
}

/** kotlinx.coroutines Channel<T>(capacity) subset used by the telemetry worker. */
class BoundedChannel<T> {
  private readonly buffer: T[] = []
  private waiter: ((v: T) => void) | null = null
  constructor(private readonly capacity: number) {}

  trySend(v: T): boolean {
    if (this.waiter !== null) {
      const w = this.waiter
      this.waiter = null
      w(v)
      return true
    }
    if (this.buffer.length >= this.capacity) return false
    this.buffer.push(v)
    return true
  }

  receive(): Promise<T> {
    if (this.buffer.length > 0) return Promise.resolve(this.buffer.shift() as T)
    return new Promise<T>((resolve) => { this.waiter = resolve })
  }
}

/** Telemetry.kt:165 — `item` JSONObject {event, properties, timestamp}. */
type TelemetryItem = JSONObject

const QUEUE_MAX = 200
const SEND_TIMEOUT_MS = 5000
// A crash loop must not turn into an event flood — cap error events per run.
const ERROR_EVENT_CAP = 10

class TelemetryImpl {
  private errorsSent = 0
  private getSetting: ((key: string, def: string) => string) | null = null
  private setSetting: ((key: string, value: string) => void) | null = null
  private anonId = ''
  private dev = false
  private channel: BoundedChannel<TelemetryItem | null> | null = null
  platform: TelemetryPlatform = defaultTelemetryPlatform

  /** Telemetry.kt:64 — wire settings access and the anonymous install id. */
  init(
    getSetting: (key: string, def: string) => string,
    setSetting: (key: string, value: string) => void,
    devMode = false,
  ): void {
    this.getSetting = getSetting
    this.setSetting = setSetting
    this.dev = devMode

    let aid: string
    try {
      aid = getSetting('telemetry_anon_id', '')
    } catch {
      aid = ''
    }
    if (aid.length === 0) {
      aid = this.platform.randomUuid().replaceAll('-', '')
      try {
        setSetting('telemetry_anon_id', aid)
      } catch {
        // ignore
      }
    }
    this.anonId = aid
  }

  /** Telemetry.kt:90 */
  isConfigured(): boolean {
    return TelemetryConfig.endpoint.length > 0 && TelemetryConfig.apiKey.length > 0
  }

  /** Telemetry.kt:92 */
  isConsented(): boolean {
    let consent: string
    try {
      consent = this.getSetting?.('telemetry_consent', '') ?? ''
    } catch {
      consent = ''
    }
    if (consent.length === 0) consent = TelemetryConfig.DEFAULT_CONSENT
    return consent === 'granted'
  }

  /** Telemetry.kt:103 */
  setConsent(granted: boolean): void {
    try {
      this.setSetting?.('telemetry_consent', granted ? 'granted' : 'denied')
    } catch {
      // ignore
    }
  }

  /** Telemetry.kt:111 */
  private active(): boolean {
    return !this.dev && this.isConfigured() && this.isConsented()
  }

  /** Telemetry.kt:114 — coarse region code from the OS locale, never an IP lookup. */
  private countryFromLocale(): string {
    try {
      const c = this.platform.defaultCountry()
      return c.length > 0 ? c : ''
    } catch {
      return ''
    }
  }

  /** Telemetry.kt:122 */
  private commonProps(): [string, unknown][] {
    let native: string
    try {
      native = this.getSetting?.('native_language', '') ?? ''
    } catch {
      native = ''
    }
    let ui: string
    try {
      const raw = this.getSetting?.('ui_language', '') ?? ''
      ui = raw.length > 0 ? raw : native.length > 0 ? native : 'en'
    } catch {
      ui = 'en'
    }
    return [
      ['app_version', TelemetryConfig.APP_VERSION],
      ['os', this.platform.osFamily],
      ['ui_language', ui],
      ['native_language', native],
      ['country', this.countryFromLocale()],
    ]
  }

  /** Telemetry.kt:142 */
  private ensureWorker(): void {
    if (this.channel !== null) return
    const ch = new BoundedChannel<TelemetryItem | null>(QUEUE_MAX)
    this.channel = ch
    void this.runWorker(ch)
  }

  /** Telemetry.kt:156 — record one event; no-op unless telemetry is fully active. */
  track(event: string, props: ReadonlyMap<string, unknown> | Readonly<Record<string, unknown>> = new Map()): void {
    try {
      const entries = props instanceof Map ? [...props.entries()] : Object.entries(props)
      const plainProps: Record<string, unknown> = {}
      for (const [k, v] of entries) {
        if (v !== null && v !== undefined) plainProps[k] = v
      }
      if (typeof window !== 'undefined') {
        trackUsageEvent(event, plainProps, window)
      }
      if (!this.active()) return
      this.ensureWorker()
      const merged = new JSONObject()
      for (const [k, v] of this.commonProps()) merged.put(k, v)
      for (const [k, v] of entries) {
        if (v !== null && v !== undefined) merged.put(k, v)
      }
      const item = new JSONObject()
      item.put('event', event)
      item.put('properties', merged)
      item.put('timestamp', this.isoNow())
      const sent = this.channel?.trySend(item) ?? false
      if (!sent) {
        // sustained offline — drop rather than grow memory
      }
    } catch {
      // telemetry must never affect the app
    }
  }

  /**
   * Telemetry.kt:183 — report THAT an error happened, never what it said: only the exception
   * class name, a caller-chosen label and a best-effort file:line location.
   */
  trackError(where: string, exc: Error): void {
    try {
      if (this.errorsSent >= ERROR_EVENT_CAP) return
      this.errorsSent++
      const location = this.platform.errorLocation(exc)
      this.track('app_error', new Map<string, unknown>([
        ['where', where.slice(0, 40)],
        ['exc_type', exc.name || exc.constructor.name],
        ['location', location ?? ''],
      ]))
    } catch {
      // telemetry must never affect the app
    }
  }

  /**
   * Telemetry.kt:203 — best-effort drain on shutdown. The Kotlin enqueues the stop sentinel and its
   * `withTimeoutOrNull` wraps an empty block, so it returns without waiting; so does this.
   */
  async flush(_timeoutMs = 2000): Promise<void> {
    const ch = this.channel
    if (ch === null) return
    try {
      ch.trySend(null)
    } catch {
      return
    }
  }

  /** Telemetry.kt:215 */
  private async runWorker(ch: BoundedChannel<TelemetryItem | null>): Promise<void> {
    for (;;) {
      const item = await ch.receive()
      if (item === null) break
      try {
        await this.send(item)
      } catch {
        // ignore
      }
    }
  }

  /** Telemetry.kt:226 */
  private async send(item: TelemetryItem): Promise<void> {
    const body = new JSONObject()
    body.put('api_key', TelemetryConfig.apiKey)
    body.put('event', item.getString('event'))
    body.put('distinct_id', this.anonId.length > 0 ? this.anonId : 'anonymous')
    body.put('properties', item.getJSONObject('properties'))
    body.put('timestamp', item.getString('timestamp'))
    const conn = new HttpConnection(this.platform.transport, TelemetryConfig.endpoint)
    conn.requestMethod = 'POST'
    conn.setRequestProperty('Content-Type', 'application/json')
    conn.connectTimeout = SEND_TIMEOUT_MS
    conn.readTimeout = SEND_TIMEOUT_MS
    try {
      // OutputStreamWriter(conn.outputStream) uses the platform charset (UTF-8 on Android).
      conn.write(utf8Encode(body.toString()))
      await conn.inputBytes()
    } finally {
      conn.disconnect()
    }
  }

  /** Telemetry.kt:248 — "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'" in UTC. */
  private isoNow(): string {
    return new Date(this.platform.nowMs()).toISOString()
  }

  /** Telemetry.kt:255 — test helper: clear all module state. */
  resetForTests(): void {
    this.channel = null
    this.getSetting = null
    this.setSetting = null
    this.anonId = ''
    this.dev = false
    this.errorsSent = 0
  }

  /** Test/diagnostic view of the error cap counter (Kotlin tests read it via behaviour only). */
  get errorEventsCounted(): number {
    return this.errorsSent
  }
}

/** Telemetry.kt:44 — process-wide `object Telemetry`. */
export const Telemetry = new TelemetryImpl()
