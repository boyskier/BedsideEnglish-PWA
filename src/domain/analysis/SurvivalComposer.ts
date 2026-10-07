// Port of analysis/SurvivalComposer.kt — composable Survival English scenario assembly.
//
// Kotlin `Map<String, Any?>` inputs are accepted as JS Maps or plain objects (AnyMap, the
// convention of analysis/SessionMapper.ts); maps this file builds are JS Maps (LinkedHashMap
// order). `List` is a JS array; Kotlin `is Number` is `typeof === 'number'`.
//
// Android-only seams, ported behind injected interfaces:
//  - `Context.assets.open(name)` -> [SurvivalAssets.open] (returns the file text, throws if absent).
//  - `android.util.JsonReader` (streaming, strict mode) -> a small pull parser below
//    ([AndroidJsonReader]) with the same token API and the same early-exit behavior, so
//    [SurvivalComposer.loadSituation] / [SurvivalComposer.catalog] fail and succeed on the same
//    inputs as the Android streaming reads.
//  - `java.security.MessageDigest` SHA-256 -> a synchronous SHA-256 below.
//  - `SoftReference` bank cache -> a strong module-level cache (no memory-pressure eviction in JS).
import { JSONArray, JSONObject, isJsonNull } from '@/lib/orgjson'
import { ktDouble, ktIsBlank, toDoubleOrNull, toLongOrNull } from '@/lib/kt'
import { IllegalStateException, isCancellation } from '@/domain/api/JvmExceptions'
import { type AnyMap, isAnyMap, ktAnyToString, mapEntries, mapGet, mapHas } from './SessionMapper'

export type SMap = AnyMap

/** Lightweight row retained by the Survival picker instead of a full scenario object. */
export interface FrameSummary {
  id: string
  title: string
  category: string
  contentKey: string
  publicBrief: string
}

/** Picker-facing data: frames only; the full situation map is loaded on demand. */
export class Catalog {
  constructor(
    readonly frames: readonly FrameSummary[],
    readonly rapidFire: readonly string[],
    readonly personas: readonly Map<string, unknown>[],
    readonly roles: readonly Map<string, unknown>[],
    readonly goals: readonly Map<string, unknown>[],
    readonly twists: readonly Map<string, unknown>[],
    readonly userStates: readonly Map<string, unknown>[],
  ) {}
}

/** The whole Survival axis-bank set, deep-parsed into the maps every function here operates on. */
export class Banks {
  constructor(
    readonly situations: readonly Map<string, unknown>[],
    readonly rapidFire: readonly string[],
    readonly personas: readonly Map<string, unknown>[],
    readonly roles: readonly Map<string, unknown>[],
    readonly goals: readonly Map<string, unknown>[],
    readonly twists: readonly Map<string, unknown>[],
    readonly userStates: readonly Map<string, unknown>[],
  ) {}
}

/** `Context.assets` seam: the text of a shipped content file (public/content/<name>). Throws if unreadable. */
export interface SurvivalAssets {
  open(filename: string): string
}

// ── Deterministic-RNG seam (mirrors Python's rng=random parameter) ──────────

export interface Rng {
  /** ~ random.random(): a double in [0, 1). */
  nextDouble(): number
  /** ~ random.choice(seq). */
  choice<T>(items: readonly T[]): T
}

/** Kotlin `DefaultRng(random: Random = Random.Default)`; [random] returns a double in [0, 1). */
export class DefaultRng implements Rng {
  constructor(private readonly random: () => number = Math.random) {}
  nextDouble(): number { return this.random() }
  choice<T>(items: readonly T[]): T {
    if (items.length === 0) throw new Error('bound must be positive')
    return items[Math.floor(this.random() * items.length)]
  }
}

const DEFAULT_RNG: Rng = new DefaultRng()

// ── Defaults (mirror the module-level DEFAULT_* dicts) ──────────────────────

const DEFAULT_USER_VARIANT: ReadonlyMap<string, unknown> = new Map<string, unknown>([
  ['id', 'open'],
  ['public_user_context', ''],
  ['ai_private',
    'Do not assume whether the user is local, affected, knowledgeable, or ' +
    "confused. Let the user's first response establish their position and " +
    'adapt naturally.'],
])

const DEFAULT_PERSONA: ReadonlyMap<string, unknown> = new Map<string, unknown>([
  ['id', 'scenario_default'],
  ['label', 'Scenario default'],
  ['persona_profile', 'Use the counterpart role exactly as written in the scenario.'],
  ['speaking_style', 'Natural, concise everyday speech.'],
  ['behavior', "React to the user's actual answer and keep the interaction grounded."],
  ['compatible_categories', ['*']],
])

const DEFAULT_ROLE: ReadonlyMap<string, unknown> = new Map<string, unknown>([
  ['id', 'scenario_default_role'],
  ['label', 'Scenario-defined counterpart'],
  ['counterpart_role', '{scenario_role}'],
  ['role_behavior', "Use the scenario's concrete counterpart role exactly."],
  ['compatible_categories', ['*']],
])

const DEFAULT_GOAL: ReadonlyMap<string, unknown> = new Map<string, unknown>([
  ['id', 'scenario_followups'],
  ['label', 'Scenario follow-ups'],
  ['instruction', "Let the conversation follow the scenario's natural follow-up directions."],
  ['compatible_categories', ['*']],
])

const DEFAULT_TWIST: ReadonlyMap<string, unknown> = new Map<string, unknown>([
  ['id', 'no_extra_twist'],
  ['label', 'No extra twist'],
  ['instruction', ''],
  ['compatible_categories', ['*']],
])

const DEFAULT_COMPOSITION_WEIGHTS = new Map<string, number>([
  ['persona', 0.25],
  ['twist', 0.15],
  ['goal', 0.35],
  ['open_user_state', 0.60],
])

const GENERAL_PERSONA_IDS = new Set([
  'warm_question_asker', 'blunt_kind_solver', 'distracted_multitasker',
  'sarcastic_deadpan', 'shy_apologetic', 'dramatic_low_stakes', 'overly_formal',
  'quiet_observer', 'jokey_deflector', 'embarrassed_recoverer', 'detail_clarifier',
  'easily_impressed', 'soft_spoken_mumbler',
])

const GOAL_REQUIRED_ANY_TAGS = new Map<string, ReadonlySet<string>>([
  ['keep_smalltalk_alive', new Set(['social', 'peer', 'group', 'waiting', 'campus', 'food'])],
  ['confirm_information', new Set(['numbers', 'time', 'schedule', 'announcement', 'directions', 'price', 'policy', 'names'])],
  ['repair_misunderstanding', new Set(['misunderstanding', 'names', 'numbers', 'unexpected'])],
  ['joint_problem_solving', new Set(['shared_space', 'housing', 'travel', 'workplace', 'service', 'unexpected'])],
  ['polite_refusal_practice', new Set(['boundary', 'service', 'invitation', 'social'])],
  ['boundary_or_space_negotiation', new Set(['boundary', 'shared_space', 'housing'])],
  ['ask_for_or_give_directions', new Set(['directions', 'travel', 'campus', 'hospital'])],
  ['choose_between_options', new Set(['options', 'preference', 'ordering', 'food', 'service'])],
  ['clarify_price_or_terms', new Set(['price', 'money', 'policy', 'service'])],
  ['readback_numbers_or_codes', new Set(['numbers', 'readback', 'phone_call', 'time', 'price'])],
  ['correct_wrong_assumption', new Set(['misunderstanding', 'names', 'unexpected'])],
  ['make_or_decline_invitation', new Set(['invitation', 'social', 'group', 'peer'])],
  ['explain_simple_system', new Set(['policy', 'service', 'ordering', 'travel', 'campus', 'hospital'])],
  ['recover_from_awkwardness', new Set(['social', 'unexpected', 'names', 'group'])],
  ['ask_preference', new Set(['preference', 'options', 'ordering', 'food'])],
  ['apologize_and_fix', new Set(['unexpected', 'misunderstanding', 'shared_space', 'service'])],
  ['schedule_or_coordinate', new Set(['schedule', 'time', 'workplace', 'campus'])],
  ['soft_exit_practice', new Set(['social', 'boundary', 'service', 'group'])],
])

