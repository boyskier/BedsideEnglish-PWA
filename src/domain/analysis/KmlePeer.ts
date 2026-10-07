// Port of analysis/KmlePeer.kt (HEAD fbb2da4e; added in 35e55aa). Korean CPX peer mode
// (친구와 역할극): two students practise, one phone records, the recording is transcribed with
// speaker labels and graded by the same checklist grader. Pure logic only (prompts, parsing, the
// partner's role card); recording (voice/PeerRecorder.kt) and network calls live elsewhere.
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { ktIsBlank, ktTrim } from '@/lib/kt'
import { KmleCpx, type KmleCpxSessionCase } from './KmleCpx'
import { KmleCpxScorecard } from './KmleCpxScorecard'
import { SpScript, type SpScriptFact } from './SpScript'

/** Marker in the composed case's `kmle_cpx` block for a session graded from a peer recording. */
const PEER_KEY = 'peer'

export interface KmlePeerRoleCard {
  who: string
  complaint: string
  speakerNote: string
  ideas: string
  concerns: string
  expectations: string
  facts: SpScriptFact[]
  /** Korean maneuver name → how to react when the "doctor" performs it. */
  examReactions: [string, boolean][]
  rules: string[]
}

const removeSuffix = (s: string, suffix: string): string => (s.endsWith(suffix) ? s.slice(0, s.length - suffix.length) : s)
const ifBlank = (s: string, f: () => string): string => (ktIsBlank(s) ? f() : s)

