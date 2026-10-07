// Port of analysis/EvalPromptBuilder.kt — shared post-session analysis prompt (system + user),
// branched on the analysis domain ("clinical" / "everyday").
//
// Kotlin `"""...""".trimIndent()` with `$templates` runs trimIndent AFTER interpolation, so a
// multi-line interpolated value (the schema, the subjective rules, the transcript) takes part in
// the common-indent computation. The port keeps that order: interpolate first, then trimIndent.
import { JSONArray } from '@/lib/orgjson'
import { ktIsBlank, ktIsNotBlank, ktLines, ktTrim } from '@/lib/kt'
import { L1InterferenceCatalog } from './L1InterferenceCatalog'
import { trimIndent } from './ktText'

const DOMAIN_CLINICAL = 'clinical'
const DOMAIN_EVERYDAY = 'everyday'
const PROMPT_VERSION = 'gec-evidence-v6-subjective-subsections'

const CLINICAL_SYSTEM_HEADER = trimIndent(`
        You are an expert medical educator, communication evaluator, and senior attending physician.
        Evaluate the following transcript of a learner taking a medical history from a simulated patient.
        The target case is specified in the CASE DETAILS.
    `)

const EVERYDAY_SYSTEM_HEADER = trimIndent(`
        You are an expert second-language conversation coach assessing an adult learner's everyday
        spoken English. This was ordinary real-life conversation practice (survival English or a free
        English lounge chat) — NOT a clinical encounter or medical examination. Analyse only the
        transcript evidence and the everyday rubric below. Be rigorous, practical, and constructive;
        do not inflate grades. Never request clinical reasoning, medical vocabulary, patient
        counselling, SOAP structure, or clinical signposting — a short answer can be excellent when
        it completes the real-life task.
    `)

const CLINICAL_SCHEMA = trimIndent(`
        {
          "grammar_score": 0 to 100 integer,
          "medical_accuracy_score": 0 to 100 integer,
          "clinical_reasoning_score": 0 to 100 integer,
          "professionalism_score": 0 to 100 integer,
          "fluency_score": 0 to 100 integer,
          "summary_feedback": "Short constructive paragraph summarizing strengths and weaknesses",
          "history_completeness": 0.0 to 1.0 number,
          "ice_elicited": true or false,
          "shared_plan": {
            "next_step": "agreed next step, or empty string",
            "monitoring_interval": "agreed monitoring/follow-up timing, or empty string",
            "safety_net": "warning signs and escalation plan, or empty string",
            "understanding_check": "teach-back or other understanding check, or empty string"
          },
          "empathy_markers_found": ["short marker or transcript quote"],
          "soap_note": {
            "subjective": {
              "cc": "chief complaint as the patient gave it, or exactly Not elicited",
              "hpi": "story of the present illness the learner actually drew out, or exactly Not elicited",
              "pmhx": "past medical history including medications, allergies and past surgery when asked, or exactly Not elicited",
              "fhx": "family history the learner actually asked about, or exactly Not elicited",
              "shx": "social history (smoking, alcohol, occupation, living situation, …) the learner actually asked about, or exactly Not elicited",
              "ros": "review of systems the learner actually asked about, or exactly Not elicited"
            },
            "objective": "objective information supported by the case/transcript",
            "assessment": "assessment supported by the encounter",
            "plan": "plan supported by the encounter"
          },
          "misconception_review": [
            {
              "turn_index": 0,
              "learner_claim": "exact clinical claim copied from that learner turn",
              "classification": "incorrect_claim or faulty_reasoning or unsafe_recommendation or overgeneralization or terminology_confusion",
              "topic": "short stable clinical topic",
              "severity": "low or moderate or high or critical",
              "verdict": "incorrect_for_this_case or misleading or unsafe",
              "correct_concept": "brief corrected clinical concept",
              "why_in_this_patient": ["case-specific clue or reasoning step"],
              "reasoning_repair": "the safer reasoning sequence to use next time",
              "score_impact": ["medical_accuracy or clinical_reasoning"],
              "confidence": 0.0 to 1.0 number
            }
          ],
          "corrections": [
            {
              "turn_index": 0,
              "original": "exact erroneous word or phrase from that learner turn",
              "corrected": "the smallest replacement that fixes this one issue",
              "explanation": "brief rule-based explanation; distinguish an error from an optional style improvement",
              "category": "Must be exactly one of: articles, plurals, verb_tense, prepositions, word_order, word_choice, konglish, register, other",
              "pattern_id": "stable lowercase rule id such as articles.missing_indefinite, verb_tense.missing_auxiliary, prepositions.allergic_to, or konglish.hand_phone",
              "feedback_type": "error or style",
              "confidence": 0.0 to 1.0 number,
              "l1_hypothesis": "short probable L1 influence, or null when unsupported"
            }
          ],
          "error_opportunities": {
            "articles": 0,
            "plurals": 0,
            "verb_tense": 0,
            "prepositions": 0,
            "word_order": 0,
            "word_choice": 0,
            "konglish": 0,
            "register": 0
          },
          "checklist_results": [
            {
              "item": "name of checklist/rubric item from the case",
              "required": true or false,
              "passed": true or false,
              "status": "passed or failed or not_applicable",
              "evidence": "short direct transcript quote, or null"
            }
          ],
          "commitment_results": [
            {
              "id": 0,
              "commitment": "the supplied commitment text",
              "result": "kept or missed or not_applicable",
              "evidence": "short transcript quote or reason"
            }
          ]
        }
    `)

