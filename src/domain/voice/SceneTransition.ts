// Port of voice/SceneTransition.kt — Survival "Advanced Beta" scene-transition protocol: wire
// shapes (tool declaration, toolCall parsing, toolResponse frames), stage directions, transcript
// lines, seed-history compression, and the app-side SceneTransitionGate.
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { isKtWhitespace, ktIsBlank, ktTrim } from '@/lib/kt'
import { shouldStartLiveMicrophone } from './VoiceSessionSafety'
import { equalsIgnoreCase } from './support'

/**
 * Whether a session on this voice backend can actually carry the scene-transition protocol.
 * (SceneTransition.kt:35) Mock/keyless sessions run on MockVoiceClient, which implements it.
 */
export function supportsSceneTransitions(provider: string, isMock: boolean, apiKey: string): boolean {
  return !shouldStartLiveMicrophone(isMock, apiKey) ? true : ktTrim(provider).toLowerCase() !== 'openai'
}

// ── SceneTransitionType ────────────────────────────────────────────────────────────────────────
// Kotlin enums with properties become frozen singleton objects: identity comparison (`===`),
// `name`/`ordinal`, and the enum's own members (`wire`, `requiresReconnect`, ...) all carry over.

export interface SceneTransitionType {
  readonly name: 'MOVE' | 'TIME_SKIP' | 'NEW_CHARACTER' | 'SOLO_ERRAND' | 'RETURN_TO_PREVIOUS'
  readonly ordinal: number
  readonly wire: string
  /** True when applying this transition requires a fresh provider session (new voice). */
  readonly requiresReconnect: boolean
}

function transitionType(name: SceneTransitionType['name'], ordinal: number, wire: string): SceneTransitionType {
  return Object.freeze({
    name,
    ordinal,
    wire,
    requiresReconnect: name === 'NEW_CHARACTER' || name === 'RETURN_TO_PREVIOUS',
    toString: () => name,
  })
}

const MOVE = transitionType('MOVE', 0, 'move')
const TIME_SKIP = transitionType('TIME_SKIP', 1, 'time_skip')
const NEW_CHARACTER = transitionType('NEW_CHARACTER', 2, 'new_character')
const SOLO_ERRAND = transitionType('SOLO_ERRAND', 3, 'solo_errand')
const RETURN_TO_PREVIOUS = transitionType('RETURN_TO_PREVIOUS', 4, 'return_to_previous')

export const SceneTransitionType = {
  /** Same person, new place — handled by injecting a stage direction, no reconnect. */
  MOVE,
  /** Same person, later moment — handled by injecting a stage direction, no reconnect. */
  TIME_SKIP,
  /** A different person takes over the scene — handled by reconnecting with a new voice. */
  NEW_CHARACTER,
  /** The learner goes somewhere alone and comes back to report (Stage 3's relay task). */
  SOLO_ERRAND,
  /** Back to the person the learner was talking to before a NEW_CHARACTER switch. */
  RETURN_TO_PREVIOUS,
  entries: [MOVE, TIME_SKIP, NEW_CHARACTER, SOLO_ERRAND, RETURN_TO_PREVIOUS] as readonly SceneTransitionType[],
  /** `entries.firstOrNull { it.wire.equals(value?.trim(), ignoreCase = true) }` */
  fromWire(value: string | null | undefined): SceneTransitionType | null {
    const trimmed = value == null ? null : ktTrim(value)
    for (const t of SceneTransitionType.entries) {
      if (trimmed != null && equalsIgnoreCase(t.wire, trimmed)) return t
    }
    return null
  },
}

// ── SceneTransitionOutcome ─────────────────────────────────────────────────────────────────────

export interface SceneTransitionOutcome {
  readonly name: 'ACCEPTED' | 'DECLINED_BY_USER' | 'EXPIRED_UNANSWERED' | 'RATE_LIMITED' | 'BUDGET_EXHAUSTED' | 'NOT_APPLICABLE'
  readonly ordinal: number
  readonly wire: string
  readonly isAccepted: boolean
  /** What the model should actually *do* about this outcome, sent alongside [wire]. */
  readonly note: string
  /** How the model should react to this response frame on a NON_BLOCKING declaration: always SILENT. */
  readonly scheduling: string
}

const SCHEDULING_SILENT = 'SILENT'

function outcome(name: SceneTransitionOutcome['name'], ordinal: number, wire: string, note: string): SceneTransitionOutcome {
  return Object.freeze({
    name,
    ordinal,
    wire,
    isAccepted: name === 'ACCEPTED',
    note,
    scheduling: SCHEDULING_SILENT,
    toString: () => name,
  })
}

