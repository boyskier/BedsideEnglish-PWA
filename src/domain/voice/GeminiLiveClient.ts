// Port of voice/GeminiLiveClient.kt — Gemini Live (BidiGenerateContent) client.
//
// Line-by-line port over the transport seam in ./RealtimeSocket: OkHttp WebSocket ->
// RealtimeSocket, WebSocketListener -> RealtimeSocketListener, the coroutine setup watchdog ->
// TimerScheduler. `synchronized(stateLock)` sections are plain code (JS is single-threaded and the
// socket contract delivers callbacks asynchronously). android.util.Base64 -> ./support.
//
// Top-level functions `dispatchGeminiCompletedTurn` and `parseGeminiLiveUsage` are the Kotlin's
// internal pure helpers (GeminiLiveClient.kt:1054, :1075).
import { ApiError } from '@/domain/api/ApiError'
import { SafetyDisclaimerFilter } from '@/domain/analysis/SafetyDisclaimerFilter'
import { ktIsBlank, ktIsNotBlank, ktTrim } from '@/lib/kt'
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { DEFAULT_GEMINI_LIVE_MODEL, normalizeGeminiLiveModel, orderedGeminiLiveCandidates, TurnTranscriptBuffer } from './RealtimeProtocol'
import {
  realTimerScheduler, throwableReason,
  type RealtimeSocket, type RealtimeSocketFactory, type RealtimeSocketListener, type RealtimeSocketResponse,
  type TimerHandle, type TimerScheduler,
} from './RealtimeSocket'
import { SceneTransitionOutcome, SceneTransitionProtocol, type SceneTransitionProposal } from './SceneTransition'
import { base64Decode, base64Encode, javaUrlEncode } from './support'
import type { VoiceClient, VoiceClientListener } from './VoiceClient'
import { voiceApiUsage, type VoiceApiUsage } from './VoiceApiUsage'

interface QueuedFrame {
  readonly payload: string
  readonly audioBytes: number
  /** Non-null for a scene-transition toolResponse (dropped if its session is gone). */
  readonly sceneTransitionId: string | null
}

const LIVE_WS_URL =
  'wss://generativelanguage.googleapis.com/ws/' +
  'google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'
const SOCKET_UPGRADE_TIMEOUT_MILLIS = 10_000
/** java.util.regex `key=[^&\s]+` (ASCII `\s`). */
const KEY_QUERY_PARAM_RE = /key=[^& \t\n\u000B\f\r]+/g
const GEMINI_INPUT_SAMPLE_RATE = 16_000
const MAX_QUEUED_AUDIO_BYTES = GEMINI_INPUT_SAMPLE_RATE * 2 * 10
/** Per-candidate wait for setupComplete. */
const SETUP_TIMEOUT_MILLIS = 8_000
/** Current Live model chain, tried in order after the user's selected model. */
const CANDIDATE_LIVE_MODELS: readonly string[] = [
  DEFAULT_GEMINI_LIVE_MODEL,
  'gemini-2.5-flash-native-audio-preview-12-2025',
]

/** A `CoroutineStart.LAZY` watchdog job: `start()` arms the timer, `cancel()` disarms it. */
class WatchdogJob {
  private handle: TimerHandle | null = null
  private cancelled = false
  constructor(private readonly scheduler: TimerScheduler, private readonly delayMillis: number, private readonly body: () => void) {}
  start(): void {
    if (this.cancelled || this.handle != null) return
    this.handle = this.scheduler.schedule(this.delayMillis, () => {
      if (!this.cancelled) this.body()
    })
  }
  cancel(): void {
    this.cancelled = true
    this.handle?.cancel()
    this.handle = null
  }
}

export interface GeminiLiveClientOptions {
  /** Overridable only so tests can point the socket machinery at a fake server. */
  wsBaseUrl?: string
  setupTimeoutMillis?: number
  socketUpgradeTimeoutMillis?: number
  scheduler?: TimerScheduler
  /**
   * BCP-47 code ("ko-KR") the session is pinned to, for both the spoken reply and the input
   * transcript. Only the Korean CPX track sets it; blank leaves the model to detect the language,
   * as every English mode always has. (GeminiLiveClient.kt languageCode, Android 49191a7)
   */
  languageCode?: string
}

/** The boilerplate comes after the answer; this much of a turn is plenty to find it in. */
const DISCLAIMER_WATCH_CHARS = 4_000

export class GeminiLiveClient implements VoiceClient {
  static readonly LIVE_WS_URL = LIVE_WS_URL
  static readonly SETUP_TIMEOUT_MILLIS = SETUP_TIMEOUT_MILLIS
  static readonly CANDIDATE_LIVE_MODELS = CANDIDATE_LIVE_MODELS
  static readonly MAX_QUEUED_AUDIO_BYTES = MAX_QUEUED_AUDIO_BYTES

  private readonly wsBaseUrl: string
  private readonly setupTimeoutMillis: number
  private readonly socketUpgradeTimeoutMillis: number
  private readonly scheduler: TimerScheduler
  private readonly languageCode: string

