// Port of voice/RealtimeProtocol.kt — realtime model-name normalization, Gemini candidate
// ordering, and the per-turn transcript buffer.
import { isKtWhitespace, isLetterOrDigit, ktIsBlank, ktTrim } from '@/lib/kt'
import { containsIgnoreCase, startsWithIgnoreCase, substringBefore } from './support'

export const DEFAULT_OPENAI_REALTIME_MODEL = 'gpt-realtime-2.1'
export const DEFAULT_GEMINI_LIVE_MODEL = 'gemini-3.1-flash-live-preview'

const filterNotWhitespace = (s: string): string => {
  let out = ''
  for (let i = 0; i < s.length; i++) if (!isKtWhitespace(s[i])) out += s[i]
  return out
}

const allModelChars = (s: string): boolean => {
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (!(isLetterOrDigit(c) || '-._:/'.includes(c))) return false
  }
  return true
}

/**
 * The preferences screen also stores text-analysis models. A generic model cannot be used on a
 * realtime endpoint, so only preserve an explicitly selected realtime/live model. (RealtimeProtocol.kt:10)
 */
export function normalizeOpenAIRealtimeModel(model: string): string {
  if (ktIsBlank(model)) return DEFAULT_OPENAI_REALTIME_MODEL
  const trimmed = ktTrim(model)
  const prefixClean = startsWithIgnoreCase(trimmed, 'models/') ? trimmed.substring(7) : trimmed
  const withoutQuery = ktTrim(substringBefore(substringBefore(prefixClean, '?'), '#'))
  const cleaned = filterNotWhitespace(withoutQuery)
  if (cleaned.length === 0) return DEFAULT_OPENAI_REALTIME_MODEL
  const ok = containsIgnoreCase(cleaned, 'realtime') &&
    !cleaned.includes('..') &&
    !containsIgnoreCase(cleaned, 'whisper') &&
    !containsIgnoreCase(cleaned, 'tts') &&
    !containsIgnoreCase(cleaned, 'embedding') &&
    allModelChars(cleaned)
  return ok ? cleaned : DEFAULT_OPENAI_REALTIME_MODEL
}

/** (RealtimeProtocol.kt:27) */
export function normalizeGeminiLiveModel(model: string): string {
  if (ktIsBlank(model)) return DEFAULT_GEMINI_LIVE_MODEL
  const trimmed = ktTrim(model)
  const prefixClean = startsWithIgnoreCase(trimmed, 'models/') ? trimmed.substring(7) : trimmed
  const withoutQuery = ktTrim(substringBefore(substringBefore(prefixClean, '?'), '#'))
  const cleaned = filterNotWhitespace(withoutQuery)
  if (cleaned.length === 0 || cleaned.includes('<') || cleaned.includes('>')) return DEFAULT_GEMINI_LIVE_MODEL
  const ok = (containsIgnoreCase(cleaned, 'live') ||
    containsIgnoreCase(cleaned, 'native-audio') ||
    containsIgnoreCase(cleaned, 'bidi')) &&
    !cleaned.includes('..') &&
    !containsIgnoreCase(cleaned, 'embedding') &&
    !containsIgnoreCase(cleaned, 'aqa') &&
    allModelChars(cleaned)
  return ok ? cleaned : DEFAULT_GEMINI_LIVE_MODEL
}

/**
 * Ordered live-model candidates for one connection attempt, deduplicated while preserving order:
 * [lastGood] first, then [requested], then the static chain. (RealtimeProtocol.kt:52)
 */
export function orderedGeminiLiveCandidates(
  requested: string,
  lastGood: string | null | undefined,
  staticChain: readonly string[],
): string[] {
  const ordered = new Set<string>()
  const cleanLastGood = lastGood == null ? null : ktTrim(lastGood).toLowerCase()
  if (!(cleanLastGood == null || ktIsBlank(cleanLastGood))) ordered.add(cleanLastGood)
  const cleanRequested = ktTrim(requested).toLowerCase()
  if (!ktIsBlank(cleanRequested)) ordered.add(cleanRequested)
  for (const item of staticChain) {
    const cleanItem = ktTrim(item).toLowerCase()
    if (!ktIsBlank(cleanItem)) ordered.add(cleanItem)
  }
  return [...ordered]
}

const MAX_TURN_CHARS = 50_000

/** Collect provider transcript deltas and emit exactly one final turn. (RealtimeProtocol.kt:72) */
export class TurnTranscriptBuffer {
  private text = ''

  append(delta: string | null | undefined): void {
    if (delta == null || delta.length === 0) return
    let filtered = ''
    for (let i = 0; i < delta.length; i++) {
      const ch = delta[i]
      if (ch >= ' ' || ch === '\n' || ch === '\t' || ch === '\r') filtered += ch
    }
    const clean = filtered.split('\r\n').join('\n').split('\r').join('')
    if (clean.length === 0) return
    if (this.text.length + clean.length > MAX_TURN_CHARS) {
      if (this.text.length < MAX_TURN_CHARS) {
        this.text += clean.slice(0, MAX_TURN_CHARS - this.text.length)
      }
    } else {
      this.text += clean
    }
  }

  take(finalText: string | null = null): string {
    const explicit = ktTrim(finalText ?? '')
    const buffered = ktTrim(this.text)
    this.text = ''
    if (explicit.length === 0) return buffered
    if (buffered.length === 0) return explicit
    if (explicit.toLowerCase().startsWith(buffered.toLowerCase())) {
      // Kotlin substring throws when a case mapping changed the length and the index overruns.
      if (buffered.length > explicit.length) throw new RangeError(`begin ${buffered.length}, length ${explicit.length}`)
      return buffered + explicit.substring(buffered.length)
    }
    if (buffered.toLowerCase().startsWith(explicit.toLowerCase())) {
      return buffered
    }
    return `${buffered} ${explicit}`
  }

  clear(): void {
    this.text = ''
  }

  isNotEmpty(): boolean {
    return !ktIsBlank(this.text)
  }
}