const ACCEPTED = outcome('ACCEPTED', 0, 'accepted',
  'The user accepted. A [SCENE CHANGE] stage direction follows immediately — treat it as ' +
    'real and continue in the new scene. Never mention this exchange.')
const DECLINED_BY_USER = outcome('DECLINED_BY_USER', 1, 'declined_by_user',
  'The user turned this idea down. Let it go, stay where you are, and be very reluctant ' +
    'to suggest another change.')
const EXPIRED_UNANSWERED = outcome('EXPIRED_UNANSWERED', 2, 'expired_unanswered',
  'Nobody refused this — the user never answered it. Carry on exactly as you are; a ' +
    'genuinely better moment later is still fair game.')
const RATE_LIMITED = outcome('RATE_LIMITED', 3, 'rate_limited',
  'The app blocked this before the user saw it: it came too soon — either too early in ' +
    'the conversation or too close to the last suggestion. Nobody refused anything, ' +
    'and later suggestions are still welcome. Do not propose another change of your ' +
    'own for at least two minutes. If the user asks for one themselves, call this ' +
    'again straight away with requested_by_user=true.')
const BUDGET_EXHAUSTED = outcome('BUDGET_EXHAUSTED', 4, 'budget_exhausted',
  'This conversation has used up all the scene changes you may suggest on your own. ' +
    'Nobody refused anything, but no further idea of yours can reach the user in this ' +
    'conversation: stop proposing changes and stay in the scene you are in. The one ' +
    'exception is a change the user asks for themselves — that is still allowed, and ' +
    'still reaches them, so keep calling this with requested_by_user=true when they do.')
const NOT_APPLICABLE = outcome('NOT_APPLICABLE', 5, 'not_applicable',
  'This does not fit the scene as it stands, so the user never saw it.')

export const SceneTransitionOutcome = {
  ACCEPTED,
  /** The learner explicitly said no. The one outcome that should make the model back off. */
  DECLINED_BY_USER,
  /** Nobody answered: the chip timed out, a newer one replaced it, or the session is ending. */
  EXPIRED_UNANSWERED,
  /** SceneTransitionGate bounced it before it ever reached the screen: too soon. */
  RATE_LIMITED,
  /** MAX_PROPOSALS_PER_SESSION is spent — no proposal will be shown again this conversation. */
  BUDGET_EXHAUSTED,
  /** The proposal contradicted the scene the session is actually in. */
  NOT_APPLICABLE,
  entries: [ACCEPTED, DECLINED_BY_USER, EXPIRED_UNANSWERED, RATE_LIMITED, BUDGET_EXHAUSTED, NOT_APPLICABLE] as readonly SceneTransitionOutcome[],
}

// ── SceneTransitionProposal ────────────────────────────────────────────────────────────────────

/** `data class SceneTransitionProposal` (SceneTransition.kt:164). */
export interface SceneTransitionProposal {
  readonly id: string
  readonly type: SceneTransitionType
  readonly title: string
  readonly description: string
  readonly newCharacterRole: string
  readonly place: string
  /** The model's claim that the learner themselves just asked for this change. */
  readonly requestedByUser: boolean
  readonly name: string
}

export function sceneTransitionProposal(
  init: Pick<SceneTransitionProposal, 'id' | 'type' | 'title' | 'description'> & Partial<SceneTransitionProposal>,
): SceneTransitionProposal {
  return {
    id: init.id,
    type: init.type,
    title: init.title,
    description: init.description,
    newCharacterRole: init.newCharacterRole ?? '',
    place: init.place ?? '',
    requestedByUser: init.requestedByUser ?? false,
    name: init.name ?? TOOL_NAME,
  }
}

// ── SceneTransitionProtocol ────────────────────────────────────────────────────────────────────

const TOOL_NAME = 'propose_scene_transition'
const STAGE_PREFIX = '[SCENE CHANGE]'
const NARRATOR_ROLE = 'narrator'
const DIGEST_TURN_CHARS = 110
/** java.util.regex `\s+` (ASCII whitespace only, unlike JS `\s`). */
const WHITESPACE_RUN = /[ \t\n\u000B\f\r]+/g

function trimEndKt(s: string): string {
  // Kotlin trimEnd() — drops Char.isWhitespace from the end only.
  let end = s.length
  while (end > 0 && isKtWhitespace(s[end - 1])) end--
  return s.slice(0, end)
}