  private setupWatchdogJob: WatchdogJob | null = null
  private readonly pendingFrames: QueuedFrame[] = []
  private readonly userTranscript = new TurnTranscriptBuffer()
  private readonly assistantTranscript = new TurnTranscriptBuffer()
  private readonly fallbackAssistantText = new TurnTranscriptBuffer()
  private pendingTurnUsage: VoiceApiUsage | null = null

  // The provider's safety layer appends "this is not medical advice…" after the persona has
  // spoken. The output transcript of the current turn is watched for it; from its first words on,
  // the turn's remaining audio is dropped and the queued audio flushed, so the learner does not
  // hear it. The transcript itself is cleaned by SafetyDisclaimerFilter as before.
  private spokenThisTurn = ''
  private disclaimerMuted = false

  private listener: VoiceClientListener | null = null
  private webSocket: RealtimeSocket | null = null
  private socketOpen = false
  private setupComplete = false
  private connectGeneration = 0
  private nextAttemptId = 0
  private activeAttemptId = 0
  private closed = false
  private queuedAudioBytes = 0
  private selectedModel = DEFAULT_GEMINI_LIVE_MODEL

  private candidateModels: readonly string[] = CANDIDATE_LIVE_MODELS
  private candidateIndex = 0
  private activeSystemPrompt = ''
  private activeVoice = ''
  private lastGoodModel: string | null = null

  /** Gemini Live session-resumption handle (see the Kotlin declaration's KDoc). */
  private resumptionHandle: string | null = null
  /** Per-attempt snapshot of the handle that attempt's setup message carried. */
  private readonly attemptResumptionHandle = new Map<number, string | null>()

  private sceneTransitionsEnabled = false
  private readonly pendingSceneTransitionCalls = new Map<string, string>()
  private nonBlockingTools = true
  private blockingToolsFallbackTried = false
  private socketOpenedThisConnect = false
  private nonBlockingToolsDeclared = false

  constructor(
    private readonly apiKey: string,
    private readonly socketFactory: RealtimeSocketFactory,
    options: GeminiLiveClientOptions = {},
  ) {
    this.wsBaseUrl = options.wsBaseUrl ?? LIVE_WS_URL
    this.setupTimeoutMillis = options.setupTimeoutMillis ?? SETUP_TIMEOUT_MILLIS
    this.socketUpgradeTimeoutMillis = options.socketUpgradeTimeoutMillis ?? SOCKET_UPGRADE_TIMEOUT_MILLIS
    this.scheduler = options.scheduler ?? realTimerScheduler
    this.languageCode = options.languageCode ?? ''
  }

  setListener(listener: VoiceClientListener): void {
    this.listener = listener
  }

  async connect(systemPrompt: string, model: string, voice: string): Promise<void> {
    const requested = normalizeGeminiLiveModel(model)
    const previous = this.webSocket
    this.webSocket = null
    this.socketOpen = false
    this.setupComplete = false
    this.setupWatchdogJob?.cancel()
    this.setupWatchdogJob = null
    this.activeAttemptId = 0
    this.closed = false
    this.connectGeneration += 1
    this.activeSystemPrompt = systemPrompt
    this.activeVoice = voice
    this.candidateModels = this.buildCandidateModels(requested)
    this.candidateIndex = 0
    // One downgrade attempt per connect() sweep; nonBlockingTools itself is deliberately kept.
    this.blockingToolsFallbackTried = false
    this.socketOpenedThisConnect = false
    this.attemptResumptionHandle.clear()
    const generation = this.connectGeneration
    // Prevents two live sockets if connect() is called twice.
    previous?.cancel()
    this.openCandidateSocket(generation)
  }

  private buildCandidateModels(requested: string): string[] {
    return orderedGeminiLiveCandidates(requested, this.lastGoodModel, CANDIDATE_LIVE_MODELS)
  }

