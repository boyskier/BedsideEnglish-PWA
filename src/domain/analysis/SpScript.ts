// Port of analysis/SpScript.kt (HEAD fbb2da4e; added after a39adacf in 67c38fe / 2218193).
//
// A case's optional `sp_script`: the standardized-patient script shared by every track.
// Authored once, in English, inside the case JSON: the triage vitals, the facts the patient gives
// when asked, and the examination findings, each keyed to a maneuver in `data/exam_maneuvers.json`.
// Nothing here calls a model; findings are revealed by matching a learner turn against the maneuver
// vocabulary's trigger phrases.
import { JSONArray, JSONObject, isJsonNull } from '@/lib/orgjson'
import { isKtWhitespace, ktIsBlank, ktIsNotBlank, ktTrim, jFormat } from '@/lib/kt'

export interface SpScriptVitals {
  tempC: number | null
  heartRate: number | null
  respRate: number | null
  bloodPressure: string
  spo2: number | null
}

/** Kotlin `Vitals(...)` with its defaults. */
export function spScriptVitals(init: Partial<SpScriptVitals> = {}): SpScriptVitals {
  return { tempC: null, heartRate: null, respRate: null, bloodPressure: '', spo2: null, ...init }
}

export interface SpScriptFact { topic: string; answer: string }

export interface SpScriptFinding { maneuver: string; finding: string; response: string }

export interface SpScriptScript { vitals: SpScriptVitals; history: SpScriptFact[]; exam: SpScriptFinding[] }

export interface SpScriptManeuver {
  id: string
  en: string
  ko: string
  triggersEn: string[]
  triggersKo: string[]
}

const CASE_KEY = 'sp_script'
const RESPONSE_PAIN = 'pain'

/** Java `\s` (no UNICODE_CHARACTER_CLASS): [ \t\n\x0B\f\r]. JS `\s` is Unicode-wide, so spell it out. */
const JAVA_WS_RUN = /[ \t\n\x0B\f\r]+/g

/**
 * A turn only counts as an examination when it also says the learner is doing something:
 * "피부가 가려우세요?" names the skin but examines nothing, "피부를 좀 볼게요" does. Matching
 * ignores spaces because Korean speech recognition splits and joins words unpredictably.
 */
const KO_INTENT = [
  '진찰', '검사하', '검사를하', '확인하겠', '확인할게', '확인해보', '확인해볼', '볼게요', '볼께요', '보겠습니다',
  '보도록하', '만져', '만지겠', '눌러', '누르겠', '누를게', '두드', '들어보', '들어볼', '청진', '재볼', '재보겠',
  '재겠', '측정', '해보세요', '해주세요', '해보시겠', '해볼게', '보여주', '누워', '누우세요', '앉아', '앉으세요',
  '일어서', '따라해', '따라오', '움직여', '벌려', '감아', '떠보', '뻗어', '쥐어', '밀어', '당겨', '비춰', '비추',
]
const EN_INTENT = [
  'examine', 'exam', 'let me', "i'll", 'i will', "i'm going to", 'i am going to', 'going to', 'check', 'listen',
  'feel', 'press', 'look', 'take', 'measure', 'can you', 'could you', 'please',
]

function squash(text: string): string {
  return text.toLowerCase().replace(JAVA_WS_RUN, '')
}

function objects(arr: JSONArray | null): JSONObject[] {
  if (arr == null) return []
  const out: JSONObject[] = []
  for (let i = 0; i < arr.length(); i++) {
    const o = arr.optJSONObject(i)
    if (o != null) out.push(o)
  }
  return out
}

/** `arr.opt(it)?.toString()?.trim()?.takeIf(String::isNotEmpty)` — JSONObject.NULL.toString() is "null". */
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

function vitalsIsEmpty(v: SpScriptVitals): boolean {
  return v.tempC == null && v.heartRate == null && v.respRate == null && ktIsBlank(v.bloodPressure) && v.spo2 == null
}

function takePositive(n: number): number | null {
  return n > 0 ? n : null
}