const TWIST_REQUIRED_ANY_TAGS = new Map<string, ReadonlySet<string>>([
  ['misheard_detail', new Set(['numbers', 'names', 'time', 'announcement', 'directions', 'misunderstanding'])],
  ['wrong_name_or_identity', new Set(['names', 'unexpected', 'service'])],
  ['numbers_too_fast', new Set(['numbers', 'time', 'price', 'phone_call', 'readback'])],
  ['app_or_machine_failure', new Set(['service', 'travel', 'ordering', 'housing'])],
  ['time_pressure', new Set(['time', 'schedule', 'travel', 'ordering', 'service', 'workplace'])],
  ['policy_confusion', new Set(['policy', 'service', 'travel', 'housing'])],
  ['overconfident_wrong', new Set(['misunderstanding', 'numbers', 'names'])],
  ['partial_information', new Set(['numbers', 'names', 'time', 'directions', 'announcement', 'policy'])],
  ['unexpected_upsell', new Set(['service', 'price', 'ordering'])],
  ['tiny_spill_or_mess', new Set(['food', 'shared_space', 'housing', 'workplace'])],
  ['shared_resource_shortage', new Set(['shared_space', 'workplace', 'food', 'housing'])],
  ['too_many_options', new Set(['options', 'ordering', 'preference', 'service'])],
  ['missing_receipt_or_proof', new Set(['proof', 'service', 'price'])],
  ['awkward_social_pressure', new Set(['social', 'group', 'invitation', 'boundary'])],
  ['public_attention', new Set(['social', 'group', 'unexpected'])],
  ['spelling_or_pronunciation', new Set(['names', 'numbers', 'phone_call'])],
  ['weather_or_delay', new Set(['travel', 'schedule', 'time'])],
  ['unclear_ownership', new Set(['shared_space', 'housing', 'ordering', 'unexpected'])],
  ['harmless_secret_or_surprise', new Set(['social', 'invitation', 'group', 'unexpected'])],
  ['needs_polite_exit', new Set(['social', 'boundary', 'service', 'group'])],
  ['culture_or_custom_question', new Set(['social', 'food', 'housing', 'campus'])],
])

const RECEPTIVE_AXES = new Set([
  'numbers', 'directions', 'announcement', 'phone_call', 'schedule', 'time',
  'price', 'money', 'ordering', 'travel', 'unexpected', 'names',
  'misunderstanding', 'policy', 'options',
])

const PRODUCTIVE_AXES = new Set([
  'boundary', 'negotiation', 'social', 'preference', 'peer',
  'invitation', 'group', 'service', 'shared_space',
])

// ── Small typed accessors over the loosely-typed Map<String, Any?> shape ────

/** `(this[key] as? String) ?: ""` */
function str(m: SMap, key: string): string {
  const v = mapGet(m, key)
  return typeof v === 'string' ? v : ''
}

/** `(this as? List<*>)?.mapNotNull { it as? String } ?: emptyList()` */
function asStringList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((it): it is string => typeof it === 'string') : []
}

const strList = (m: SMap, key: string): string[] => asStringList(mapGet(m, key))

/** `(v as? Map<*, *>)?.let { m -> m.entries.associate { it.key.toString() to it.value } }` */
function asMap(v: unknown): Map<string, unknown> | null {
  if (!isAnyMap(v)) return null
  const out = new Map<string, unknown>()
  for (const [k, x] of mapEntries(v)) out.set(String(k), x)
  return out
}

function mapList(m: SMap, key: string): Map<string, unknown>[] {
  const v = mapGet(m, key)
  if (!Array.isArray(v)) return []
  const out: Map<string, unknown>[] = []
  for (const it of v) {
    const mm = asMap(it)
    if (mm !== null) out.push(mm)
  }
  return out
}

function firstNonEmpty(...values: string[]): string {
  return values.find((it) => it.length > 0) ?? ''
}

const ifEmpty = (s: string, fallback: () => string): string => (s.length === 0 ? fallback() : s)

function intersects(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const x of a) if (b.has(x)) return true
  return false
}

/** Kotlin `sorted()` over strings (natural, UTF-16 order). */
const sortedStrings = (xs: Iterable<string>): string[] => [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

/** Kotlin `==` on the loosely-typed values (structural for List/Map, value for scalars). */
function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === undefined) a = null
  if (b === undefined) b = null
  if (a === b) return true
  if (a === null || b === null) return false
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => valuesEqual(x, b[i]))
  if (isAnyMap(a) && isAnyMap(b)) {
    const ea = mapEntries(a)
    const eb = mapEntries(b)
    if (ea.length !== eb.length) return false
    return ea.every(([k, v]) => mapHas(b, k) && valuesEqual(v, mapGet(b, k)))
  }
  return false
}

// ── Tag / category compatibility ────────────────────────────────────────────

function settingTags(situation: SMap): Set<string> {
  const tags = new Set<string>()
  for (const t of strList(situation, 'setting_tags')) tags.add(t)
  for (const t of strList(situation, 'goal_tags')) tags.add(t)
  for (const t of strList(situation, 'twist_tags')) tags.add(t)
  return tags
}

function matchesCategory(item: SMap, category: string | null): boolean {
  const listed = strList(item, 'compatible_categories')
  const compatibleCategories = listed.length === 0 ? ['*'] : listed
  return compatibleCategories.includes('*') || (category !== null && compatibleCategories.includes(category))
}

function matchesTags(item: SMap, situation: SMap): boolean {
  const tags = settingTags(situation)
  const requiresAny = new Set(strList(item, 'requires_any_tags'))
  if (requiresAny.size > 0 && !intersects(tags, requiresAny)) return false
  const excludesAny = new Set(strList(item, 'excludes_any_tags'))
  if (excludesAny.size > 0 && intersects(tags, excludesAny)) return false
  const compatibleTags = new Set(strList(item, 'compatible_tags'))
  if (compatibleTags.size > 0 && !intersects(tags, compatibleTags)) return false
  return true
}

function compatible(item: SMap, situation: SMap): boolean {
  const category = mapGet(situation, 'category')
  return matchesCategory(item, typeof category === 'string' ? category : null) && matchesTags(item, situation)
}

/** Apply semantic requirements for legacy bank rows with no tag metadata. */
function idTagCompatible(item: SMap, situation: SMap, requirements: ReadonlyMap<string, ReadonlySet<string>>): boolean {
  const required = requirements.get(str(item, 'id')) ?? new Set<string>()
  return required.size === 0 || intersects(required, settingTags(situation))
}

function compositionWeight(situation: SMap, name: string): number {
  const configured = asMap(mapGet(situation, 'composition_weights')) ?? new Map<string, unknown>()
  const dflt = DEFAULT_COMPOSITION_WEIGHTS.get(name)
  if (dflt === undefined) throw new Error(`Key ${name} is missing in the map.`)
  const raw = configured.get(name) ?? null
  if (raw === null) return dflt
  let value: number
  if (typeof raw === 'number') value = raw
  else if (typeof raw === 'string') {
    const parsed = toDoubleOrNull(raw)
    if (parsed === null) return dflt
    value = parsed
  } else return dflt
  return Math.min(1.0, Math.max(0.0, value))
}

function roleVariantMap(situation: SMap): Map<string, Map<string, unknown>> {
  const out = new Map<string, Map<string, unknown>>()
  const variants = mapGet(situation, 'role_variants')
  if (isAnyMap(variants)) {
    for (const [key, value] of mapEntries(variants)) {
      const m = asMap(value)
      if (m !== null) out.set(String(key), m)
    }
  } else if (Array.isArray(variants)) {
    for (const value of variants) {
      const m = asMap(value)
      if (m === null) continue
      const rawId = m.get('role_id')
      if (rawId === undefined || rawId === null) continue
      const roleId = ktAnyToString(rawId)
      if (roleId.length > 0) out.set(roleId, m)
    }
  }
  return out
}

