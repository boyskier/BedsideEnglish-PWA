// The `Context.assets` seam SurvivalComposer / SceneTransitionCatalog read on Android, backed by the
// shipped /content copy. SurvivalComposer's API is synchronous (an Android asset read is), so the
// Survival bank files are fetched once up front and served from memory afterwards.
import type { MainViewModel } from '@/state/MainViewModel'
import type { SurvivalAssets } from '@/domain/analysis/SurvivalComposer'
import { SceneTransitionCatalog } from '@/domain/analysis/SceneTransitionCatalog'

export const SURVIVAL_ASSET_FILES = [
  'survival_situations.json',
  'survival_personas.json',
  'survival_roles.json',
  'survival_interaction_goals.json',
  'survival_twists.json',
  'survival_user_states.json',
] as const

const cache = new WeakMap<MainViewModel, Promise<SurvivalAssets>>()

/** Loads the Survival banks once per ViewModel; an unreadable file reads as missing (throws on open). */
export function loadSurvivalAssets(vm: MainViewModel): Promise<SurvivalAssets> {
  let cached = cache.get(vm)
  if (!cached) {
    cached = Promise.all(SURVIVAL_ASSET_FILES.map(async (name) => [name, await vm.loadAsset(name)] as const)).then((entries) => {
      const texts = new Map<string, string>(entries)
      // A failed read must not be cached for the life of the page.
      if ((texts.get('survival_situations.json') ?? '') === '') cache.delete(vm)
      return {
        open(filename: string): string {
          const text = texts.get(filename)
          if (text == null || text === '') throw new Error(`Asset not available: ${filename}`)
          return text
        },
      }
    })
    cache.set(vm, cached)
  }
  return cached
}

/** `SceneTransitionCatalog.load(appContext).promptBlockFor(category)`. */
export async function sceneTransitionMenuFor(vm: MainViewModel, category: string): Promise<string> {
  const catalog = await SceneTransitionCatalog.load(async (name) => {
    const text = await vm.loadAsset(name)
    if (text === '') throw new Error(`Asset not available: ${name}`)
    return text
  })
  return catalog.promptBlockFor(category)
}
