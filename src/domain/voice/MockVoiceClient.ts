// Port of voice/MockVoiceClient.kt — the offline typed-demo "provider": scripted replies per
// mode/case plus the Survival Advanced Beta scene-transition loop. The Kotlin `delay(...)` calls
// go through an injected [delay] (default: a real timer) so tests can drive time.
import { DemoTour } from '@/domain/analysis/DemoTour'
import { KmleCpx } from '@/domain/analysis/KmleCpx'
import { kmleSampleScript } from '@/domain/analysis/KmleCpxSample'
import { isKtWhitespace, ktTrim } from '@/lib/kt'
import { JSONObject } from '@/lib/orgjson'
import { SceneTransitionProtocol, SceneTransitionType, sceneTransitionProposal, type SceneTransitionOutcome, type SceneTransitionProposal } from './SceneTransition'
import type { VoiceClient, VoiceClientListener } from './VoiceClient'

export type DelayFn = (millis: number) => Promise<void>
export const realDelay: DelayFn = (millis) => new Promise((resolve) => setTimeout(resolve, millis))

/**
 * Scripted Survival "Advanced Beta" proposals as (learner turns required, proposal). Ids are
 * replaced per firing.
 */
const MOCK_SCENE_TRANSITIONS: ReadonlyArray<readonly [number, SceneTransitionProposal]> = [
  [2, sceneTransitionProposal({
    id: 'mock',
    type: SceneTransitionType.MOVE,
    title: 'Walk to the information desk?',
    description: 'You both walk over to the information desk and keep talking there.',
    place: 'the information desk',
  })],
  [4, sceneTransitionProposal({
    id: 'mock',
    type: SceneTransitionType.SOLO_ERRAND,
    title: 'Go ask at the desk and come back?',
    description: 'You go and ask at the desk on your own, then come back and report.',
    place: 'the information desk',
  })],
  [6, sceneTransitionProposal({
    id: 'mock',
    type: SceneTransitionType.NEW_CHARACTER,
    title: 'Talk to the front desk staff?',
    description: 'The front desk staff member takes over and deals with you directly.',
    newCharacterRole: 'front desk staff',
  })],
]

// ── Warm-up conversation ("Alex") — friendly peer, not a patient. ──
const MOCK_WARMUP_PARTNER_LINES = [
  "Hey! Really glad you're here. I remember how nerve-wracking those first US rotations felt — the English wasn't the problem, getting the words *out* under pressure was. So let's just chat. What brought you into medicine in the first place?",
  "That's a great reason. I felt the same pull. Tell me — do you have a patient encounter that you still think about? Could be any kind, doesn't have to be dramatic.",
  "That's really meaningful. And in terms of speaking English clinically — what feels hardest right now? Like, is it starting sentences, or keeping up with fast speakers, or something else?",
  "Totally makes sense. That 'freeze' feeling is real. One thing that helped me: just talking more, even imperfectly. Like right now — you're already doing it. Why the US specifically for residency?",
]

// ── Chest Pain demo case (Mr. Johnson, 58M) ──
const MOCK_PATIENT_LINES = [
  "Hello, doctor. I've been having this chest pain since this morning and it's really worrying me.",
  "It's in the middle of my chest, quite severe, maybe a 7 out of 10. It doesn't really go anywhere specific.",
  "It started while I was just sitting watching TV. Nothing special was happening.",
  "My dad actually died of a heart attack when he was 62, so I'm honestly quite scared this might be the same thing.",
  "I thought it might be heartburn at first, so I took some antacids but they didn't help at all.",
  "I do smoke, yes. About a pack a day for the last 20 years. I know, I know...",
  "I have high blood pressure and diabetes. I take metformin and lisinopril.",
  "Honestly, I just want to know if it's serious and if there's something you can give me for the pain.",
  "Thank you doctor. I appreciate you explaining everything to me.",
]

// ── Korean CPX track: a short Korean scripted patient so the track runs offline too. Used only when
// the case is not a composed CPX station; a station plays its own sample (KmleCpxSample, CPX-DEMO-1). ──
const MOCK_KMLE_PATIENT_LINES = [
  '안녕하세요.',
  '소변볼 때 아파서 왔어요.',
  '이틀 전부터요.',
  '화끈거리고 따가워요. 끝날 때 더 아파요.',
  '네, 자주 마려워요.',
  '아니요, 열은 없었어요.',
  '혹시 콩팥까지 번진 건 아닌가 걱정돼요.',
  '네, 알겠습니다. 감사합니다.',
]