function byId(items: readonly SMap[] | null | undefined): Map<string, SMap> {
  const out = new Map<string, SMap>()
  for (const item of items ?? []) {
    const id = mapGet(item, 'id')
    if (typeof id === 'string' && id.length > 0) out.set(id, item)
  }
  return out
}

function bankCandidates(situation: SMap, items: readonly SMap[] | null | undefined, ids: readonly string[] | null | undefined): SMap[] {
  if (items == null || items.length === 0) return []
  const index = byId(items)
  const pool = ids != null && ids.length > 0
    ? ids.flatMap((it) => { const hit = index.get(it); return hit === undefined ? [] : [hit] })
    : [...index.values()]
  return pool.filter((it) => compatible(it, situation))
}

// ── Weighted single-axis choice ─────────────────────────────────────────────

function choice(items: readonly SMap[], rng: Rng): SMap {
  if (items.length === 0) return new Map()
  return rng.choice(items)
}

const isEmptyMap = (m: SMap): boolean => mapEntries(m).length === 0

function chooseUserState(situation: SMap, candidates: readonly SMap[], rng: Rng): SMap {
  if (candidates.length === 0) return DEFAULT_USER_VARIANT
  const openStates = candidates.filter((it) => str(it, 'id') === 'open')
  if (openStates.length > 0 && rng.nextDouble() < compositionWeight(situation, 'open_user_state')) {
    return openStates[0]
  }
  const alternatives = candidates.filter((it) => str(it, 'id') !== 'open')
  return choice(alternatives.length === 0 ? candidates : alternatives, rng)
}

function chooseGoal(situation: SMap, candidates: readonly SMap[], rng: Rng): SMap {
  const defaultGoalId = str(DEFAULT_GOAL, 'id')
  const nonDefault = candidates.filter((it) => str(it, 'id') !== defaultGoalId)
  if (nonDefault.length > 0 && rng.nextDouble() < compositionWeight(situation, 'goal')) {
    return choice(nonDefault, rng)
  }
  return DEFAULT_GOAL
}

/** Choose at most one persona/twist challenge axis (they are mutually exclusive). */
function chooseSingleOverlay(
  situation: SMap,
  personaCandidates: readonly SMap[],
  twistCandidates: readonly SMap[],
  rng: Rng,
): [SMap, SMap, string] {
  const personas = personaCandidates.filter((it) => str(it, 'id') !== str(DEFAULT_PERSONA, 'id'))
  const twists = twistCandidates.filter((it) => str(it, 'id') !== str(DEFAULT_TWIST, 'id'))
  let personaWeight = personas.length > 0 ? compositionWeight(situation, 'persona') : 0.0
  let twistWeight = twists.length > 0 ? compositionWeight(situation, 'twist') : 0.0
  const total = personaWeight + twistWeight
  if (total > 0.95) {
    const scale = 0.95 / total
    personaWeight *= scale
    twistWeight *= scale
  }
  const roll = rng.nextDouble()
  if (roll < personaWeight) return [choice(personas, rng), DEFAULT_TWIST, 'persona']
  if (roll < personaWeight + twistWeight) return [DEFAULT_PERSONA, choice(twists, rng), 'twist']
  return [DEFAULT_PERSONA, DEFAULT_TWIST, 'ordinary']
}

function renderCounterpartRole(role: SMap, scenarioRole: string): string {
  const template = ifEmpty(str(role, 'counterpart_role'), () => '{scenario_role}')
  // Kotlin String.replace(old, new): literal, every occurrence.
  return template.split('{scenario_role}').join(scenarioRole)
}

/** Grouping key that weights the random pick by unique content instead of by row count. */
function situationContentKey(situation: SMap): string {
  const opener = str(situation, 'opener')
  return ktIsBlank(opener) ? str(situation, 'title') : opener
}

/** Keep the three situation-aware expressions for preview and composed session alike. */
function withDefaultKeyExpressions(situation: SMap): Map<string, unknown> {
  const result = new Map<string, unknown>(mapEntries(situation))
  const current = result.get('key_expressions')
  if (!(Array.isArray(current) && current.length > 0)) {
    result.set('key_expressions', defaultKeyExpressions(situation))
  }
  return result
}

/** Kotlin `String.trim(vararg chars)`. */
function trimChars(s: string, chars: string): string {
  let a = 0
  let b = s.length
  while (a < b && chars.includes(s[a])) a++
  while (b > a && chars.includes(s[b - 1])) b--
  return s.slice(a, b)
}

function defaultKeyExpressions(situation: SMap): Map<string, unknown>[] {
  const title = ifEmpty(str(situation, 'title'), () => 'this situation')
  const category = str(situation, 'category')
  const register = category === 'Shops & Services' || category === 'Hospital Hallway' ? 'polite' : 'casual'
  let lines: [string, string][]
  switch (category) {
    case 'Travel & Transit': lines = [
      ['Could you help me make sure I’ve got the details right?', 'Confirm the travel detail before acting'],
      ['Where should I go from here?', 'Ask for the next step'],
      ['Okay, thanks — I didn’t want to guess.', 'Acknowledge the help and avoid guessing'],
    ]; break
    case 'Food & Drink': lines = [
      ['Could you tell me what you’d recommend?', 'Ask for a recommendation'],
      ['Sorry, could we check the order one more time?', 'Confirm an order politely'],
      ['That sounds good — I’ll go with that, please.', 'Make a clear choice'],
    ]; break
    case 'Shops & Services': lines = [
      ['Hi, I need a little help with this.', 'Open a service request politely'],
      ['Could you tell me what my options are?', 'Ask about available options'],
      ['That works for me. Thanks for sorting it out.', 'Accept the solution warmly'],
    ]; break
    case 'Housing & Daily Life': lines = [
      ['Hey, do you have a minute to talk about this?', 'Open a practical conversation politely'],
      ['What do you think we should do?', 'Work out a shared solution'],
      ['Thanks — I appreciate you working this out with me.', 'Close a shared problem-solving conversation'],
    ]; break
    case 'Campus & Lab': lines = [
      ['Hey, are you here for this too?', 'Open with the shared campus situation'],
      ['I wasn’t quite sure about that — what do you think?', 'Ask a classmate or labmate for their view'],
      ['Anyway, good luck with the rest of your day.', 'Close the exchange naturally'],
    ]; break
    case 'Parties & Social': lines = [
      ['How do you know everyone here?', 'Open a social conversation'],
      ['That sounds fun — how did you get into it?', 'Keep the other person talking'],
      ['Nice talking with you. I’m going to grab a drink, but I’ll see you around.', 'Leave a social chat warmly'],
    ]; break
    case 'Hospital Hallway': lines = [
      ['Do you know where I should go for that?', 'Ask for practical direction'],
      ['Could you point me in the right direction?', 'Ask for help without overexplaining'],
      ['Thanks — that really helps.', 'Acknowledge quick help'],
    ]; break
    case 'Hangouts & Long Talks': lines = [
      ['That sounds like a good plan. I’m in.', 'Join a relaxed plan'],
      ['Tell me more — how did that happen?', 'Keep a longer conversation going'],
      ['I should probably get going soon, but this was nice.', 'Leave a hangout warmly'],
    ]; break
    case 'Dating & Romance': lines = [
      ['I’d be up for that — what did you have in mind?', 'Show interest while asking for a clear plan'],
      ['That sounds fun. I’d like to get to know you better.', 'Respond warmly and naturally'],
      ['No pressure at all — whatever feels comfortable for you.', 'Keep the interaction respectful and low-pressure'],
    ]; break
    default: lines = [
      ['Sorry, I wasn’t expecting that — what happened?', 'React calmly to a surprise'],
      ['Are you okay? Is there anything I can do?', 'Check on the other person and offer help'],
      ['Glad we got that sorted out.', 'Close an unexpected interaction positively'],
    ]
  }
  return lines.map(([english, fn]) => new Map<string, unknown>([
    ['en', english],
    ['function', fn],
    ['gloss', new Map<string, unknown>([
      ['en', fn],
      ['ko', `${title} 상황에서 자연스럽게 쓰는 표현`],
    ])],
    ['register', register],
    ['why', `Written for the ${ifEmpty(category, () => 'everyday')} scene: ${title}.`],
    ['keywords', english.split('—').join(' ').split(' ')
      .map((it) => trimChars(it.toLowerCase(), ',.?'))
      .filter((it) => it.length >= 4)],
  ]))
}