  private openCandidateSocket(generation: number): void {
    if (this.closed || generation !== this.connectGeneration) return
    this.socketOpen = false
    this.setupComplete = false
    this.selectedModel = this.candidateModels[this.candidateIndex]
    this.nextAttemptId += 1
    this.activeAttemptId = this.nextAttemptId
    const handleForAttempt = this.resumptionHandle
    this.attemptResumptionHandle.set(this.activeAttemptId, handleForAttempt)
    const model = this.selectedModel
    const systemPrompt = this.activeSystemPrompt
    const attemptId = this.activeAttemptId
    const resumptionHandleForAttempt = handleForAttempt
    const voiceForAttempt = this.activeVoice

    const encodedKey = javaUrlEncode(this.apiKey)
    const request = { url: `${this.wsBaseUrl}?key=${encodedKey}`, headers: [] as const, upgradeTimeoutMillis: this.socketUpgradeTimeoutMillis }

    const callback: RealtimeSocketListener = {
      onOpen: (webSocket: RealtimeSocket) => {
        const isActive = !this.closed && generation === this.connectGeneration && this.activeAttemptId === attemptId
        if (isActive) {
          this.webSocket = webSocket
          this.socketOpen = true
          this.socketOpenedThisConnect = true
        }
        if (!isActive) {
          webSocket.cancel()
          return
        }
        this.listener?.onStatus(`Gemini socket connected; configuring session (${model})`)
        // connect() may replace this socket while the status callback above is running.
        const stillActive = !this.closed && generation === this.connectGeneration &&
          this.activeAttemptId === attemptId && this.webSocket === webSocket
        if (!stillActive || !webSocket.send(this.buildSetupMessage(model, systemPrompt, resumptionHandleForAttempt, voiceForAttempt))) {
          this.handleSocketDown(webSocket, 'setup message was rejected by the WebSocket', generation, attemptId)
          webSocket.cancel()
          return
        }
        this.startSetupWatchdog(webSocket, model, generation, attemptId)
      },

      onMessage: (webSocket: RealtimeSocket, text: string) => {
        this.handleServerMessage(webSocket, text, generation, attemptId, model)
      },

      onFailure: (webSocket: RealtimeSocket, t: unknown, response: RealtimeSocketResponse | null) => {
        const reason = response != null ? `HTTP ${response.code} ${response.message}` : throwableReason(t)
        this.handleSocketDown(webSocket, this.redactReason(reason), generation, attemptId)
      },

      onClosing: (webSocket: RealtimeSocket, code: number, reason: string) => {
        // Ack a server-initiated close so onClosed/onFailure can follow (see the Kotlin KDoc).
        try { webSocket.close(1000, null) } catch { /* runCatching */ }
        this.handleSocketDown(webSocket, ktIsBlank(reason) ? `closed by server (code ${code})` : reason, generation, attemptId)
      },

      onClosed: (webSocket: RealtimeSocket, code: number, reason: string) => {
        this.handleSocketDown(webSocket, ktIsBlank(reason) ? `closed (code ${code})` : reason, generation, attemptId)
      },
    }
    let socket: RealtimeSocket
    try {
      socket = this.socketFactory.newWebSocket(request, callback)
    } catch (error) {
      this.tryNextCandidate(this.redactReason(throwableReason(error)), generation)
      return
    }
    let accepted: boolean
    if (this.closed || generation !== this.connectGeneration || this.activeAttemptId !== attemptId) {
      accepted = false
    } else {
      if (this.webSocket == null) this.webSocket = socket
      accepted = this.webSocket === socket
    }
    if (!accepted) socket.cancel()
  }

  /** Bounds the wait for setupComplete on one candidate socket. (GeminiLiveClient.kt:308) */
  private startSetupWatchdog(socket: RealtimeSocket, model: string, generation: number, attemptId: number): void {
    // eslint-disable-next-line prefer-const
    let watchdog: WatchdogJob
    watchdog = new WatchdogJob(this.scheduler, this.setupTimeoutMillis, () => {
      let timedOut: boolean
      if (this.closed || generation !== this.connectGeneration || this.activeAttemptId !== attemptId ||
        this.webSocket !== socket || this.setupComplete) {
        timedOut = false
      } else {
        this.webSocket = null
        this.activeAttemptId = 0
        this.socketOpen = false
        if (this.setupWatchdogJob === watchdog) this.setupWatchdogJob = null
        timedOut = true
      }
      if (timedOut) {
        this.clearHandleIfAttemptUsedIt(attemptId)
        socket.cancel()
        this.tryNextCandidate(`${model} setup timed out after ${Math.trunc(this.setupTimeoutMillis / 1000)}s`, generation)
      }
    })
    let installed: boolean
    if (this.closed || generation !== this.connectGeneration || this.activeAttemptId !== attemptId ||
      this.webSocket !== socket || this.setupComplete) {
      installed = false
    } else {
      this.setupWatchdogJob?.cancel()
      this.setupWatchdogJob = watchdog
      installed = true
    }
    if (installed) watchdog.start()
    else watchdog.cancel()
  }

  /** A socket died; pre-setup -> next candidate, post-setup -> onConnectionLost. (GeminiLiveClient.kt:359) */
  private handleSocketDown(webSocket: RealtimeSocket, reason: string, generation: number, attemptId: number): void {
    const active = !this.closed && generation === this.connectGeneration &&
      this.activeAttemptId === attemptId &&
      (this.webSocket == null || this.webSocket === webSocket)
    const hadSetup = this.setupComplete
    if (active) {
      // Detach immediately: only the first of a dying socket's callbacks may act.
      this.webSocket = null
      this.activeAttemptId = 0
      this.socketOpen = false
      this.setupComplete = false
      this.setupWatchdogJob?.cancel()
      this.setupWatchdogJob = null
    }
    if (!active) return
    if (hadSetup) {
      if (this.isActiveGeneration(generation)) this.listener?.onConnectionLost?.()
    } else {
      this.clearHandleIfAttemptUsedIt(attemptId)
      this.tryNextCandidate(reason, generation)
    }
  }

  private clearHandleIfAttemptUsedIt(attemptId: number): void {
    const had = this.attemptResumptionHandle.get(attemptId)
    this.attemptResumptionHandle.delete(attemptId)
    // `HashMap.remove(attemptId) != null`: a stored null value reads as "no handle" too.
    if (had != null) this.resumptionHandle = null
  }