// ── Interview mode (residency match) ──
const MOCK_INTERVIEW_LINES = [
  'Thank you for coming in today. Before we start formally, can I ask — how are you feeling?',
  'Interesting background. Can you elaborate on what specifically drew you to internal medicine over other specialties?',
  "That's a compelling reason. Tell me about a challenging clinical case you managed — walk me through your thinking.",
  'Good. And how did you communicate that uncertainty to the patient?',
  'What would your peers say is your biggest area for development as a clinician?',
  'Fair enough. Why this program specifically? What do you know about us?',
  'Any questions for me about the program?',
]

const MOCK_SURVIVAL_FALLBACK_RAPID = [
  'Quick question: what are you doing right after this?',
  'What is the last thing you bought that was actually worth it?',
  'Coffee, tea, or neither today?',
]
const MOCK_SURVIVAL_FALLBACK_OPENER = 'Hey, sorry to bother you for a second—could you help me with something?'
const MOCK_SURVIVAL_FALLBACK_FOLLOWUPS = [
  'Oh, really? What happened after that?',
  'Wait, could you walk me through what you mean?',
  'Got it. So what do you want to do next?',
]

// ── Shortness of Breath demo case (Mrs. Chen, 45F) ──
const MOCK_SOB_PATIENT_LINES = [
  "Doctor, I've been struggling to breathe for the past three days. It just keeps getting worse and I'm really worried.",
  "My breathing is fine when I'm sitting still, but as soon as I climb stairs or walk fast, I get very breathless. At night it's been hard to sleep lying flat.",
  "It started with a mild cough — I thought it was just a cold. But then the breathlessness came on and I've been coughing up some yellowish stuff.",
  "There is some chest tightness on both sides. It's not a stabbing pain, more like pressure, and it gets a bit worse when I take a deep breath.",
  'I take amlodipine for blood pressure — been on it for two years. No allergies that I know of.',
  'I was admitted with pneumonia about five years ago. Other than that, nothing major.',
  "I don't smoke now — I quit about ten years ago. But I did work in a textile factory for nearly fifteen years.",
  "My husband told me to come in sooner, but I didn't want to bother anyone. I'm just scared it's something with my heart again.",
  'Thank you, doctor. I really appreciate you explaining everything. When do you think the results will be back?',
]

// ── Abdominal Pain demo case (Mr. Patel, 35M) ──
const MOCK_ABD_PATIENT_LINES = [
  "Doctor, I've got this terrible pain in my right side — it started last night and it's been getting worse. My wife made me come in.",
  "It started around my belly button and then moved down here to the right. Right now I'd say it's an eight out of ten.",
  "It's pretty constant — but it gets sharper when I move or cough. I've been walking hunched over because it hurts a bit less that way.",
  "Yes, I've been feeling sick since last night and I vomited twice this morning. And I've had a mild fever — my wife checked and it was 38.2.",
  "I haven't opened my bowels since yesterday, which is unusual for me. And I haven't passed gas since the pain started either.",
  "I've never had anything like this before. My grandfather had his appendix out — is that what I might have, doctor?",
  "I haven't eaten since yesterday lunchtime. I just can't face food right now.",
  "I'm just worried it's going to burst or something. I've heard bad stories. How quickly can you help me?",
  "That's a relief to hear. Thank you doctor. I'll do whatever you say — just please make it better.",
]

/** Mirrors mock_client.py's DEMO_CASES patient_lines, keyed by DemoTour's ids. */
const DEMO_PATIENT_LINES: ReadonlyMap<string, readonly string[]> = new Map([
  ['chest_pain', MOCK_PATIENT_LINES],
  ['dyspnea', MOCK_SOB_PATIENT_LINES],
  ['abdominal_pain', MOCK_ABD_PATIENT_LINES],
])

// Regex("Open with:\\s*\"([^\"]+)\"", IGNORE_CASE): Kotlin adds UNICODE_CASE to IGNORE_CASE, so
// the JS form uses /iu; `\s` is java.util.regex's ASCII class.
const OPENER_RE = /Open with:[ \t\n\u000B\f\r]*"([^"]+)"/iu
// Regex("^\\s*-\\s*\"([^\"]+)\"", MULTILINE): Java's MULTILINE `^` also follows U+0085.
const RAPID_RE = /(?<=^|[\n\r\u0085\u2028\u2029])[ \t\n\u000B\f\r]*-[ \t\n\u000B\f\r]*"([^"]+)"/g

function promptOpener(systemPrompt: string): string {
  const match = OPENER_RE.exec(systemPrompt)
  return match == null ? '' : ktTrim(match[1])
}