// ── Case dict / JSON boundary ───────────────────────────────────────────────

/** Assemble the persisted per-session case from a composed situation. */
function buildCaseDict(situation: SMap, accent: string, style: string): Map<string, unknown> {
  const get = (k: string): unknown => mapGet(situation, k)
  const id = ifEmpty(str(situation, 'id'), () => 'survival_rapid_fire')
  const realizationHash = sha256Prefix(stableJson(situation), 16)
  const c = new Map<string, unknown>()
  c.set('id', id)
  c.set('patient_name', ifEmpty(str(situation, 'title'), () => 'Everyday Reaction Sprint'))
  c.set('survival_mode', true)
  c.set('scenario_type', ifEmpty(str(situation, 'scenario_type'), () => 'situation'))
  c.set('category', get('category'))
  c.set('setting', SurvivalComposer.publicBriefFor(situation))
  c.set('public_brief', SurvivalComposer.publicBriefFor(situation))
  c.set('surprise_reveal', SurvivalComposer.surpriseRevealFor(situation))
  // Persist every field that materially shaped the live prompt.
  c.set('opener', get('opener'))
  c.set('followups', strList(situation, 'followups'))
  c.set('spice', get('spice'))
  c.set('question_samples', strList(situation, 'question_samples'))
  c.set('public_user_context', get('public_user_context'))
  // Scene-specific model expressions (EverydayPhrasebook.SCENE_FIELD).
  c.set('key_expressions', get('key_expressions'))
  c.set('hidden_scene', get('hidden_scene'))
  c.set('ai_private', get('ai_private'))
  c.set('counterpart_role', get('counterpart_role'))
  c.set('scenario_counterpart_role', get('scenario_counterpart_role'))
  c.set('ai_role_id', get('role_id'))
  c.set('ai_role_label', get('role_label'))
  c.set('role_behavior', get('role_behavior'))
  c.set('user_variant_id', get('user_variant_id'))
  c.set('user_state_id', get('user_state_id'))
  c.set('user_state_label', get('user_state_label'))
  c.set('user_variant_private', get('user_variant_private'))
  c.set('interaction_goal_id', get('interaction_goal_id'))
  c.set('interaction_goal_label', get('interaction_goal_label'))
  c.set('interaction_goal_instruction', get('interaction_goal_instruction'))
  c.set('twist_id', get('twist_id'))
  c.set('twist_label', get('twist_label'))
  c.set('twist_instruction', get('twist_instruction'))
  c.set('ai_persona_id', get('persona_id'))
  c.set('ai_persona_label', get('persona_label'))
  c.set('persona_profile', get('persona_profile'))
  c.set('persona_speaking_style', get('persona_speaking_style'))
  c.set('persona_behavior', get('persona_behavior'))
  c.set('composition_schema_version', get('composition_schema_version'))
  c.set('composition_challenge_axis', get('composition_challenge_axis'))
  c.set('realization_hash', realizationHash)
  c.set('setting_tags', strList(situation, 'setting_tags'))
  c.set('receptive_skill_tags', strList(situation, 'receptive_skill_tags'))
  c.set('productive_skill_tags', strList(situation, 'productive_skill_tags'))
  c.set('listening_accent', accent)
  c.set('speech_style', style)
  // The AI always opens in this tab — like real life, where the situation happens TO you.
  c.set('kickoff_text',
    '(You are already in the scene together. Open the conversation now with your ' +
    'opening line, exactly as your instructions describe.)')
  return c
}

function jsonToValue(v: unknown): unknown {
  if (v instanceof JSONObject) return jsonObjectToMap(v)
  if (v instanceof JSONArray) return jsonArrayToList(v)
  if (isJsonNull(v)) return null
  return v
}

function jsonObjectToMap(obj: JSONObject): Map<string, unknown> {
  const out = new Map<string, unknown>()
  for (const key of obj.keys()) out.set(key, jsonToValue(obj.get(key)))
  return out
}

function jsonArrayToList(arr: JSONArray): unknown[] {
  const out: unknown[] = []
  for (let i = 0; i < arr.length(); i++) out.push(jsonToValue(arr.get(i)))
  return out
}

function mapToJson(value: unknown): unknown {
  if (isAnyMap(value)) {
    const o = new JSONObject()
    for (const [k, v] of mapEntries(value)) o.put(String(k), mapToJson(v))
    return o
  }
  if (Array.isArray(value)) {
    const a = new JSONArray()
    for (const v of value) a.put(mapToJson(v))
    return a
  }
  if (value === null || value === undefined) return JSONObject.NULL
  return value
}

/** Kotlin `value.toString()` for the scalars a composed situation holds. */
function scalarToString(v: unknown): string {
  if (typeof v === 'number') return Number.isInteger(v) && !Object.is(v, -0) ? String(v) : ktDouble(v)
  return ktAnyToString(v)
}

/** Realization hash input (stable id, need not byte-match Python). No escaping, as in Kotlin. */
function stableJson(value: unknown): string {
  if (isAnyMap(value)) {
    const entries = mapEntries(value).map(([k, v]) => [String(k), v] as [string, unknown])
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    return '{' + entries.map(([k, v]) => `"${k}":${stableJson(v)}`).join(',') + '}'
  }
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']'
  if (typeof value === 'string') return `"${value}"`
  if (value === null || value === undefined) return 'null'
  return scalarToString(value)
}

// ── SHA-256 (java.security.MessageDigest "SHA-256") ─────────────────────────

const K256 = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

/** SHA-256 digest of [bytes]. */
export function sha256(bytes: Uint8Array): Uint8Array {
  const bitLen = bytes.length * 8
  const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000))
  view.setUint32(padded.length - 4, bitLen >>> 0)
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19])
  const w = new Uint32Array(64)
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n))
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let [a, b, c, d, e, f, g, hh] = [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7]]
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (hh + S1 + ch + K256[i] + w[i]) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      hh = g; g = f; f = e; e = (d + t1) >>> 0
      d = c; c = b; b = a; a = (t1 + t2) >>> 0
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0
  }
  const out = new Uint8Array(32)
  const ov = new DataView(out.buffer)
  for (let i = 0; i < 8; i++) ov.setUint32(i * 4, h[i])
  return out
}

function sha256Prefix(input: string, length: number): string {
  const digest = sha256(new TextEncoder().encode(input))
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('').slice(0, length)
}

// ── android.util.JsonReader (strict mode) pull parser ──────────────────────

type JsonToken = 'BEGIN_ARRAY' | 'END_ARRAY' | 'BEGIN_OBJECT' | 'END_OBJECT' | 'NAME' | 'STRING' | 'NUMBER' | 'BOOLEAN' | 'NULL' | 'END_DOCUMENT'
type Scope = 'EMPTY_ARRAY' | 'NONEMPTY_ARRAY' | 'EMPTY_OBJECT' | 'DANGLING_NAME' | 'NONEMPTY_OBJECT' | 'EMPTY_DOCUMENT' | 'NONEMPTY_DOCUMENT'

const NUMBER_LITERAL = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/

