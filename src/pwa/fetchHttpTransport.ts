// The browser HttpTransport behind the ported provider services (GeminiService, OpenAIService,
// ClaudeService, AzureSpeechService, ModelsFetcher).
//
// It calls the provider's official API directly with the learner's own key, exactly as the Android
// app does and as the Preferences screen promises ("it goes straight from this device to the
// provider's official API only"); the live voice socket already works this way. A same-origin
// gateway (docs/API_SECURITY.md §2, ADR-07/ADR-13, still OPEN) can replace it later by installing a
// different transport — the services do not change.
//
// HttpURLConnection semantics reproduced (see HttpTransport.ts): the final status after redirects,
// IOException subclasses for connection failures, a null body when an error response has none.
import {
  IOException, SocketTimeoutException, UnknownHostException, type HttpRequest, type HttpResponse, type HttpTransport,
} from '@/domain/api/HttpTransport'

/** Hosts the app talks to; anything else is refused rather than sent a key. */
const ALLOWED_HOSTS: readonly RegExp[] = [
  /^generativelanguage\.googleapis\.com$/,
  /^api\.openai\.com$/,
  /^api\.anthropic\.com$/,
  /^[a-z0-9-]+\.stt\.speech\.microsoft\.com$/,
  /^[a-z0-9-]+\.api\.cognitive\.microsoft\.com$/,
]

/** Anthropic only answers a browser's cross-origin call when this header is present. */
const ANTHROPIC_BROWSER_HEADER = 'anthropic-dangerous-direct-browser-access'

export interface FetchTransportOptions {
  fetch?: typeof fetch
  isOnline?: () => boolean
  setTimeout?: (fn: () => void, ms: number) => unknown
  clearTimeout?: (handle: unknown) => void
}

export function fetchHttpTransport(options: FetchTransportOptions = {}): HttpTransport {
  const doFetch = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init))
  const isOnline = options.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false))
  const startTimer = options.setTimeout ?? ((fn, ms) => setTimeout(fn, ms))
  const stopTimer = options.clearTimeout ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>))

  return {
    async execute(request: HttpRequest): Promise<HttpResponse> {
      let url: URL
      try { url = new URL(request.url) } catch { throw new IOException(`Malformed URL for ${request.method} request`) }
      if (url.protocol !== 'https:' || !ALLOWED_HOSTS.some((host) => host.test(url.hostname))) {
        throw new IOException(`Refusing to call an unknown host: ${url.hostname}`)
      }
      const headers = new Headers()
      for (const [name, value] of request.headers) headers.set(name, value)
      if (url.hostname === 'api.anthropic.com') headers.set(ANTHROPIC_BROWSER_HEADER, 'true')

      // Java's 0 = no timeout. fetch has no separate connect phase, so the two limits add up.
      const limit = request.connectTimeoutMs > 0 && request.readTimeoutMs > 0 ? request.connectTimeoutMs + request.readTimeoutMs
        : Math.max(request.connectTimeoutMs, request.readTimeoutMs)
      const controller = new AbortController()
      let timedOut = false
      const timer = limit > 0 ? startTimer(() => { timedOut = true; controller.abort() }, limit) : null
      try {
        const response = await doFetch(url.toString(), {
          method: request.method,
          headers,
          body: request.body == null ? undefined : new Uint8Array(request.body),
          signal: controller.signal,
          redirect: 'follow',
          credentials: 'omit',
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
        })
        const bytes = new Uint8Array(await response.arrayBuffer())
        const responseHeaders = new Map<string, string>()
        response.headers.forEach((value, name) => responseHeaders.set(name.toLowerCase(), value))
        // HttpURLConnection.errorStream is null when an error response carries no body.
        const body = response.status >= 400 && bytes.length === 0 ? null : bytes
        return { status: response.status, headers: responseHeaders, body }
      } catch (error) {
        if (timedOut) throw new SocketTimeoutException('timeout')
        if (!isOnline()) throw new UnknownHostException(`Unable to resolve host "${url.hostname}": No address associated with hostname`)
        // The message never includes the request (it could carry a key in a query string).
        throw new IOException(`Request to ${url.hostname} failed`, error)
      } finally {
        if (timer != null) stopTimer(timer)
      }
    },
  }
}
