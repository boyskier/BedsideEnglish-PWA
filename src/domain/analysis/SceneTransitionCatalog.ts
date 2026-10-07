// Port of analysis/SceneTransitionCatalog.kt — reader for `data/survival_transitions.json`
// (per-category scene-change menus + errand fact templates for Stage 3's relay card).
// `load(context)` reads a bundled asset on Android; here the asset read is injected.
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { ktTrim } from '@/lib/kt'
import { defaultKtRandom, ktShuffled, type KtRandom } from '@/domain/voice/support'

const ASSET_NAME = 'survival_transitions.json'

/** `data class Option` */
export interface SceneTransitionOption {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly place: string
  readonly role: string
  readonly factTemplates: readonly string[]
}

/** `data class CategoryMenu` */
export interface CategoryMenu {
  readonly moves: readonly SceneTransitionOption[]
  readonly timeSkips: readonly SceneTransitionOption[]
  readonly newCharacters: readonly SceneTransitionOption[]
  readonly errands: readonly SceneTransitionOption[]
}

export function categoryMenu(init: Partial<CategoryMenu> = {}): CategoryMenu {
  return {
    moves: init.moves ?? [],
    timeSkips: init.timeSkips ?? [],
    newCharacters: init.newCharacters ?? [],
    errands: init.errands ?? [],
  }
}

/** `val isEmpty: Boolean` */
export const isMenuEmpty = (m: CategoryMenu): boolean =>
  m.moves.length === 0 && m.timeSkips.length === 0 && m.newCharacters.length === 0 && m.errands.length === 0

// Both braces escaped, as in the Kotlin (Android's ICU regex rejects a bare `}`).
const SLOT_PATTERN = /\{([a-z_]+)\}/g

const orIfEmpty = <T>(xs: readonly T[], fallback: readonly T[]): readonly T[] => (xs.length === 0 ? fallback : xs)

export class Catalog {
  /** Kotlin `internal constructor`. */
  constructor(
    private readonly defaults: CategoryMenu,
    private readonly byCategory: ReadonlyMap<string, CategoryMenu>,
    private readonly factSlots: ReadonlyMap<string, readonly string[]>,
  ) {}

  /** The menu for [category], falling back to the shared defaults for an unlisted one. */
  menuFor(category: string | null | undefined): CategoryMenu {
    const specific = this.byCategory.get(category == null ? '' : ktTrim(category))
    if (specific === undefined) return this.defaults
    return {
      moves: orIfEmpty(specific.moves, this.defaults.moves),
      timeSkips: orIfEmpty(specific.timeSkips, this.defaults.timeSkips),
      newCharacters: orIfEmpty(specific.newCharacters, this.defaults.newCharacters),
      errands: orIfEmpty(specific.errands, this.defaults.errands),
    }
  }

  /** The 2–3 concrete facts handed to the learner for a solo errand. (SceneTransitionCatalog.kt:64) */
  errandFacts(category: string | null | undefined, place: string, count = 3, random: KtRandom = defaultKtRandom): string[] {
    const errands = this.menuFor(category).errands
    if (errands.length === 0) return []
    const normalizedPlace = ktTrim(place).toLowerCase()
    const matched = errands.find((option) => {
      const optionPlace = option.place.toLowerCase()
      // Both sides must be non-empty: `"anything".contains("")` is always true.
      return normalizedPlace.length !== 0 && optionPlace.length !== 0 &&
        (optionPlace.includes(normalizedPlace) || normalizedPlace.includes(optionPlace))
    })
    const errand = matched ?? errands[random.nextInt(errands.length)]
    const templates = errand.factTemplates
    if (templates.length === 0) return []
    return ktShuffled(templates, random)
      .slice(0, Math.max(count, 1))
      .map((it) => this.fillSlots(it, random))
  }

  /** Kotlin `internal fun fillSlots`. Unknown slots stay as written; each slot draws once. */
  fillSlots(template: string, random: KtRandom): string {
    return template.replace(SLOT_PATTERN, (match, slot: string) => {
      const values = this.factSlots.get(slot)
      if (values == null || values.length === 0) return match
      return values[random.nextInt(values.length)]
    })
  }