/**
 * Port of the android.util.JsonReader API the Kotlin uses (beginObject/hasNext/nextName/nextString/
 * skipValue/peek/...), strict (non-lenient) mode. Tokens are read lazily, so a caller that stops
 * early never sees later syntax errors — the same as the streaming Android reads.
 */
class AndroidJsonReader {
  private pos = 0
  private readonly stack: Scope[] = ['EMPTY_DOCUMENT']
  private peeked: { token: JsonToken; value: string } | null = null

  constructor(private readonly s: string) {}

  private fail(message: string): never {
    throw new IllegalStateException(`${message} at character ${this.pos}`)
  }

  private nextNonWhitespace(): string | null {
    while (this.pos < this.s.length) {
      const c = this.s[this.pos++]
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') continue
      return c
    }
    return null
  }

  private readQuoted(): string {
    let out = ''
    for (;;) {
      if (this.pos >= this.s.length) this.fail('Unterminated string')
      const c = this.s[this.pos++]
      if (c === '"') return out
      if (c !== '\\') { out += c; continue }
      if (this.pos >= this.s.length) this.fail('Unterminated escape sequence')
      const e = this.s[this.pos++]
      switch (e) {
        case 'u': {
          const hex = this.s.slice(this.pos, this.pos + 4)
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.fail(`\\u${hex}`)
          out += String.fromCharCode(parseInt(hex, 16))
          this.pos += 4
          break
        }
        case 't': out += '\t'; break
        case 'b': out += '\b'; break
        case 'n': out += '\n'; break
        case 'r': out += '\r'; break
        case 'f': out += '\f'; break
        default: out += e // '\'', '"', '\\', '/' and any other escaped char: itself
      }
    }
  }

  private readValue(): { token: JsonToken; value: string } {
    const c = this.nextNonWhitespace()
    if (c === null) this.fail('End of input')
    if (c === '{') { this.stack.push('EMPTY_OBJECT'); return { token: 'BEGIN_OBJECT', value: '' } }
    if (c === '[') { this.stack.push('EMPTY_ARRAY'); return { token: 'BEGIN_ARRAY', value: '' } }
    if (c === '"') return { token: 'STRING', value: this.readQuoted() }
    if (c === "'") this.fail('Use JsonReader.setLenient(true) to accept malformed JSON')
    // Unquoted literal: read up to a delimiter.
    const start = this.pos - 1
    while (this.pos < this.s.length && !'/\\;#={}[]:, \t\f\r\n'.includes(this.s[this.pos])) this.pos++
    const literal = this.s.slice(start, this.pos)
    if (literal.length === 0) this.fail('Expected literal value')
    const lower = literal.toLowerCase()
    if (lower === 'null') return { token: 'NULL', value: 'null' }
    if (lower === 'true' || lower === 'false') return { token: 'BOOLEAN', value: lower }
    if (NUMBER_LITERAL.test(literal)) return { token: 'NUMBER', value: literal }
    return this.fail('Use JsonReader.setLenient(true) to accept malformed JSON')
  }

  private readNext(): { token: JsonToken; value: string } {
    const top = this.stack[this.stack.length - 1]
    switch (top) {
      case 'EMPTY_ARRAY':
      case 'NONEMPTY_ARRAY': {
        this.stack[this.stack.length - 1] = 'NONEMPTY_ARRAY'
        const c = this.nextNonWhitespace()
        if (c === null) this.fail('End of input')
        if (c === ']') { this.stack.pop(); return { token: 'END_ARRAY', value: '' } }
        if (top === 'NONEMPTY_ARRAY') {
          if (c !== ',') this.fail('Unterminated array')
        } else {
          this.pos--
        }
        return this.readValue()
      }
      case 'EMPTY_OBJECT':
      case 'NONEMPTY_OBJECT': {
        if (top === 'NONEMPTY_OBJECT') {
          const c = this.nextNonWhitespace()
          if (c === '}') { this.stack.pop(); return { token: 'END_OBJECT', value: '' } }
          if (c !== ',') this.fail('Unterminated object')
        }
        const c = this.nextNonWhitespace()
        if (top === 'EMPTY_OBJECT' && c === '}') { this.stack.pop(); return { token: 'END_OBJECT', value: '' } }
        this.stack[this.stack.length - 1] = 'DANGLING_NAME'
        if (c !== '"') this.fail('Use JsonReader.setLenient(true) to accept malformed JSON')
        return { token: 'NAME', value: this.readQuoted() }
      }
      case 'DANGLING_NAME': {
        this.stack[this.stack.length - 1] = 'NONEMPTY_OBJECT'
        if (this.nextNonWhitespace() !== ':') this.fail("Expected ':'")
        return this.readValue()
      }
      case 'EMPTY_DOCUMENT': {
        this.stack[this.stack.length - 1] = 'NONEMPTY_DOCUMENT'
        const v = this.readValue()
        if (v.token !== 'BEGIN_ARRAY' && v.token !== 'BEGIN_OBJECT') this.fail("Expected JSON document to start with '[' or '{'")
        return v
      }
      default: {
        const c = this.nextNonWhitespace()
        if (c === null) return { token: 'END_DOCUMENT', value: '' }
        return this.fail('Use JsonReader.setLenient(true) to accept malformed JSON')
      }
    }
  }

  peek(): JsonToken {
    if (this.peeked === null) this.peeked = this.readNext()
    return this.peeked.token
  }

  private advance(): { token: JsonToken; value: string } {
    this.peek()
    const p = this.peeked!
    this.peeked = null
    return p
  }

  private expect(token: JsonToken): string {
    const t = this.peek()
    if (t !== token) this.fail(`Expected ${token} but was ${t}`)
    return this.advance().value
  }

  beginObject(): void { this.expect('BEGIN_OBJECT') }
  endObject(): void { this.expect('END_OBJECT') }
  beginArray(): void { this.expect('BEGIN_ARRAY') }
  endArray(): void { this.expect('END_ARRAY') }
  nextName(): string { return this.expect('NAME') }
  hasNext(): boolean {
    const t = this.peek()
    return t !== 'END_OBJECT' && t !== 'END_ARRAY'
  }
  /** STRING, or a NUMBER's literal text; anything else throws. */
  nextString(): string {
    const t = this.peek()
    if (t !== 'STRING' && t !== 'NUMBER') this.fail(`Expected a string but was ${t}`)
    return this.advance().value
  }
  nextBoolean(): boolean { return this.expect('BOOLEAN') === 'true' }
  nextNull(): void { this.expect('NULL') }
  skipValue(): void {
    let count = 0
    do {
      const t = this.advance().token
      if (t === 'BEGIN_ARRAY' || t === 'BEGIN_OBJECT') count++
      else if (t === 'END_ARRAY' || t === 'END_OBJECT') count--
      else if (t === 'END_DOCUMENT') this.fail('End of input')
    } while (count !== 0)
  }
}

function readFrameSummary(reader: AndroidJsonReader): FrameSummary {
  let id = ''
  let title = ''
  let category = ''
  let opener = ''
  let publicBrief = ''
  let setting = ''
  reader.beginObject()
  while (reader.hasNext()) {
    switch (reader.nextName()) {
      case 'id': id = reader.nextString(); break
      case 'title': title = reader.nextString(); break
      case 'category': category = reader.nextString(); break
      case 'opener': opener = reader.nextString(); break
      case 'public_brief': publicBrief = reader.nextString(); break
      case 'setting': setting = reader.nextString(); break
      default: reader.skipValue()
    }
  }
  reader.endObject()
  const brief = ktIsBlank(publicBrief) ? setting : publicBrief
  return {
    id,
    title,
    category,
    contentKey: ktIsBlank(opener) ? title : opener,
    publicBrief: ktIsBlank(brief) ? 'A real-life situation starts around you.' : brief,
  }
}