  private tryNextCandidate(reason: string, generation: number): void {
    if (this.closed || generation !== this.connectGeneration) return
    this.candidateIndex += 1
    const nextModel = this.candidateModels[this.candidateIndex] ?? null
    if (nextModel != null) {
      if (!this.isActiveGeneration(generation)) return
      this.listener?.onStatus(`Voice model unavailable — trying ${nextModel}`)
      this.openCandidateSocket(generation)
    } else {
      // Every candidate refused the async-tools setup: one more sweep with blocking tools.
      if (this.retryWithBlockingTools(generation)) {
        if (!this.isActiveGeneration(generation)) return
        this.listener?.onStatus('Voice tools unavailable — retrying without them')
        this.openCandidateSocket(generation)
        return
      }
      if (!this.isActiveGeneration(generation)) return
      this.listener?.onError(
        ApiError.userMessage(
          ApiError.fromProviderMessage('Gemini Live', reason),
          "Gemini Live couldn't establish a voice connection. Check your API key and selected voice model.",
        ),
      )
      if (!this.isActiveGeneration(generation)) return
      this.listener?.onConnectionLost?.()
    }
  }

  /** Rewind the candidate chain once with blocking tool declarations. (GeminiLiveClient.kt:447) */
  private retryWithBlockingTools(generation: number): boolean {
    if (this.closed || generation !== this.connectGeneration) return false
    if (!this.sceneTransitionsEnabled || !this.nonBlockingTools) return false
    if (this.blockingToolsFallbackTried || !this.socketOpenedThisConnect) return false
    this.nonBlockingTools = false
    this.blockingToolsFallbackTried = true
    this.candidateIndex = 0
    return true
  }

  private isActiveGeneration(generation: number): boolean {
    return !this.closed && generation === this.connectGeneration
  }

  async sendAudioChunk(pcmData: Uint8Array): Promise<void> {
    if (pcmData.length === 0) return
    const payload = new JSONObject()
      .put('realtimeInput', new JSONObject()
        // mediaChunks is deprecated in v1beta; audio is the current realtime field.
        .put('audio', new JSONObject()
          .put('data', base64Encode(pcmData))
          .put('mimeType', 'audio/pcm;rate=16000')))
      .toString()
    this.sendOrQueue(payload, pcmData.length)
  }

  async finishUserTurn(): Promise<boolean> {
    const payload = new JSONObject().put('realtimeInput', new JSONObject().put('audioStreamEnd', true)).toString()
    this.sendOrQueue(payload)
    return true
  }

  async sendKickoffText(text: string): Promise<void> {
    if (ktIsBlank(text)) return
    this.sendRealtimeText(text)
  }

  enableSceneTransitions(enabled: boolean): void {
    this.sceneTransitionsEnabled = enabled
  }

  /** Answer one outstanding `propose_scene_transition` call. (GeminiLiveClient.kt:500) */
  async respondToSceneTransition(id: string, outcome: SceneTransitionOutcome, note = ''): Promise<void> {
    if (ktIsBlank(id)) return
    // Only a call this session still has outstanding may be answered.
    const name = this.pendingSceneTransitionCalls.get(id)
    this.pendingSceneTransitionCalls.delete(id)
    if (name === undefined) return
    this.sendOrQueue(
      SceneTransitionProtocol.buildToolResponse(id, name, outcome, this.nonBlockingToolsDeclared, ktIsBlank(note) ? outcome.note : note),
      0,
      id,
    )
  }

  async sendText(text: string): Promise<void> {
    if (ktIsBlank(text)) return
    // Gemini 3.1 only permits clientContent for initial-history seeding.
    this.sendRealtimeText(text)
  }

  /** Replay history as inert clientContent with turnComplete=false. (GeminiLiveClient.kt:542) */
  async seedHistory(turns: ReadonlyArray<readonly [string, string]>): Promise<void> {
    const nonEmpty = turns.filter((it) => !ktIsBlank(it[1]))
    if (nonEmpty.length === 0) return
    const turnsArr = new JSONArray()
    for (const [role, text] of nonEmpty) {
      const turn = new JSONObject()
      turn.put('role', role === 'user' || role === 'doctor' || role === SceneTransitionProtocol.NARRATOR_ROLE ? 'user' : 'model')
      turn.put('parts', new JSONArray().put(new JSONObject().put('text', text)))
      turnsArr.put(turn)
    }
    const clientContent = new JSONObject()
    clientContent.put('turns', turnsArr)
    clientContent.put('turnComplete', false)
    const payload = new JSONObject().put('clientContent', clientContent).toString()
    this.sendOrQueue(payload)
  }

