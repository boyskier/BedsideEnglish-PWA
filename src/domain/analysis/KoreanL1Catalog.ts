// Port of analysis/KoreanL1Catalog.kt — compatibility facade over L1InterferenceCatalog.
import { L1InterferenceCatalog } from './L1InterferenceCatalog'

/** KoreanL1Catalog.L1Pattern; `examples` holds Kotlin Pair<String, String> as [first, second]. */
export interface L1Pattern {
  category: string
  titleEn: string
  titleKo: string
  hint: string
  examples: readonly (readonly [string, string])[]
}

const koreanTitles: ReadonlyMap<string, string> = new Map([
  ['ko.articles', '관사 누락/오용'],
  ['ko.plurals', '복수형 및 가산성'],
  ['ko.tense', '시제·상 및 조동사'],
  ['ko.prepositions', '조사와 전치사'],
  ['ko.word_order', '어순과 의문문 도치'],
  ['ko.collocation', '한국어 연어의 직역'],
  ['ko.konglish', '콩글리시'],
  ['ko.register', '높임법과 영어식 완곡 표현'],
])

function koreanProfile() {
  // PROFILES.getValue("ko"): throws NoSuchElementException when absent.
  const p = L1InterferenceCatalog.PROFILES.get('ko')
  if (p === undefined) throw new Error('Key ko is missing in the map.')
  return p
}

const PATTERNS: readonly L1Pattern[] = koreanProfile().patterns.map((it) => ({
  category: it.category,
  titleEn: it.title,
  titleKo: koreanTitles.get(it.id) ?? '',
  hint: it.transferHint,
  examples: [[it.original, it.corrected] as const],
}))

function isKorean(nativeLanguage: string | null | undefined): boolean {
  return L1InterferenceCatalog.normalizeLanguageCode(nativeLanguage) === 'ko'
}

function promptNote(nativeLanguage: string | null | undefined): string {
  if (!isKorean(nativeLanguage)) return ''
  const lines = PATTERNS.map((pattern) => {
    const example = pattern.examples[0]
    if (example === undefined) throw new Error('List is empty.')
    return `- ${pattern.category}: ${pattern.hint} (e.g. "${example[0]}" -> "${example[1]}")`
  }).join('\n')
  return `KOREAN L1 INTERFERENCE WATCHLIST\n${lines}`
}

function tokens(value: string): string[] {
  return L1InterferenceCatalog.tokens(value)
}

function classify(original: string, corrected: string, explanation: string, category: string): string | null {
  return L1InterferenceCatalog.classify('ko', original, corrected, explanation, category)
}

export const KoreanL1Catalog = {
  PATTERNS,
  isKorean,
  promptNote,
  tokens,
  classify,
}
