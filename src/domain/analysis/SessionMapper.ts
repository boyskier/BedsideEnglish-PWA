// Port of analysis/SessionMapper.kt — bridges SessionEntity to the snake_case
// Map<String, Any?> shape the analysis engines expect, plus the transcript role remaps.
//
// Kotlin `Map<String, Any?>` is represented as a JS `Map` (insertion order == LinkedHashMap).
// Helpers below (`AnyMap`, `mapGet`, ...) let engines that receive Kotlin maps also accept
// plain objects (golden args, JSON.parse output) without changing what `as? Map` means:
// only a JS Map or a *plain* object counts as a map — a JSONObject instance does not,
// exactly like Kotlin where `JSONObject` is not a `Map`.
import type { SessionEntity } from '@/domain/db/Entities'
import { ScoreDomains } from './ScoreDomains'
import { JSONArray, JSONObject, isJsonNull, javaDoubleString } from '@/lib/orgjson'
import { SceneTransitionProtocol } from '@/domain/voice/SceneTransition'

/** Kotlin `Map<String, Any?>` as either a JS Map or a plain object. */
export type AnyMap = ReadonlyMap<string, unknown> | Readonly<Record<string, unknown>>

/** `v is Map<*, *>` — a JS Map or a plain object literal (never a JSONObject / array / class instance). */
export function isAnyMap(v: unknown): v is AnyMap {
  if (v instanceof Map) return true
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

/** `map[key]` (null when absent). */
export function mapGet(m: AnyMap | null | undefined, key: string): unknown {
  if (m == null) return null
  if (m instanceof Map) return m.has(key) ? (m.get(key) ?? null) : null
  const rec = m as Readonly<Record<string, unknown>>
  return Object.prototype.hasOwnProperty.call(rec, key) ? (rec[key] ?? null) : null
}

/** `key in map.keys`. */
export function mapHas(m: AnyMap | null | undefined, key: string): boolean {
  if (m == null) return false
  if (m instanceof Map) return m.has(key)
  return Object.prototype.hasOwnProperty.call(m, key)
}

/** `map.keys` in iteration order. */
export function mapKeys(m: AnyMap | null | undefined): string[] {
  if (m == null) return []
  if (m instanceof Map) return [...m.keys()].map(String)
  return Object.keys(m)
}

/** `map.entries` in iteration order. */
export function mapEntries(m: AnyMap | null | undefined): [string, unknown][] {
  if (m == null) return []
  if (m instanceof Map) return [...m.entries()].map(([k, v]) => [String(k), v])
  return Object.entries(m)
}

/** `map.values`. */
export function mapValues(m: AnyMap | null | undefined): unknown[] {
  return mapEntries(m).map(([, v]) => v)
}

/** `map.size`. */
export function mapSize(m: AnyMap | null | undefined): number {
  if (m == null) return 0
  return m instanceof Map ? m.size : Object.keys(m).length
}

/**
 * Kotlin `Any?.toString()` for the values that flow through analysis maps. Numbers use the
 * JVM rendering of their most likely boxed type: integral values print like Int/Long ("5"),
 * others like Double ("0.5", "1.0E-4"). JSONObject/JSONArray print their JSON text and
 * JSONObject.NULL prints "null", as on the JVM.
 */
export function ktAnyToString(v: unknown): string {
  if (v === null || v === undefined) return 'null'
  if (typeof v === 'string') return v
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  if (typeof v === 'number') return Number.isInteger(v) && !Object.is(v, -0) ? String(v) : javaDoubleString(v)
  if (typeof v === 'bigint') return v.toString()
  if (isJsonNull(v)) return 'null'
  if (v instanceof JSONObject || v instanceof JSONArray) return v.toString()
  if (Array.isArray(v)) return '[' + v.map(ktAnyToString).join(', ') + ']'
  if (v instanceof Set) return '[' + [...v].map(ktAnyToString).join(', ') + ']'
  if (isAnyMap(v)) return '{' + mapEntries(v).map(([k, x]) => `${k}=${ktAnyToString(x)}`).join(', ') + '}'
  return String(v)
}

/** Kotlin `x?.toString()`: null stays null (JSONObject.NULL is a non-null object → "null"). */
export function ktToStringOrNull(v: unknown): string | null {
  return v === null || v === undefined ? null : ktAnyToString(v)
}

/** SessionEntity.toAnalysisMap() — SessionMapper.kt:11. Int columns widened to Long, same values. */
export function toAnalysisMap(s: SessionEntity): Map<string, unknown> {
  return new Map<string, unknown>([
    ['id', s.id],
    ['created_at', s.createdAt],
    ['mode', s.mode],
    ['analysis_domain', s.analysisDomain],
    ['case_name', s.caseName],
    ['case_id', s.caseId],
    ['eval_template', s.evalTemplate],
    ['voice_backend', s.voiceBackend],
    ['voice_model', s.voiceModel],
    ['analysis_model', s.analysisModel],
    ['duration_seconds', s.durationSeconds],
    ['learner_turn_count', s.learnerTurnCount],
    ['raw_case_json', s.rawCaseJson],
    ['raw_claude_response', s.rawClaudeResponse],
    ['raw_eval_json', s.rawEvalJson],
    ['raw_transcript', s.rawTranscript],
    ['corrections', s.corrections],
    ['anki_cards', s.ankiCards],
    ['checklist_results', s.checklistResults],
    ['empathy_markers_found', s.empathyMarkersFound],
    ['grammar_score', s.grammarScore],
    ['medical_accuracy_score', s.medicalAccuracyScore],
    ['clinical_reasoning_score', s.clinicalReasoningScore],
    ['professionalism_score', s.professionalismScore],
    ['fluency_score', s.fluencyScore],
    ['self_grammar', s.selfGrammar],
    ['self_medical_accuracy', s.selfMedicalAccuracy],
    ['self_clinical_reasoning', s.selfClinicalReasoning],
    ['self_professionalism', s.selfProfessionalism],
    ['self_fluency', s.selfFluency],
    ['self_scores_json', s.selfScoresJson],
    ['history_completeness', s.historyCompleteness],
    ['ice_elicited', s.iceElicited],
    ['student_soap_note', s.studentSoapNote],
    ['soap_note', s.soapNote],
    ['reference_soap', s.referenceSoap],
    ['summary_feedback', s.summaryFeedback],
    ['debrief_chat', s.debriefChat],
    ['debrief_insights', s.debriefInsights],
    ['docx_path', s.docxPath],
    ['claude_input_tokens', s.claudeInputTokens],
    ['claude_output_tokens', s.claudeOutputTokens],
    ['claude_cached_tokens', s.claudeCachedTokens],
    ['claude_cost_usd', s.claudeCostUsd],
    ['voice_cost_usd', s.voiceCostUsd],
    ['total_cost_usd', s.totalCostUsd],
    ['voice_input_text_tokens', s.voiceInputTextTokens],
    ['voice_input_audio_tokens', s.voiceInputAudioTokens],
    ['voice_output_text_tokens', s.voiceOutputTextTokens],
    ['voice_output_audio_tokens', s.voiceOutputAudioTokens],
    ['voice_cached_input_text_tokens', s.voiceCachedInputTextTokens],
    ['voice_cached_input_audio_tokens', s.voiceCachedInputAudioTokens],
    ['voice_thinking_tokens', s.voiceThinkingTokens],
    ['voice_usage_exact', s.voiceUsageExact],
    ['cost_estimated', s.costEstimated],
    ['cost_report_path', s.costReportPath],
    ['deleted_at', s.deletedAt],
    ['user_word_count', s.userWordCount],
    ['words_per_minute', s.wordsPerMinute],
    ['filler_rate', s.fillerRate],
    ['talk_time_ratio', s.talkTimeRatio],
  ])
}

/** List<SessionEntity>.toAnalysisMaps() — SessionMapper.kt:75. */
export function toAnalysisMaps(sessions: readonly SessionEntity[]): Map<string, unknown>[] {
  return sessions.map(toAnalysisMap)
}

/** List<SessionEntity>.clinicalTranscriptsWithPythonRoles() — SessionMapper.kt:84. */
export function clinicalTranscriptsWithPythonRoles(sessions: readonly SessionEntity[]): string[] {
  return sessions.filter((it) => !ScoreDomains.isEverydaySession(toAnalysisMap(it))).map(transcriptWithPythonRoles)
}

/**
 * SessionEntity.transcriptWithPythonRoles() — SessionMapper.kt:96. "doctor"→"user",
 * "patient"→"model", everything else untouched; any parse/shape failure returns the raw text.
 */
export function transcriptWithPythonRoles(s: Pick<SessionEntity, 'rawTranscript'>): string {
  try {
    const turns = new JSONArray(s.rawTranscript)
    for (let i = 0; i < turns.length(); i++) {
      const turn = turns.getJSONObject(i)
      const role = turn.optString('role')
      turn.put('role', role === 'doctor' ? 'user' : role === 'patient' ? 'model' : role)
    }
    return turns.toString()
  } catch {
    return s.rawTranscript
  }
}

/** SessionMapper.kt:110 pythonRole. */
function pythonRole(role: string): string {
  switch (role) {
    case 'doctor':
    case 'user':
      return 'user'
    case 'system':
      return 'system'
    case SceneTransitionProtocol.NARRATOR_ROLE:
      return role
    default:
      return 'model'
  }
}

/** A live transcript turn: Kotlin `Pair<String, String>` of (role, text). */
export type TranscriptPair = readonly [role: string, text: string]

/** List<Pair<String, String>>.toPythonRoleTranscriptJson() — SessionMapper.kt:126. */
export function toPythonRoleTranscriptJson(turns: readonly TranscriptPair[]): string {
  const arr = new JSONArray()
  for (const [role, text] of turns) {
    const turn = new JSONObject()
    turn.put('role', pythonRole(role))
    turn.put('text', text)
    arr.put(turn)
  }
  return arr.toString()
}

/** List<Pair<String, String>>.toPythonRoleTranscriptMaps() — SessionMapper.kt:137. */
export function toPythonRoleTranscriptMaps(turns: readonly TranscriptPair[]): Map<string, unknown>[] {
  return turns.map(([role, text]) => new Map<string, unknown>([['role', pythonRole(role)], ['text', text]]))
}

/** Namespace-style access mirroring the Kotlin file's extension functions. */
export const SessionMapper = {
  toAnalysisMap,
  toAnalysisMaps,
  clinicalTranscriptsWithPythonRoles,
  transcriptWithPythonRoles,
  toPythonRoleTranscriptJson,
  toPythonRoleTranscriptMaps,
}