  async close(): Promise<void> {
    // Usage already reported for an unfinished turn is still billed: hand it over first.
    const unflushedUsage = this.pendingTurnUsage
    this.pendingTurnUsage = null
    if (unflushedUsage != null) this.listener?.onUsage?.(unflushedUsage)
    this.closed = true
    this.connectGeneration += 1
    this.activeAttemptId = 0
    this.socketOpen = false
    this.setupComplete = false
    this.queuedAudioBytes = 0
    this.pendingFrames.length = 0
    this.clearTurnBuffersLocked()
    this.setupWatchdogJob?.cancel()
    this.setupWatchdogJob = null
    this.resumptionHandle = null
    this.attemptResumptionHandle.clear()
    this.pendingSceneTransitionCalls.clear()
    const socket = this.webSocket
    this.webSocket = null
    socket?.close(1000, 'User requested close')
  }

  /** The `setup` message for one candidate attempt. (GeminiLiveClient.kt:599) */
  private buildSetupMessage(model: string, systemPrompt: string, resumptionHandle: string | null, voice: string): string {
    const setup = new JSONObject()
    setup.put('model', `models/${model}`)
    const generationConfig = new JSONObject()
    generationConfig.put('responseModalities', new JSONArray().put('AUDIO'))
    const speechConfig = new JSONObject().put('voiceConfig', new JSONObject().put(
      'prebuiltVoiceConfig',
      new JSONObject().put('voiceName', ktIsBlank(voice) ? 'Puck' : voice),
    ))
    if (ktIsNotBlank(this.languageCode)) speechConfig.put('languageCode', this.languageCode)
    generationConfig.put('speechConfig', speechConfig)
    setup.put('generationConfig', generationConfig)
    setup.put('systemInstruction', new JSONObject().put('parts', new JSONArray().put(new JSONObject().put('text', systemPrompt))))
    // Empty config objects enable independent input and output audio transcription.
    const inputTranscription = new JSONObject()
    if (ktIsNotBlank(this.languageCode)) inputTranscription.put('languageCodes', new JSONArray().put(this.languageCode))
    setup.put('inputAudioTranscription', inputTranscription)
    setup.put('outputAudioTranscription', new JSONObject())
    const aad = new JSONObject()
    aad.put('disabled', false)
    aad.put('startOfSpeechSensitivity', 'START_SENSITIVITY_HIGH')
    aad.put('endOfSpeechSensitivity', 'END_SENSITIVITY_HIGH')
    aad.put('prefixPaddingMs', 100)
    aad.put('silenceDurationMs', 600)
    setup.put('realtimeInputConfig', new JSONObject().put('automaticActivityDetection', aad))
    const sessionResumption = new JSONObject()
    if (resumptionHandle != null && resumptionHandle.length !== 0) sessionResumption.put('handle', resumptionHandle)
    setup.put('sessionResumption', sessionResumption)
    setup.put('contextWindowCompression', new JSONObject().put('slidingWindow', new JSONObject()))
    // Survival "Advanced Beta" only; absent (not empty) for every other session.
    if (this.sceneTransitionsEnabled) {
      const async = this.nonBlockingTools
      this.nonBlockingToolsDeclared = async
      setup.put('tools', SceneTransitionProtocol.toolsDeclaration(async))
    }
    return new JSONObject().put('setup', setup).toString()
  }

  private sendRealtimeText(text: string): void {
    const payload = new JSONObject().put('realtimeInput', new JSONObject().put('text', text)).toString()
    this.sendOrQueue(payload)
  }

  private sendOrQueue(payload: string, audioBytes = 0, sceneTransitionId: string | null = null): void {
    const frame: QueuedFrame = { payload, audioBytes, sceneTransitionId }
    let failedSocket: RealtimeSocket | null = null
    let failedAttemptId = 0
    let failedGeneration = 0
    // A capture callback can arrive just after close(); never let it refill the queue.
    if (this.closed) return
    const socket = this.webSocket
    if (this.setupComplete && this.socketOpen && socket != null) {
      if (!socket.send(payload)) {
        // Preserve the frame for the reconnect instead of dropping it.
        this.enqueueLocked(frame)
        failedSocket = socket
        failedAttemptId = this.activeAttemptId
        failedGeneration = this.connectGeneration
      }
    } else {
      this.enqueueLocked(frame)
    }
    if (failedSocket != null) {
      this.handleSocketDown(failedSocket, 'Gemini Live WebSocket rejected an outgoing message', failedGeneration, failedAttemptId)
      failedSocket.cancel()
    }
  }

  private enqueueLocked(frame: QueuedFrame): void {
    if (frame.audioBytes > 0) {
      while (this.queuedAudioBytes + frame.audioBytes > MAX_QUEUED_AUDIO_BYTES) {
        const index = this.pendingFrames.findIndex((it) => it.audioBytes > 0)
        if (index < 0) break
        this.queuedAudioBytes -= this.pendingFrames.splice(index, 1)[0].audioBytes
      }
      if (frame.audioBytes > MAX_QUEUED_AUDIO_BYTES) return
      this.queuedAudioBytes += frame.audioBytes
    }
    this.pendingFrames.push(frame)
  }

