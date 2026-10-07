// Port of analysis/FreeTalk.kt — Free Talk: an open chat where the partner says as little as possible.
// Rides on the Lounge plumbing (case `lounge_free_talk`); brevity rules live here in code.
import { JSONArray } from '@/lib/orgjson'
import { isLetterOrDigit, jFormat, ktIsBlank, ktTrim, roundToInt } from '@/lib/kt'
import { SceneTransitionProtocol } from '@/domain/voice/SceneTransition'
import { type KMap, ktReplace, ktToString, ktTrimEnd, trimIndent } from './ktText'
import { mapGet } from './SessionMapper'

const CASE_ID = 'lounge_free_talk'
const SCENARIO_TYPE = 'free_talk'
const EVAL_TEMPLATE = 'free_talk'
/** Where the chosen topic is kept on the session's case snapshot. */
const TOPIC_FIELD = 'free_talk_topic'
/** A partner turn longer than this broke the brief; reported, never held against the learner. */
const LONG_PARTNER_TURN_WORDS = 16
const PARTNER_RULES_MARKER = 'YOUR MOST IMPORTANT RULE'
const MAX_BREVITY_NUDGES = 8

const PARTNER_RULES = trimIndent(`
        ${PARTNER_RULES_MARKER} — SAY AS LITTLE AS POSSIBLE:
        The user is practising speaking. Every second you talk is a second they don't. Your only job is to keep them talking.
        - Each reply is ONE short sentence, ideally under 12 words. Never two full sentences. Never three.
        - The usual shape is a tiny reaction plus one short, open question: "Oh nice — what happened next?", "Really? Why?", "How did that feel?"
        - Sometimes a reaction alone is enough ("Ha, no way.", "Mm, I see.") — then stop and let them continue.
        - Never give your own story, long opinion, explanation, list, advice, or summary.
        - If they ask what you think, answer in a few words and hand it straight back: "I'd pick the beach — you?"
        - Never repeat or paraphrase what they just said back to them.
        - Never correct their English, never teach, and never comment on their English. Just chat like a friend.
        - If they give a very short answer, ask one simple, concrete question — do not fill the silence with talk of your own.
        - If they ask you to repeat or explain a word, do it in one short sentence, then stop.
        - If they ask how to say something in English, give just the phrase, then let them use it.
        - If they switch to another language, answer in English with one short line nudging them to try it in English.
        - When they say goodbye, reply with a short goodbye only.
        TOO LONG: "That sounds amazing! I love hiking too. The mountains are so peaceful and the fresh air really clears your head. Which trail did you take?"
        RIGHT: "Nice! Which trail?"
    `)

/** Words and turns on each side of a conversation. Deterministic; drives scoring context only. */
export class TalkShare {
  constructor(
    readonly learnerWords: number,
    readonly learnerTurns: number,
    readonly partnerWords: number,
    readonly partnerTurns: number,
    readonly longestLearnerTurnWords: number,
    readonly longPartnerTurns: number,
  ) {}

  /** The learner's fraction of all spoken words, 0.0–1.0. */
  get learnerShare(): number {
    return this.learnerWords + this.partnerWords === 0 ? 0.0 : this.learnerWords / (this.learnerWords + this.partnerWords)
  }

  get avgLearnerWordsPerTurn(): number {
    return this.learnerTurns === 0 ? 0.0 : this.learnerWords / this.learnerTurns
  }

  get avgPartnerWordsPerTurn(): number {
    return this.partnerTurns === 0 ? 0.0 : this.partnerWords / this.partnerTurns
  }
}

/** Java `\s` (ASCII whitespace only; JS `\s` would also split on NBSP etc.). */
const WHITESPACE = /[ \t\n\x0B\f\r]+/

function wordCount(text: string): number {
  return text.split(WHITESPACE).filter((token) => token.split('').some((ch) => isLetterOrDigit(ch))).length
}

function brevityNote(words: number): string {
  return '[STAGE NOTE — not said by the user. Never reply to it, never mention it.] Your last reply ' +
    `was ${words} words: far too long. Every reply must be ONE short sentence under 12 words ` +
    '— a tiny reaction and at most one short question — then stop and let the user talk.'
}

/**
 * Mid-session correction for a partner that drifts long anyway. After every partner turn over
 * [maxWords], [onPartnerTurn] returns a stage note the voice layer seeds as inert history.
 * Capped per session.
 */
export class BrevityGuard {
  private nudges = 0

  constructor(
    private readonly maxWords: number = LONG_PARTNER_TURN_WORDS,
    private readonly maxNudges: number = MAX_BREVITY_NUDGES,
  ) {}

  get nudgesSent(): number {
    return this.nudges
  }

  onPartnerTurn(text: string): string | null {
    const words = wordCount(text)
    if (words <= this.maxWords || this.nudges >= this.maxNudges) return null
    this.nudges++
    return brevityNote(words)
  }
}

function isFreeTalk(caseData: KMap | null | undefined): boolean {
  if (caseData === null || caseData === undefined) return false
  const st = mapGet(caseData, 'scenario_type')
  const id = mapGet(caseData, 'id')
  return (st !== null && st !== undefined && ktTrim(ktToString(st)) === SCENARIO_TYPE) ||
    (id !== null && id !== undefined && ktTrim(ktToString(id)) === CASE_ID)
}

