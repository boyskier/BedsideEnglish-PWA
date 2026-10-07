// Port of analysis/Teachback.kt — Lecture Teach-back (Feynman mode): personas, lecture condensing,
// dynamic case building.
//
// Android reads personas/eval JSON through `Context.assets`; the port takes an injected
// [TeachbackAssets] with the same contract (`listAssets` ~ `assets.list`, `readAssetText` throws
// when the file is missing).
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { compareValues, ktIsBlank, ktTrim } from '@/lib/kt'
import { ktReplace, trimIndent } from './ktText'

export interface TeachbackPersona {
  id: string
  name: string
  description: string
  coachingMode: boolean
  kickoffText: string | null
  evalTemplate: string
  personaTemplate: string
}

/** Replacement for `Context.assets` (list + open/readText). */
export interface TeachbackAssets {
  /** `assets.list(dir)`: file names in [dir], or null. May throw like the Android call. */
  listAssets(dir: string): string[] | null
  /** `assets.open(path).bufferedReader().readText()`; throws when missing. */
  readAssetText(path: string): string
}

/** Material longer than this (chars) almost certainly wants condensing before a voice session. */
const CONDENSE_RECOMMENDED_OVER = 12_000

/** Cap on stored/injected material so a raw-material session can't blow up the live prompt. */
const MAX_MATERIAL_CHARS = 24_000

const CONDENSE_INSTRUCTIONS = trimIndent(`
        You are helping a first-year medical student prepare to TEACH a lecture aloud in English (Feynman technique). Condense the lecture material below into a compact teaching outline, in English, under 600 words, with exactly these sections:

        TOPIC: one line naming the topic.
        BIG PICTURE: 2-3 sentences a student should open with.
        KEY CONCEPTS: 5-10 numbered concepts; for each, 1-2 plain-English sentences capturing the mechanism or idea (keep essential technical terms, define them briefly).
        KEY FACTS & NUMBERS: the must-know values, classifications, or named items as short bullets.
        LIKELY EXAM QUESTIONS: 6-10 short questions an examiner would ask, ordered from basic recall to deeper 'why/what-if'.

        Output plain text only (no markdown tables, no commentary before or after).
    `)

export const Teachback = {
  CONDENSE_RECOMMENDED_OVER,
  MAX_MATERIAL_CHARS,
  CONDENSE_INSTRUCTIONS,

  /** Teach-back personas from assets/cases/teachback/, sorted by name. */
  loadPersonas(assets: TeachbackAssets): TeachbackPersona[] {
    const personas: TeachbackPersona[] = []
    let files: string[]
    try {
      files = assets.listAssets('cases/teachback') ?? []
    } catch {
      files = []
    }
    for (const fname of files) {
      if (!fname.endsWith('.json')) continue
      try {
        const text = assets.readAssetText(`cases/teachback/${fname}`)
        const data = new JSONObject(text)
        if (data.has('persona_template') && data.optString('persona_template').length > 0) {
          personas.push({
            id: data.optString('id', 'teachback'),
            name: data.optString('name', ''),
            description: data.optString('description', ''),
            coachingMode: data.optBoolean('coaching_mode', false),
            kickoffText: data.has('kickoff_text') ? data.optString('kickoff_text') : null,
            evalTemplate: data.optString('eval_template', 'teachback'),
            personaTemplate: data.optString('persona_template', ''),
          })
        }
      } catch {
        // skip malformed persona file
      }
    }
    // MutableList.sortBy { it.name } — stable, String.compareTo order.
    personas.sort((a, b) => compareValues(a.name, b.name))
    return personas
  },

  /**
   * Dynamic case JSON compatible with SessionBase/PromptBuilder. The material is substituted into
   * the persona with literal str.replace semantics (lecture text routinely contains braces) and
   * stored as `lecture_material` so post-session analysis can see it as ground truth.
   */
  buildTeachbackCase(persona: TeachbackPersona, material: string): JSONObject {
    const trimmedMaterial = ktTrim(material).slice(0, MAX_MATERIAL_CHARS)
    const personaText = ktReplace(persona.personaTemplate, '{material}', trimmedMaterial)

    const c = new JSONObject()
    c.put('id', persona.id)
    c.put('system', 'teachback')
    c.put('difficulty', 'beginner')
    c.put('eval_template', persona.evalTemplate)
    c.put('learner_level', 'preclinical')
    c.put('coaching_mode', persona.coachingMode)
    c.put('patient_name', persona.name.length === 0 ? 'Teach-back' : persona.name)
    c.put('chief_complaint', 'Lecture teach-back — explain your own study material aloud')
    c.put('persona_override', personaText)
    c.put('kickoff_text', persona.kickoffText)
    c.put('lecture_material', trimmedMaterial)
    c.put('suggested_questions', new JSONArray())

    const teachingMoves = new JSONObject()
    teachingMoves.put('name', 'Teaching moves')
    teachingMoves.put(
      'phrases',
      new JSONArray([
        'The big picture is…',
        'In simple terms, that means…',
        'Think of it like…  (analogy)',
        'The reason this happens is…',
        'Let me put that another way.',
        'To sum up the whole topic…',
      ]),
    )
    c.put('phrase_categories', new JSONArray().put(teachingMoves))
    return c
  },

  loadTeachbackEval(assets: TeachbackAssets): JSONObject | null {
    try {
      const text = assets.readAssetText('eval/teachback.json')
      return new JSONObject(text)
    } catch {
      return null
    }
  },

  /** The full prompt the student pastes into their own AI subscription (zero API cost path). */
  buildClipboardPrompt(material: string): string {
    return `${CONDENSE_INSTRUCTIONS}\n\nLECTURE MATERIAL:\n${ktTrim(material)}`
  },

  /**
   * Condense the lecture with the user's configured feedback backend. Returns the outline text.
   * Callers should catch exceptions the same way the analysis call is handled (missing key etc).
   */
  async condenseViaApi(backend: string, apiKey: string, model: string, material: string): Promise<string> {
    const prompt = `${CONDENSE_INSTRUCTIONS}\n\n` +
      'Return ONLY a valid JSON object: {"outline": "<the plain-text outline>"}\n\n' +
      `LECTURE MATERIAL:\n${ktTrim(material)}`
    // Loaded on use (the network engine is not needed to build a case or a clipboard prompt).
    const { AnalysisEngine } = await import('./AnalysisEngine')
    const rawText = await AnalysisEngine.generateContent(backend, apiKey, model, prompt)
    let outline: string
    try {
      outline = new JSONObject(rawText).optString('outline', '')
    } catch {
      outline = ''
    }
    return ktTrim(ktIsBlank(outline) ? rawText : outline)
  },
}
