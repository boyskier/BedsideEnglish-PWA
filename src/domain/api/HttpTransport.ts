// Injected HTTP transport replacing java.net.HttpURLConnection for the ported provider services
// (GeminiService, ClaudeService, OpenAIService, AzureSpeechService, ModelsFetcher).
//
// Not a Kotlin file: the seam group G-api owns. Domain code builds the exact request the Kotlin
// code built (method, URL, headers in the order Kotlin set them, UTF-8 body bytes, connect/read
// timeouts) and parses the response exactly as Kotlin did. How the bytes reach the provider is the
// transport's business: a browser implementation may call the provider directly (where CORS
// allows) or go through the same-origin gateway (docs/API_SECURITY.md, docs/ADR.md ADR-06/13).
// Domain code never imports fetch/DOM itself.
//
// HttpURLConnection semantics the services rely on, which a transport must reproduce:
//  - `responseCode` is the final status after following same-protocol redirects.
//  - A connection/DNS/TLS/read failure throws an IOException subclass below (never a status).
//    A timeout throws SocketTimeoutException; DNS failure throws UnknownHostException.
//  - For a status >= 400, `errorStream` may be absent: report `body: null` in that case. The
//    services substitute their own "No error details available"/"Unknown Error" text for it.
//  - Cancellation (AbortSignal) surfaces as CancellationException or a DOM `AbortError`.

import { JvmException } from './JvmExceptions'

export type HttpMethod = 'GET' | 'POST'

export interface HttpRequest {
  method: HttpMethod
  url: string
  /** Header name/value pairs in the order Kotlin called setRequestProperty. */
  headers: ReadonlyArray<readonly [string, string]>
  /** Request body bytes (UTF-8 for JSON, raw for audio/multipart); null for GET. */
  body: Uint8Array | null
  /** HttpURLConnection.connectTimeout (ms); 0 means "infinite" as in Java. */
  connectTimeoutMs: number
  /** HttpURLConnection.readTimeout (ms); 0 means "infinite" as in Java. */
  readTimeoutMs: number
}

export interface HttpResponse {
  status: number
  /** Response headers, names lower-cased. */
  headers: ReadonlyMap<string, string>
  /** inputStream (2xx) / errorStream (others) bytes; null when Java would give a null errorStream. */
  body: Uint8Array | null
}

export interface HttpTransport {
  execute(request: HttpRequest): Promise<HttpResponse>
}

/** java.io.IOException */
export class IOException extends JvmException {
  override get javaName(): string { return 'java.io.IOException' }
}

/** java.net.SocketTimeoutException (connect or read timeout). */
export class SocketTimeoutException extends IOException {
  override get javaName(): string { return 'java.net.SocketTimeoutException' }
}

/** java.net.UnknownHostException (DNS failure). */
export class UnknownHostException extends IOException {
  override get javaName(): string { return 'java.net.UnknownHostException' }
}

/** java.net.ConnectException (connection refused). */
export class ConnectException extends IOException {
  override get javaName(): string { return 'java.net.ConnectException' }
}

/** java.io.FileNotFoundException — what HttpURLConnection.getInputStream throws for a 404. */
export class FileNotFoundException extends IOException {
  override get javaName(): string { return 'java.io.FileNotFoundException' }
}

/** A transport that fails every call; for code paths that must not touch the network (golden walks). */
export const NO_NETWORK_TRANSPORT: HttpTransport = {
  execute(request: HttpRequest): Promise<HttpResponse> {
    return Promise.reject(new IOException(`No transport configured for ${request.method} request`))
  },
}

let installedTransport: HttpTransport = NO_NETWORK_TRANSPORT

/**
 * Process-wide transport behind the Kotlin `object` singletons (`GeminiService.shared`, ...).
 * The app shell installs the browser transport once at startup; until then every call fails with
 * an IOException, which the services classify as a NETWORK failure.
 */
export function installHttpTransport(transport: HttpTransport): void {
  installedTransport = transport
}

export function installedHttpTransport(): HttpTransport {
  return installedTransport
}
