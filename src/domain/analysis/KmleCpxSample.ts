// PWA-ONLY (docs/ux/ANDROID_ODDITIES.md CPX-DEMO-1): the keyless "체험 환자" sample for a Korean CPX
// station. Android plays the everyday-English sample lines for the learner (DemoTour's fallback) and
// a fixed dysuria script for the patient on every station, so a chest-pain station showed
// "Could you tell me where I can put my suitcase?" answered by "소변볼 때 아파서 왔어요.".
//
// This builds one short, coherent Korean exchange from authored data only — the common opening
// rubric's model lines (in the usual order: greet + self-introduction, name check, consent), the station's Korean patient name, and the station title (which is written in
// the patient's voice: "가슴이 아파요"). Clinical facts are never invented: the sample stops at the
// chief complaint, which is where the case's own (English-authored) script would take over.
import { ktIsBlank, ktTrim } from '@/lib/kt'
import { KmleCpx, type KmleCpxItem } from './KmleCpx'

export interface KmleCpxSampleScript {
  /** Prepared learner (학생의사) lines, one per tap of "다음 예시 대화 보기". */
  doctor: string[]
  /** Patient lines: the greeting on connect, then one reply per learner line. */
  patient: string[]
}

const GREETING = '안녕하세요.'
const CONSENT_REPLY = '네, 괜찮아요.'
/** Only for a station whose title is not a patient's sentence (e.g. "기타 증상"). */
const UNSPECIFIED_COMPLAINT = '요즘 몸이 좀 안 좋아서 왔어요.'

const SAMPLE_DOCTOR_NAME = '홍길동'

const DEFAULT_GREET = '안녕하세요? 성함이 어떻게 되세요?'
const DEFAULT_CONSENT = '저는 학생의사 OOO입니다. 지금부터 진료를 해도 괜찮으시겠어요?'
const DEFAULT_OPEN_QUESTION = '어디가 불편해서 오셨어요?'

function say(items: readonly KmleCpxItem[], id: string, fallback: string): string {
  const line = items.find((it) => it.id === id)?.say ?? ''
  return ktIsBlank(line) ? fallback : ktTrim(line)
}

/** "안녕하세요? 성함이 어떻게 되세요?" → ["안녕하세요?", "성함이 어떻게 되세요?"]. */
function sentences(line: string): string[] {
  return line.split(/(?<=[.?!])\s+/).map((it) => ktTrim(it)).filter((it) => it.length !== 0)
}

/**
 * The opening in the usual CPX order: greet and introduce yourself, confirm who the patient is, then
 * ask for consent — "안녕하세요. 저는 학생의사 홍길동입니다. 성함이 어떻게 되세요?" / "지금부터 진료를 해도
 * 괜찮으시겠어요?". The sentences are the rubric's own model lines (greet_identify, self_intro_consent),
 * reordered; the rubric itself does not grade the order.
 */
export function sampleOpening(greetIdentify: string, selfIntroConsent: string): [string, string] {
  const greet = sentences(greetIdentify)
  // The rubric's "OOO" is the learner's own name; the sample doctor uses the usual sample name.
  const intro = sentences(selfIntroConsent.replace(/O{3}|○{3}/g, SAMPLE_DOCTOR_NAME))
  if (greet.length !== 2 || intro.length !== 2) return sampleOpening(DEFAULT_GREET, DEFAULT_CONSENT)
  const hello = greet[0].replace(/[?!]$/, '.')
  return [`${hello} ${intro[0]} ${greet[1]}`, intro[1]]
}

/** The station title as the patient's (or guardian's) answer: "가슴이 아파요" → "가슴이 아파요.". */
export function complaintReply(title: string): string {
  const t = ktTrim(title)
  if (!t.endsWith('요')) return UNSPECIFIED_COMPLAINT
  return `${t}.`
}

/** "성함이 어떻게 되세요?" answered by the patient, or by the family member at a guardian station. */
export function nameReply(patientName: string, guardian: boolean): string {
  const name = ktTrim(patientName)
  if (name.length === 0) return '네, 안녕하세요.'
  return guardian ? `${name} 보호자예요.` : `${name}입니다.`
}

/** The sample for a composed CPX session case, or null for anything that is not one. */
export function kmleSampleScript(caseJson: string): KmleCpxSampleScript | null {
  const session = KmleCpx.sessionCase(caseJson)
  if (session == null) return null
  const common = session.common
  const doctor = [
    ...sampleOpening(say(common.opening, 'greet_identify', DEFAULT_GREET), say(common.opening, 'self_intro_consent', DEFAULT_CONSENT)),
    say(common.historyBefore, 'open_question', DEFAULT_OPEN_QUESTION),
  ]
  const patient = [
    GREETING,
    nameReply(session.patientName, session.usesGuardian),
    CONSENT_REPLY,
    complaintReply(session.presentation.title),
  ]
  return { doctor, patient }
}

/** DemoTour.nextSampleLearnerLine for a CPX station. */
export function nextKmleSampleLine(caseJson: string, completedLearnerTurns: number): string | null {
  const script = kmleSampleScript(caseJson)
  if (script == null || completedLearnerTurns < 0) return null
  return completedLearnerTurns < script.doctor.length ? script.doctor[completedLearnerTurns] : null
}

/** Korean copy for the sample scenario chrome on a CPX station (the English keys it replaces). */
export const KMLE_SAMPLE_COPY: Readonly<Record<string, string>> = {
  'demo.session_banner': '체험 예시 · AI 아님 · 마이크와 자유 대화는 쓰지 않아요. 아래 버튼으로 준비된 대화를 넘겨 보세요.',
  'demo.sample.badge': '예시 · AI 아님',
  'demo.sample.doctor_label': '예시 학생의사',
  'demo.sample.patient_label': '예시 환자',
  'demo.sample.controls_title': '체험 예시 대화',
  'demo.sample.controls_body': '학생의사와 환자 대사는 미리 준비한 예시예요. 지금은 아무것도 듣고 있지 않아요. 실제 연습은 API 키를 넣으면 AI 환자와 할 수 있어요.',
  'demo.sample.progress': '예시 대화 {total}개 중 {done}개 봄',
  'demo.sample.next_line': '다음 예시 대화 보기',
  'demo.sample.finish': '체험 끝내기',
}
