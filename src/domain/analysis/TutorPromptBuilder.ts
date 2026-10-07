// Port of analysis/TutorPromptBuilder.kt — prompt builder for the post-session spoken English tutor.
import { ktIsBlank } from '@/lib/kt'

/** Kotlin `Pair<String, String>` as (role, text). */
export type RoleText = readonly [string, string]

export const TutorPromptBuilder = {
  systemInstruction(everyday: boolean): string {
    return everyday
      ? 'You are a warm, encouraging everyday-English speaking coach. You focus on how the learner ' +
        'SPEAKS English, not on facts or opinions. Keep replies short and conversational because ' +
        'they are read aloud.'
      : 'You are a warm, encouraging English speaking coach for a non-native doctor practicing ' +
        'clinical English. You are NOT grading their medicine or diagnosis — only how they ' +
        'express themselves in English. Keep replies short because they are read aloud.'
  },

  /**
   * Build the full turn prompt. [chatHistory] is the tutor/learner exchange so far as (role, text)
   * with roles "tutor"/"user"; [transcript] is the just-finished practice session. Either may be empty.
   */
  turnPrompt(
    everyday: boolean,
    learnerProfile: string,
    sessionSummary: string,
    soapNote: string,
    transcript: readonly RoleText[],
    chatHistory: readonly RoleText[],
  ): string {
    let sb = ''
    sb += TutorPromptBuilder.systemInstruction(everyday) + '\n\n'

    sb += 'HOW TO COACH (this is a spoken, back-and-forth tutor):\n'
    sb += '- Work on ONE English fix at a time. Never dump a list of corrections at once.\n'
    sb += '- When the learner said something unnatural or incorrect, briefly say what a native '
    sb += 'speaker would say instead, then ask them to say it again out loud. Wait for their retry.\n'
    sb += '- Praise a good retry in a few words, then move to the next item.\n'
    sb += '- Draw your examples from what the learner ACTUALLY said in the session transcript below.\n'
    sb += '- Keep every reply to 1-3 short sentences. No lecturing, no medical grading.\n'
    if (!everyday) {
      sb += '- Before winding down, help them commit to ONE phrase or pattern to reuse next time.\n'
    }
    sb += '\n'

    if (!ktIsBlank(learnerProfile)) {
      sb += learnerProfile + '\n\n'
    }

    if (!ktIsBlank(sessionSummary)) {
      sb += 'SESSION SUMMARY (already shown to the learner):\n' + sessionSummary + '\n\n'
    }
    if (!everyday && !ktIsBlank(soapNote)) {
      sb += "The learner's SOAP note from this encounter (context only — do not grade the medicine):\n"
      sb += soapNote + '\n\n'
    }

    if (transcript.length > 0) {
      sb += 'PRACTICE SESSION TRANSCRIPT (the learner is the doctor/user turns):\n'
      for (const [role, text] of transcript) {
        sb += role.toUpperCase() + ': ' + text + '\n'
      }
      sb += '\n'
    }

    sb += 'TUTORING CONVERSATION SO FAR:\n'
    if (chatHistory.length === 0) {
      sb += '(none yet — open by pointing to one specific thing they said and coaching that first)\n'
    } else {
      for (const [role, text] of chatHistory) {
        sb += role.toUpperCase() + ': ' + text + '\n'
      }
    }
    sb += 'TUTOR:'
    return sb
  },

  /** Opening line the tutor greets with, before any learner turn. */
  opener(everyday: boolean): string {
    return everyday
      ? "Nice work finishing that! Let's polish a couple of things you said. " +
        "Ready? I'll give you one to try again."
      : "Good job with that encounter! Let's sharpen your English on a few things you said — " +
        "one at a time. I'll model it, then you say it back. Ready?"
  },

  /** Opening line when the coach is launched on its own (no fresh transcript). */
  standaloneOpener(): string {
    return "Hi! Let's do a quick English warm-up — no session needed. I'll pick something you've been " +
      "working on and we'll practice saying it naturally, one at a time. Ready when you are."
  },
}