function promptRapidQuestions(systemPrompt: string): string[] {
  const out: string[] = []
  for (const m of systemPrompt.matchAll(RAPID_RE)) {
    const q = ktTrim(m[1])
    if (q.length !== 0) out.push(q)
  }
  return out
}

function jsonStringList(json: JSONObject, key: string): string[] {
  const arr = json.optJSONArray(key)
  if (arr == null) return []
  const out: string[] = []
  for (let i = 0; i < arr.length(); i++) {
    const s = ktTrim(arr.optString(i, ''))
    if (s.length !== 0) out.push(s)
  }
  return out
}

function parseCase(caseJson: string): JSONObject {
  try {
    return new JSONObject(caseJson)
  } catch {
    return new JSONObject()
  }
}

/** Ported from mock_client.py's _survival_script. (MockVoiceClient.kt:281) */
function survivalScript(caseJson: string, systemPrompt: string): string[] {
  const c = parseCase(caseJson)
  const rapid = c.optString('scenario_type', '') === 'rapid_fire'
  let samples = jsonStringList(c, 'question_samples')
  if (rapid && samples.length === 0) samples = promptRapidQuestions(systemPrompt)
  if (rapid) {
    const taken = samples.slice(0, 5)
    return taken.length === 0 ? [...MOCK_SURVIVAL_FALLBACK_RAPID] : taken
  }
  let opener = ktTrim(c.optString('opener', ''))
  if (opener.length === 0) opener = promptOpener(systemPrompt)
  const result = [opener.length === 0 ? MOCK_SURVIVAL_FALLBACK_OPENER : opener]
  const followups = jsonStringList(c, 'followups')
  result.push(...followups.slice(0, 3).map((topic) =>
    topic.endsWith('?') || topic.endsWith('.') || topic.endsWith('!') ? topic : `What about ${topic}?`))
  result.push(...MOCK_SURVIVAL_FALLBACK_FOLLOWUPS)
  return result
}

/** Ported from mock_client.py's _lounge_script. (MockVoiceClient.kt:301) */
function loungeScript(caseJson: string): string[] {
  const c = parseCase(caseJson)
  switch (c.optString('scenario_type', 'casual')) {
    case 'free_talk':
      return [
        "Hey! So, what's on your mind today?",
        'Oh, nice. Tell me more?',
        "Really? Why's that?",
        'Ha, I see. And then what?',
        'How did that feel?',
        'Interesting. Anything else?',
      ]
    case 'debate':
      return [
        'All right, I’ll take the other side. What is your strongest reason for your view?',
        'But does that still hold if the situation affects people very differently?',
        'What evidence would actually make you change your mind?',
      ]
    case 'article':
      return [
        'So, what stood out to you most in what you just read or watched?',
        'Was there any claim you found convincing—or hard to believe?',
        'Why do you think that part matters in real life?',
      ]
    case 'conflict':
      return [
        'Can we talk for a minute? I’m frustrated about how that situation was handled.',
        'I needed a clearer update earlier. What happened from your side?',
        'Okay, what can we agree to do differently next time?',
      ]
    default:
      return [
        'Hey, perfect timing—I needed a quick break. How’s your day been so far?',
        'No way. What was the most unexpected part?',
        'So what are you doing once you’re done here today?',
      ]
  }
}

/** Script selection by mode/case/prompt. (MockVoiceClient.kt:346) */
function pickScript(mode: string, caseId: string, caseJson: string, systemPrompt: string): readonly string[] {
  const spLower = systemPrompt.toLowerCase()
  const isWarmup = mode === 'encounter' && (
    spLower.includes('warmup') || spLower.includes('warm-up') ||
    spLower.includes('alex') || spLower.includes('warm,')
  )
  if (isWarmup) return MOCK_WARMUP_PARTNER_LINES
  if (mode === 'interview') return MOCK_INTERVIEW_LINES
  if (mode === 'survival') return survivalScript(caseJson, systemPrompt)
  if (mode === 'lounge') return loungeScript(caseJson)
  if (mode === KmleCpx.SESSION_MODE) return kmleSampleScript(caseJson)?.patient ?? MOCK_KMLE_PATIENT_LINES
  const demoCaseId = DemoTour.demoCaseIdForRealCaseId(caseId) ?? 'chest_pain'
  return DEMO_PATIENT_LINES.get(demoCaseId) ?? MOCK_PATIENT_LINES
}

function trimStartKt(s: string): string {
  let i = 0
  while (i < s.length && isKtWhitespace(s[i])) i++
  return s.slice(i)
}