  private markSetupComplete(webSocket: RealtimeSocket, generation: number, attemptId: number, model: string): void {
    let resumed = false
    let abandonedSceneCalls: string[] = []
    if (this.closed || generation !== this.connectGeneration || this.activeAttemptId !== attemptId ||
      this.webSocket !== webSocket) return
    this.setupComplete = true
    this.setupWatchdogJob?.cancel()
    this.setupWatchdogJob = null
    // Prefer this candidate first on any later reconnect.
    this.lastGoodModel = model
    // A non-null handle here means this attempt actually resumed the prior conversation.
    const handle = this.attemptResumptionHandle.get(attemptId)
    this.attemptResumptionHandle.delete(attemptId)
    resumed = handle != null
    if (!resumed) {
      // A fresh server context never heard of the old session's function calls.
      if (this.pendingSceneTransitionCalls.size !== 0) {
        abandonedSceneCalls = [...this.pendingSceneTransitionCalls.keys()]
        this.pendingSceneTransitionCalls.clear()
      }
      for (let i = this.pendingFrames.length - 1; i >= 0; i--) {
        if (this.pendingFrames[i].sceneTransitionId != null) this.pendingFrames.splice(i, 1)
      }
    }
    let sentCount = 0
    while (sentCount < this.pendingFrames.length) {
      if (!webSocket.send(this.pendingFrames[sentCount].payload)) break
      sentCount += 1
    }
    let reclaimedAudioBytes = 0
    for (let index = 0; index < sentCount; index++) reclaimedAudioBytes += this.pendingFrames[index].audioBytes
    this.pendingFrames.splice(0, sentCount)
    this.queuedAudioBytes = Math.max(this.queuedAudioBytes - reclaimedAudioBytes, 0)
    const sendFailed = this.pendingFrames.length !== 0
    if (sendFailed) {
      this.handleSocketDown(webSocket, 'Gemini rejected queued input after setup', generation, attemptId)
      webSocket.cancel()
      return
    }
    if (!this.isActiveSocket(webSocket, generation, attemptId)) return
    this.listener?.onStatus(`Connected to Gemini Live (${model})`)
    if (this.sceneTransitionsEnabled) {
      if (!this.isActiveSocket(webSocket, generation, attemptId)) return
      this.listener?.onSceneTransitionModeResolved?.(this.nonBlockingToolsDeclared)
    }
    if (resumed) {
      if (!this.isActiveSocket(webSocket, generation, attemptId)) return
      this.listener?.onSessionResumed?.()
    }
    for (const id of abandonedSceneCalls) {
      if (!this.isActiveSocket(webSocket, generation, attemptId)) return
      this.listener?.onSceneTransitionCancelled?.(id)
    }
    if (!this.isActiveSocket(webSocket, generation, attemptId)) return
    this.listener?.onSessionReady?.()
  }

  private handleServerMessage(webSocket: RealtimeSocket, text: string, generation: number, attemptId: number, model: string): void {
    // Socket identity plus attempt id rejects late frames from a detached candidate.
    if (!this.isActiveSocket(webSocket, generation, attemptId)) return
    try {
      const message = new JSONObject(text)
      const error = message.optJSONObject('error')
      if (error != null) {
        const reason = this.redactReason(error.optString('message', error.toString()))
        this.handleSocketDown(webSocket, `Gemini Live server error: ${reason}`, generation, attemptId)
        webSocket.cancel()
        return
      }
      const metadata = message.optJSONObject('usageMetadata')
      if (metadata != null) {
        this.pendingTurnUsage = parseGeminiLiveUsage(metadata, model)
      }
      if (message.has('setupComplete')) {
        this.markSetupComplete(webSocket, generation, attemptId, model)
      }
      if (!this.isActiveSocket(webSocket, generation, attemptId)) return
      const serverContent = message.optJSONObject('serverContent')
      if (serverContent != null) this.handleServerContent(serverContent)
      if (!this.isActiveSocket(webSocket, generation, attemptId)) return
      const update = message.optJSONObject('sessionResumptionUpdate')
      if (update != null) {
        const raw = update.optString('newHandle')
        const newHandle = raw.length !== 0 ? raw : null
        const resumable = update.optBoolean('resumable', false)
        if (resumable && newHandle != null) {
          this.resumptionHandle = newHandle
        } else if (!resumable) {
          // The handle chain can no longer be resumed: start fresh on the next reconnect.
          this.resumptionHandle = null
        }
      }
      if (!this.isActiveSocket(webSocket, generation, attemptId)) return
      if (this.sceneTransitionsEnabled) {
        this.handleSceneTransitionFrames(webSocket, message, generation, attemptId)
      }
      if (!this.isActiveSocket(webSocket, generation, attemptId)) return
      const goAway = message.optJSONObject('goAway')
      if (goAway != null) {
        const timeLeft = goAway.optString('timeLeft')
        this.listener?.onStatus(`Gemini session will close soon${ktIsNotBlank(timeLeft) ? `: ${timeLeft}` : ''}`)
      }
    } catch {
      if (this.isActiveSocket(webSocket, generation, attemptId)) {
        this.listener?.onError('Gemini Live sent an unreadable voice event. Please try again.')
      }
    }
  }

