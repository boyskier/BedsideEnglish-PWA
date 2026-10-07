// Port of analysis/UnlockSheet.kt — non-UI logic of the shared "add your free Gemini key" surface.
//
// normalizePastedGeminiKey :17 -> UnlockSheet.normalizePastedGeminiKey
// looksLikeGeminiKey       :38 -> UnlockSheet.looksLikeGeminiKey
// looksLikeOpenAiKey       :50 -> UnlockSheet.looksLikeOpenAiKey
// looksLikeClaudeKey       :61 -> UnlockSheet.looksLikeClaudeKey
// ACTIVATION_SETTINGS      :69 -> UnlockSheet.ACTIVATION_SETTINGS

import { isKtWhitespace, ktTrim } from '@/lib/kt'
import { startsWithIgnoreCase } from '@/domain/api/KtStrings'

/** Kotlin `CharSequence.any(Char::isWhitespace)`. */
const anyWhitespace = (v: string): boolean => {
  for (let i = 0; i < v.length; i++) if (isKtWhitespace(v[i])) return true
  return false
}

function normalizePastedGeminiKey(value: string | null | undefined): string {
  let normalized = ktTrim(value ?? '')
  const prefixes = ['GEMINI_API_KEY=', 'GOOGLE_API_KEY=']
  const prefix = prefixes.find((it) => startsWithIgnoreCase(normalized, it))
  if (prefix !== undefined) normalized = ktTrim(normalized.substring(prefix.length))
  if (normalized.length >= 2) {
    const first = normalized[0]
    const last = normalized[normalized.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      normalized = ktTrim(normalized.substring(1, normalized.length - 1))
    }
  }
  return normalized
}

function looksLikeGeminiKey(value: string | null | undefined): boolean {
  const v = normalizePastedGeminiKey(value)
  if (v.length === 0 || anyWhitespace(v)) return false
  if (v.startsWith('AIza') && v.length >= 30) return true
  return v.length >= 30
}

function looksLikeOpenAiKey(value: string | null | undefined): boolean {
  const v = ktTrim(value ?? '')
  if (v.length === 0 || anyWhitespace(v)) return false
  if (v.startsWith('sk-') && v.length >= 20) return true
  return v.length >= 30
}

function looksLikeClaudeKey(value: string | null | undefined): boolean {
  const v = ktTrim(value ?? '')
  if (v.length === 0 || anyWhitespace(v)) return false
  if (v.startsWith('sk-ant-') && v.length >= 20) return true
  return v.length >= 30
}

/** Settings to flip once a key is activated, so the app switches off the demo backend. */
const ACTIVATION_SETTINGS: ReadonlyMap<string, string> = new Map([
  ['voice_backend', 'gemini'],
  ['analysis_backend', 'gemini'],
])

export const UnlockSheet = {
  normalizePastedGeminiKey,
  looksLikeGeminiKey,
  looksLikeOpenAiKey,
  looksLikeClaudeKey,
  ACTIVATION_SETTINGS,
}
