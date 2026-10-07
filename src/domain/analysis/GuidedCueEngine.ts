// Port of analysis/GuidedCueEngine.kt (Android HEAD fbb2da4e; unchanged since a39adacf).
// Beginner "spoon-feeding" scaffold for Foundations / coaching_mode encounters.
import { JSONObject } from '@/lib/orgjson'
import { coerceIn, ktIsNotBlank, ktTrim } from '@/lib/kt'
import { JRegex } from './JRegex'

export const GuidedFadeStage = { FULL: 'FULL', CLOZE: 'CLOZE', OBJECTIVE: 'OBJECTIVE', NONE: 'NONE' } as const
export type GuidedFadeStage = (typeof GuidedFadeStage)[keyof typeof GuidedFadeStage]

export interface GuidedCue {
  /** The exact learning-objective string this cue scaffolds (also the coverage-map key). */
  readonly objective: string
  readonly stage: GuidedFadeStage
  /** The full model sentence the learner should aim to say — always populated for TTS playback. */
  readonly modelPhrase: string
  /** What to render for [stage]: the full sentence, a cloze blank, or the English objective. */
  readonly displayPhrase: string
}

/** Kotlin `Map<String, Boolean>`; a plain record is accepted too (insertion order = key order). */
export type BooleanCoverageMap = ReadonlyMap<string, boolean> | Readonly<Record<string, boolean>>

function coverageGet(coverage: BooleanCoverageMap, key: string): boolean | null {
  if (coverage instanceof Map) return coverage.get(key) ?? null
  const rec = coverage as Readonly<Record<string, boolean>>
  return Object.prototype.hasOwnProperty.call(rec, key) ? rec[key] : null
}

function coverageKeys(coverage: BooleanCoverageMap): string[] {
  return coverage instanceof Map ? [...coverage.keys()] : Object.keys(coverage)
}

const NON_ALNUM = new JRegex('[^a-z0-9]+')
const WS = new JRegex('\\s+')

/** Successes needed to leave each stage. */
function stageForSuccessCount(count: number): GuidedFadeStage {
  if (count <= 1) return GuidedFadeStage.FULL
  if (count <= 3) return GuidedFadeStage.CLOZE
  if (count <= 5) return GuidedFadeStage.OBJECTIVE
  return GuidedFadeStage.NONE
}

/** Stable per-skill key so the fade counter follows a communicative skill across cases. */
function skillKeyFor(objective: string): string {
  const replaced = NON_ALNUM.replace(objective.toLowerCase(), '_')
  // Kotlin trim('_'): strip leading/trailing underscores.
  let a = 0
  let b = replaced.length
  while (a < b && replaced[a] === '_') a++
  while (b > a && replaced[b - 1] === '_') b--
  return replaced.slice(a, b).slice(0, 80)
}

/** True when a case opts into guided coaching (the Foundations authoring flag). */
function isCoachingCase(caseJson: string): boolean {
  try {
    return new JSONObject(caseJson).optBoolean('coaching_mode', false)
  } catch {
    return false
  }
}

/** Turn a model sentence into a cloze: keep the leading words, blank the trailing content. */
function clozeOf(phrase: string): string {
  const trimmed = ktTrim(phrase)
  let t = trimmed.length
  while (t > 0 && (trimmed[t - 1] === '?' || trimmed[t - 1] === '.' || trimmed[t - 1] === '!')) t--
  const trailing = trimmed.slice(t)
  const core = ktTrim(trimmed.slice(0, trimmed.length - trailing.length))
  const words = WS.split(core).filter((it) => it.length > 0)
  if (words.length <= 1) return `_____${trailing}`
  const keep = Math.max(Math.trunc(words.length / 2), 1)
  return words.slice(0, keep).join(' ') + ' _____' + trailing
}

function tokens(s: string): Set<string> {
  return new Set(NON_ALNUM.split(s.toLowerCase()).filter((it) => it.length > 2))
}

function intersectSize(a: Set<string>, b: Set<string>): number {
  let n = 0
  for (const x of a) if (b.has(x)) n++
  return n
}

/** org.json `optString(index, null)`: null for a missing or JSON-null element. */
function optStringOrNull(arr: { optString(i: number, d: string): string }, i: number): string | null {
  return arr.optString(i, null as unknown as string) as string | null
}

function objectivesInOrder(root: JSONObject, coverage: BooleanCoverageMap): string[] {
  const arr = root.optJSONArray('learning_objectives')
  if (arr != null && arr.length() > 0) {
    const out: string[] = []
    for (let i = 0; i < arr.length(); i++) {
      const s = optStringOrNull(arr, i)
      if (s != null && ktIsNotBlank(s)) out.push(s)
    }
    return out
  }
  return coverageKeys(coverage)
}

/** Resolve the model phrase for [objective] (objective_cues first, then suggested_questions). */
function phraseFor(root: JSONObject, objective: string, objectiveIndex: number): string | null {
  const cues = root.optJSONArray('objective_cues')
  if (cues != null) {
    const wantedKey = skillKeyFor(objective)
    for (let i = 0; i < cues.length(); i++) {
      const c = cues.optJSONObject(i)
      if (c == null) continue
      const cueObj = c.optString('objective', '')
      if (cueObj === objective || skillKeyFor(cueObj) === wantedKey) {
        const say = ktTrim(c.optString('say', ''))
        if (say.length > 0) return say
      }
    }
  }

  const sq = root.optJSONArray('suggested_questions')
  if (sq == null) return null
  const questions: string[] = []
  for (let i = 0; i < sq.length(); i++) {
    const s = optStringOrNull(sq, i)
    const t = s == null ? null : ktTrim(s)
    if (t != null && t.length > 0) questions.push(t)
  }
  if (questions.length === 0) return null

  const objTokens = tokens(objective)
  // Kotlin maxByOrNull: the first maximal element wins.
  let best: string | null = null
  let bestV = 0
  for (const q of questions) {
    const v = intersectSize(tokens(q), objTokens)
    if (best == null || v > bestV) { best = q; bestV = v }
  }
  const bestScore = best != null ? intersectSize(tokens(best), objTokens) : 0
  const phrase = bestScore > 0 ? best : (questions[coerceIn(objectiveIndex, 0, questions.length - 1)] ?? null)
  return phrase
}

/** The single cue to show right now, or null when there is nothing to scaffold. */
function nextCue(
  caseJson: string,
  coverage: BooleanCoverageMap,
  successCountFor: (objective: string) => number,
): GuidedCue | null {
  let root: JSONObject
  try {
    root = new JSONObject(caseJson)
  } catch {
    return null
  }
  const objectives = objectivesInOrder(root, coverage)
  if (objectives.length === 0) return null

  const nextIndex = objectives.findIndex((it) => coverageGet(coverage, it) !== true)
  if (nextIndex < 0) return null
  const objective = objectives[nextIndex]

  const stage = stageForSuccessCount(successCountFor(objective))
  if (stage === GuidedFadeStage.NONE) return null

  const modelPhrase = phraseFor(root, objective, nextIndex)
  if (modelPhrase == null) return null

  let display: string
  switch (stage) {
    case GuidedFadeStage.FULL: display = modelPhrase; break
    case GuidedFadeStage.CLOZE: display = clozeOf(modelPhrase); break
    case GuidedFadeStage.OBJECTIVE: display = objective; break
    default: display = modelPhrase // unreachable (guarded above)
  }

  return { objective, stage, modelPhrase, displayPhrase: display }
}

export const GuidedCueEngine = {
  stageForSuccessCount,
  skillKeyFor,
  isCoachingCase,
  clozeOf,
  nextCue,
}
