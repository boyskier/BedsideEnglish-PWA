// Port of api/ApiError.kt — safe, user-facing summaries of provider failures.
//
// ApiFailureKind      ApiError.kt:14   -> ApiFailureKind (enum const + type)
// ApiRequestException ApiError.kt:24   -> class ApiRequestException
// ApiError            ApiError.kt:38   -> const ApiError (fromHttpResponse, fromProviderMessage,
//                                         allModelsUnavailable, unexpectedResponse, userMessage,
//                                         isQuota, isTemporary, messageFor, classify, ...)

import { IOException, SocketTimeoutException, UnknownHostException } from './HttpTransport'
import { JvmException, messageOf } from './JvmExceptions'
import { containsIgnoreCase, ktTrimStart } from './KtStrings'

export const ApiFailureKind = {
  AUTHENTICATION: 'AUTHENTICATION',
  QUOTA: 'QUOTA',
  MODEL_UNAVAILABLE: 'MODEL_UNAVAILABLE',
  INVALID_REQUEST: 'INVALID_REQUEST',
  TEMPORARY_SERVICE: 'TEMPORARY_SERVICE',
  NETWORK: 'NETWORK',
  UNKNOWN: 'UNKNOWN',
} as const
export type ApiFailureKind = (typeof ApiFailureKind)[keyof typeof ApiFailureKind]

/** Kotlin `ApiFailureKind.valueOf(name)` (throws for an unknown name). */
export function apiFailureKindValueOf(name: string): ApiFailureKind {
  if (Object.prototype.hasOwnProperty.call(ApiFailureKind, name)) return (ApiFailureKind as Record<string, ApiFailureKind>)[name]
  throw new JvmException(`No enum constant com.example.medvoicetrainer.api.ApiFailureKind.${name}`)
}

export class ApiRequestException extends JvmException {
  constructor(
    readonly provider: string,
    readonly statusCode: number | null,
    readonly kind: ApiFailureKind,
    /**
     * True when this failure already represents an *exhausted* provider-side fallback chain — a
     * call that internally tried every model it had. An outer retry layer must not re-run it.
     */
    readonly exhaustedFallbackChain: boolean = false,
  ) {
    super(messageFor(provider, kind))
  }
  override get javaName(): string { return 'com.example.medvoicetrainer.api.ApiRequestException' }
}

function messageFor(provider: string, kind: ApiFailureKind): string {
  switch (kind) {
    case ApiFailureKind.AUTHENTICATION: return `${provider} could not verify the API key. Check it in Preferences.`
    case ApiFailureKind.QUOTA: return `${provider} API usage limit has been reached. Try again later, use another model/provider, or check your API plan.`
    case ApiFailureKind.MODEL_UNAVAILABLE: return `${provider} model is unavailable. Choose another model in Preferences and try again.`
    case ApiFailureKind.INVALID_REQUEST: return `${provider} rejected this request. Check the selected model and try again.`
    case ApiFailureKind.TEMPORARY_SERVICE: return `${provider} is temporarily unavailable. Please try again shortly.`
    case ApiFailureKind.NETWORK: return `Couldn't reach ${provider}. Check your internet connection and try again.`
    case ApiFailureKind.UNKNOWN: return `${provider} returned an unexpected error. Please try again.`
  }
}

const anyContains = (text: string, markers: readonly string[]): boolean => markers.some((m) => text.includes(m))