export const KmlePeer = {
  PEER_KEY,
  AUDIO_MIME: 'audio/aac',

  markPeer(caseJson: string): string {
    let c: JSONObject
    try {
      c = new JSONObject(caseJson)
    } catch {
      return caseJson
    }
    const block = c.optJSONObject(KmleCpx.CASE_KEY)
    if (block == null) return caseJson
    block.put(PEER_KEY, true)
    return c.toString()
  },

  isPeer(caseJson: string): boolean {
    try {
      return new JSONObject(caseJson).optJSONObject(KmleCpx.CASE_KEY)?.optBoolean(PEER_KEY, false) === true
    } catch {
      return false
    }
  },

  // ── Transcription ──────────────────────────────────────────────────────────────────────

  transcriptionPrompt(session: KmleCpxSessionCase): string {
    const other = session.usesGuardian ? '보호자(환자 역할을 맡은 학생이 보호자를 연기)' : '환자(표준화 환자 역할을 맡은 학생)'
    return ktTrim(`
이 녹음은 한국 의과대학생 두 명이 CPX(진료수행시험)를 연습하는 역할극입니다. 한 명은 학생의사, 다른 한 명은 ${other} 역할입니다.
상황: ${session.doorNote}

할 일: 녹음 전체를 처음부터 끝까지 빠짐없이 한국어로 받아 적고, 말한 사람을 구분하세요.
- speaker는 "doctor"(학생의사: 인사하고, 질문하고, 진찰을 말로 하고, 설명하는 사람) 또는 "patient"(대답하고 증상을 말하는 사람) 중 하나입니다.
- 말한 순서대로, 말이 바뀔 때마다 새 항목을 만듭니다. 요약하거나 고치지 말고 들리는 대로 적습니다. 의학용어도 들린 그대로 적습니다.
- 알아들을 수 없는 부분은 "(잘 안 들림)"으로 적습니다. 역할극 밖의 잡담(시작 전 준비, 웃음, "다시 할게" 등)은 speaker를 "other"로 적습니다.
- 녹음이 비어 있거나 대화가 없으면 turns를 빈 배열로 둡니다.

JSON 객체 하나만 출력하세요: {"turns": [{"speaker": "doctor | patient | other", "text": "..."}]}
`)
  },

  /** Structured-output schema for the transcription call (Gemini `responseSchema`). */
  transcriptionSchema(): JSONObject {
    return new JSONObject()
      .put('type', 'OBJECT')
      .put(
        'properties',
        new JSONObject().put(
          'turns',
          new JSONObject()
            .put('type', 'ARRAY')
            .put(
              'items',
              new JSONObject()
                .put('type', 'OBJECT')
                .put(
                  'properties',
                  new JSONObject()
                    .put('speaker', new JSONObject().put('type', 'STRING').put('enum', new JSONArray().put('doctor').put('patient').put('other')))
                    .put('text', new JSONObject().put('type', 'STRING')),
                )
                .put('required', new JSONArray().put('speaker').put('text')),
            ),
        ),
      )
      .put('required', new JSONArray().put('turns'))
  },

  /**
   * The transcript as (role, text) turns in the app's usual roles ("doctor" / "patient").
   * Off-script chatter is dropped; consecutive lines by the same speaker are merged.
   */
  parseTranscript(raw: string | null | undefined): [string, string][] {
    const root = KmleCpxScorecard.parseModelJson(raw)
    if (root == null) return []
    const turns = root.optJSONArray('turns')
    if (turns == null) return []
    const out: [string, string][] = []
    for (let i = 0; i < turns.length(); i++) {
      const o = turns.optJSONObject(i)
      if (o == null) continue
      let role: string
      switch (ktTrim(o.optString('speaker')).toLowerCase()) {
        case 'doctor': case 'student': case '학생의사': role = 'doctor'; break
        case 'patient': case 'guardian': case '환자': case '보호자': role = 'patient'; break
        default: continue
      }
      const text = ktTrim(o.optString('text'))
      if (text.length === 0) continue
      const last = out.length === 0 ? null : out[out.length - 1]
      if (last != null && last[0] === role) out[out.length - 1] = [role, last[1] + ' ' + text]
      else out.push([role, text])
    }
    return out
  },

  // ── The partner's role card ────────────────────────────────────────────────────────────

  roleCard(session: KmleCpxSessionCase): KmlePeerRoleCard {
    const c = session.case
    const name = ifBlank(session.patientName, () => '환자')
    const who = `${KmleCpx.patientLabel(session.age, session.gender)} ${name}`
    const speakerNote = KmleCpx.isChild(session.age)
      ? '당신은 아이의 엄마 또는 아빠입니다. 아이의 증상을 보호자가 본 대로 말하세요.'
      : session.usesGuardian
        ? '환자가 직접 말하기 어려운 상태입니다. 당신은 함께 온 가족입니다.'
        : '당신이 환자 본인입니다.'
    const script = session.script
    // With a script, its answers already carry the patient's thoughts in lay words; the raw
    // `ideas` field of older cases often names the diagnosis.
    const hasScript = script != null && script.history.length > 0
    return {
      who,
      complaint: ktTrim(removeSuffix(ifBlank(session.doorComplaint, () => session.presentation.doorComplaint), '고')),
      speakerNote,
      ideas: hasScript ? '' : ktTrim(c.optString('ideas')),
      concerns: hasScript ? '' : ktTrim(c.optString('concerns')),
      expectations: hasScript ? '' : ktTrim(c.optString('expectations')),
      facts: script?.history ?? [],
      examReactions: (script?.exam ?? []).map((it): [string, boolean] => [session.maneuverKo(it.maneuver), SpScript.painful(it)]),
      rules: [
        '학생의사가 물어본 것에만 짧게 대답하세요. 먼저 줄줄 말하지 마세요.',
        '"어디가 불편해서 오셨어요?"에는 주호소 한 가지만 말하세요.',
        '대본에 없는 것을 물으면 "아니요"나 "잘 모르겠어요"로 답하세요.',
        '생각·걱정·기대는 학생의사가 물을 때 말하고, 설명이 끝났는데도 걱정을 묻지 않으면 한 번 물어보세요.',
        '진찰할 때는 아래 반응표대로만 아파하세요.',
      ],
    }
  },
}
