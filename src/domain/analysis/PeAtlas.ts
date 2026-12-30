import { JSONObject } from '@/lib/orgjson'
import { SpScript } from './SpScript'

export type AtlasLang = 'en' | 'ko'
export type Localized<T> = Record<string, T>
export interface AtlasFrame { caption?: Localized<string>; hold_ms?: number; cut_to_next?: boolean }
export interface AtlasFigure {
  frames: AtlasFrame[]; transition_ms?: number; region?: string
  view?: { elevation?: number; azimuth?: number; preset?: string }
}
export interface AtlasCard {
  id: string; maneuver: string; name: Localized<string>; aka: string[]; purpose: Localized<string>
  steps: Localized<string[]>; say: Localized<string[]>; positive: Localized<string>; negative: Localized<string>
  evidence: Localized<string>; pitfalls: Localized<string[]>; sources: string[]; review?: { status: string }
  figure?: AtlasFigure; diagram?: AtlasFigure
}
export const pick = <T,>(values: Localized<T> | undefined, lang: string, fallback: T): T => values?.[lang] ?? values?.en ?? fallback
export const PeAtlas = {
  parse(text: string): AtlasCard[] {
    try { const root = JSON.parse(text); return Array.isArray(root.cards) ? root.cards.filter((v: AtlasCard) => typeof v?.id === 'string' && v.id.trim() !== '') : [] } catch { return [] }
  },
  forManeuvers(cards: AtlasCard[], maneuvers: readonly string[]): AtlasCard[] {
    const seen = new Set<string>()
    return maneuvers.flatMap((id) => cards.filter((c) => c.maneuver === id)).filter((c) => !seen.has(c.id) && !!seen.add(c.id))
  },
  examManeuvers(caseJson: string): string[] {
    try { return [...new Set(SpScript.parse(new JSONObject(caseJson.trim() || '{}'))?.exam.map((v) => v.maneuver).filter((v) => v.trim() !== '') ?? [])] } catch { return [] }
  },
}
/** PeAtlasScreen.PeFigureView drag: normalize by the displayed canvas, not device pixels. */
export function atlasCameraDrag(camera: { elevation: number; azimuth: number }, dx: number, dy: number, width: number, height: number) {
  return { elevation: Math.max(0, Math.min(90, camera.elevation + dy / height * 120)),
    azimuth: (camera.azimuth - dx / width * 300 + 360) % 360 }
}
/** Same hold/transition clock and categorical cuts as PeFigure/PeDiagram.position. */
export function atlasPosition(figure: AtlasFigure, elapsed: number): number {
  const transition = figure.transition_ms ?? (figure.region ? 700 : 800)
  const holds = figure.frames.map((f) => f.hold_ms ?? (figure.region ? 1600 : 1400))
  const cycle = holds.reduce((a, b) => a + b + transition, 0)
  if (!cycle || (!figure.region && figure.frames.length < 2)) return 0
  let t = elapsed % cycle
  for (let i = 0; i < holds.length; i++) {
    if (t < holds[i]) return i
    t -= holds[i]
    if (t < transition) return figure.frames[i].cut_to_next ? i : i + t / transition
    t -= transition
  }
  return 0
}