function classify(statusCode: number | null, raw: string): ApiFailureKind {
  const text = raw.toLowerCase()
  if (statusCode === 401 || statusCode === 403 || anyContains(text, ['unauthenticated', 'unauthorized', 'invalid_api_key', 'api key not valid', 'authentication'])) return ApiFailureKind.AUTHENTICATION
  if (statusCode === 429 || anyContains(text, ['resource_exhausted', 'resourceexhausted', 'insufficient_quota', 'rate limit', 'rate_limit', 'too many requests', 'quota'])) return ApiFailureKind.QUOTA
  if (statusCode === 404 || anyContains(text, ['model_not_found', 'model not found', 'not_found', 'no longer available'])) return ApiFailureKind.MODEL_UNAVAILABLE
  if (statusCode === 400 || anyContains(text, ['invalid_request', 'invalid argument', 'bad request'])) return ApiFailureKind.INVALID_REQUEST
  // Kotlin: `statusCode != null && statusCode >= 500 || listOf(...)` — && binds tighter than ||.
  if ((statusCode !== null && statusCode >= 500) || anyContains(text, ['unavailable', 'overloaded', 'high demand', 'internal error', 'service unavailable'])) return ApiFailureKind.TEMPORARY_SERVICE
  if (anyContains(text, ['timeout', 'timed out', 'connection reset', 'connection refused', 'unknownhost'])) return ApiFailureKind.NETWORK
  return ApiFailureKind.UNKNOWN
}

function looksLikeApiFailure(text: string): boolean {
  const lower = text.toLowerCase()
  return ktTrimStart(lower).startsWith('{') || lower.includes('http 4') || lower.includes('http 5') ||
    anyContains(lower, ['resource_exhausted', 'quota', 'rate limit', 'invalid_api_key', 'unauthenticated', 'overloaded'])
}

function inferProvider(text: string): string {
  if (containsIgnoreCase(text, 'openai')) return 'OpenAI'
  if (containsIgnoreCase(text, 'claude') || containsIgnoreCase(text, 'anthropic')) return 'Claude'
  if (containsIgnoreCase(text, 'azure')) return 'Azure Speech'
  return 'The AI service'
}

const TEMPORARY_KINDS: ReadonlySet<ApiFailureKind> = new Set([ApiFailureKind.QUOTA, ApiFailureKind.TEMPORARY_SERVICE, ApiFailureKind.NETWORK])

export const ApiError = {
  fromHttpResponse(provider: string, statusCode: number, responseBody: string): ApiRequestException {
    return new ApiRequestException(provider, statusCode, classify(statusCode, responseBody))
  },

  /** For WebSocket events, which carry a provider error object rather than an HTTP response. */
  fromProviderMessage(provider: string, rawMessage: string): ApiRequestException {
    return new ApiRequestException(provider, null, classify(null, rawMessage))
  },

  allModelsUnavailable(provider: string = 'Gemini'): ApiRequestException {
    return new ApiRequestException(provider, 429, ApiFailureKind.QUOTA, true)
  },

  unexpectedResponse(provider: string): ApiRequestException {
    return new ApiRequestException(provider, null, ApiFailureKind.UNKNOWN)
  },

  /** Safe to show directly in UI. Never returns an API response body or raw JSON. */
  userMessage(throwable: unknown, fallback: string = "The AI request couldn't be completed. Please try again."): string {
    if (throwable instanceof ApiRequestException) return messageOf(throwable) ?? fallback
    const message = messageOf(throwable) ?? ''
    if (throwable instanceof UnknownHostException || throwable instanceof SocketTimeoutException || throwable instanceof IOException) {
      return messageFor('The AI service', ApiFailureKind.NETWORK)
    }
    if (looksLikeApiFailure(message)) return messageFor(inferProvider(message), classify(null, message))
    return fallback
  },

  isQuota(throwable: unknown): boolean {
    return throwable instanceof ApiRequestException && throwable.kind === ApiFailureKind.QUOTA
  },

  isTemporary(throwable: unknown): boolean {
    if (throwable instanceof ApiRequestException) return TEMPORARY_KINDS.has(throwable.kind)
    const message = messageOf(throwable) ?? ''
    return throwable instanceof IOException || (looksLikeApiFailure(message) && TEMPORARY_KINDS.has(classify(null, message)))
  },

  /** internal in Kotlin. */
  messageFor,
}
