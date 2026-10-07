// Port of db/Entities.kt — Room entities as plain records + factories with the Kotlin defaults.
// Kotlin `copy(...)` maps to object spread: `{ ...entity, field: value }`.
// Field names are the Room column names; they are also the IndexedDB record keys and the
// backup JSON keys (kotlinx.serialization uses property names), so never rename them.
import { SessionEndReason } from './SessionRecovery'

export interface SessionEntity {
  id: number
  createdAt: string
  mode: string
  analysisDomain: string
  caseName: string
  caseId: string | null
  evalTemplate: string | null
  voiceBackend: string
  voiceModel: string | null
  analysisModel: string | null
  durationSeconds: number
  rawTranscript: string // stored as JSON string
  learnerTurnCount: number
  rawClaudeResponse: string | null
  rawCaseJson: string
  rawEvalJson: string | null
  grammarScore: number
  medicalAccuracyScore: number
  clinicalReasoningScore: number
  professionalismScore: number
  fluencyScore: number
  selfGrammar: number
  selfMedicalAccuracy: number
  selfClinicalReasoning: number
  selfProfessionalism: number
  selfFluency: number
  selfScoresJson: string | null
  checklistResults: string | null
  historyCompleteness: number
  iceElicited: number
  empathyMarkersFound: string | null
  studentSoapNote: string | null
  soapNote: string | null
  referenceSoap: string | null
  corrections: string | null // JSON string of spelling/grammar corrections
  ankiCards: string | null
  summaryFeedback: string | null
  endReason: string
  debriefChat: string | null
  debriefInsights: string | null
  docxPath: string | null
  claudeInputTokens: number
  claudeOutputTokens: number
  claudeCachedTokens: number
  claudeCostUsd: number
  voiceCostUsd: number
  totalCostUsd: number
  voiceInputTextTokens: number
  voiceInputAudioTokens: number
  voiceOutputTextTokens: number
  voiceOutputAudioTokens: number
  voiceCachedInputTextTokens: number
  voiceCachedInputAudioTokens: number
  voiceThinkingTokens: number
  voiceUsageExact: boolean
  costEstimated: boolean
  costReportPath: string | null
  deletedAt: string | null
  userWordCount: number
  wordsPerMinute: number
  fillerRate: number
  talkTimeRatio: number
}

export function sessionEntity(init: Pick<SessionEntity, 'createdAt' | 'mode' | 'caseName' | 'rawTranscript'> & Partial<SessionEntity>): SessionEntity {
  return {
    id: 0,
    analysisDomain: "clinical",
    caseId: null,
    evalTemplate: null,
    voiceBackend: "gemini",
    voiceModel: null,
    analysisModel: null,
    durationSeconds: 0,
    learnerTurnCount: 0,
    rawClaudeResponse: null,
    rawCaseJson: "{}",
    rawEvalJson: null,
    grammarScore: 0,
    medicalAccuracyScore: 0,
    clinicalReasoningScore: 0,
    professionalismScore: 0,
    fluencyScore: 0,
    selfGrammar: 0,
    selfMedicalAccuracy: 0,
    selfClinicalReasoning: 0,
    selfProfessionalism: 0,
    selfFluency: 0,
    selfScoresJson: null,
    checklistResults: null,
    historyCompleteness: 0,
    iceElicited: 0,
    empathyMarkersFound: null,
    studentSoapNote: null,
    soapNote: null,
    referenceSoap: null,
    corrections: null,
    ankiCards: null,
    summaryFeedback: null,
    endReason: SessionEndReason.IN_PROGRESS,
    debriefChat: null,
    debriefInsights: null,
    docxPath: null,
    claudeInputTokens: 0,
    claudeOutputTokens: 0,
    claudeCachedTokens: 0,
    claudeCostUsd: 0,
    voiceCostUsd: 0,
    totalCostUsd: 0,
    voiceInputTextTokens: 0,
    voiceInputAudioTokens: 0,
    voiceOutputTextTokens: 0,
    voiceOutputAudioTokens: 0,
    voiceCachedInputTextTokens: 0,
    voiceCachedInputAudioTokens: 0,
    voiceThinkingTokens: 0,
    voiceUsageExact: false,
    costEstimated: true,
    costReportPath: null,
    deletedAt: null,
    userWordCount: 0,
    wordsPerMinute: 0,
    fillerRate: 0,
    talkTimeRatio: 0,
    ...init,
  }
}

export interface SessionCostSample {
  createdAt: string
  voiceBackend: string
  totalCostUsd: number
  analyzed: boolean
}

export function sessionCostSample(init: Pick<SessionCostSample, 'createdAt' | 'voiceBackend' | 'totalCostUsd' | 'analyzed'> & Partial<SessionCostSample>): SessionCostSample {
  return {
    ...init,
  }
}

export interface ApiUsageEventEntity {
  id: number
  createdAt: string
  provider: string
  model: string
  operation: string
  inputTokens: number
  outputTokens: number
  costUsd: number
  estimated: boolean
}

export function apiUsageEventEntity(init: Pick<ApiUsageEventEntity, 'createdAt' | 'provider' | 'model' | 'operation' | 'costUsd' | 'estimated'> & Partial<ApiUsageEventEntity>): ApiUsageEventEntity {
  return {
    id: 0,
    inputTokens: 0,
    outputTokens: 0,
    ...init,
  }
}

