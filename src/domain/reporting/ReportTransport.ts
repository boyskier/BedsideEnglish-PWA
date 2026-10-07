// Port of reporting/ReportTransport.kt — the one HTTP path shared by the report clients and
// ReportUploadWorker. OkHttp → the injected HttpTransport (connect 8 s, read 30 s; redirects are
// followed by the transport, as OkHttp did).
import { JSONObject } from '@/lib/orgjson'
import type { HttpTransport } from '@/domain/api/HttpTransport'

/** The endpoint understood the request and refused it, so resending the same payload cannot help. */
export class ReportRejectedException extends Error {
  constructor(message: string) { super(message); this.name = 'ReportRejectedException' }
}

/** kotlin `require(...)` failure: the report was never sendable. */
export class IllegalArgumentException extends Error {
  constructor(message: string) { super(message); this.name = 'IllegalArgumentException' }
}

export const ReportTransport = {
  JSON_MEDIA_TYPE: 'application/json; charset=utf-8',
  CONNECT_TIMEOUT_MS: 8_000,
  READ_TIMEOUT_MS: 30_000,

  requireSupportedEndpoint(endpoint: string): void {
    if (!(endpoint.startsWith('https://') || endpoint.startsWith('http://127.0.0.1') || endpoint.startsWith('http://localhost'))) {
      throw new IllegalArgumentException('Report endpoint must use HTTPS')
    }
  },

  /**
   * Rejects with ReportRejectedException when the payload itself is the problem; every other
   * rejection is transient and worth another attempt.
   */
  async post(endpoint: string, payload: string, httpClient: HttpTransport): Promise<void> {
    ReportTransport.requireSupportedEndpoint(endpoint)
    const response = await httpClient.execute({
      method: 'POST',
      url: endpoint,
      headers: [['Content-Type', ReportTransport.JSON_MEDIA_TYPE], ['Accept', 'application/json']],
      body: new TextEncoder().encode(payload),
      connectTimeoutMs: ReportTransport.CONNECT_TIMEOUT_MS,
      readTimeoutMs: ReportTransport.READ_TIMEOUT_MS,
    })
    if (!(response.status >= 200 && response.status <= 299)) {
      const message = `Report endpoint returned HTTP ${response.status}`
      // 4xx will never accept this payload; 5xx is worth retrying.
      if (response.status >= 400 && response.status <= 499) throw new ReportRejectedException(message)
      throw new Error(message)
    }
    const responseJson = response.body == null ? '' : new TextDecoder('utf-8').decode(response.body)
    // A non-JSON body (Apps Script's HTML error page) throws JSONException here: retryable.
    if (!new JSONObject(responseJson).optBoolean('ok', false)) {
      throw new ReportRejectedException('Report endpoint rejected the report')
    }
  },
}