// Keys match ScoreDomains.SURVIVAL_METRIC_KEYS with a _score suffix.
const EVERYDAY_SCHEMA = trimIndent(`
        {
          "naturalness_score": 0 to 100 integer,
          "interaction_score": 0 to 100 integer,
          "comprehension_repair_score": 0 to 100 integer,
          "fluency_score": 0 to 100 integer,
          "summary_feedback": "Short constructive paragraph summarizing strengths and weaknesses, including one concrete 10-minute everyday speaking/listening drill",
          "corrections": [
            {
              "turn_index": 0,
              "original": "exact erroneous word or phrase from that learner turn",
              "corrected": "the smallest replacement that fixes this one issue",
              "explanation": "brief rule-based explanation; distinguish an error from an optional style improvement",
              "category": "Must be exactly one of: articles, plurals, verb_tense, prepositions, word_order, word_choice, konglish, register, other",
              "pattern_id": "stable lowercase rule id such as articles.missing_indefinite, verb_tense.missing_auxiliary, prepositions.allergic_to, or konglish.hand_phone",
              "feedback_type": "error or style",
              "confidence": 0.0 to 1.0 number,
              "l1_hypothesis": "short probable L1 influence, or null when unsupported"
            }
          ],
          "error_opportunities": {
            "articles": 0,
            "plurals": 0,
            "verb_tense": 0,
            "prepositions": 0,
            "word_order": 0,
            "word_choice": 0,
            "konglish": 0,
            "register": 0
          },
          "checklist_results": [
            {
              "item": "name of an everyday task/rubric item",
              "required": true or false,
              "passed": true or false,
              "evidence": "short direct transcript quote, or null"
            }
          ]
        }
    `)

