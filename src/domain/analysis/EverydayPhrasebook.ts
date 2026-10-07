// Port of analysis/EverydayPhrasebook.kt — the Everyday Phrasebook, Open Book's counterpart for
// the everyday modes (survival, lounge, listening). The unit is a conversational *function*; the
// reveal is staged FUNCTION -> SKELETON -> SENTENCE. Pure logic: JSON parsing only.
//
// Kotlin enums map to string unions whose values are the enum `name`s; `step`/`key` are lookups.
// Data classes with computed members (`id`, `sceneEntries`, `unused`, ...) are classes/factories so
// the computed values stay derived. JSON goes through the org.json port (lenient parse, opt*
// coercions and JSONObject.NULL are observable here).
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { ktIsBlank, ktIsNotBlank, ktTrim } from '@/lib/kt'
import { isCancellation } from '@/domain/api/JvmExceptions'
import { ErrorIdentity } from '@/domain/db/ErrorIdentity'
import { JRegex } from './JRegex'
import { PhraseBlanks } from './PhraseBlanks'
import { CoverageEngine, type ObjectiveRule } from './CoverageEngine'
import { OpenBookMicPolicy } from './OpenBookEngine'

// ---- enums ----

export type PhrasebookLevel = 'HIDDEN' | 'FUNCTION' | 'SKELETON' | 'SENTENCE'

const LEVEL_STEPS: Record<PhrasebookLevel, number> = { HIDDEN: 0, FUNCTION: 1, SKELETON: 2, SENTENCE: 3 }

export const PhrasebookLevel = {
  HIDDEN: 'HIDDEN',
  FUNCTION: 'FUNCTION',
  SKELETON: 'SKELETON',
  SENTENCE: 'SENTENCE',
  /** Kotlin `entries` (declaration order). */
  entries: ['HIDDEN', 'FUNCTION', 'SKELETON', 'SENTENCE'] as readonly PhrasebookLevel[],
  /** Kotlin `level.step`. */
  step(level: PhrasebookLevel): number {
    return LEVEL_STEPS[level]
  },
  /** Kotlin `PhrasebookLevel.of(step)`: the highest rung at or below [step], HIDDEN otherwise. */
  of(step: number): PhrasebookLevel {
    let found: PhrasebookLevel | null = null
    for (const it of PhrasebookLevel.entries) if (LEVEL_STEPS[it] <= step) found = it
    return found ?? 'HIDDEN'
  },
  /** Kotlin `PhrasebookLevel.valueOf(name)`; throws on an unknown name. */
  valueOf(name: string): PhrasebookLevel {
    const hit = PhrasebookLevel.entries.find((it) => it === name)
    if (hit === undefined) throw new Error(`No enum constant PhrasebookLevel.${name}`)
    return hit
  },
} as const

/** How formal a line is (register, not grammar, is what everyday English fails on). */
export type PhraseRegister = 'CASUAL' | 'NEUTRAL' | 'POLITE'

const REGISTER_KEYS: Record<PhraseRegister, string> = { CASUAL: 'casual', NEUTRAL: 'neutral', POLITE: 'polite' }

export const PhraseRegister = {
  CASUAL: 'CASUAL',
  NEUTRAL: 'NEUTRAL',
  POLITE: 'POLITE',
  entries: ['CASUAL', 'NEUTRAL', 'POLITE'] as readonly PhraseRegister[],
  /** Kotlin `register.key`. */
  key(register: PhraseRegister): string {
    return REGISTER_KEYS[register]
  },
  /** Kotlin `PhraseRegister.of(key)`: trimmed, lowercased match on the key; null when unknown. */
  of(key: string | null | undefined): PhraseRegister | null {
    const wanted = key == null ? null : ktTrim(key).toLowerCase()
    return PhraseRegister.entries.find((it) => REGISTER_KEYS[it] === wanted) ?? null
  },
} as const

// ---- data ----