export class MockVoiceClient implements VoiceClient {
  static readonly promptOpener = promptOpener
  static readonly promptRapidQuestions = promptRapidQuestions
  static readonly survivalScript = survivalScript
  static readonly loungeScript = loungeScript
  static readonly pickScript = pickScript

  private listener: VoiceClientListener | null = null
  private lines: readonly string[] = []
  private running = false
  private respIdx = 0

  // Survival "Advanced Beta" only — lets the propose → accept → transition loop run offline.
  private sceneTransitionsEnabled = false
  private learnerTurnCount = 0
  private scriptedProposalIndex = 0
  private nextProposalId = 0

  constructor(
    private readonly mode: string = 'encounter',
    private readonly caseId: string = '',
    private readonly caseJson: string = '{}',
    private readonly delay: DelayFn = realDelay,
  ) {}

  setListener(listener: VoiceClientListener): void {
    this.listener = listener
  }

  enableSceneTransitions(enabled: boolean): void {
    this.sceneTransitionsEnabled = enabled
  }

  async connect(systemPrompt: string, model: string, _voice: string): Promise<void> {
    this.running = true
    this.respIdx = 0
    this.learnerTurnCount = 0
    this.scriptedProposalIndex = 0
    this.lines = pickScript(this.mode, this.caseId, this.caseJson, systemPrompt)

    await this.delay(500)
    this.listener?.onStatus(`Connected to Mock Voice (${model})`)
    this.emitNextAiLine()
  }

  async sendAudioChunk(_pcmData: Uint8Array): Promise<void> {
    // Mock does not process audio chunks in real time
  }

  /** Mirrors mock_client.py's submit_user_text(): voice the next scripted reply after a beat. */
  async sendText(text: string): Promise<void> {
    await this.delay(550)
    // A stage direction is the app talking to the scene, not the learner taking a turn.
    if (trimStartKt(text).startsWith(SceneTransitionProtocol.STAGE_PREFIX)) {
      this.listener?.onTranscript('patient', this.sceneChangeReply(text), true)
      this.listener?.onTurnComplete()
      return
    }
    this.learnerTurnCount += 1
    this.emitNextAiLine()
    this.listener?.onTurnComplete()
    this.maybeProposeSceneTransition()
  }

  /** Nothing to send back to — the "provider" is this object. */
  async respondToSceneTransition(_id: string, _outcome: SceneTransitionOutcome, _note = ''): Promise<void> {}

  async close(): Promise<void> {
    this.running = false
    this.listener?.onStatus('Mock session closed')
  }

  /** Fire the next scripted proposal once the learner has taken enough turns for it. */
  private maybeProposeSceneTransition(): void {
    if (!this.running || !this.sceneTransitionsEnabled) return
    const next = MOCK_SCENE_TRANSITIONS[this.scriptedProposalIndex]
    if (next === undefined) return
    if (this.learnerTurnCount < next[0]) return
    this.scriptedProposalIndex += 1
    this.nextProposalId += 1
    this.listener?.onSceneTransitionProposed?.({ ...next[1], id: `mock_fc_${this.nextProposalId}` })
  }

  /** Answer a stage direction in character, keyed off stageDirectionFor's wording per type. */
  private sceneChangeReply(stageDirection: string): string {
    if (stageDirection.includes('has just returned')) return "Oh, you're back — so what did they say? Tell me everything."
    if (stageDirection.includes('Time has passed')) return 'Hey again! Feels like ages. So where were we?'
    if (stageDirection.includes('You are both there now')) return 'Okay, here we are. Much better — so, you were saying?'
    if (stageDirection.includes('Continue the conversation naturally from here')) return "Hey, you're back with me — how did that go?"
    return "Hi there, I'll take it from here. What can I do for you?"
  }

  /** Emits the next scripted line, or — once exhausted — a status nudge to end the session. */
  private emitNextAiLine(): void {
    if (!this.running) return
    if (this.respIdx < this.lines.length) {
      const line = this.lines[this.respIdx]
      this.respIdx++
      this.listener?.onTranscript('patient', line, true)
    } else {
      const msg = this.mode === KmleCpx.SESSION_MODE
        ? '준비된 예시 대화가 끝났어요. 진료를 종료하고 결과를 확인하세요.'
        : this.mode === 'survival' || this.mode === 'lounge'
          ? 'The conversation script is complete — click ■ End & Analyze for your feedback.'
          : 'The patient has shared everything — click ■ End & Analyze for your feedback.'
      this.listener?.onStatus(msg)
    }
  }
}