export interface AppLogEntity {
  id: number
  timestamp: string
  level: string
  sessionId: number | null
  message: string
  traceback: string | null
}

export function appLogEntity(init: Pick<AppLogEntity, 'timestamp' | 'level' | 'message'> & Partial<AppLogEntity>): AppLogEntity {
  return {
    id: 0,
    sessionId: null,
    traceback: null,
    ...init,
  }
}

export interface SettingEntity {
  key: string
  value: string
  updatedAt: string
}

export function settingEntity(init: Pick<SettingEntity, 'key' | 'value' | 'updatedAt'> & Partial<SettingEntity>): SettingEntity {
  return {
    ...init,
  }
}

export interface ErrorItemEntity {
  key: string // original incorrect phrase/word
  category: string
  original: string
  corrected: string
  explanation: string
  state: string // "observed", "new", "learning", "review", "mastered"
  seenCount: number
  correctStreak: number
  intervalDays: number
  dueAt: string // ISO timestamp
  firstSeen: string
  lastSeen: string
  lastSessionId: number | null
  absentStreak: number
  lapses: number
  domain: string
  patternId: string
}

export function errorItemEntity(init: Pick<ErrorItemEntity, 'key' | 'category' | 'original' | 'corrected' | 'dueAt' | 'firstSeen' | 'lastSeen'> & Partial<ErrorItemEntity>): ErrorItemEntity {
  return {
    explanation: "",
    state: "new",
    seenCount: 0,
    correctStreak: 0,
    intervalDays: 1,
    lastSessionId: null,
    absentStreak: 0,
    lapses: 0,
    domain: "clinical",
    patternId: "",
    ...init,
  }
}

export interface DebriefCommitmentEntity {
  id: number
  sessionId: number
  createdAt: string
  text: string
  focusArea: string
  status: string // "open" or "completed"
  keptCount: number
  checkedCount: number
  lastResult: string | null
  lastCheckedAt: string | null
  lastCheckedSessionId: number | null
}

export function debriefCommitmentEntity(init: Pick<DebriefCommitmentEntity, 'createdAt' | 'text'> & Partial<DebriefCommitmentEntity>): DebriefCommitmentEntity {
  return {
    id: 0,
    sessionId: 0,
    focusArea: "",
    status: "open",
    keptCount: 0,
    checkedCount: 0,
    lastResult: null,
    lastCheckedAt: null,
    lastCheckedSessionId: null,
    ...init,
  }
}

export interface ListeningAttemptEntity {
  id: number
  createdAt: string
  drillId: string
  category: string | null
  difficulty: number
  skillTags: string
  accent: string | null
  pace: string | null
  noiseProfile: string | null
  voiceName: string | null
  provider: string | null
  audioSource: string | null
  audioMetadataJson: string | null
  answerText: string | null
  answerDetailsJson: string | null
  answerPhase: string
  assistanceBeforeCommit: number
  detailsCorrect: number
  detailsTotal: number
  detailResultsJson: string
  unaidedDetailsCorrect: number | null
  unaidedDetailsTotal: number | null
  unaidedAccuracy: number | null
  assistedDetailsCorrect: number | null
  assistedDetailsTotal: number | null
  assistedAccuracy: number | null
  firstPassCorrect: number
  replayCount: number
  cleanReplayCount: number
  revealCount: number
  repairCount: number
  repairStrategies: string
  responseLatencySeconds: number | null
  intervalDays: number
  nextDueAt: string
  authenticityRating: number | null
  accentMatchRating: number | null
  naturalnessRating: number | null
}

export function listeningAttemptEntity(init: Pick<ListeningAttemptEntity, 'createdAt' | 'drillId' | 'difficulty' | 'detailsCorrect' | 'detailsTotal'> & Partial<ListeningAttemptEntity>): ListeningAttemptEntity {
  return {
    id: 0,
    category: null,
    skillTags: "",
    accent: null,
    pace: null,
    noiseProfile: null,
    voiceName: null,
    provider: null,
    audioSource: null,
    audioMetadataJson: null,
    answerText: null,
    answerDetailsJson: null,
    answerPhase: "legacy",
    assistanceBeforeCommit: 0,
    detailResultsJson: "",
    unaidedDetailsCorrect: null,
    unaidedDetailsTotal: null,
    unaidedAccuracy: null,
    assistedDetailsCorrect: null,
    assistedDetailsTotal: null,
    assistedAccuracy: null,
    firstPassCorrect: 0,
    replayCount: 0,
    cleanReplayCount: 0,
    revealCount: 0,
    repairCount: 0,
    repairStrategies: "",
    responseLatencySeconds: null,
    intervalDays: 1,
    nextDueAt: "",
    authenticityRating: null,
    accentMatchRating: null,
    naturalnessRating: null,
    ...init,
  }
}

export interface ListeningValidationSummary {
  rated: number
  authenticity: number | null
  accentMatch: number | null
  naturalness: number | null
}

export function listeningValidationSummary(init: Pick<ListeningValidationSummary, 'rated' | 'authenticity' | 'accentMatch' | 'naturalness'> & Partial<ListeningValidationSummary>): ListeningValidationSummary {
  return {
    ...init,
  }
}