/** One model expression. `id` is the normalized sentence (stable progress/usage key). */
export interface EverydayPhrase {
  readonly en: string
  readonly function: string
  readonly gloss: string | null
  readonly register: PhraseRegister | null
  readonly why: string | null
  readonly skeleton: string
  /** Words that count as having used this line, for the live tick. Never graded. */
  readonly keywords: readonly string[]
  readonly categoryId: string
  readonly categoryName: string
  /** True when the scene authored this line itself, rather than it coming from the function bank. */
  readonly sceneSpecific: boolean
  /** Kotlin `val id get() = ErrorIdentity.normalize(en)` — derived at construction from [en]. */
  readonly id: string
}

export type EverydayPhraseInit = Pick<EverydayPhrase, 'en' | 'function' | 'gloss' | 'register' | 'why' | 'skeleton'> &
  Partial<Pick<EverydayPhrase, 'keywords' | 'categoryId' | 'categoryName' | 'sceneSpecific'>>

/** Data-class constructor with the Kotlin defaults. Use it (not `{...p}`) for `copy(...)` too. */
export function everydayPhrase(init: EverydayPhraseInit): EverydayPhrase {
  return {
    en: init.en,
    function: init.function,
    gloss: init.gloss,
    register: init.register,
    why: init.why,
    skeleton: init.skeleton,
    keywords: init.keywords ?? [],
    categoryId: init.categoryId ?? '',
    categoryName: init.categoryName ?? '',
    sceneSpecific: init.sceneSpecific ?? false,
    id: ErrorIdentity.normalize(init.en),
  }
}

/** One function of the shared bank ("When you didn't catch it"). */
export interface EverydayPhraseCategory {
  id: string
  name: string
  goal: string | null
  phrases: EverydayPhrase[]
}

export function everydayPhraseCategory(id: string, name: string, goal: string | null, phrases: EverydayPhrase[]): EverydayPhraseCategory {
  return { id, name, goal, phrases }
}

/** Everything the phrasebook can show for one everyday session. Scene lines come first. */
export class PhrasebookCard {
  constructor(readonly title: string, readonly entries: readonly EverydayPhrase[]) {}

  get sceneEntries(): EverydayPhrase[] { return this.entries.filter((it) => it.sceneSpecific) }
  get functionEntries(): EverydayPhrase[] { return this.entries.filter((it) => !it.sceneSpecific) }
  get isEmpty(): boolean { return this.entries.length === 0 }

  /** The next level up, or null once the sheet is fully open. */
  nextLevel(current: PhrasebookLevel): PhrasebookLevel | null {
    return PhrasebookLevel.entries.find((it) => LEVEL_STEPS[it] > LEVEL_STEPS[current]) ?? null
  }
}

/**
 * How much phrase help a finished everyday session actually had. [previewed] and [level] are
 * separate because they describe two different learners.
 */
export class PhrasebookAidsUsed {
  constructor(
    readonly level: number = 0,
    readonly previewed: boolean = false,
    /** Full immutable snapshots, so feedback/history can drill the exact lines that were offered. */
    readonly offered: readonly EverydayPhrase[] = [],
    /** Expressions the learner actually produced, out of [offered]. */
    readonly used: readonly string[] = [],
  ) {}

  get any(): boolean { return this.level > 0 || this.previewed }

  get unused(): EverydayPhrase[] {
    const usedIds = new Set(this.used.map((it) => ErrorIdentity.normalize(it)))
    return this.offered.filter((it) => !usedIds.has(it.id))
  }
}

/** Durable, language-resolved snapshot stored inside a session's rawCaseJson. */
export class PhrasebookSessionSnapshot {
  constructor(
    readonly title: string,
    readonly offered: readonly EverydayPhrase[],
    readonly usedIds: ReadonlySet<string>,
  ) {}

  get used(): string[] { return this.offered.filter((it) => this.usedIds.has(it.id)).map((it) => it.en) }
  get unused(): EverydayPhrase[] { return this.offered.filter((it) => !this.usedIds.has(it.id)) }
}

// ---- helpers ----

/** `json.ifBlank { "{}" }` */
const orEmptyObject = (json: string): string => (ktIsBlank(json) ? '{}' : json)

