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
  '쉬어보', '쉬어주', '쉬어볼', '들이마셔', '들이쉬', '내쉬어', '대볼게', '대보겠', '대겠',
]

/**
 * Korean particles and fillers a learner may put between the words of a multi-word trigger:
 * "폐를 청진", "가슴에 청진기", "폐 쪽 소리". Only these may sit between the words, so a trigger
 * still needs its own words in order and does not match across unrelated speech.
 */
const KO_JOINER = '(?:을|를|이|가|은|는|에|의|도|좀|쪽|에서|쪽에|쪽을|쪽도|부위|부위를|부분|부분을)?'

const koTriggerCache = new Map<string, RegExp>()

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** A Korean trigger as a pattern over squashed text: its words in order, optional particles between. */
function koTriggerPattern(trigger: string): RegExp {
  let re = koTriggerCache.get(trigger)
  if (re == null) {
    const words = trigger.toLowerCase().trim().split(JAVA_WS_RUN).filter((w) => w.length > 0)
    re = new RegExp(words.map(escapeRegExp).join(KO_JOINER))
    koTriggerCache.set(trigger, re)
  }
  return re
}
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

const NEGATION = /\b(no|not|never|none|nothing|neither|nor|without|denies|denied)\b|n['’]t\b/i
const LEADING_ANSWER = /^\s*(no|yes|nope|not really)\s*[,.;:!]\s*/i
const SEGMENT_BREAK = /[.;!?]|\b(?:but|though|although|however|except|yet|while)\b/i
// "can't / couldn't / won't" describe a symptom ("I can't sleep"), not an absent one.
const OPENING_NEGATION = /\b(no|not|never|none|nothing|neither|nor|denies|denied)\b|(?<!ca|could|wo|would)n['’]t\b/i
/** Things whose absence is itself a finding: "didn't help", "haven't eaten", "no vaccines", "can't remember". */
const ABSENCE_IS_A_FINDING = new RegExp(
  '\\b(help(s|ed|ing)?|work(s|ed|ing)?|improv\\w*|better|reliev\\w*|relief|able|unable|eat(s|en|ing)?|ate|drink(s|ing)?|drank|drunk|' +
    'sleep(s|ing)?|slept|urinat\\w*|pee(d|ing)?|void(s|ed|ing)?|bowel movements?|stools?|poop\\w*|pass(ed)? (gas|wind|stool|urine)|' +
    'periods?|menstrua\\w*|vaccin\\w*|immuni[sz]\\w*|shots?|walk\\w*|mov(e|ed|es|ing)|remember\\w*|recall\\w*|know|sure)\\b',
  'i',
)
const LIST_SEPARATOR = /,|;|\b(or|nor|and|but)\b/i
const PERSPECTIVE_TOPIC = new RegExp(
  String.raw`\b(ideas?|concerns?|expectations?|hopes)\b` +
    String.raw`|\b(thoughts?|beliefs?|suspicions?|theor(y|ies))\s+(on|about|of)\s+(the\s+|his\s+|her\s+|my\s+)?(cause|illness|condition|diagnosis|problem|symptoms?)\b` +
    String.raw`|\b(main|biggest|patient'?s?|parent'?s?|parental|family'?s?|caregiver'?s?)\s+(worr(y|ies)|fears?)\b` +
    String.raw`|\b(patient'?s?|parent'?s?|parental|family'?s?)\s+(thoughts?|beliefs?|suspicions?)\b` +
    String.raw`|\bthoughts?\s+on\s+what\b|^(worries|fears)\b`,
  'i',
)
const CLINICAL_THOUGHTS = /suicid|self[- ]?harm|homicid/i
const OPENING_TOPIC = /^\s*opening\b/i

/** Marks an English script row whose absent facts are given one at a time, only when named. */
const EN_ABSENT_TAG = '(say each "no" only when the doctor names that item)'

/**
 * What stands in for the left-out pure-negative rows: anything not listed is absent, and is
 * answered in natural words, only the item asked. Mirrors KmleCpx's `absentDefault`.
 */
const EN_ABSENT_DEFAULT = 'Any symptom, illness, medicine, habit or exposure not listed here is something you do not have. ' +
  'If the doctor asks about one directly, answer just that one, briefly and naturally ("No, I haven\'t.", "I don\'t smoke.", "Nothing like that."), ' +
  'never with a list of other things you don\'t have. If you truly would not know, say "I\'m not sure."'

/** Marks an English script row holding the patient's own idea, concern or expectation. */
const EN_PERSPECTIVE_TAG = '(only when the doctor asks exactly this)'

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
      return list.filter((m) => m.triggersKo.some((t) => ktIsNotBlank(t) && koTriggerPattern(t).test(text))).map((m) => m.id)
    }
    const text = ' ' + turn.toLowerCase().replace(JAVA_WS_RUN, ' ') + ' '
    if (!EN_INTENT.some((it) => text.includes(it))) return []
    return list.filter((m) => m.triggersEn.some((t) => ktIsNotBlank(t) && text.includes(t.toLowerCase()))).map((m) => m.id)
  },

  /** The case's findings for [maneuverIds], in the order the learner performed them. */
  findingsFor(script: SpScriptScript, maneuverIds: readonly string[]): SpScriptFinding[] {
    return maneuverIds.flatMap((id) => script.exam.filter((it) => it.maneuver === id))
  },

  // ── Row kinds ──────────────────────────────────────────────────────────────────────────

  /**
   * Whether a script answer says something is absent alongside anything else ("No heavy lifting,
   * intense workouts, or falls."). Authored rows bundle the pertinent negatives a checklist wants,
   * and a live patient reads such a row out whole the moment its topic is touched; both patient
   * prompts (English and Korean) tag these rows so each absent fact waits for its own question.
   * A lone "No, never." is not tagged.
   */
  listsAbsentFacts(answer: string): boolean {
    return NEGATION.test(answer) && LIST_SEPARATOR.test(answer.replace(LEADING_ANSWER, ''))
  },

  /**
   * Whether a script answer only lists things that are absent ("No nosebleeds, no crusting in my
   * nose, and no facial pain.", "I do not have HIV, I do not take steroids, and I do not have
   * diabetes."). Deliberately narrow, because a row wrongly judged absent loses a real finding:
   * - it has to be a list of absences (listsAbsentFacts); a lone "I have never smoked." stays;
   * - every sentence and every "but" part has to open with a negation within its first words, so
   *   "I have lost 4 kg without trying to diet" or "Bright red blood, not frothy" stay;
   * - nothing in it may be something whose absence is itself a finding ("Tylenol didn't help",
   *   "I haven't eaten or drunk anything", "He has not received any vaccines").
   *
   * The Korean CPX patient prompt leaves these rows out: a live voice model reads a matching row out
   * whole, and a row it never sees cannot be volunteered. A question about anything not in the
   * script already gets a short "아니요", which is exactly what these rows would have said.
   */
  onlyAbsentFacts(answer: string): boolean {
    if (!SpScript.listsAbsentFacts(answer) || ABSENCE_IS_A_FINDING.test(answer)) return false
    const segments = answer.replace(LEADING_ANSWER, '').split(SEGMENT_BREAK).map((s) => s.trim()).filter((s) => /\p{L}/u.test(s))
    return segments.every((segment) => {
      const comma = segment.indexOf(',')
      const clause = (comma < 0 ? segment : segment.slice(0, comma)).trim()
      const opening = clause.split(JAVA_WS_RUN).slice(0, 5).join(' ')
      return OPENING_NEGATION.test(opening)
    })
  },

  /**
   * Whether a script topic is the patient's own idea, concern or expectation ("Patient concerns",
   * "Thoughts on the cause", "Expectations for today's visit"), which the learner has to elicit one
   * by one. Psychiatric history ("Suicidal thoughts", "Fear of falling") is a symptom, not this.
   */
  isPatientPerspective(topic: string): boolean {
    return PERSPECTIVE_TOPIC.test(topic) && !CLINICAL_THOUGHTS.test(topic)
  },

  // ── Prompt blocks ──────────────────────────────────────────────────────────────────────

  EN_ABSENT_TAG,
  EN_ABSENT_DEFAULT,
  EN_PERSPECTIVE_TAG,

  /** The authored "Opening statement" row: what the patient says when first asked why they came. */
  openingStatement(script: SpScriptScript): string | null {
    return script.history.find((it) => OPENING_TOPIC.test(it.topic))?.answer ?? null
  },

  /**
   * The scripted answers and exam reactions for the English standard patient. The opening
   * statement is left out (the prompt states it as the reason for the visit), and rows that list
   * absent facts or hold the patient's own thoughts are tagged, so each fact waits for its own
   * question. Every row is given as a memory, not a line to read: a live voice model otherwise
   * recites the matching row whole.
   */
  englishPatientBlock(script: SpScriptScript, maneuvers: ReadonlyMap<string, SpScriptManeuver> = new Map()): string {
    let sb = ''
    // Rows that only list what is absent are left out, as in the Korean CPX patient
    // (KmleCpx.buildPatientPrompt): a live model recites a matching row whole ("No fever, no
    // chills, no night sweats"), and what it never sees it cannot volunteer. The default line
    // below answers each of those items when the doctor names it.
    const rows = script.history.filter((it) =>
      !OPENING_TOPIC.test(it.topic) && (SpScript.isPatientPerspective(it.topic) || !SpScript.onlyAbsentFacts(it.answer)))
    if (script.history.some((it) => !OPENING_TOPIC.test(it.topic))) {
      sb += '\n\nYOUR ANSWERS — the facts of this case. They are your memories, not lines to read. '
      sb += 'Pick only the one fact the question asks about and say it briefly in your own casual words; a line that holds several facts is never said whole. '
      sb += 'Never contradict these facts or invent symptoms.\n'
      sb += `- ${EN_ABSENT_DEFAULT}\n`
      sb += `- ${EN_ABSENT_TAG}: the things this line says you do not have are each said only when the doctor names that item, and only that item.\n`
      sb += `- ${EN_PERSPECTIVE_TAG}: your own thoughts, worries or hopes. Say it only when the doctor asks exactly that.\n`
      for (const fact of rows) {
        sb += '- ' + fact.topic + ': ' + fact.answer
        if (SpScript.isPatientPerspective(fact.topic)) sb += ' ' + EN_PERSPECTIVE_TAG
        else if (SpScript.listsAbsentFacts(fact.answer)) sb += ' ' + EN_ABSENT_TAG
        sb += '\n'
      }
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