/** The history-taking contract for `soap_note.subjective` (clinical sessions only). */
const CLINICAL_SUBJECTIVE_RULES = trimIndent(`
        SUBJECTIVE / HISTORY-TAKING RULES (clinical encounters only — treat these as strict):
        - soap_note.subjective must always contain exactly these six keys, in this order:
          cc, hpi, pmhx, fhx, shx, ros. Never rename, merge, split, add or drop one.
        - Each subsection records ONLY what the learner elicited in THIS transcript. The CASE GROUND TRUTH block is the answer key for scoring; it is NOT a source for the note.
          Never copy a fact into the note that the learner did not actually obtain from the patient.
        - When the learner never asked about an area and the patient never volunteered it, write the
          exact string "Not elicited" and nothing else for that subsection. Do not soften it
          ("unknown", "not documented", "N/A") and do not explain it.
        - A denial is not a gap. If the learner asked and the patient denied it, record the denial
          ("denies smoking", "no family history of MI") — that is elicited information. Only a
          question that was never asked becomes "Not elicited".
        - Partially covered area: record what was actually elicited, then append
          "; remainder not elicited". Never pad the covered part with case facts.
        - Fold medications, allergies and past surgical history into pmhx when the learner elicited
          them; do not create extra subsections for them.
        - Write plain text only. No markdown, colour, emphasis, emoji or bracketed annotations —
          the app styles the "Not elicited" marker itself.
    `)

function isEverydayDomain(domain: string | null | undefined): boolean {
  return (domain ?? DOMAIN_CLINICAL).toLowerCase() === DOMAIN_EVERYDAY
}

function normalizeTranscript(raw: string): string {
  try {
    const array = new JSONArray(raw)
    const indexed: string[] = []
    for (let index = 0; index < array.length(); index++) {
      const item = array.optJSONObject(index)
      if (item === null) continue
      const turnText = ktTrim(item.optString('text'))
      if (turnText.length === 0) continue
      const rawRole = ktTrim(item.optString('role')).toLowerCase()
      let role: string
      switch (rawRole) {
        case 'user': case 'learner': case 'doctor': role = 'learner'; break
        case 'model': case 'ai': case 'patient': role = 'partner'; break
        default: role = ktIsBlank(rawRole) ? 'unknown' : rawRole
      }
      indexed.push(`[turn ${index}] ${role}: ${turnText}`)
    }
    if (indexed.length > 0) return indexed.join('\n')
  } catch {
    // Plain-text imports use the tolerant line parser below.
  }

  const normalized: string[] = []
  ktLines(raw).forEach((line, index) => {
    const trimmed = ktTrim(line)
    if (trimmed.length === 0) return
    const lower = trimmed.toLowerCase()
    let role: string
    if (lower.startsWith('user:') || lower.startsWith('learner:') || lower.startsWith('doctor:')) role = 'learner'
    else if (lower.startsWith('model:') || lower.startsWith('ai:') || lower.startsWith('patient:')) role = 'partner'
    else role = 'unknown'
    const colonIndex = trimmed.indexOf(':')
    const turnText = colonIndex >= 0 ? ktTrim(trimmed.substring(colonIndex + 1)) : trimmed
    normalized.push(`[turn ${index}] ${role}: ${turnText}`)
  })
  return normalized.length > 0 ? normalized.join('\n') : raw
}