/** Kotlin `List.take(n)` — throws for a negative count, like the stdlib. */
function take<T>(xs: readonly T[], n: number): T[] {
  if (n < 0) throw new Error(`Requested element count ${n} is less than zero.`)
  return xs.slice(0, n)
}

/** Kotlin `distinctBy { it.id }`. */
function distinctById(xs: readonly EverydayPhrase[]): EverydayPhrase[] {
  const seen = new Set<string>()
  const out: EverydayPhrase[] = []
  for (const x of xs) if (!seen.has(x.id)) { seen.add(x.id); out.push(x) }
  return out
}

/** Math.floorMod(int, int). */
const floorMod = (a: number, b: number): number => ((a % b) + b) % b

/** Superseded malformed pattern from the conflicted change (Kotlin comment): `[.!?…]+$`. */
const TRAILING_PUNCTUATION = new JRegex('[.!?,;:]+$')
const WHITESPACE_SPLIT = new JRegex('\\s+')

function stringList(array: JSONArray | null): string[] {
  if (array === null) return []
  const out: string[] = []
  for (let i = 0; i < array.length(); i++) {
    // optString(it, null): JSONObject.NULL (or out of range) -> null, anything else -> toString().
    if (array.isNull(i)) continue
    const s = ktTrim(array.optString(i))
    if (s.length > 0) out.push(s)
  }
  return out
}

/**
 * Read a phrase array, accepting both the rich object form and a bare string (the form
 * `foundations_phrases.json` and the desktop content use).
 */
function phrasesFrom(
  array: JSONArray | null,
  language: string,
  categoryId: string,
  categoryName: string,
  sceneSpecific: boolean,
): EverydayPhrase[] {
  if (array === null) return []
  const out: EverydayPhrase[] = []
  for (let index = 0; index < array.length(); index++) {
    const raw = array.opt(index)
    if (typeof raw === 'string') {
      const text = ktTrim(raw)
      if (text.length === 0) continue
      out.push(everydayPhrase({
        en: text,
        function: '',
        gloss: null,
        register: null,
        why: null,
        skeleton: EverydayPhrasebook.skeletonFor(text),
        categoryId,
        categoryName,
        sceneSpecific,
      }))
    } else if (raw instanceof JSONObject) {
      const en = ktTrim(raw.optString('en'))
      if (en.length === 0) continue
      const authoredSkeleton = ktTrim(raw.optString('skeleton'))
      const why = ktTrim(raw.optString('why'))
      out.push(everydayPhrase({
        en,
        function: ktTrim(raw.optString('function')),
        gloss: EverydayPhrasebook.glossFor(raw.opt('gloss'), language),
        register: PhraseRegister.of(raw.optString('register')),
        why: why.length === 0 ? null : why,
        skeleton: authoredSkeleton.length === 0 ? EverydayPhrasebook.skeletonFor(en) : authoredSkeleton,
        keywords: stringList(raw.optJSONArray('keywords')),
        categoryId,
        categoryName,
        sceneSpecific,
      }))
    }
  }
  return out
}

function phraseToJson(phrase: EverydayPhrase): JSONObject {
  return new JSONObject()
    .put('en', phrase.en)
    .put('function', phrase.function)
    .put('gloss', phrase.gloss ?? JSONObject.NULL)
    .put('register', phrase.register === null ? JSONObject.NULL : PhraseRegister.key(phrase.register))
    .put('why', phrase.why ?? JSONObject.NULL)
    .put('skeleton', phrase.skeleton)
    .put('keywords', new JSONArray(phrase.keywords))
    .put('category_id', phrase.categoryId)
    .put('category_name', phrase.categoryName)
    .put('scene_specific', phrase.sceneSpecific)
}

/** `runCatching { JSONObject(caseJson.ifBlank { "{}" }) }.getOrElse { return caseJson }` + mutate + toString. */
function mutateRoot(caseJson: string, mutate: (root: JSONObject) => void): string {
  let root: JSONObject
  try {
    root = new JSONObject(orEmptyObject(caseJson))
  } catch {
    return caseJson
  }
  mutate(root)
  return root.toString()
}