function condense(text: string, maxChars: number): string {
  const collapsed = ktTrim(text.replace(WHITESPACE_RUN, ' '))
  if (collapsed.length <= maxChars) return collapsed
  const cut = collapsed.slice(0, maxChars)
  const lastSpace = cut.lastIndexOf(' ')
  const kept = lastSpace > Math.trunc(maxChars / 2) ? cut.slice(0, lastSpace) : cut
  return trimEndKt(kept) + '…'
}

function defaultTitleFor(type: SceneTransitionType): string {
  switch (type.name) {
    case 'MOVE': return 'Move somewhere else?'
    case 'TIME_SKIP': return 'Skip ahead in time?'
    case 'NEW_CHARACTER': return 'Talk to someone else?'
    case 'SOLO_ERRAND': return 'Go and come back?'
    case 'RETURN_TO_PREVIOUS': return 'Go back to the previous person?'
  }
}

const ifEmpty = (s: string, fallback: () => string): string => (s.length === 0 ? fallback() : s)

export const SceneTransitionProtocol = {
  TOOL_NAME,
  /** Gemini Live's asynchronous function-call mode. */
  BEHAVIOR_NON_BLOCKING: 'NON_BLOCKING',
  /** `scheduling` value telling the model to absorb a function response without reacting aloud. */
  SCHEDULING_SILENT,
  /** Marker prefix for stage directions, both on the wire and in the saved transcript. */
  STAGE_PREFIX,
  /** Transcript role for stage-direction lines. */
  NARRATOR_ROLE,
  /** Longest an individual old turn may be once it has been folded into a digest. */
  DIGEST_TURN_CHARS,

  /** The `tools` value for a Gemini Live setup message. (SceneTransition.kt:226) */
  toolsDeclaration(nonBlocking = true): JSONArray {
    const fn = new JSONObject()
    fn.put('name', TOOL_NAME)
    if (nonBlocking) fn.put('behavior', SceneTransitionProtocol.BEHAVIOR_NON_BLOCKING)
    fn.put(
      'description',
      'Propose a change of scene when the conversation has reached a point where ' +
        'moving somewhere, skipping ahead in time, bringing in a different person, ' +
        'or sending the other person off on a short errand would happen naturally ' +
        'in real life. The user sees the proposal as a tappable card and decides. ' +
        'Never mention the proposal out loud. Carry on with the conversation ' +
        'immediately after calling this — the user\'s answer arrives later, or ' +
        'not at all, and nothing about the scene changes until it does.',
    )
    const parameters = new JSONObject()
    parameters.put('type', 'OBJECT')
    const properties = new JSONObject()
    const typeProp = new JSONObject()
    typeProp.put('type', 'STRING')
    const enumArr = new JSONArray()
    for (const t of SceneTransitionType.entries) enumArr.put(t.wire)
    typeProp.put('enum', enumArr)
    typeProp.put('description', 'Which kind of scene change this is.')
    properties.put('type', typeProp)
    properties.put(
      'title',
      new JSONObject()
        .put('type', 'STRING')
        .put('description', 'A short English phrase shown on the card, e.g. ' + '"Walk to the information desk?".'),
    )
    properties.put(
      'description',
      new JSONObject()
        .put('type', 'STRING')
        .put('description', 'One or two sentences describing the scene after the ' + 'change, written for the actors in it.'),
    )
    properties.put(
      'new_character_role',
      new JSONObject()
        .put('type', 'STRING')
        .put('description', 'For type=new_character only: who the new person is, ' + 'e.g. "front desk staff".'),
    )
    properties.put(
      'place',
      new JSONObject()
        .put('type', 'STRING')
        .put('description', 'For type=move or type=solo_errand: where the scene ' + 'moves to, e.g. "the pharmacy counter".'),
    )
    properties.put(
      'requested_by_user',
      new JSONObject()
        .put('type', 'BOOLEAN')
        .put(
          'description',
          'True only when the user themselves just asked for ' +
            'this change in the conversation, e.g. "can we ' +
            'go inside?" or "let\'s come back tomorrow". ' +
            'Their own requests are not rationed. Never set ' +
            'it for an idea of your own.',
        ),
    )
    parameters.put('properties', properties)
    parameters.put('required', new JSONArray().put('type').put('title').put('description'))
    fn.put('parameters', parameters)
    return new JSONArray().put(new JSONObject().put('functionDeclarations', new JSONArray().put(fn)))
  },

  /** Parse a `toolCall` server message into proposals. (SceneTransition.kt:331) */
  parseToolCall(message: JSONObject): SceneTransitionProposal[] {
    const toolCall = message.optJSONObject('toolCall')
    if (toolCall == null) return []
    const calls = toolCall.optJSONArray('functionCalls')
    if (calls == null) return []
    const parsed: SceneTransitionProposal[] = []
    for (let index = 0; index < calls.length(); index++) {
      const call = calls.optJSONObject(index)
      if (call == null) continue
      const name = ktTrim(call.optString('name'))
      if (name !== TOOL_NAME) continue
      const id = ktTrim(call.optString('id'))
      if (id.length === 0) continue
      const args = call.optJSONObject('args') ?? new JSONObject()
      const type = SceneTransitionType.fromWire(args.optString('type'))
      if (type == null) continue
      const title = ktTrim(args.optString('title'))
      const description = ktTrim(args.optString('description'))
      parsed.push({
        id,
        type,
        title: ifEmpty(title, () => defaultTitleFor(type)),
        description,
        newCharacterRole: ktTrim(args.optString('new_character_role')),
        place: ktTrim(args.optString('place')),
        requestedByUser: args.optBoolean('requested_by_user', false),
        name,
      })
    }
    return parsed
  },

  /** Ids the provider withdrew before the learner answered (`toolCallCancellation`). */
  parseToolCallCancellation(message: JSONObject): string[] {
    const cancellation = message.optJSONObject('toolCallCancellation')
    if (cancellation == null) return []
    const ids = cancellation.optJSONArray('ids')
    if (ids == null) return []
    const out: string[] = []
    for (let i = 0; i < ids.length(); i++) {
      const id = ktTrim(ids.optString(i))
      if (id.length !== 0) out.push(id)
    }
    return out
  },

  /** The `toolResponse` frame answering one proposal. (SceneTransition.kt:378) */
  buildToolResponse(
    id: string,
    name: string,
    outcome: SceneTransitionOutcome,
    nonBlocking: boolean,
    note: string = outcome.note,
  ): string {
    const response = new JSONObject()
    response.put('result', outcome.wire)
    const trimmedNote = ktTrim(note)
    if (trimmedNote.length !== 0) response.put('note', trimmedNote)
    if (nonBlocking) response.put('scheduling', outcome.scheduling)
    return new JSONObject().put(
      'toolResponse',
      new JSONObject().put(
        'functionResponses',
        new JSONArray().put(
          new JSONObject()
            .put('id', id)
            .put('name', ktIsBlank(name) ? TOOL_NAME : name)
            .put('response', response),
        ),
      ),
    ).toString()
  },

  /** Why this proposal cannot be applied to the scene as it stands, or null. (SceneTransition.kt:427) */
  rejectionReasonFor(proposal: SceneTransitionProposal, isWithStandInCharacter: boolean): string | null {
    if (proposal.type === SceneTransitionType.RETURN_TO_PREVIOUS && !isWithStandInCharacter) {
      return 'There is nobody to go back to — the user is still with the person this scene started ' +
        'with and has not been handed to anyone else. Only propose return_to_previous once ' +
        'the user is talking to a different person.'
    }
    if (proposal.type === SceneTransitionType.NEW_CHARACTER && ktIsBlank(proposal.newCharacterRole)) {
      return 'A new_character transition needs new_character_role — who the new person is, for ' +
        'example "front desk staff". Propose it again with that field filled in.'
    }
    return null
  },

  /** The stage direction injected into the live conversation once accepted. (SceneTransition.kt:450) */
  stageDirectionFor(proposal: SceneTransitionProposal): string {
    const scene = ifEmpty(ktTrim(proposal.description), () => ktTrim(proposal.title))
    const sceneSentence = scene.length === 0 ? '' : `${scene} `
    switch (proposal.type.name) {
      case 'MOVE':
        return `${STAGE_PREFIX} ${sceneSentence}You are both there now. ` +
          'Continue the conversation naturally in the new scene.'
      case 'TIME_SKIP':
        return `${STAGE_PREFIX} ${sceneSentence}Time has passed since your last exchange. ` +
          'Continue the conversation naturally in the new moment, as if that time really went by.'
      case 'SOLO_ERRAND': {
        const place = ifEmpty(ktTrim(proposal.place), () => 'the place you suggested')
        return ktTrim(
          `${STAGE_PREFIX} The user went to ${place} alone and has just returned. ` +
            'They will now report what happened. You were not there — ask natural follow-up ' +
            `questions and react to their report. ${sceneSentence}`,
        )
      }
      case 'NEW_CHARACTER':
        return `${STAGE_PREFIX} ${sceneSentence}Continue the conversation naturally in the new scene.`
      case 'RETURN_TO_PREVIOUS':
        return `${STAGE_PREFIX} ${sceneSentence}Continue the conversation naturally from here.`
    }
  },

  /** The line written into the saved transcript. (SceneTransition.kt:482) */
  transcriptLineFor(proposal: SceneTransitionProposal, relayFacts: readonly string[] = []): string {
    let label: string
    switch (proposal.type.name) {
      case 'MOVE': label = 'Moved'; break
      case 'TIME_SKIP': label = 'Time skip'; break
      case 'NEW_CHARACTER': label = 'New person'; break
      case 'SOLO_ERRAND': label = 'Solo errand'; break
      case 'RETURN_TO_PREVIOUS': label = 'Back to the previous person'; break
    }
    const detail = ifEmpty(ktTrim(proposal.description), () => ktTrim(proposal.title))
    const role = ktTrim(proposal.newCharacterRole)
    const parts = [`${STAGE_PREFIX} ${label}`]
    if (role.length !== 0) parts.push(`(${role})`)
    if (detail.length !== 0) parts.push(`— ${detail}`)
    const head = parts.join(' ')
    if (relayFacts.length === 0) return head
    return head + '\nThe learner was told: ' + relayFacts.join(' | ')
  },

  /** Recap of the MOVE/TIME_SKIP changes still true, for a non-resuming reconnect. (SceneTransition.kt:515) */
  sceneRecapFor(proposals: readonly SceneTransitionProposal[]): string {
    const scenes = proposals
      .filter((it) => it.type === SceneTransitionType.MOVE || it.type === SceneTransitionType.TIME_SKIP)
      .map((proposal) => ifEmpty(ktTrim(proposal.description), () => ktTrim(proposal.title)))
      .filter((s) => s.length !== 0)
    if (scenes.length === 0) return ''
    return `${STAGE_PREFIX} Where the scene stands now, after everything above: ` +
      scenes.join(' ') +
      ' Carry on from that point — do not restart the scene, re-introduce yourself, ' +
      'or go back to where the conversation began.'
  },

  /** Shrink a history replay to a verbatim tail plus one narrator digest. (SceneTransition.kt:550) */
  compressSeedTurns(
    turns: ReadonlyArray<readonly [string, string]>,
    verbatimTurns: number,
    maxDigestChars: number,
    modelSpeakerLabel: string,
  ): ReadonlyArray<readonly [string, string]> {
    if (verbatimTurns < 0 || turns.length <= verbatimTurns) return turns
    const tail = verbatimTurns === 0 ? [] : turns.slice(Math.max(0, turns.length - verbatimTurns))
    const head = turns.slice(0, turns.length - tail.length)
    const entries: string[] = []
    for (const [role, text] of head) {
      const condensed = condense(text, DIGEST_TURN_CHARS)
      if (condensed.length === 0) continue
      switch (role) {
        case NARRATOR_ROLE:
          entries.push(condensed)
          break
        case 'user':
        case 'doctor':
          entries.push(`The user: ${condensed}`)
          break
        default:
          entries.push(`${modelSpeakerLabel}: ${condensed}`)
      }
    }
    let total = entries.reduce((sum, it) => sum + it.length + 1, 0)
    while (entries.length !== 0 && total > maxDigestChars) {
      total -= entries.shift()!.length + 1
    }
    if (entries.length === 0) return tail
    const digest = `${STAGE_PREFIX} What was already said before this point, in brief: ` + entries.join(' ')
    return [[NARRATOR_ROLE, digest] as const, ...tail]
  },
}