function readJsonValue(reader: AndroidJsonReader): unknown {
  switch (reader.peek()) {
    case 'BEGIN_OBJECT': {
      const out = new Map<string, unknown>()
      reader.beginObject()
      while (reader.hasNext()) {
        const name = reader.nextName()
        out.set(name, readJsonValue(reader))
      }
      reader.endObject()
      return out
    }
    case 'BEGIN_ARRAY': {
      const out: unknown[] = []
      reader.beginArray()
      while (reader.hasNext()) out.push(readJsonValue(reader))
      reader.endArray()
      return out
    }
    case 'STRING': return reader.nextString()
    case 'NUMBER': {
      const raw = reader.nextString()
      return toLongOrNull(raw) ?? toDoubleOrNull(raw) ?? raw
    }
    case 'BOOLEAN': return reader.nextBoolean()
    case 'NULL': reader.nextNull(); return null
    default: reader.skipValue(); return null
  }
}

/**
 * The source bank writes `id` first. Until it is seen, leading fields are preserved; after a
 * non-match is known, the remainder is skipped.
 */
function readSituationIfMatching(reader: AndroidJsonReader, targetId: string): Map<string, unknown> | null {
  const result = new Map<string, unknown>()
  let idSeen = false
  let matches = false
  reader.beginObject()
  while (reader.hasNext()) {
    const name = reader.nextName()
    if (name === 'id') {
      const id = reader.nextString()
      idSeen = true
      matches = id === targetId
      if (matches) result.set(name, id)
      else result.clear()
    } else if (!idSeen || matches) {
      result.set(name, readJsonValue(reader))
    } else {
      reader.skipValue()
    }
  }
  reader.endObject()
  return matches ? result : null
}

function loadFrameSummaries(context: SurvivalAssets): [FrameSummary[], string[]] {
  try {
    const frames: FrameSummary[] = []
    const rapidFire: string[] = []
    const reader = new AndroidJsonReader(context.open('survival_situations.json'))
    reader.beginObject()
    while (reader.hasNext()) {
      switch (reader.nextName()) {
        case 'situations':
          reader.beginArray()
          while (reader.hasNext()) frames.push(readFrameSummary(reader))
          reader.endArray()
          break
        case 'rapid_fire_questions':
          reader.beginArray()
          while (reader.hasNext()) rapidFire.push(reader.nextString())
          reader.endArray()
          break
        default:
          reader.skipValue()
      }
    }
    reader.endObject()
    return [frames.filter((it) => !ktIsBlank(it.id)), rapidFire]
  } catch (e) {
    if (isCancellation(e)) throw e
    return [[], []]
  }
}

function loadSituations(context: SurvivalAssets): [Map<string, unknown>[], string[]] {
  try {
    const root = new JSONObject(context.open('survival_situations.json'))
    const situationsArr = root.optJSONArray('situations')
    const situations = situationsArr === null ? [] : jsonArrayToList(situationsArr).flatMap((v) => {
      const m = asMap(v)
      return m === null ? [] : [m]
    })
    const rf = root.optJSONArray('rapid_fire_questions')
    const rapidFire: string[] = []
    if (rf !== null) for (let i = 0; i < rf.length(); i++) rapidFire.push(rf.optString(i))
    return [situations, rapidFire]
  } catch (e) {
    if (isCancellation(e)) throw e
    return [[], []]
  }
}

function loadBank(context: SurvivalAssets, filename: string, key: string): Map<string, unknown>[] {
  try {
    const root = new JSONObject(context.open(filename))
    const arr = root.optJSONArray(key)
    if (arr === null) return []
    return jsonArrayToList(arr).flatMap((v) => {
      const m = asMap(v)
      return m === null ? [] : [m]
    })
  } catch (e) {
    if (isCancellation(e)) throw e
    return []
  }
}

// Kotlin keeps these per process (SoftReference / @Volatile field). The PWA keeps them per page.
let cachedBanks: Banks | null = null
let cachedCatalog: Catalog | null = null

