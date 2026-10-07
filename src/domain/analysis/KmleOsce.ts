// Port of analysis/KmleOsce.kt (HEAD fbb2da4e; added in bdd5005). The exam's tenth room:
// 기본진료술기, one of nine hands-on skills. The step checklist (preparation → patient → procedure
// → wrap-up, must-not-miss steps marked), common errors, key numbers, and a self-check.
// Content: `kmle_cpx/osce/<id>.json`.
import { JSONArray, JSONObject, isJsonNull } from '@/lib/orgjson'
import { intDiv, ktTrim } from '@/lib/kt'

export interface KmleOsceStep { id: string; phase: string; text: string; say: string; key: boolean }

export interface KmleOsceSkill {
  id: string
  title: string
  officialSkill: string
  group: string
  scenario: string
  equipment: string[]
  steps: KmleOsceStep[]
  commonErrors: string[]
  notes: string[]
}

/** Self-check result: share of steps ticked, and the must-not-miss steps left unticked. */
export class KmleOsceSelfCheck {
  constructor(readonly done: number, readonly total: number, readonly missedKey: KmleOsceStep[]) {}
  /** Int division, as in Kotlin (`done * 100 / total`). */
  get percent(): number {
    return this.total === 0 ? 0 : intDiv(this.done * 100, this.total)
  }
}

const ifEmpty = (s: string, f: () => string): string => (s.length === 0 ? f() : s)

function strings(arr: JSONArray | null): string[] {
  if (arr == null) return []
  const out: string[] = []
  for (let i = 0; i < arr.length(); i++) {
    const v = arr.opt(i)
    if (v == null) continue
    const s = ktTrim(isJsonNull(v) ? 'null' : arr.optString(i))
    if (s.length > 0) out.push(s)
  }
  return out
}

function parseObject(o: JSONObject): KmleOsceSkill | null {
  const id = ktTrim(o.optString('id'))
  const title = ktTrim(o.optString('title'))
  if (id.length === 0 || title.length === 0) return null
  const steps: KmleOsceStep[] = []
  const arr = o.optJSONArray('steps')
  if (arr != null) {
    for (let i = 0; i < arr.length(); i++) {
      const s = arr.optJSONObject(i)
      if (s == null) continue
      const sid = ktTrim(s.optString('id'))
      const stext = ktTrim(s.optString('text'))
      if (sid.length === 0 || stext.length === 0) continue
      steps.push({
        id: sid,
        phase: ifEmpty(ktTrim(s.optString('phase')), () => '술기'),
        text: stext,
        say: ktTrim(s.optString('say')),
        key: s.optBoolean('key', false),
      })
    }
  }
  if (steps.length === 0) return null
  return {
    id,
    title,
    officialSkill: ktTrim(o.optString('official_skill')),
    group: ifEmpty(ktTrim(o.optString('group')), () => '기타'),
    scenario: ktTrim(o.optString('scenario')),
    equipment: strings(o.optJSONArray('equipment')),
    steps,
    commonErrors: strings(o.optJSONArray('common_errors')),
    notes: strings(o.optJSONArray('notes')),
  }
}

export const KmleOsce = {
  DIR: 'kmle_cpx/osce',
  PHASES: ['준비', '환자', '술기', '마무리'] as readonly string[],

  /** `parse(text: String)` (runCatching → null) and `parse(o: JSONObject)`. */
  parse(textOrObject: string | JSONObject): KmleOsceSkill | null {
    if (typeof textOrObject === 'string') {
      try {
        return parseObject(new JSONObject(textOrObject))
      } catch {
        return null
      }
    }
    return parseObject(textOrObject)
  },

  selfCheck(skill: KmleOsceSkill, ticked: ReadonlySet<string>): KmleOsceSelfCheck {
    const done = skill.steps.filter((it) => ticked.has(it.id)).length
    return new KmleOsceSelfCheck(done, skill.steps.length, skill.steps.filter((it) => it.key && !ticked.has(it.id)))
  },
}