// ── SceneTransitionAdmission / SceneTransitionGate ─────────────────────────────────────────────

export interface SceneTransitionAdmission {
  readonly name: 'ADMITTED' | 'TOO_SOON' | 'BUDGET_SPENT'
  readonly ordinal: number
  readonly isAdmitted: boolean
  /** How a refusal is answered back to the model. Never called for ADMITTED in Kotlin. */
  readonly refusalOutcome: SceneTransitionOutcome
}

function admission(name: SceneTransitionAdmission['name'], ordinal: number): SceneTransitionAdmission {
  return Object.freeze({
    name,
    ordinal,
    isAdmitted: name === 'ADMITTED',
    refusalOutcome: name === 'BUDGET_SPENT' ? BUDGET_EXHAUSTED : RATE_LIMITED,
    toString: () => name,
  })
}

const ADMITTED = admission('ADMITTED', 0)
const TOO_SOON = admission('TOO_SOON', 1)
const BUDGET_SPENT = admission('BUDGET_SPENT', 2)

export const SceneTransitionAdmission = {
  /** Show the chip. Recorded as shown, and charged to the budget where the type is charged. */
  ADMITTED,
  /** Too soon: lead-in not elapsed, or the previous proposal still inside its cooldown. */
  TOO_SOON,
  /** MAX_PROPOSALS_PER_SESSION is spent; nothing else will be admitted. */
  BUDGET_SPENT,
  entries: [ADMITTED, TOO_SOON, BUDGET_SPENT] as readonly SceneTransitionAdmission[],
}