export const SpScript = {
  CASE_KEY,
  MANEUVER_ASSET: 'exam_maneuvers.json',
  RESPONSE_PAIN,

  /** Vitals.isEmpty */
  vitalsIsEmpty,

  /** Finding.painful */
  painful(f: SpScriptFinding): boolean {
    return f.response === RESPONSE_PAIN
  },

  /** Script.isEmpty */
  scriptIsEmpty(s: SpScriptScript): boolean {
    return vitalsIsEmpty(s.vitals) && s.history.length === 0 && s.exam.length === 0
  },

  // ── Parsing ────────────────────────────────────────────────────────────────────────────

  /** `parse(case: JSONObject)` and `parse(caseJson: String)` (the latter swallows parse errors). */
  parse(caseOrJson: JSONObject | string): SpScriptScript | null {
    if (typeof caseOrJson === 'string') {
      try {
        return SpScript.parse(new JSONObject(caseOrJson))
      } catch {
        return null
      }
    }
    const block = caseOrJson.optJSONObject(CASE_KEY)
    if (block == null) return null
    const v = block.optJSONObject('vitals')
    const vitals = v == null ? spScriptVitals() : spScriptVitals({
      tempC: ((d) => (Number.isNaN(d) ? null : d))(v.optDouble('temp_c')),
      heartRate: takePositive(v.optInt('hr', -1)),
      respRate: takePositive(v.optInt('rr', -1)),
      bloodPressure: ktTrim(v.optString('bp')),
      spo2: takePositive(v.optInt('spo2', -1)),
    })
    const history: SpScriptFact[] = []
    for (const o of objects(block.optJSONArray('history'))) {
      const topic = ktTrim(o.optString('topic'))
      const answer = ktTrim(o.optString('answer'))
      if (topic.length === 0 || answer.length === 0) continue
      history.push({ topic, answer })
    }
    const exam: SpScriptFinding[] = []
    for (const o of objects(block.optJSONArray('exam'))) {
      const maneuver = ktTrim(o.optString('maneuver'))
      const finding = ktTrim(o.optString('finding'))
      if (maneuver.length === 0 || finding.length === 0) continue
      exam.push({ maneuver, finding, response: ktTrim(o.optString('response')).toLowerCase() })
    }
    const script: SpScriptScript = { vitals, history, exam }
    return SpScript.scriptIsEmpty(script) ? null : script
  },

  /** Maneuver vocabulary keyed by id (LinkedHashMap from `associateBy`: last duplicate wins, first position kept). */
  parseManeuvers(text: string): Map<string, SpScriptManeuver> {
    let rows: JSONArray | null
    try {
      rows = new JSONObject(text).optJSONArray('maneuvers')
    } catch {
      rows = null
    }
    if (rows == null) return new Map()
    const out = new Map<string, SpScriptManeuver>()
    for (const o of objects(rows)) {
      const id = ktTrim(o.optString('id'))
      if (id.length === 0) continue
      const en = ktTrim(o.optString('en'))
      const ko = ktTrim(o.optString('ko'))
      out.set(id, {
        id,
        en: en.length === 0 ? id : en,
        ko: ko.length === 0 ? (en.length === 0 ? id : en) : ko,
        triggersEn: strings(o.optJSONArray('triggers_en')),
        triggersKo: strings(o.optJSONArray('triggers_ko')),
      })
    }
    return out
  },

  // ── Detection ──────────────────────────────────────────────────────────────────────────

  /** Maneuver ids this learner turn performs, in vocabulary order. */
  detect(turn: string, maneuvers: Iterable<SpScriptManeuver>, korean: boolean): string[] {
    if (ktIsBlank(turn)) return []
    const list = [...maneuvers]
    if (korean) {
      const text = squash(turn)
      if (!KO_INTENT.some((it) => text.includes(squash(it)))) return []
      return list.filter((m) => m.triggersKo.some((t) => ktIsNotBlank(t) && text.includes(squash(t)))).map((m) => m.id)
    }
    const text = ' ' + turn.toLowerCase().replace(JAVA_WS_RUN, ' ') + ' '
    if (!EN_INTENT.some((it) => text.includes(it))) return []
    return list.filter((m) => m.triggersEn.some((t) => ktIsNotBlank(t) && text.includes(t.toLowerCase()))).map((m) => m.id)
  },

  /** The case's findings for [maneuverIds], in the order the learner performed them. */
  findingsFor(script: SpScriptScript, maneuverIds: readonly string[]): SpScriptFinding[] {
    return maneuverIds.flatMap((id) => script.exam.filter((it) => it.maneuver === id))
  },

  // ── Prompt blocks ──────────────────────────────────────────────────────────────────────

  /** The scripted answers for the English standard patient, appended to its hidden-information block. */
  englishPatientBlock(script: SpScriptScript, maneuvers: ReadonlyMap<string, SpScriptManeuver> = new Map()): string {
    let sb = ''
    if (script.history.length > 0) {
      sb += '\n\nSCRIPTED ANSWERS — the facts of this case, one per topic. Give a fact only when the doctor asks about that topic, in your own casual words, and never contradict it. '
      sb += 'Anything not covered here or above gets a short "No" or "I\'m not sure" — do not invent symptoms. '
      sb += 'If your Ideas above name a medical diagnosis you were never told, you do not know that term: voice it as a vague lay worry, as the answers here do.\n'
      for (const it of script.history) sb += '- ' + it.topic + ': ' + it.answer + '\n'
    }
    if (script.exam.length > 0) {
      sb += '\nPHYSICAL EXAM — the doctor may describe examining you. React only as below; never state objective findings (sounds, measurements) yourself.\n'
      for (const f of script.exam) {
        const name = maneuvers.get(f.maneuver)?.en ?? f.maneuver.split('_').join(' ')
        sb += '- ' + name + ': '
        sb += SpScript.painful(f) ? 'it hurts when this is done (wince, say where it hurts)' : 'no pain or discomfort'
        sb += '\n'
      }
    }
    return ktTrimEnd(sb)
  },

  // ── Helpers ────────────────────────────────────────────────────────────────────────────

  /** "36.8℃" with one decimal (String.format(Locale.US, "%.1f℃")), or "" when unknown. */
  formatTemp(tempC: number | null | undefined): string {
    return tempC == null ? '' : jFormat('%.1f℃', tempC)
  },
}

/** Kotlin `trimEnd()` (Char.isWhitespace). */
function ktTrimEnd(s: string): string {
  let end = s.length
  while (end > 0 && isKtWhitespace(s[end - 1])) end--
  return s.slice(0, end)
}