  /** toolCall / toolCallCancellation frames -> listener events. (GeminiLiveClient.kt:874) */
  private handleSceneTransitionFrames(webSocket: RealtimeSocket, message: JSONObject, generation: number, attemptId: number): void {
    const rawToolCall = message.optJSONObject('toolCall')
    if (rawToolCall != null) {
      const proposals: SceneTransitionProposal[] = SceneTransitionProtocol.parseToolCall(message)
      const recognizedIds = new Set(proposals.map((it) => it.id))
      for (const p of proposals) this.pendingSceneTransitionCalls.set(p.id, p.name)
      // Unrecognized calls in the same frame still need an answer.
      const calls = rawToolCall.optJSONArray('functionCalls')
      if (calls != null) {
        for (let index = 0; index < calls.length(); index++) {
          const call = calls.optJSONObject(index)
          if (call == null) continue
          const id = ktTrim(call.optString('id'))
          if (id.length === 0 || recognizedIds.has(id)) continue
          const name = ktTrim(call.optString('name'))
          this.sendOrQueue(
            SceneTransitionProtocol.buildToolResponse(id, name, SceneTransitionOutcome.EXPIRED_UNANSWERED, this.nonBlockingToolsDeclared),
            0,
            id,
          )
        }
      }
      for (const proposal of proposals) {
        if (!this.isActiveSocket(webSocket, generation, attemptId)) return
        const target = this.listener
        if (target == null) {
          this.runBlockingDecline(proposal.id)
        } else {
          target.onSceneTransitionProposed?.(proposal)
        }
      }
    }
    const cancelled = SceneTransitionProtocol.parseToolCallCancellation(message)
    if (cancelled.length === 0) return
    for (const id of cancelled) this.pendingSceneTransitionCalls.delete(id)
    for (const id of cancelled) {
      if (!this.isActiveSocket(webSocket, generation, attemptId)) return
      this.listener?.onSceneTransitionCancelled?.(id)
    }
  }

  /** Decline path used when there is no listener to route a proposal to. */
  private runBlockingDecline(id: string): void {
    const pending = this.pendingSceneTransitionCalls.get(id)
    this.pendingSceneTransitionCalls.delete(id)
    const name = pending ?? SceneTransitionProtocol.TOOL_NAME
    this.sendOrQueue(
      SceneTransitionProtocol.buildToolResponse(id, name, SceneTransitionOutcome.EXPIRED_UNANSWERED, this.nonBlockingToolsDeclared),
      0,
      id,
    )
  }

  private isActiveSocket(socket: RealtimeSocket, generation: number, attemptId: number): boolean {
    return !this.closed && generation === this.connectGeneration && this.activeAttemptId === attemptId &&
      this.webSocket === socket
  }

  private handleServerContent(content: JSONObject): void {
    const interrupted = content.optBoolean('interrupted', false)

    const input = content.optJSONObject('inputTranscription')
    if (input != null) this.userTranscript.append(input.optString('text'))
    // An interruption event can carry the last output-transcription fragment. Keep it.
    const output = content.optJSONObject('outputTranscription')
    const fragment = output?.optString('text') ?? ''
    if (output != null) this.assistantTranscript.append(fragment)
    if (fragment.length !== 0 && !this.disclaimerMuted && this.spokenThisTurn.length < DISCLAIMER_WATCH_CHARS) {
      this.spokenThisTurn += fragment
      if (SafetyDisclaimerFilter.isDisclaimerOnset(this.spokenThisTurn)) {
        this.disclaimerMuted = true
        this.listener?.onAudioInterrupted?.()
        this.listener?.onStatus('Gemini safety notice muted')
      }
    }

    const modelTurn = content.optJSONObject('modelTurn')
    const parts = modelTurn?.optJSONArray('parts') ?? null
    if (parts != null) {
      for (let index = 0; index < parts.length(); index++) {
        const part = parts.optJSONObject(index)
        if (part == null) continue
        if (!interrupted) this.handleModelPart(part)
      }
    }

    if (interrupted) {
      // Stop queued audio immediately, but retain transcript buffers until turnComplete.
      this.listener?.onAudioInterrupted?.()
      this.listener?.onStatus('Gemini response interrupted')
    }

    if (content.optBoolean('turnComplete', false)) {
      this.completeTurn()
    }
  }

  private handleModelPart(part: JSONObject): void {
    const inline = part.optJSONObject('inlineData')
    if (inline != null) {
      const mimeType = inline.optString('mimeType')
      const encoded = inline.optString('data')
      if (encoded.length !== 0 && (mimeType.length === 0 || mimeType.startsWith('audio/')) && !this.disclaimerMuted) {
        // Gemini native-audio output is already 24 kHz PCM16.
        this.listener?.onAudioReceived(base64Decode(encoded))
      }
    }
    const text = part.optString('text')
    if (text.length !== 0) this.fallbackAssistantText.append(text)
  }

  private completeTurn(): void {
    const user = this.userTranscript.take()
    const transcribedAssistant = this.assistantTranscript.take()
    this.spokenThisTurn = ''
    this.disclaimerMuted = false
    const fallback = this.fallbackAssistantText.take()
    const finalUsage = this.pendingTurnUsage
    this.pendingTurnUsage = null
    dispatchGeminiCompletedTurn(this.listener, user, transcribedAssistant.length === 0 ? fallback : transcribedAssistant, finalUsage)
  }

