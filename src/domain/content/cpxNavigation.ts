// Website/PWA discovery metadata; independent of clinical scoring and case selection.
import navigation from './cpxNavigation.json'
import type { KmleCpxPresentation } from '@/domain/analysis/KmleCpx'

export function presentationGroups(p: KmleCpxPresentation): string[] {
  const labels: Record<string, string> = navigation.primary_labels
  const extra: Record<string, string[]> = navigation.additional
  return [...new Set([labels[p.category] ?? p.category, ...(extra[p.id] ?? [])])]
}
export function matchesPresentation(p: KmleCpxPresentation, query: string): boolean {
  const aliases: Record<string, string[]> = navigation.aliases
  const normalize = (s: string) => s.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, '')
  return normalize([p.id, p.title, p.englishTitle, p.kmleItem, ...presentationGroups(p), ...(aliases[p.id] ?? [])].join(' ')).includes(normalize(query))
}
export function groupedPresentations(items: KmleCpxPresentation[], group = ''): Array<[string, KmleCpxPresentation[]]> {
  const order = [...new Set([...navigation.order, ...items.flatMap(presentationGroups)])]
  return order.flatMap((label) => {
    const found = items.filter((p) => presentationGroups(p).includes(label)).sort((a, b) => a.title < b.title ? -1 : a.title > b.title ? 1 : 0)
    return found.length && (!group || label === group) ? [[label, found] as [string, KmleCpxPresentation[]]] : []
  })
}