export const EvalPromptBuilder = {
  DOMAIN_CLINICAL,
  DOMAIN_EVERYDAY,
  PROMPT_VERSION,

  isEverydayDomain,

  /**
   * Returns [systemPrompt, userPrompt], branched on [domain] ("clinical" or "everyday").
   * [rubricContext] is the optional block from AnalysisPromptBuilder, inserted before the final
   * instruction when non-blank.
   */
  buildEvalPrompts(
    transcript: string,
    caseJson: string,
    nativeLanguage: string,
    domain: string = DOMAIN_CLINICAL,
    rubricContext = '',
  ): [string, string] {
    if (!(domain === DOMAIN_CLINICAL || domain === DOMAIN_EVERYDAY)) {
      const e = new Error(`Invalid analysis domain: ${domain}`)
      e.name = 'IllegalArgumentException'
      throw e
    }
    const everyday = isEverydayDomain(domain)
    const header = everyday ? EVERYDAY_SYSTEM_HEADER : CLINICAL_SYSTEM_HEADER
    const schema = everyday ? EVERYDAY_SCHEMA : CLINICAL_SCHEMA
    const contextLabel = everyday ? 'EVERYDAY SESSION CONTEXT' : 'CASE GROUND TRUTH'
    const subjectiveRules = everyday ? '' : `${CLINICAL_SUBJECTIVE_RULES}\n`

    const systemPrompt = trimIndent(`
            ${header}

            You MUST analyze the encounter and return a structured JSON response matching this EXACT schema:
            ${schema}

            CORRECTION EVIDENCE RULES:
            - Corrections may target learner/user turns only. turn_index must match a supplied [turn N] label.
            - original must be copied verbatim from that turn. Never reconstruct or paraphrase it.
            - Make one atomic correction per item and use the smallest edit that fixes that one issue.
            - feedback_type="error" only when the original is unacceptable or meaningfully misleading.
              Use feedback_type="style" for an acceptable sentence that merely has a more natural alternative.
            - Before returning an item, run an adversarial second check: could the original be
              acceptable in this exact context, a transcript artifact, or merely less natural?
              Retain it as an error only when the detection and this audit independently agree.
            - Omit uncertain findings and any item with confidence below 0.70.
            - Never infer pronunciation from a transcript. Pronunciation is evaluated separately from audio.
            - L1 is a hypothesis, not evidence. Set l1_hypothesis to null unless the observed form supports it.
            - pattern_id identifies the reusable rule, not the sentence. Keep it stable across examples.
            - Count error_opportunities independently of errors: how many learner contexts genuinely
              required or attempted each structure. Use 0 when a category is not measurable.
            - Return no more than 12 validated corrections. The app chooses a smaller teaching set;
              do not hide repeated evidence merely to reduce cognitive load.

            ${subjectiveRules}
            CLINICAL MISCONCEPTION RULES (clinical encounters only):
            - misconception_review explains concrete medical-accuracy or clinical-reasoning deductions.
            - Include only a clinical claim the learner actually made. learner_claim must be an exact
              contiguous quote from the learner turn named by turn_index.
            - Silence, an omitted question, an omitted differential, uncertainty, or ending the encounter
              early is NOT proof of a misconception. Report omissions only through checklist_results.
            - Do not turn an acceptable alternative approach, local-practice variation, or optional detail
              into an error. Omit findings below 0.80 confidence.
            - Use the case's clinical_knowledge as the preferred ground truth when present. If absent,
              derive cautiously from the supplied case details, teaching data, reference SOAP and rubric;
              do not invent patient facts, guideline citations, doses, or unsupported exceptions.
            - Separate factual error from faulty reasoning. severity=critical only for advice that could
              plausibly cause immediate serious harm in this encounter.
            - why_in_this_patient must connect the correction to supplied patient clues, not provide a
              generic disease essay. score_impact may contain only medical_accuracy or clinical_reasoning.
            - Return no more than 5 high-value findings. An empty array is correct when no grounded
              misconception was spoken, even if the learner missed checklist items or received a low score.
        `)

    const normalizedTranscript = normalizeTranscript(transcript)
    const rubricBlock = ktIsNotBlank(rubricContext) ? `\n${rubricContext}\n` : ''
    // Every selectable L1 gets an evidence-gated transfer watchlist.
    const l1Note = L1InterferenceCatalog.promptNote(nativeLanguage)
    const l1Block = ktIsNotBlank(l1Note) ? `\n${l1Note}\n` : ''
    const userPrompt = trimIndent(`
            NATIVE LANGUAGE OF LEARNER: ${nativeLanguage}
            ${l1Block}
            ${contextLabel}:
            ${caseJson}

            TRANSCRIPT OF ENCOUNTER:
            ${normalizedTranscript}
            ${rubricBlock}
            Evaluate this encounter and output the JSON feedback. Do not include any markdown format around the JSON, return ONLY a valid JSON string.
        `)

    return [systemPrompt, userPrompt]
  },

  normalizeTranscript,
}
