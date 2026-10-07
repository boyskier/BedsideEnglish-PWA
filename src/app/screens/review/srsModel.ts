// Non-composable helpers of ui/screens/SrsScreen.kt (L39-L145; REVIEW_SAYIT.md §2.2, §2.8, §5.2, §6).
import type { ErrorItemEntity } from '@/domain/db/Entities'
import { L1Stats } from '@/domain/analysis/L1Stats'
import { AnkiExporter } from '@/domain/export/AnkiExporter'
import { ktStartsWithIgnoreCase } from '@/domain/analysis/KtStringCompat'

const TRACKED_DOMAINS: ReadonlySet<string> = new Set(['clinical', 'everyday'])

const isSrsDomainItem = (it: ErrorItemEntity) =>
  TRACKED_DOMAINS.has(it.domain) || ktStartsWithIgnoreCase(it.category, 'pronunciation')

/** SrsScreen.kt:45 `dueSrsItems`: unmastered, non-observed, due by [nowIso] (string compare), oldest first. */
export function dueSrsItems(items: readonly ErrorItemEntity[], nowIso: string): ErrorItemEntity[] {
  return items
    .filter((it) => isSrsDomainItem(it) && it.state !== 'mastered' && it.state !== 'observed' && it.dueAt <= nowIso)
    // Kotlin sortedBy is stable; so is Array.prototype.sort. String compareTo = UTF-16 order.
    .sort((a, b) => (a.dueAt < b.dueAt ? -1 : a.dueAt > b.dueAt ? 1 : 0))
}

/** SrsScreen.kt:63 `trackedSrsItems`: the All Mistakes / CSV set (ODDITY SRS-3). */
export function trackedSrsItems(items: readonly ErrorItemEntity[]): ErrorItemEntity[] {
  return items.filter((it) => isSrsDomainItem(it) && it.state !== 'observed')
}

/**
 * SrsScreen.kt:567 `category.contains("pronunciation", ignoreCase = true)` — deliberately a
 * contains test, unlike the startsWith filters above (ODDITY SRS-5, KEEP).
 */
export function isPronunciationCard(item: ErrorItemEntity): boolean {
  const c = item.category
  for (let i = 0; i + 'pronunciation'.length <= c.length; i++) {
    if (ktStartsWithIgnoreCase(c.slice(i), 'pronunciation')) return true
  }
  return false
}

/** SrsScreen.kt:75 — one day's deck is capped so it stays finishable. */
export const SRS_DAILY_CAP = 15

/** SrsScreen.kt:78 — a focus round needs this many due cards of one family. */
export const SRS_FOCUS_ROUND_MIN = 3

/** SrsScreen.kt:85 — today's deck minus the cards graded on this visit (ODDITY SRS-1). */
export function srsRemainingDeck(focusedDue: readonly ErrorItemEntity[], gradedKeys: ReadonlySet<string>): ErrorItemEntity[] {
  return focusedDue.filter((it) => !gradedKeys.has(it.key))
}

/** SrsScreen.kt:95 — "pronunciation" or the canonical L1 category ("other" when unknown). */
export function srsFocusCategory(item: ErrorItemEntity): string {
  return ktStartsWithIgnoreCase(item.category, 'pronunciation')
    ? 'pronunciation'
    : L1Stats.normalizeCategory(item.category) ?? 'other'
}

/** SrsScreen.kt:103 — categories with ≥3 cards, count descending then key ascending. */
export function srsFocusCategories(items: readonly ErrorItemEntity[]): Array<[string, number]> {
  const counts = new Map<string, number>()
  for (const it of items) {
    const k = srsFocusCategory(it)
    counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  return [...counts.entries()]
    .filter(([, n]) => n >= SRS_FOCUS_ROUND_MIN)
    .sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
}

/** SrsScreen.kt:112 — chip label, reusing the L1 chart's category labels. */
export function srsFocusCategoryLabel(category: string, t: (key: string) => string): string {
  return category === 'pronunciation' ? t('srs.focus_pronunciation') : L1Stats.CATEGORY_LABELS.get(category) ?? category
}

/**
 * SrsScreen.kt:126 `exportErrorItemsToCsvFile`: the Anki-importable CSV of [items], or null when
 * nothing is exportable (blank original or corrected rows are skipped).
 */
export function buildMistakesCsv(items: readonly ErrorItemEntity[]): string | null {
  const cards = AnkiExporter.extractSrsCards(items.map((it) => ({
    original: it.original, corrected: it.corrected, explanation: it.explanation, category: it.category,
  })))
  if (cards.length === 0) return null
  return AnkiExporter.buildCsv(cards)
}

export const MISTAKES_CSV_FILE_NAME = 'BedsideEnglish_Mistakes.csv'

/** SrsScreen.kt:396 — tracked-domain items mastered with lastSeen on/after [weekAgoIso]. */
export function graduatedThisWeek(items: readonly ErrorItemEntity[], weekAgoIso: string): number {
  return items.filter((it) => isSrsDomainItem(it) && it.state === 'mastered' && it.lastSeen >= weekAgoIso).length
}
