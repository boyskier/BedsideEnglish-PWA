// Port of analysis/PresentationBuilder.kt — "present this patient to the attending" follow-on
// session: the presentability gate, the attending persona, and the UI launch payload.
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { ktIsBlank, ktIsNotBlank, ktTrim, toIntOrNull } from '@/lib/kt'
import { type AnyMap, ktAnyToString, mapGet } from './SessionMapper'
import { trimIndent } from './ktText'

/** Session-owned notes exposed to the learner during the live presentation. */
const AI_SOAP_FIELD = 'presentation_ai_soap'
const STUDENT_SOAP_FIELD = 'presentation_student_soap'

const MAX_TRANSCRIPT_CHARS = 6000
const PRESENTATION_EVAL_TEMPLATE = 'case_presentation'

export interface Launch {
  id: string
  title: string
  caseJson: string
  sourceSessionId: number | null
  plannedContinuation: boolean
}

/** Kotlin `x?.toString()`. */
const toStr = (v: unknown): string | null => (v === null || v === undefined ? null : ktAnyToString(v))

function isPresentable(session: AnyMap): boolean {
  if (mapGet(session, 'mode') !== 'encounter') return false
  const caseJsonStr = toStr(mapGet(session, 'raw_case_json'))
  if (caseJsonStr === null) return false
  if (ktIsBlank(caseJsonStr)) return false

  try {
    const caseObj = new JSONObject(caseJsonStr)
    if (caseObj.length() === 0) return false
    if (ktIsNotBlank(caseObj.optString('persona_override'))) return false
  } catch {
    return false
  }

  const transcriptJsonStr = toStr(mapGet(session, 'raw_transcript'))
  if (transcriptJsonStr === null) return false
  return ktIsNotBlank(transcriptJsonStr) && transcriptJsonStr !== '[]'
}

function caseSummary(caseObj: JSONObject): string {
  const nonBlank = (s: string): string | null => (ktIsNotBlank(s) ? s : null)
  const age = nonBlank(caseObj.optString('age'))
  const patientInfo = [
    nonBlank(caseObj.optString('patient_name')),
    age === null ? null : `${age} y`,
    nonBlank(caseObj.optString('gender')),
  ].filter((it): it is string => it !== null).join(' · ')

  const fields: ReadonlyArray<readonly [string, string]> = [
    ['Patient', patientInfo],
    ['Chief complaint', caseObj.optString('chief_complaint')],
    ['HPI', caseObj.optString('hpi_details')],
    ['PMH', caseObj.optString('pmh')],
    ['Medications', caseObj.optString('medications')],
    ['Social history', caseObj.optString('social_hx')],
  ]

  const parts = fields.filter((it) => ktIsNotBlank(it[1])).map((it) => `${it[0]}: ${it[1]}`)

  const soapObj = caseObj.optJSONObject('reference_soap')
  if (soapObj !== null && soapObj.length() > 0) {
    const soapParts = soapObj.keys().map((k) => `${k}: ${soapObj.optString(k)}`).join('; ')
    parts.push(`Reference assessment/plan: ${soapParts}`)
  }

  return parts.join('\n')
}

function transcriptBlock(transcriptJson: string): string {
  try {
    const arr = new JSONArray(transcriptJson)
    const lines: string[] = []
    for (let i = 0; i < arr.length(); i++) {
      const turn = arr.optJSONObject(i)
      if (turn === null) continue
      const role = turn.optString('role', '?').toUpperCase()
      const text = turn.optString('text', '')
      if (ktIsNotBlank(text)) {
        lines.push(`${role}: ${text}`)
      }
    }
    let block = lines.join('\n')
    if (block.length > MAX_TRANSCRIPT_CHARS) {
      block = '…(earlier turns omitted)\n' + block.slice(block.length - MAX_TRANSCRIPT_CHARS)
    }
    return block
  } catch {
    return ''
  }
}