export interface SceneTransitionGateOptions {
  maxProposals?: number
  cooldownMillis?: number
  returnCooldownMillis?: number
  leadInMillis?: number
  requestedCooldownMillis?: number
}

/** App-side backstop for the lead-in, cooldown and per-conversation ceiling. (SceneTransition.kt:646) */
export class SceneTransitionGate {
  static readonly MAX_PROPOSALS_PER_SESSION = 5
  static readonly COOLDOWN_MILLIS = 60_000
  static readonly LEAD_IN_MILLIS = 40_000
  static readonly RETURN_COOLDOWN_MILLIS = 15_000
  static readonly REQUESTED_COOLDOWN_MILLIS = 15_000
  static readonly PROPOSAL_TIMEOUT_MILLIS = 30_000
  static readonly PROPOSAL_TIMEOUT_BLOCKING_MILLIS = 8_000
  static readonly RELAY_READING_TIMEOUT_MILLIS = 45_000

  private readonly maxProposals: number
  private readonly cooldownMillis: number
  private readonly returnCooldownMillis: number
  private readonly leadInMillis: number
  private readonly requestedCooldownMillis: number

  private counted = 0
  private lastAdmittedAtMillis: number | null = null
  private startedAtMillis: number | null = null

  constructor(options: SceneTransitionGateOptions = {}) {
    this.maxProposals = options.maxProposals ?? SceneTransitionGate.MAX_PROPOSALS_PER_SESSION
    this.cooldownMillis = options.cooldownMillis ?? SceneTransitionGate.COOLDOWN_MILLIS
    this.returnCooldownMillis = options.returnCooldownMillis ??
      Math.min(this.cooldownMillis, SceneTransitionGate.RETURN_COOLDOWN_MILLIS)
    this.leadInMillis = options.leadInMillis ?? SceneTransitionGate.LEAD_IN_MILLIS
    this.requestedCooldownMillis = options.requestedCooldownMillis ??
      Math.min(this.cooldownMillis, SceneTransitionGate.REQUESTED_COOLDOWN_MILLIS)
  }

