// Port of analysis/TransferDrillEngine.kt — deterministic spoken transfer challenge for an SRS card.
import { ktIsBlank, ktTrim } from '@/lib/kt'

/** TransferDrillEngine.kt:15 — `data class TransferPrompt`. */
export interface TransferPrompt {
  /** Stable id of the chosen frame, for logging/tests. */
  frameId: string
  /** The situation the learner must respond to, read aloud to them. */
  scenario: string
  /** What they must do with the target phrase. */
  instruction: string
  targetPhrase: string
}

/** TransferDrillEngine.kt:25 */
interface Frame {
  id: string
  text: string
}
const frame = (id: string, text: string): Frame => ({ id, text })

/** TransferDrillEngine.kt:27 */
type CommunicativeFunction = 'QUESTION' | 'INSTRUCTION' | 'EMPATHY' | 'STATEMENT'

const CLINICAL_FRAMES: readonly Frame[] = [
  frame('worried_patient', 'A worried patient looks at you and asks what is going on.'),
  frame('didnt_understand', 'Your patient says: "Sorry doctor, I didn\'t understand — could you say that again?"'),
  frame('attending_one_liner', 'Your attending stops you in the hallway: "Quickly — one sentence."'),
  frame('nurse_phone', 'A nurse calls you about this patient and waits for your instruction.'),
  frame('family_member', "The patient's daughter steps in and asks you to explain to her directly."),
  frame('first_meeting', 'You walk into the exam room and meet this patient for the first time.'),
  frame('end_of_visit', 'The visit is ending; the patient reaches for the door and looks back at you.'),
  frame('anxious_call', 'A patient calls the clinic after hours, clearly anxious, and asks you what to do.'),
  frame('interpreter_gone', 'The interpreter just left, and now you must say it to the patient yourself, simply.'),
  frame('osce_examiner', 'An OSCE examiner watches silently as the simulated patient waits for you to speak.'),
]

const EVERYDAY_FRAMES: readonly Frame[] = [
  frame('neighbor_hallway', 'Your neighbor stops you in the hallway for a quick chat.'),
  frame('coworker_lunch', 'A coworker at lunch asks what you were just talking about.'),
  frame('shop_counter', 'You are at a counter and it is your turn to speak.'),
  frame('phone_followup', 'You are on the phone and the other person says: "Sorry, what was that?"'),
  frame('new_acquaintance', 'Someone you just met is making friendly small talk with you.'),
  frame('plan_change', 'Plans just changed, and you need to tell your friend right away.'),
]

/** TransferDrillEngine.kt:56 */
function communicativeFunction(text: string): CommunicativeFunction {
  const normalized = ktTrim(text).toLowerCase()
  if (normalized.endsWith('?')) return 'QUESTION'
  if (
    normalized.startsWith('please ') ||
    normalized.startsWith('take ') ||
    normalized.startsWith('do not ') ||
    normalized.startsWith("don't ") ||
    normalized.startsWith('you should ') ||
    normalized.startsWith('you need ')
  ) return 'INSTRUCTION'
  if (['sorry', 'understand', 'worried', 'difficult', 'concern'].some((it) => normalized.includes(it))) return 'EMPATHY'
  return 'STATEMENT'
}

/** TransferDrillEngine.kt:74 */
function functionFrames(domain: string, fn: CommunicativeFunction): readonly Frame[] {
  const everyday = ktTrim(domain).toLowerCase() === 'everyday'
  if (everyday) {
    switch (fn) {
      case 'QUESTION': return [
        frame('everyday_information_gap', 'You need this exact information to continue the conversation.'),
        frame('everyday_clarifying_question', 'The other person left out one important detail. Ask for it naturally.'),
      ]
      case 'INSTRUCTION': return [
        frame('everyday_request', 'The other person needs one clear request or next step.'),
        frame('everyday_plan', 'A plan has changed. State the next action clearly.'),
      ]
      case 'EMPATHY': return [
        frame('everyday_support', 'A friend has just shared a concern and waits for your response.'),
        frame('everyday_reassure', 'The other person looks uncertain. Respond supportively.'),
      ]
      case 'STATEMENT': return EVERYDAY_FRAMES
    }
  }
  switch (fn) {
    case 'QUESTION': return [
      frame('clinical_history_gap', 'A patient is in front of you and this information is still missing.'),
      frame('clinical_safety_check', 'Before proceeding, ask the patient this safety-relevant question.'),
    ]
    case 'INSTRUCTION': return [
      frame('clinical_next_step', 'The patient needs one unambiguous next step before leaving.'),
      frame('clinical_teach_back', 'Give the instruction clearly, then imagine asking the patient to repeat it back.'),
    ]
    case 'EMPATHY': return [
      frame('clinical_empathy', 'The patient has just expressed fear or frustration. Respond before continuing.'),
      frame('clinical_acknowledge', "Acknowledge the patient's concern in one natural sentence."),
    ]
    case 'STATEMENT': return CLINICAL_FRAMES
  }
}

export const TransferDrillEngine = {
  /** TransferDrillEngine.kt:110 */
  buildTransferPrompt(
    corrected: string,
    domain = 'clinical',
    variantIndex = 0,
    category = '',
    patternId = '',
  ): TransferPrompt {
    const fn = communicativeFunction(corrected)
    const pool = functionFrames(domain, fn)
    // Kotlin Int `%` keeps the dividend's sign, like JS `%` on integers.
    const index = ((variantIndex % pool.length) + pool.length) % pool.length
    const chosen = pool[index]
    const target = ktTrim(corrected)
    // patternId.ifBlank { category }.takeIf { it.isNotBlank() }
    const cue = ktIsBlank(patternId) ? category : patternId
    const ruleCue = ktIsBlank(cue) ? null : cue
    let instruction = `Respond out loud in this situation. Preserve the reusable form: "${target}"`
    if (ruleCue !== null) instruction += ` (focus: ${ruleCue})`
    return {
      frameId: chosen.id,
      scenario: chosen.text,
      instruction,
      targetPhrase: target,
    }
  },
}