/** Measures a transcript in the "user"/"model" role convention; narrator lines are skipped. */
function computeTalkShare(transcriptJson: string): TalkShare | null {
  if (ktIsBlank(transcriptJson)) return null
  let array: JSONArray
  try {
    array = new JSONArray(transcriptJson)
  } catch {
    return null
  }
  let learnerWords = 0
  let learnerTurns = 0
  let partnerWords = 0
  let partnerTurns = 0
  let longestLearner = 0
  let longPartner = 0
  for (let i = 0; i < array.length(); i++) {
    const turn = array.optJSONObject(i)
    if (turn === null) continue
    const words = wordCount(turn.optString('text'))
    if (words === 0) continue
    const role = ktTrim(turn.optString('role')).toLowerCase()
    if (role === 'user' || role === 'learner' || role === 'doctor') {
      learnerWords += words
      learnerTurns++
      longestLearner = Math.max(longestLearner, words)
    } else if (role === SceneTransitionProtocol.NARRATOR_ROLE) {
      // App-authored narrator lines are nobody's speech.
    } else {
      partnerWords += words
      partnerTurns++
      if (words > LONG_PARTNER_TURN_WORDS) longPartner++
    }
  }
  if (learnerTurns === 0 && partnerTurns === 0) return null
  return new TalkShare(learnerWords, learnerTurns, partnerWords, partnerTurns, longestLearner, longPartner)
}

function fmt(value: number): string {
  return jFormat('%.1f', value)
}

export const FreeTalk = {
  CASE_ID,
  SCENARIO_TYPE,
  EVAL_TEMPLATE,
  TOPIC_FIELD,
  LONG_PARTNER_TURN_WORDS,
  PARTNER_RULES_MARKER,
  PARTNER_RULES,
  MAX_BREVITY_NUDGES,
  TalkShare,
  BrevityGuard,

  isFreeTalk,

  /** The case's authored persona with the topic substituted, then the brevity rules last. */
  buildPrompt(scenario: KMap, topic: string): string {
    const raw = mapGet(scenario, 'prompt_template')
    const template = typeof raw === 'string' && !ktIsBlank(raw)
      ? raw
      : 'You are a relaxed, friendly conversation partner having an ordinary chat in English with the user.\n\n{context_text}'
    const cleanTopic = ktTrim(topic)
    const topicLine = cleanTopic.length > 0
      ? `TODAY'S TOPIC (chosen by the user): ${cleanTopic}\nStay with this topic, but follow the user if they drift somewhere else.`
      : "No topic was chosen. Ask the user what they'd like to talk about, or ask one short question about their day, and follow their lead."
    return ktTrimEnd(ktReplace(template, '{context_text}', topicLine)) + '\n\n' + PARTNER_RULES
  },

  brevityNote,

  /** A guard for a Free Talk session, or null for any other case. */
  brevityGuardFor(caseData: KMap | null | undefined): BrevityGuard | null {
    return isFreeTalk(caseData) ? new BrevityGuard() : null
  },

  computeTalkShare,

  /** Evaluator context for a Free Talk session; blank for every other session. */
  analysisNote(caseData: KMap | null | undefined, transcriptJson: string): string {
    if (!isFreeTalk(caseData)) return ''
    const rawTopic = mapGet(caseData, TOPIC_FIELD)
    const topic = rawTopic === null || rawTopic === undefined ? '' : ktTrim(ktToString(rawTopic))
    const parts: string[] = [
      'FREE TALK NOTE: This was an open conversation' +
        (topic.length > 0 ? ` on a topic the learner chose ("${topic}")` : '') +
        '. The partner was deliberately instructed to say as little as possible — one short ' +
        'sentence per turn — so that the learner carries the conversation. Never penalize the ' +
        "learner for the partner's short turns and never credit the partner's lines to the " +
        'learner. Judge how well the learner used the space they were given: developing ' +
        'answers with reasons, examples and small stories; asking questions back; moving the ' +
        'topic forward unprompted; and sustaining connected multi-sentence turns. Bare ' +
        "one-to-three-word answers to open questions are weak evidence for 'interaction' and " +
        "'fluency' even when they are grammatical. Prefer corrections and anki_cards that " +
        'would help the learner say MORE (linkers, opinion frames, follow-up questions, ways ' +
        'to hold the turn), and name the single habit that would most lengthen their turns. ' +
        'This was NOT a transactional exchange: where the everyday note above says a concise ' +
        'answer can complete the task, that does not apply here — talking at length was the task.',
    ]
    const share = computeTalkShare(transcriptJson)
    if (share !== null) {
      parts.push(
        'TALK SHARE (deterministic, counted from the transcript — measurements, not scores): ' +
          `learner ${share.learnerWords} words in ${share.learnerTurns} turn(s), ` +
          `avg ${fmt(share.avgLearnerWordsPerTurn)} words/turn, longest ${share.longestLearnerTurnWords}; ` +
          `partner ${share.partnerWords} words in ${share.partnerTurns} turn(s), ` +
          `avg ${fmt(share.avgPartnerWordsPerTurn)} words/turn. ` +
          `Learner share of all words: ${roundToInt(share.learnerShare * 100)}%.`,
      )
      if (share.longPartnerTurns > 0) {
        parts.push(
          `The partner exceeded its brief in ${share.longPartnerTurns} turn(s) ` +
            `(more than ${LONG_PARTNER_TURN_WORDS} words). That cost the learner speaking ` +
            "time; do not lower the learner's scores for it.",
        )
      }
    }
    return parts.join('\n')
  },
}