  /** The "only propose from this list" block injected into the beta system prompt. */
  promptBlockFor(category: string | null | undefined): string {
    const menu = this.menuFor(category)
    if (isMenuEmpty(menu)) return ''
    const lines: string[] = []
    const section = (header: string, type: string, options: readonly SceneTransitionOption[]): void => {
      if (options.length === 0) return
      lines.push(header)
      for (const option of options) {
        const extrasList: string[] = []
        if (option.place.length !== 0) extrasList.push(`place="${option.place}"`)
        if (option.role.length !== 0) extrasList.push(`new_character_role="${option.role}"`)
        const extras = extrasList.join(', ')
        const suffix = extras.length === 0 ? '' : ` [${extras}]`
        lines.push(`  - type="${type}", title="${option.title}": ${option.description}${suffix}`)
      }
    }
    section('MOVE TO A NEARBY PLACE:', 'move', menu.moves)
    section('SKIP AHEAD IN TIME:', 'time_skip', menu.timeSkips)
    section('A DIFFERENT PERSON TAKES OVER:', 'new_character', menu.newCharacters)
    section('SEND THE USER OFF ALONE, THEN HAVE THEM REPORT BACK:', 'solo_errand', menu.errands)
    return lines.join('\n')
  }
}

const EMPTY = new Catalog(categoryMenu(), new Map(), new Map())

let cached: Catalog | null = null

function stringList(array: JSONArray | null): string[] {
  if (array == null) return []
  const out: string[] = []
  for (let i = 0; i < array.length(); i++) {
    const s = ktTrim(array.optString(i))
    if (s.length !== 0) out.push(s)
  }
  return out
}

function parseOptions(array: JSONArray | null): SceneTransitionOption[] {
  if (array == null) return []
  const out: SceneTransitionOption[] = []
  for (let index = 0; index < array.length(); index++) {
    const item = array.optJSONObject(index)
    if (item == null) continue
    const title = ktTrim(item.optString('title'))
    if (title.length === 0) continue
    const id = ktTrim(item.optString('id'))
    out.push({
      id: id.length === 0 ? `option_${index}` : id,
      title,
      description: ktTrim(item.optString('description')),
      place: ktTrim(item.optString('place')),
      role: ktTrim(item.optString('role')),
      factTemplates: stringList(item.optJSONArray('fact_templates')),
    })
  }
  return out
}

function parseMenu(obj: JSONObject | null): CategoryMenu {
  if (obj == null) return categoryMenu()
  return {
    moves: parseOptions(obj.optJSONArray('moves')),
    timeSkips: parseOptions(obj.optJSONArray('time_skips')),
    newCharacters: parseOptions(obj.optJSONArray('new_characters')),
    errands: parseOptions(obj.optJSONArray('errands')),
  }
}

export const SceneTransitionCatalog = {
  ASSET_NAME,

  /**
   * Parsed catalog from the bundled asset; empty (and harmless) if unreadable. A failed read is
   * deliberately not cached; a parsed (even EMPTY) result is. [readAsset] replaces
   * `context.assets.open(name)`.
   */
  async load(readAsset: (name: string) => Promise<string>): Promise<Catalog> {
    if (cached != null) return cached
    let parsed: Catalog
    try {
      parsed = SceneTransitionCatalog.parse(await readAsset(ASSET_NAME))
    } catch {
      return EMPTY
    }
    cached = parsed
    return parsed
  },

  parse(json: string): Catalog {
    let root: JSONObject
    try {
      root = new JSONObject(json)
    } catch {
      return EMPTY
    }
    const slots = new Map<string, string[]>()
    const factSlots = root.optJSONObject('fact_slots')
    if (factSlots != null) for (const key of factSlots.keys()) slots.set(key, stringList(factSlots.optJSONArray(key)))
    const defaults = parseMenu(root.optJSONObject('defaults'))
    const categories = new Map<string, CategoryMenu>()
    const cats = root.optJSONObject('categories')
    if (cats != null) for (const key of cats.keys()) categories.set(key, parseMenu(cats.optJSONObject(key)))
    return new Catalog(defaults, categories, slots)
  },

  /** Test hook: forget the cached asset parse. */
  resetCacheForTests(): void {
    cached = null
  },
}