function buildPersona(caseObj: JSONObject, transcriptJson: string): string {
  return trimIndent(`
You are Dr. Park, a supportive but rigorous attending physician on ward rounds at a US teaching hospital. A medical student is about to give you an ORAL CASE PRESENTATION of a patient they interviewed.

CASE GROUND TRUTH (what the patient really has — the student may not have elicited all of it):
${caseSummary(caseObj)}

WHAT THE STUDENT ACTUALLY ELICITED (their original interview transcript):
${transcriptBlock(transcriptJson)}

How to run the round:
- Listen to the full presentation first. Only interject if the student stalls for a long time — then nudge with the standard structure (one-liner, HPI, relevant positives/negatives, PMH/meds/social, assessment, plan).
- Then ask 2-4 probing questions, prioritising (a) clinically important information the student elicited but left out of the presentation, and (b) gaps they never asked the patient about — for those, ask what they would still want to know and why.
- Pimp gently: one question at a time, give them time to think, and give a short teaching point after each answer.
- Stay in character as an attending. Do not grade numerically or lecture about grammar; the post-session review handles that.
- Close the round with one strength and one thing to sharpen next time. The session ends when the student says "I'd like to end the session."
        `)
}

function buildPresentationCase(session: AnyMap): Map<string, unknown> | null {
  if (!isPresentable(session)) return null

  const caseJsonStr = toStr(mapGet(session, 'raw_case_json')) ?? '{}'
  let caseObj: JSONObject
  try { caseObj = new JSONObject(caseJsonStr) } catch { caseObj = new JSONObject() }
  const transcriptJsonStr = toStr(mapGet(session, 'raw_transcript')) ?? '[]'

  const sessionId = toStr(mapGet(session, 'id')) ?? 'unknown'
  const caseId = caseObj.optString('id', sessionId)
  const caseName = toStr(mapGet(session, 'case_name')) ?? caseObj.optString('patient_name', 'case')
  const chiefComplaint = caseObj.optString('chief_complaint', 'past encounter')

  const out = new Map<string, unknown>([
    ['id', `present_${caseId}`],
    ['system', 'presentation'],
    ['difficulty', caseObj.optString('difficulty', 'intermediate')],
    ['eval_template', PRESENTATION_EVAL_TEMPLATE],
    ['patient_name', `Present: ${caseName}`],
    ['chief_complaint', `Oral case presentation — ${chiefComplaint}`],
    ['persona_override', buildPersona(caseObj, transcriptJsonStr)],
    ['kickoff_text', '(The student has joined you on ward rounds.) Greet them briefly and ask them to present the patient.'],
    ['source_session_id', sessionId],
    ['suggested_questions', [] as string[]],
    ['phrase_categories', [
      new Map<string, unknown>([
        ['name', 'Presentation skeleton'],
        ['phrases', [
          'This is a [age]-year-old [man/woman] presenting with…',
          'The pain started…, is … in character, and radiates to…',
          'Relevant negatives include…',
          'My leading diagnosis is…, because…',
          'For the plan, I would like to…',
        ]],
      ]),
    ]],
  ])

  // Snapshots of the notes produced from this exact encounter (never the reference SOAP).
  const soap = toStr(mapGet(session, 'soap_note'))
  if (soap !== null) {
    const t = ktTrim(soap)
    if (ktIsNotBlank(t)) out.set(AI_SOAP_FIELD, t)
  }
  const studentSoap = toStr(mapGet(session, 'student_soap_note'))
  if (studentSoap !== null) {
    const t = ktTrim(studentSoap)
    if (ktIsNotBlank(t)) out.set(STUDENT_SOAP_FIELD, t)
  }
  return out
}

export const PresentationBuilder = {
  AI_SOAP_FIELD,
  STUDENT_SOAP_FIELD,

  isPresentable,

  buildPresentationCase,

  /** A UI-ready launch payload shared by Feedback, Home, Practice, and History entry points. */
  buildLaunch(session: AnyMap): Launch | null {
    const c = buildPresentationCase(session)
    if (c === null) return null
    const rawId = toStr(c.get('id')) ?? ''
    const id = ktIsBlank(rawId) ? 'attending_presentation' : rawId
    const rawTitle = toStr(c.get('patient_name')) ?? ''
    const title = ktIsBlank(rawTitle) ? 'Present to the attending' : rawTitle
    const sid = mapGet(session, 'id')
    let sourceSessionId: number | null
    if (typeof sid === 'number') {
      sourceSessionId = Number.isNaN(sid) ? 0 : Math.trunc(sid) | 0
    } else {
      sourceSessionId = toIntOrNull(toStr(sid))
    }
    let planned: boolean
    try {
      planned = new JSONObject(toStr(mapGet(session, 'raw_case_json')) ?? '').optBoolean('continue_to_attending', false)
    } catch {
      planned = false
    }
    return {
      id,
      title,
      caseJson: new JSONObject(c).toString(),
      sourceSessionId,
      plannedContinuation: planned,
    }
  },
}
