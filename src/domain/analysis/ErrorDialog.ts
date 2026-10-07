// Port of analysis/ErrorDialog.kt — friendly content for a recoverable UI error, shown once per
// unique (exception class, location) pair per run, with configured credentials and key-shaped
// tokens redacted from the copyable detail.
//
// JVM → JS mapping:
//  - `throwable.javaClass.simpleName` → `error.name` (falls back to the constructor name).
//  - first app stack frame `File.kt:line` → first `file:line` frame of `error.stack` outside
//    node_modules (same rule Telemetry uses), else the first frame.
//  - `printStackTrace` → `error.stack` (or `name: message`), then each `cause` as "Caused by: …".
//  - provider inference walks the stack text (and causes) for the service/client class names.
//    Minified production bundles can rename them; the provider is then null and the dialog uses
//    its provider-less wording — a copy variant Android also has.
import { ApiRequestException } from '@/domain/api/ApiError'

export interface ErrorDialogContent {
  headline: string
  body: string
  detail: string
  provider: string | null
}

const PROVIDER_MARKERS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['gemini', ['GeminiService', 'GeminiLiveClient']],
  ['openai', ['OpenAIService', 'OpenAIRealtimeClient']],
  ['claude', ['ClaudeService']],
]

const SECRET_PATTERNS: readonly RegExp[] = [
  /AIza[0-9A-Za-z_-]{10,}/g,
  /sk-ant-[0-9A-Za-z_-]{10,}/g,
  /sk-(?:proj-)?[0-9A-Za-z_-]{20,}/g,
  /(key|api[_-]?key|token|secret)=[^&\s"']+/gi,
]

function causeOf(e: unknown): unknown {
  return e instanceof Error ? (e as Error & { cause?: unknown }).cause : undefined
}

function stackText(e: Error): string {
  return e.stack && e.stack.length > 0 ? e.stack : `${e.name}: ${e.message}`
}

function frameLocation(e: Error): string {
  const frames = (e.stack ?? '').split('\n').slice(1)
    .map((l) => /([^/\\\s()]+):(\d+):\d+\)?\s*$/.exec(l))
    .filter((m): m is RegExpExecArray => m !== null)
  const app = frames.find((m) => !m[0].includes('node_modules')) ?? frames[0]
  return app ? `${app[1]}:${app[2]}` : ''
}

function excType(e: Error): string {
  return e.name && e.name !== 'Error' ? e.name : e.constructor?.name || 'Error'
}

class ErrorDialogImpl {
  readonly GITHUB_REPO = 'boyskier/BedsideEnglish-Android'
  readonly REDACTED = '[redacted]'
  private shown = new Set<string>()
  private secretProvider: (() => Iterable<string>) | null = null

  installSecretProvider(provider: () => Iterable<string>): void {
    this.secretProvider = provider
  }

  private inferProvider(throwable: Error): string | null {
    const seen = new Set<unknown>()
    let current: unknown = throwable
    while (current instanceof Error && !seen.has(current)) {
      seen.add(current)
      const text = current.stack ?? ''
      for (const [provider, markers] of PROVIDER_MARKERS) {
        if (markers.some((m) => new RegExp(`\\b${m}\\b`).test(text))) return provider
      }
      current = causeOf(current)
    }
    return null
  }

  redactSecrets(text: string): string {
    let out = text
    let secrets: string[] = []
    try { secrets = [...(this.secretProvider?.() ?? [])] } catch { secrets = [] }
    for (const secret of secrets.filter((s) => s.length >= 8).sort((a, b) => b.length - a.length)) {
      out = out.split(secret).join(this.REDACTED)
    }
    for (const pattern of SECRET_PATTERNS) {
      out = out.replace(pattern, (match) => {
        const eq = match.indexOf('=')
        return eq >= 0 ? match.slice(0, eq + 1) + this.REDACTED : this.REDACTED
      })
    }
    return out
  }

  /** Content for the first occurrence of each (class, location) this run; null for a repeat. */
  handle(source: string, throwable: Error): ErrorDialogContent | null {
    const key = `${excType(throwable)}\u0000${frameLocation(throwable)}`
    if (this.shown.has(key)) return null
    this.shown.add(key)

    if (throwable instanceof ApiRequestException) {
      return {
        headline: "AI service couldn't complete the request",
        body: throwable.message ?? '',
        detail: `Provider: ${throwable.provider}\nStatus: ${throwable.statusCode ?? 'unknown'}\nCategory: ${throwable.kind}`,
        provider: throwable.provider.toLowerCase().split(' ')[0],
      }
    }

    const parts: string[] = []
    const seen = new Set<unknown>()
    let current: unknown = throwable
    while (current instanceof Error && !seen.has(current)) {
      seen.add(current)
      parts.push((parts.length ? 'Caused by: ' : '') + stackText(current))
      current = causeOf(current)
    }
    return {
      headline: 'Something went wrong — your work is safe',
      body: `Bedside English hit an unexpected error while ${source}. Session transcripts are ` +
        'saved as they arrive, so nothing is lost and you can keep using the app.\n\n' +
        "If this keeps happening, please copy the details below and report it — that's how it gets fixed.",
      detail: this.redactSecrets(parts.join('\n').trim()),
      provider: this.inferProvider(throwable),
    }
  }

  resetForTests(): void {
    this.shown.clear()
    this.secretProvider = null
  }
}

export const ErrorDialog = new ErrorDialogImpl()

// ---- ErrorDialogUi.kt helpers (pure, shared by the dialog view and its tests) --------------------

const KEY_ISSUE_MARKERS = ['401', '403', 'api key', 'apikey', 'unauthenticated', 'unauthorized', 'permission_denied', 'invalid_api_key', 'api_key_invalid']

/** A key problem, not a bug: steer the learner to Preferences. */
export function isKeyIssue(content: ErrorDialogContent): boolean {
  const haystack = `${content.body} ${content.detail}`.toLowerCase()
  return KEY_ISSUE_MARKERS.some((m) => haystack.includes(m))
}

export function providerDisplayName(provider: string | null): string | null {
  switch (provider) {
    case 'gemini': return 'Gemini'
    case 'openai': return 'OpenAI'
    case 'claude': return 'Claude'
    default: return null
  }
}

export const REPORT_ISSUE_URL = `https://github.com/${ErrorDialog.GITHUB_REPO}/issues/new`