  private clearTurnBuffersLocked(): void {
    this.userTranscript.clear()
    this.assistantTranscript.clear()
    this.spokenThisTurn = ''
    this.disclaimerMuted = false
    this.fallbackAssistantText.clear()
    this.pendingTurnUsage = null
  }

  /** Never let a provider/socket error echo the API key back into the on-screen status. */
  private redactReason(reason: string): string {
    const withoutExactKey = this.apiKey.length !== 0 ? reason.split(this.apiKey).join('[redacted]') : reason
    return withoutExactKey.replace(KEY_QUERY_PARAM_RE, 'key=[redacted]').slice(0, 500)
  }
}

/**
 * Dispatches the real-time audio boundary before slower transcript consumers.
 * (GeminiLiveClient.kt:1054)
 */
export function dispatchGeminiCompletedTurn(
  listener: VoiceClientListener | null | undefined,
  userTranscript: string,
  assistantTranscript: string,
  usage: VoiceApiUsage | null,
): void {
  listener?.onTurnComplete()
  if (userTranscript.length !== 0) listener?.onTranscript('user', userTranscript, true)
  if (assistantTranscript.length !== 0) {
    listener?.onTranscript('patient', assistantTranscript, true)
  }
  if (usage != null) listener?.onUsage?.(usage)
}

/**
 * Convert Gemini's per-response usage into billable modality buckets. Int arithmetic wraps at
 * 32 bits like the JVM. (GeminiLiveClient.kt:1075)
 */
export function parseGeminiLiveUsage(metadata: JSONObject, model: string): VoiceApiUsage {
  const modalityCounts = (arrayName: string): readonly [number, number] => {
    const details = metadata.optJSONArray(arrayName)
    if (details == null) return [0, 0]
    let text = 0
    let audio = 0
    for (let index = 0; index < details.length(); index++) {
      const detail = details.optJSONObject(index)
      if (detail == null) continue
      const count = Math.max(detail.optInt('tokenCount', 0), 0)
      switch (detail.optString('modality').toUpperCase()) {
        case 'AUDIO': audio = (audio + count) | 0; break
        case 'TEXT': text = (text + count) | 0; break
      }
    }
    return [text, audio]
  }

  const prompt = modalityCounts('promptTokensDetails')
  const response = modalityCounts('responseTokensDetails')
  const cached = modalityCounts('cacheTokensDetails')
  // Tool-use prompt tokens bill at the input rates but are reported separately.
  const toolUse = modalityCounts('toolUsePromptTokensDetails')
  const promptTotal = Math.max(metadata.optInt('promptTokenCount', (prompt[0] + prompt[1]) | 0), 0)
  const responseTotal = Math.max(
    metadata.optInt('responseTokenCount', metadata.optInt('candidatesTokenCount', (response[0] + response[1]) | 0)),
    0,
  )
  const cachedTotal = Math.max(metadata.optInt('cachedContentTokenCount', (cached[0] + cached[1]) | 0), 0)
  const toolUseTotal = Math.max(metadata.optInt('toolUsePromptTokenCount', (toolUse[0] + toolUse[1]) | 0), 0)

  // Old/partial schemas may omit modality details: keep the provider total in the text bucket.
  const inputUnclassified = Math.max((((promptTotal - prompt[0]) | 0) - prompt[1]) | 0, 0)
  const outputUnclassified = Math.max((((responseTotal - response[0]) | 0) - response[1]) | 0, 0)
  const cachedUnclassified = Math.max((((cachedTotal - cached[0]) | 0) - cached[1]) | 0, 0)
  const toolUseUnclassified = Math.max((((toolUseTotal - toolUse[0]) | 0) - toolUse[1]) | 0, 0)

  // thoughtsTokenCount is billed on top unless totalTokenCount says it was already included.
  const rawThinking = Math.max(metadata.optInt('thoughtsTokenCount', 0), 0)
  const totalTokenCount = Math.max(metadata.optInt('totalTokenCount', 0), 0)
  let thinking: number
  if (totalTokenCount > 0) {
    const accountedWithoutThinking = (((promptTotal + responseTotal) | 0) + toolUseTotal) | 0
    thinking = Math.min(rawThinking, Math.max((totalTokenCount - accountedWithoutThinking) | 0, 0))
  } else {
    thinking = rawThinking
  }

  return voiceApiUsage({
    provider: 'gemini',
    model,
    // Tool-use prompt tokens fold into the ordinary input buckets by modality.
    inputTextTokens: (((((prompt[0] + inputUnclassified) | 0) + toolUse[0]) | 0) + toolUseUnclassified) | 0,
    inputAudioTokens: (prompt[1] + toolUse[1]) | 0,
    outputTextTokens: (response[0] + outputUnclassified) | 0,
    outputAudioTokens: response[1],
    cachedInputTextTokens: (cached[0] + cachedUnclassified) | 0,
    cachedInputAudioTokens: cached[1],
    thinkingTokens: thinking,
  })
}
