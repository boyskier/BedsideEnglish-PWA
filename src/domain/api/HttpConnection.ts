// A thin HttpURLConnection look-alike over the injected HttpTransport, so the service ports can
// follow the Kotlin line by line: set method/headers/timeouts, write the body, read
// `responseCode`, then read `inputStream` or `errorStream`.
//
// Not a Kotlin file: a helper owned by group G-api.

import { concatBytes, utf8Decode } from './JvmBytes'
import { FileNotFoundException, IOException, type HttpMethod, type HttpResponse, type HttpTransport } from './HttpTransport'

export class HttpConnection {
  requestMethod: HttpMethod = 'GET'
  connectTimeout = 0
  readTimeout = 0
  private readonly headers: [string, string][] = []
  private body: Uint8Array | null = null
  private response: HttpResponse | null = null

  constructor(private readonly transport: HttpTransport, readonly url: string) {}

  /** HttpURLConnection.setRequestProperty: replaces an existing header of the same name (case-insensitive). */
  setRequestProperty(name: string, value: string): void {
    const i = this.headers.findIndex(([k]) => k.toLowerCase() === name.toLowerCase())
    if (i >= 0) this.headers[i] = [name, value]
    else this.headers.push([name, value])
  }

  /** Writes to `outputStream` (bytes accumulate until the request is sent). */
  write(bytes: Uint8Array): void {
    if (this.response !== null) throw new IOException('cannot write request body after response has been read')
    this.body = this.body === null ? bytes : concatBytes([this.body, bytes])
  }

  /** `conn.responseCode`: sends the request on first access (IOException on transport failure). */
  async responseCode(): Promise<number> {
    if (this.response === null) {
      this.response = await this.transport.execute({
        method: this.requestMethod,
        url: this.url,
        headers: this.headers.map(([k, v]) => [k, v] as const),
        body: this.body,
        connectTimeoutMs: this.connectTimeout,
        readTimeoutMs: this.readTimeout,
      })
    }
    return this.response.status
  }

  /** `conn.inputStream.readBytes()`: like Java, throws for an error status. */
  async inputBytes(): Promise<Uint8Array> {
    const status = await this.responseCode()
    if (status >= 400) {
      if (status === 404 || status === 410) throw new FileNotFoundException(this.url)
      throw new IOException(`Server returned HTTP response code: ${status} for URL: ${this.url}`)
    }
    return this.response!.body ?? new Uint8Array(0)
  }

  /** `conn.inputStream.bufferedReader().use { it.readText() }` (UTF-8). */
  async inputText(): Promise<string> {
    return utf8Decode(await this.inputBytes())
  }

  /** `conn.errorStream?.bufferedReader()?.use { it.readText() }`: null when there is no error stream. */
  async errorText(): Promise<string | null> {
    const status = await this.responseCode()
    if (status < 400) return null
    const body = this.response!.body
    return body === null ? null : utf8Decode(body)
  }

  /** `conn.disconnect()`: the transport owns connection reuse; nothing to release here. */
  disconnect(): void {}
}