  /** Start the session's lead-in. Idempotent: the first call wins. */
  markSessionStart(nowMillis: number): void {
    if (this.startedAtMillis == null) this.startedAtMillis = nowMillis
  }

  /** Whether this proposal may be shown, and if not, why. Records it as shown when it admits. */
  admit(type: SceneTransitionType, nowMillis: number, requestedByUser = false): SceneTransitionAdmission {
    const isReturn = type === SceneTransitionType.RETURN_TO_PREVIOUS
    const exempt = isReturn || requestedByUser
    if (!exempt && this.counted >= this.maxProposals) return BUDGET_SPENT
    if (!exempt) {
      const started = this.startedAtMillis
      if (started != null && nowMillis - started < this.leadInMillis) return TOO_SOON
    }
    const applicableCooldown = isReturn
      ? this.returnCooldownMillis
      : requestedByUser
        ? this.requestedCooldownMillis
        : this.cooldownMillis
    const last = this.lastAdmittedAtMillis
    if (last != null && nowMillis - last < applicableCooldown) return TOO_SOON
    if (!exempt) this.counted += 1
    this.lastAdmittedAtMillis = nowMillis
    return ADMITTED
  }

  /** Give back the budget slot [admit] charged for a proposal the learner never answered. */
  refundUnanswered(type: SceneTransitionType, requestedByUser = false): void {
    if (type === SceneTransitionType.RETURN_TO_PREVIOUS || requestedByUser) return
    if (this.counted > 0) this.counted -= 1
  }
}