export const SurvivalComposer = {
  DefaultRng,
  DEFAULT_USER_VARIANT,
  DEFAULT_PERSONA,
  DEFAULT_ROLE,
  DEFAULT_GOAL,
  DEFAULT_TWIST,

  // ── Public-brief / surprise-reveal ──

  publicBriefFor(situation: SMap): string {
    return firstNonEmpty(
      str(situation, 'public_brief'),
      str(situation, 'setting'),
      'A real-life situation starts around you.',
    )
  },

  surpriseRevealFor(situation: SMap): string {
    return firstNonEmpty(
      str(situation, 'surprise_reveal'),
      str(situation, 'public_brief'),
      str(situation, 'setting'),
      'A real-life situation just started.',
    )
  },

  // ── Compatible-bank selectors ──

  compatiblePersonas(situation: SMap, personas: readonly SMap[] | null | undefined): SMap[] {
    if (personas == null || personas.length === 0) return [DEFAULT_PERSONA]
    const matches = personas.filter((p) =>
      compatible(p, situation) && (
        GENERAL_PERSONA_IDS.has(str(p, 'id')) ||
        strList(p, 'compatible_tags').length > 0 ||
        strList(p, 'requires_any_tags').length > 0 ||
        strList(p, 'excludes_any_tags').length > 0
      ))
    return matches.length === 0 ? [DEFAULT_PERSONA] : matches
  },

  compatibleRoles(situation: SMap, roles: readonly SMap[] | null | undefined): SMap[] {
    const index = byId(roles)
    const defaultId = str(DEFAULT_ROLE, 'id')
    const dflt = index.get(defaultId) ?? DEFAULT_ROLE
    const matches: SMap[] = [dflt]
    for (const [roleId, realization] of roleVariantMap(situation)) {
      const item = index.get(roleId)
      if (item !== undefined && roleId !== defaultId && str(realization, 'opener').length > 0 &&
        compatible(item, situation)) {
        matches.push(item)
      }
    }
    return matches
  },

  compatibleGoals(situation: SMap, goals: readonly SMap[] | null | undefined): SMap[] {
    const ids = strList(situation, 'interaction_goal_ids')
    const matches = bankCandidates(situation, goals, ids)
      .filter((it) => idTagCompatible(it, situation, GOAL_REQUIRED_ANY_TAGS))
    return matches.length === 0 ? [DEFAULT_GOAL] : matches
  },

  compatibleTwists(situation: SMap, twists: readonly SMap[] | null | undefined): SMap[] {
    const defaultTwistId = str(DEFAULT_TWIST, 'id')
    const listed = strList(situation, 'twist_candidate_ids')
    const ids = listed.length === 0 ? ['no_extra_twist'] : listed
    const matches = bankCandidates(situation, twists, ids).filter((it) =>
      str(it, 'id') === defaultTwistId || idTagCompatible(it, situation, TWIST_REQUIRED_ANY_TAGS))
    return matches.length === 0 ? [DEFAULT_TWIST] : matches
  },

  compatibleUserStates(situation: SMap, userStates: readonly SMap[] | null | undefined): SMap[] {
    const local = mapList(situation, 'user_variants')
    if (local.length > 0) return local
    const ids = strList(situation, 'user_state_ids')
    const matches = bankCandidates(situation, userStates, ids)
    return matches.length === 0 ? [DEFAULT_USER_VARIANT] : matches
  },

  // ── Novelty tracking ──

  /** Stable key for counting unique Survival combinations already practised. */
  survivalVariantKey(c: SMap, includeListening = false): string {
    const parts = [
      str(c, 'id'),
      firstNonEmpty(str(c, 'ai_role_id'), str(c, 'role_id')),
      firstNonEmpty(str(c, 'ai_persona_id'), str(c, 'persona_id')),
      firstNonEmpty(str(c, 'user_state_id'), str(c, 'user_variant_id')),
      str(c, 'interaction_goal_id'),
      str(c, 'twist_id'),
    ]
    if (includeListening) {
      parts.push(str(c, 'listening_accent'))
      parts.push(str(c, 'speech_style'))
    }
    return parts.join('|')
  },

  /**
   * Choose a least-practised scenario frame, breaking ties randomly (grouped by unique content so
   * padded near-duplicate batches are not over-drawn). [excludeIds] is best-effort.
   */
  chooseNovelSituation(
    situations: readonly SMap[],
    practiceCounts: ReadonlyMap<string, number> | null = null,
    excludeIds: ReadonlySet<string> | null = null,
    preferredTags: ReadonlySet<string> | null = null,
    rng: Rng = DEFAULT_RNG,
  ): SMap {
    // Hangout frames are opt-in only; rapid-fire frames are never a random pick.
    let pool = situations.filter((it) => {
      const t = str(it, 'scenario_type')
      return t !== 'rapid_fire' && t !== 'hangout'
    })
    if (pool.length === 0) return new Map()

    const excluded = excludeIds ?? new Set<string>()
    const withoutRecent = pool.filter((it) => !excluded.has(str(it, 'id')))
    if (withoutRecent.length > 0) pool = withoutRecent

    const counts = practiceCounts ?? new Map<string, number>()
    const countOf = (it: SMap) => counts.get(str(it, 'id')) ?? 0
    const lowestCount = Math.min(...pool.map(countOf))
    let leastPractised = pool.filter((it) => countOf(it) === lowestCount)
    const wanted = preferredTags ?? new Set<string>()
    if (wanted.size > 0) {
      const focused = leastPractised.filter((it) => intersects(settingTags(it), wanted))
      if (focused.length > 0) leastPractised = focused
    }
    const groupMap = new Map<string, SMap[]>()
    for (const it of leastPractised) {
      const key = situationContentKey(it)
      const g = groupMap.get(key)
      if (g) g.push(it)
      else groupMap.set(key, [it])
    }
    const groups = [...groupMap.values()]
    return rng.choice(rng.choice(groups))
  },

  // ── Compose ──

  /**
   * Build a concrete Survival English scenario for one session. The returned map is safe to persist
   * as `raw_case_json` and preserves legacy keys while adding the exact overlay choices.
   */
  composeSurvivalSituation(
    situation: SMap,
    personas: readonly SMap[] | null = null,
    roles: readonly SMap[] | null = null,
    goals: readonly SMap[] | null = null,
    twists: readonly SMap[] | null = null,
    userStates: readonly SMap[] | null = null,
    rng: Rng = DEFAULT_RNG,
  ): Map<string, unknown> {
    if (str(situation, 'scenario_type') === 'rapid_fire') return new Map(mapEntries(situation))

    const composed = withDefaultKeyExpressions(situation)
    const roleChoice = choice(SurvivalComposer.compatibleRoles(situation, roles), rng)
    const role = isEmptyMap(roleChoice) ? DEFAULT_ROLE : roleChoice
    const goal = chooseGoal(situation, SurvivalComposer.compatibleGoals(situation, goals), rng)
    const variant = chooseUserState(situation, SurvivalComposer.compatibleUserStates(situation, userStates), rng)
    const [persona, twist, challengeAxis] = chooseSingleOverlay(
      situation,
      SurvivalComposer.compatiblePersonas(situation, personas),
      SurvivalComposer.compatibleTwists(situation, twists),
      rng,
    )

    // Backward-compatible scenario role: older data used `persona` for the whole counterpart.
    const scenarioRole = firstNonEmpty(
      str(situation, 'counterpart_role'),
      str(situation, 'persona'),
      'a person in this real-life scene',
    )
    const defaultRoleId = str(DEFAULT_ROLE, 'id')
    const roleVariant: SMap = roleVariantMap(situation).get(str(role, 'id')) ?? new Map()
    const counterpartRole = ifEmpty(str(roleVariant, 'counterpart_role'), () => renderCounterpartRole(role, scenarioRole))
    if (str(role, 'id') !== defaultRoleId) {
      composed.set('opener', mapGet(roleVariant, 'opener'))
      if (strList(roleVariant, 'followups').length > 0) {
        composed.set('followups', strList(roleVariant, 'followups'))
      }
      if (str(roleVariant, 'public_brief').length > 0) {
        composed.set('public_brief', mapGet(roleVariant, 'public_brief'))
      }
    }

    composed.set('counterpart_role', counterpartRole)
    composed.set('scenario_counterpart_role', scenarioRole)
    composed.set('public_brief', ifEmpty(str(roleVariant, 'public_brief'), () => SurvivalComposer.publicBriefFor(situation)))
    composed.set('surprise_reveal', ifEmpty(str(roleVariant, 'surprise_reveal'), () => SurvivalComposer.surpriseRevealFor(situation)))
    if (!composed.has('hidden_scene')) composed.set('hidden_scene', '')
    if (!composed.has('ai_private')) composed.set('ai_private', str(situation, 'spice'))
    composed.set('composition_schema_version', 4)
    composed.set('composition_challenge_axis', challengeAxis)
    // Stable ordering is part of the persisted realization/hash contract.
    composed.set('setting_tags', sortedStrings(settingTags(situation)))

    const roleId = mapGet(role, 'id')
    const roleLabel = mapGet(role, 'label')
    composed.set('role_id', typeof roleId === 'string' ? roleId : defaultRoleId)
    composed.set('role_label', typeof roleLabel === 'string' ? roleLabel : str(DEFAULT_ROLE, 'label'))
    composed.set('role_behavior', str(role, 'role_behavior'))

    const personaId = mapGet(persona, 'id')
    const personaLabel = mapGet(persona, 'label')
    composed.set('persona_id', typeof personaId === 'string' ? personaId : str(DEFAULT_PERSONA, 'id'))
    composed.set('persona_label', typeof personaLabel === 'string' ? personaLabel : str(DEFAULT_PERSONA, 'label'))
    composed.set('persona_profile', str(persona, 'persona_profile'))
    composed.set('persona_speaking_style', str(persona, 'speaking_style'))
    composed.set('persona_behavior', str(persona, 'behavior'))

    const variantId = mapGet(variant, 'id')
    const variantLabel = mapGet(variant, 'label')
    const userStateId = typeof variantId === 'string' ? variantId : str(DEFAULT_USER_VARIANT, 'id')
    composed.set('user_state_id', userStateId)
    composed.set('user_state_label', typeof variantLabel === 'string' ? variantLabel : userStateId)
    // Keep legacy name for older analysis/session code.
    composed.set('user_variant_id', userStateId)
    composed.set('public_user_context', str(variant, 'public_user_context'))
    composed.set('user_variant_private', str(variant, 'ai_private'))

    const goalId0 = mapGet(goal, 'id')
    const goalLabel = mapGet(goal, 'label')
    composed.set('interaction_goal_id', typeof goalId0 === 'string' ? goalId0 : str(DEFAULT_GOAL, 'id'))
    composed.set('interaction_goal_label', typeof goalLabel === 'string' ? goalLabel : str(DEFAULT_GOAL, 'label'))
    composed.set('interaction_goal_instruction', str(goal, 'instruction'))
    const goalFollowups = strList(goal, 'followups')
    if (goalFollowups.length > 0) {
      composed.set('followups', [...asStringList(composed.get('followups')), ...goalFollowups])
    }

    const twistId = mapGet(twist, 'id')
    const twistLabel = mapGet(twist, 'label')
    composed.set('twist_id', typeof twistId === 'string' ? twistId : str(DEFAULT_TWIST, 'id'))
    composed.set('twist_label', typeof twistLabel === 'string' ? twistLabel : str(DEFAULT_TWIST, 'label'))
    composed.set('twist_instruction', str(twist, 'instruction'))

    const tags = new Set(asStringList(composed.get('setting_tags')))
    composed.set('receptive_skill_tags', sortedStrings([...tags].filter((it) => RECEPTIVE_AXES.has(it))))
    const storedGoalId = composed.get('interaction_goal_id')
    const goalId = typeof storedGoalId === 'string' ? ifEmpty(storedGoalId, () => 'conversation') : 'conversation'
    const productive = new Set<string>()
    productive.add(goalId)
    for (const t of tags) if (PRODUCTIVE_AXES.has(t)) productive.add(t)
    composed.set('productive_skill_tags', sortedStrings(productive))

    const errors = SurvivalComposer.validateSurvivalRealization(situation, composed)
    if (errors.length > 0) {
      const sid = mapGet(situation, 'id')
      throw new IllegalStateException(
        `Invalid Survival realization for ${sid == null ? '?' : ktAnyToString(sid)}: ` + errors.join('; '),
      )
    }
    return composed
  },

  /** Return structural/semantic invariant violations for one realization. */
  validateSurvivalRealization(situation: SMap, composed: SMap): string[] {
    const errors: string[] = []
    if (ktIsBlank(str(composed, 'opener'))) errors.push('missing opener')
    if (ktIsBlank(str(composed, 'counterpart_role'))) errors.push('missing counterpart role')
    if (ktIsBlank(str(composed, 'public_brief'))) errors.push('missing public brief')

    const defaultRoleId = str(DEFAULT_ROLE, 'id')
    const roleId = ifEmpty(str(composed, 'role_id'), () => defaultRoleId)
    if (roleId !== defaultRoleId) {
      const roleVariant = roleVariantMap(situation).get(roleId)
      if (roleVariant === undefined || str(roleVariant, 'opener').length === 0) {
        errors.push('alternate role has no role-specific opener')
      } else if (!valuesEqual(mapGet(composed, 'opener'), roleVariant.get('opener'))) {
        errors.push('alternate role inherited the wrong opener')
      }
    }

    const personaId = ifEmpty(str(composed, 'persona_id'), () => str(DEFAULT_PERSONA, 'id'))
    const twistId = ifEmpty(str(composed, 'twist_id'), () => str(DEFAULT_TWIST, 'id'))
    if (personaId !== str(DEFAULT_PERSONA, 'id') && twistId !== str(DEFAULT_TWIST, 'id')) {
      errors.push('persona and twist challenge axes were stacked')
    }

    const tags = settingTags(situation)
    const goalRequired = GOAL_REQUIRED_ANY_TAGS.get(str(composed, 'interaction_goal_id')) ?? new Set<string>()
    if (goalRequired.size > 0 && !intersects(tags, goalRequired)) {
      errors.push('interaction goal is incompatible with frame tags')
    }
    const twistRequired = TWIST_REQUIRED_ANY_TAGS.get(twistId) ?? new Set<string>()
    if (twistRequired.size > 0 && !intersects(tags, twistRequired)) {
      errors.push('twist is incompatible with frame tags')
    }

    const localStates = new Set(mapList(situation, 'user_variants')
      .map((it) => it.get('id'))
      .filter((it): it is string => typeof it === 'string' && it.length > 0))
    if (localStates.size > 0 && !localStates.has(str(composed, 'user_state_id'))) {
      errors.push('user state is not defined for this frame')
    }
    return errors
  },

  /** Compose an unseen variant when possible, with a bounded fallback. */
  composeNovelSurvivalSituation(
    situation: SMap,
    personas: readonly SMap[] | null = null,
    roles: readonly SMap[] | null = null,
    goals: readonly SMap[] | null = null,
    twists: readonly SMap[] | null = null,
    userStates: readonly SMap[] | null = null,
    seenVariantKeys: ReadonlySet<string> | null = null,
    attempts = 32,
    rng: Rng = DEFAULT_RNG,
  ): Map<string, unknown> {
    if (str(situation, 'scenario_type') === 'rapid_fire') return new Map(mapEntries(situation))

    const seen = seenVariantKeys ?? new Set<string>()
    let fallback: Map<string, unknown> = new Map()
    for (let i = 0; i < Math.max(1, attempts); i++) {
      const candidate = SurvivalComposer.composeSurvivalSituation(situation, personas, roles, goals, twists, userStates, rng)
      fallback = candidate
      if (!seen.has(SurvivalComposer.survivalVariantKey(candidate))) return candidate
    }
    return fallback
  },

  // ── On-device entry point (asset load -> compose -> case JSON) ──

  /**
   * Load the Survival banks, pick a fresh frame, compose a novel realization, and return the
   * concrete per-session case as a JSON string. Accent/style default to "us"/"clear".
   * [rng] is the injectable randomness seam (Kotlin always uses its default Random).
   */
  generateRandomScenario(context: SurvivalAssets, excludedCategories: ReadonlySet<string> = new Set(), rng: Rng = DEFAULT_RNG): string {
    const banks = SurvivalComposer.banks(context)
    const filtered = banks.situations.filter((it) => !excludedCategories.has(str(it, 'category')))
    const eligibleSituations = filtered.length === 0 ? banks.situations : filtered
    if (eligibleSituations.length === 0) return '{}'

    const frame = SurvivalComposer.chooseNovelSituation(eligibleSituations, null, null, null, rng)
    const situation = SurvivalComposer.composeNovelSurvivalSituation(
      frame, banks.personas, banks.roles, banks.goals, banks.twists, banks.userStates, null, 32, rng,
    )

    const accent = 'us'
    const style = 'clear'
    const c = buildCaseDict(situation, accent, style)
    return (mapToJson(c) as JSONObject).toString()
  },

  /** Picker catalog without materializing every nested situation map. Cached once non-empty. */
  catalog(context: SurvivalAssets): Catalog {
    if (cachedCatalog !== null) return cachedCatalog
    const [frames, rapidFire] = loadFrameSummaries(context)
    const parsed = new Catalog(
      frames,
      rapidFire,
      loadBank(context, 'survival_personas.json', 'personas'),
      loadBank(context, 'survival_roles.json', 'roles'),
      loadBank(context, 'survival_interaction_goals.json', 'goals'),
      loadBank(context, 'survival_twists.json', 'twists'),
      loadBank(context, 'survival_user_states.json', 'user_states'),
    )
    if (frames.length > 0) cachedCatalog = parsed
    return parsed
  },

  /** Load exactly one complete situation map when the learner starts it. */
  loadSituation(context: SurvivalAssets, situationId: string): Map<string, unknown> | null {
    if (ktIsBlank(situationId)) return null
    try {
      const reader = new AndroidJsonReader(context.open('survival_situations.json'))
      reader.beginObject()
      while (reader.hasNext()) {
        switch (reader.nextName()) {
          case 'situations': {
            reader.beginArray()
            while (reader.hasNext()) {
              const hit = readSituationIfMatching(reader, situationId)
              if (hit !== null) return withDefaultKeyExpressions(hit)
            }
            reader.endArray()
            break
          }
          default:
            reader.skipValue()
        }
      }
      reader.endObject()
      return null
    } catch (e) {
      if (isCancellation(e)) throw e
      return null
    }
  },

  /** The parsed banks, parsed on the first call (an empty situation list is not cached). */
  banks(context: SurvivalAssets): Banks {
    if (cachedBanks !== null) return cachedBanks
    const [situations, rapidFire] = loadSituations(context)
    const parsed = new Banks(
      situations,
      rapidFire,
      loadBank(context, 'survival_personas.json', 'personas'),
      loadBank(context, 'survival_roles.json', 'roles'),
      loadBank(context, 'survival_interaction_goals.json', 'goals'),
      loadBank(context, 'survival_twists.json', 'twists'),
      loadBank(context, 'survival_user_states.json', 'user_states'),
    )
    // An empty situations list means the asset read failed. Don't cache that permanently.
    if (situations.length > 0) cachedBanks = parsed
    return parsed
  },

  /**
   * Not in Kotlin: drops the process-level caches (the JVM equivalent is a fresh process / a
   * reclaimed SoftReference). For tests and for a content reload.
   */
  clearCaches(): void {
    cachedBanks = null
    cachedCatalog = null
  },
}