/** `runCatching { JSONObject(caseJson.ifBlank { "{}" }) }.getOrNull()` */
function parseOrNull(caseJson: string): JSONObject | null {
  try {
    return new JSONObject(orEmptyObject(caseJson))
  } catch {
    return null
  }
}

/** A scene's own lines, in `survival_situations.json` or the lounge-case JSON files. */
const SCENE_FIELD = 'key_expressions'
/** Session-owned payload. Kept in rawCaseJson to avoid a parallel persistence lifecycle. */
const SESSION_FIELD = 'phrasebook_session'
/** How many expressions the pre-start card offers. Three, and the cap is the feature. */
const PREVIEW_MAX = 3
/** How many the in-session sheet holds. Past this it stops being a glance. */
const CARD_MAX = 6
/** The blank a skeleton leaves for the learner — the same run PhraseBlanks already handles. */
const BLANK = '___'

export const EverydayPhrasebook = {
  /** The shared function bank, merged into the app's content from `data/`. */
  ASSET: 'everyday_phrases.json',
  SCENE_FIELD,
  SESSION_FIELD,
  PREVIEW_MAX,
  CARD_MAX,
  BLANK,

  /** Only the everyday modes get a phrasebook (a clinical case has Open Book). */
  isSupportedMode(mode: string): boolean {
    return mode === 'survival' || mode === 'lounge' || mode === 'listening'
  },

  // ---- parsing ----

  /** Parse the shared function bank. [language] selects the gloss; English is the fallback. */
  parseBank(json: string, language = 'en'): EverydayPhraseCategory[] {
    let root: JSONObject
    try {
      root = new JSONObject(orEmptyObject(json))
    } catch (e) {
      if (isCancellation(e)) throw e
      return []
    }
    const categories = root.optJSONArray('categories')
    if (categories === null) return []
    const out: EverydayPhraseCategory[] = []
    for (let index = 0; index < categories.length(); index++) {
      const entry = categories.optJSONObject(index)
      if (entry === null) continue
      const name = ktTrim(entry.optString('name'))
      if (name.length === 0) continue
      const rawId = ktTrim(entry.optString('id'))
      const id = rawId.length === 0 ? name : rawId
      const phrases = phrasesFrom(entry.optJSONArray('phrases'), language, id, name, false)
      if (phrases.length === 0) continue
      const goal = ktTrim(entry.optString('goal'))
      out.push({ id, name, goal: goal.length === 0 ? null : goal, phrases })
    }
    return out
  },

  /** The scene's own lines, if its JSON authored any. */
  sceneExpressions(caseJson: string, language = 'en'): EverydayPhrase[] {
    let root: JSONObject
    try {
      root = new JSONObject(orEmptyObject(caseJson))
    } catch (e) {
      if (isCancellation(e)) throw e
      return []
    }
    const caseName = ktTrim(root.optString('case_name'))
    return phrasesFrom(
      root.optJSONArray(SCENE_FIELD),
      language,
      'scene',
      caseName.length === 0 ? ktTrim(root.optString('patient_name')) : caseName,
      true,
    )
  },

  /**
   * Resolve a gloss for [language]. Accepts a plain string (one language, as the desktop-era
   * content writes it) or a JSONObject keyed by language code.
   */
  glossFor(raw: unknown, language: string): string | null {
    if (typeof raw === 'string') {
      const t = ktTrim(raw)
      return t.length === 0 ? null : t
    }
    if (raw instanceof JSONObject) {
      const lower = ktTrim(language).toLowerCase()
      const dash = lower.indexOf('-')
      const code = dash < 0 ? lower : lower.slice(0, dash)
      const hit = ktTrim(raw.optString(code))
      const resolved = hit.length === 0 ? ktTrim(raw.optString('en')) : hit
      return resolved.length === 0 ? null : resolved
    }
    return null
  },

  // ---- the card ----

  /**
   * Build the card for a running session: the scene's own lines first, then enough of the function
   * bank (spread across categories) to fill [limit].
   */
  cardFor(
    caseJson: string,
    bank: readonly EverydayPhraseCategory[],
    language = 'en',
    title = '',
    limit: number = CARD_MAX,
  ): PhrasebookCard | null {
    const scene = EverydayPhrasebook.sceneExpressions(caseJson, language)
    const seed = EverydayPhrasebook.seedOf(caseJson)
    const filler = EverydayPhrasebook.spreadAcrossCategories(bank, seed, limit)
    const entries = take(distinctById([...scene, ...filler]), limit)
    if (entries.length === 0) return null
    return new PhrasebookCard(
      ktIsBlank(title) ? (scene.length > 0 ? scene[0].categoryName : '') : title,
      entries,
    )
  },

  /**
   * The pre-start card: PREVIEW_MAX expressions, chosen the same deterministic way, so what the
   * learner reads on the start screen is what the sheet opens on once they are inside.
   */
  preview(
    bank: readonly EverydayPhraseCategory[],
    caseJson = '',
    language = 'en',
    limit: number = PREVIEW_MAX,
  ): EverydayPhrase[] {
    const scene = EverydayPhrasebook.sceneExpressions(caseJson, language)
    const seed = EverydayPhrasebook.seedOf(caseJson)
    return take(distinctById([...scene, ...EverydayPhrasebook.spreadAcrossCategories(bank, seed, limit)]), limit)
  },

  /** Mark the concrete case that will actually start; no global pending flag can leak to another case. */
  markPreviewed(caseJson: string): string {
    return mutateRoot(caseJson, (root) => {
      const aids = root.optJSONObject('practice_aids') ?? new JSONObject()
      root.put('practice_aids', aids.put('phrasebook_previewed', true))
    })
  },

  /** Persist the exact resolved card at session creation, including rich display/drill metadata. */
  withSessionSnapshot(caseJson: string, card: PhrasebookCard | null): string {
    if (card === null) return caseJson
    return mutateRoot(caseJson, (root) => {
      root.put(
        SESSION_FIELD,
        new JSONObject()
          .put('version', 1)
          .put('title', card.title)
          .put('offered', new JSONArray(card.entries.map(phraseToJson)))
          .put('used_ids', new JSONArray()),
      )
    })
  },

  /** Update only usage while retaining the immutable offered snapshots. */
  withSessionUsage(caseJson: string, usedEnglish: Iterable<string>): string {
    const hasSession = parseOrNull(caseJson)?.optJSONObject(SESSION_FIELD) != null
    if (!hasSession) return caseJson
    return mutateRoot(caseJson, (root) => {
      const session = root.optJSONObject(SESSION_FIELD)
      if (session === null) return
      const ids = [...new Set([...usedEnglish].map((it) => ErrorIdentity.normalize(it)).filter((it) => ktIsNotBlank(it)))]
      session.put('used_ids', new JSONArray(ids))
      root.put(SESSION_FIELD, session)
    })
  },

  /** Rehydrate feedback/history without consulting a mutable asset bank. */
  sessionSnapshot(caseJson: string): PhrasebookSessionSnapshot | null {
    const root = parseOrNull(caseJson)
    if (root === null) return null
    const session = root.optJSONObject(SESSION_FIELD)
    if (session === null) return null
    const offeredArray = session.optJSONArray('offered')
    if (offeredArray === null) return null
    // mapIndexed over the *filtered* list: a dropped row shifts later metadata (Android behavior).
    const offered = phrasesFrom(offeredArray, 'en', '', '', false).map((parsed, index) => {
      const raw = offeredArray.optJSONObject(index)
      return raw === null ? parsed : everydayPhrase({
        ...parsed,
        categoryId: raw.optString('category_id'),
        categoryName: raw.optString('category_name'),
        sceneSpecific: raw.optBoolean('scene_specific', false),
      })
    })
    if (offered.length === 0) return null
    return new PhrasebookSessionSnapshot(
      session.optString('title'),
      offered,
      new Set(stringList(session.optJSONArray('used_ids'))),
    )
  },

  aidsFromCaseJson(caseJson: string): PhrasebookAidsUsed {
    const snapshot = EverydayPhrasebook.sessionSnapshot(caseJson)
    const root = parseOrNull(caseJson)
    const aids = root?.optJSONObject('practice_aids') ?? null
    return new PhrasebookAidsUsed(
      aids?.optInt('phrasebook_revealed', 0) ?? 0,
      aids?.optBoolean('phrasebook_previewed', false) === true,
      snapshot?.offered ?? [],
      snapshot?.used ?? [],
    )
  },

  /**
   * One phrase from each category in turn, cycling until [limit] is reached. Deterministic in
   * [seed]: the same scene must offer the same expressions on every recomposition.
   */
  spreadAcrossCategories(bank: readonly EverydayPhraseCategory[], seed: number, limit: number): EverydayPhrase[] {
    if (bank.length === 0 || limit <= 0) return []
    const picked: EverydayPhrase[] = []
    const rounds = Math.max(...bank.map((it) => it.phrases.length))
    for (let round = 0; round < rounds; round++) {
      for (let categoryIndex = 0; categoryIndex < bank.length; categoryIndex++) {
        if (picked.length >= limit) return picked
        // Rotate the category order as well as the phrase within it. Kotlin Int addition wraps.
        const category = bank[floorMod((seed + categoryIndex) | 0, bank.length)]
        if (round >= category.phrases.length) continue
        const offset = floorMod((seed + categoryIndex) | 0, category.phrases.length)
        const phrase = category.phrases[(offset + round) % category.phrases.length]
        if (!picked.some((it) => it.id === phrase.id)) picked.push(phrase)
      }
    }
    return picked
  },

  /** Stable per-case seed (32-bit String-hash style over UTF-16 units), so preview and sheet agree. */
  seedOf(caseJson: string): number {
    let id: string
    try {
      const root = new JSONObject(orEmptyObject(caseJson))
      const raw = root.optString('id')
      id = ktIsBlank(raw) ? root.optString('case_name') : raw
    } catch (e) {
      if (isCancellation(e)) throw e
      id = ''
    }
    let hash = 17
    for (let i = 0; i < id.length; i++) hash = (Math.imul(hash, 31) + id.charCodeAt(i)) | 0
    return hash
  },

  // ---- level 2 ----

  /** The frame for [sentence]: the opening kept, the tail replaced by a blank. */
  skeletonFor(sentence: string): string {
    const trimmed = ktTrim(sentence)
    if (trimmed.length === 0) return ''
    if (PhraseBlanks.hasBlank(trimmed)) return trimmed
    const punctuation = TRAILING_PUNCTUATION.find(trimmed)?.value ?? ''
    const body = ktTrim(trimmed.endsWith(punctuation) ? trimmed.slice(0, trimmed.length - punctuation.length) : trimmed)
    const words = WHITESPACE_SPLIT.split(body).filter((it) => it.length > 0)
    if (words.length < 3) return trimmed
    const keep = Math.min(Math.max(2, Math.trunc((words.length + 1) / 2)), words.length - 1)
    let head = words.slice(0, keep).join(' ')
    const strip = new Set([',', ';', ':', '—', '-'])
    let end = head.length
    while (end > 0 && strip.has(head[end - 1])) end--
    head = head.slice(0, end)
    return `${head} ${BLANK}${punctuation}`
  },

  // ---- the live tick ----

  /** Compile the card into CoverageEngine rules, so a line the learner says ticks itself off. */
  rulesFor(card: PhrasebookCard): ObjectiveRule[] {
    return card.entries.map((phrase) =>
      phrase.keywords.length === 0
        ? CoverageEngine.ruleFor(phrase.en)
        : CoverageEngine.ruleFor(phrase.en, new JSONObject().put('keywords', new JSONArray(phrase.keywords))))
  },

  /**
   * Whether the sheet should hold the microphone muted. Shares OpenBookMicPolicy with Open Book:
   * the function and frame are read; the finished sentence is said out loud.
   */
  shouldHoldMic(policy: OpenBookMicPolicy, level: PhrasebookLevel): boolean {
    if (policy === OpenBookMicPolicy.NEVER) return false
    if (policy === OpenBookMicPolicy.ALWAYS) return true
    // READING
    return LEVEL_STEPS[level] < LEVEL_STEPS.SENTENCE
  },
}
