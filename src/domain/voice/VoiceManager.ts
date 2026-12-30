// Port of voice/VoiceManager.kt — owns one live session's transport client, microphone gate,
// patient playback clock, manual pause/resume, manual end-of-turn, reconnect loop, bounded
// shutdown drain and the Survival "Advanced Beta" proposal gate.
//
// Web adaptation (docs/VOICE_DESIGN.md §1–§6):
//  - AudioRecord/AudioTrack -> the injected [AudioIO] port (PCM16 mono chunks either way).
//  - CoroutineScope/Job/delay -> Promises + KtCoroutines.Job/delay with an injectable Scheduler.
//  - The provider client comes from an injected factory, so the offline MockVoiceClient path runs
//    with no network and no microphone (UX-PLAT-020).
// Not ported (documented in docs/DRIFT_LOG.md LIVE-PORT): the live-microphone character switch
// (switchCharacter / prewarmSceneSwitch — a new voice needs a fresh provider session). On a live
// backend a NEW_CHARACTER / RETURN_TO_PREVIOUS proposal is declined NOT_APPLICABLE before it can
// reach the learner; the offline demo adopts the character exactly like Android.
import { Job, delay as ktDelay, REAL_SCHEDULER, type Scheduler } from '@/domain/api/KtCoroutines'
import { isCancellation } from '@/domain/api/JvmExceptions'
import type { BrevityGuard } from '@/domain/analysis/FreeTalk'
import { AUDIO_PLAYBACK_SAMPLE_RATE, type AudioIO } from './AudioIO'
import { Capabilities, type SpeedPlan } from './Capabilities'
import { LearnerAudioStore } from './LearnerAudioStore'
import { pcm16MicLevel } from './MicLevel'
import {
  SceneTransitionGate, SceneTransitionOutcome, SceneTransitionProtocol, SceneTransitionType,
  sceneTransitionProposal, type SceneTransitionProposal,
} from './SceneTransition'
import type { VoiceApiUsage } from './VoiceApiUsage'
import { VoiceCatalog, type VoiceOption } from './VoiceCatalog'
import {
  MicrophoneState, VoiceClients, VoiceConnectionState, type VoiceClient, type VoiceClientListener,
} from './VoiceClient'
import { VoiceSessionSafety, defaultNanoClock, shouldStartLiveMicrophone } from './VoiceSessionSafety'
import { WsolaStretcher } from './WsolaStretcher'

/** Low enough for a quiet speaker, high enough to reject normal PCM room-floor noise. */
const MANUAL_TURN_SPEECH_LEVEL = 0.002
const PCM16_MONO_BYTES_PER_FRAME = 2
const AUDIO_STREAM_IDLE_GRACE_MILLIS = 200
const ORIGINAL_CHARACTER_KEY = ''
const MAX_TRACKED_SCENE_CHANGES = 6

export interface VoiceManagerCallbacks {
  onTranscript(role: string, text: string, isFinal: boolean, learnerPcm: Uint8Array | null): void
  onStatus(status: string): void
  onConnectionState?(state: VoiceConnectionState): void
  onMicrophoneState?(state: MicrophoneState): void
  onMicLevel?(level: number): void
  onAiTurnStarted?(): void
  onTurnComplete?(): void
  onUsage?(usage: VoiceApiUsage): void
  onSceneTransitionProposed?(proposal: SceneTransitionProposal): void
  onSceneTransitionCancelled?(id: string): void
  onSceneTransitionApplied?(proposal: SceneTransitionProposal): void
  onSceneTransitionRejected?(proposal: SceneTransitionProposal, outcome: SceneTransitionOutcome): void
  onSceneTransitionMode?(nonBlocking: boolean): void
  onSceneCharacterChanged?(role: string | null): void
}

export interface VoiceManagerOptions {
  apiKey: string
  isMock: boolean
  modelId: string
  systemPrompt: string
  provider?: string
  mode?: string
  caseId?: string
  caseJson?: string
  kickoffText?: string
  echoPrevention?: boolean
  captureLearnerTurns?: boolean
  sceneTransitionsEnabled?: boolean
  brevityGuard?: BrevityGuard | null
  callbacks: VoiceManagerCallbacks
  /** VoiceManager.newClient(): MockVoiceClient when no live mic, else the provider transport. */
  createClient(usesLiveMicrophone: boolean): VoiceClient
  audioIO: AudioIO
  scheduler?: Scheduler
  nowNanos?: () => number
  /** SystemClock.elapsedRealtime() */
  elapsedRealtimeMillis?: () => number
  /** Kotlin `FINAL_TRANSCRIPT_DRAIN_MILLIS` override (tests). */
  finalTranscriptDrainMillis?: number
  reconnectReadyTimeoutMillis?: number
}

export class VoiceManager implements VoiceClientListener {
  static readonly FINAL_TRANSCRIPT_DRAIN_MILLIS = 600
  static readonly RECONNECT_READY_TIMEOUT_MILLIS = 60_000
  static readonly MAX_RESUME_TURNS = 30

  readonly usesLiveMicrophone: boolean
  private readonly provider: string
  private readonly mode: string
  private readonly kickoffText: string
  private readonly echoPrevention: boolean
  private readonly captureLearnerTurns: boolean
  private readonly sceneTransitionsEnabled: boolean
  private readonly cb: VoiceManagerCallbacks
  private readonly audioIO: AudioIO
  private readonly scheduler: Scheduler
  private readonly nowNanos: () => number
  private readonly elapsedRealtime: () => number
  private readonly drainDefault: number
  private readonly reconnectReadyTimeout: number
  private readonly scope = new Job()

  private client: VoiceClient
  private readonly selectedVoice: VoiceOption
  private activeSystemPrompt: string
  private readonly activeVoice: VoiceOption
  private readonly stretcher = new WsolaStretcher(AUDIO_PLAYBACK_SAMPLE_RATE)
  private readonly sessionSafety: VoiceSessionSafety

  private shutdownStarted = false
  private manuallyPaused = false
  private pendingManualResume = false
  private learnerSpeechPending = false
  private playbackErrorReported = false
  private shutdownResolve!: () => void
  private readonly shutdownComplete = new Promise<void>((r) => { this.shutdownResolve = r })

  private acceptingMicChunks = false
  private acceptingPlayback = false
  private micHealthJob: Job | null = null
  private listeningStatusJob: Job | null = null
  private playbackCompletionJob: Job | null = null
  private reconnectJob: Job | null = null
  private estimatedPlaybackEndNanos = Number.NEGATIVE_INFINITY
  private providerTurnComplete = false
  private currentProviderSpeed = 1.0
  private pendingReconnectGate: { resolve: () => void; promise: Promise<void> } | null = null
  private resumedThisAttempt = false
  private readonly recentTurns: Array<readonly [string, string]> = []
  private mutedByUser = false
  private awayOnErrand = false
  private microphoneAvailable = false
  private microphoneInitializationComplete: boolean
  private providerReady = false
  private pendingLearnerTurnAudio: Uint8Array[] = []
  private pendingLearnerTurnBytes = 0
  /** Outbound mic chunks, forwarded strictly in capture order by one pump. */
  private outboundChain: Promise<void> = Promise.resolve()
  private outboundOpen = true

  private readonly sceneTransitionGate: SceneTransitionGate
  private currentCharacterKey = ORIGINAL_CHARACTER_KEY
  private learnerSpokeSinceProposal = false
  private readonly unchargedProposalIds = new Set<string>()
  private readonly appliedSceneChanges: SceneTransitionProposal[] = []
  private readonly brevityGuard: BrevityGuard | null

  constructor(private readonly opts: VoiceManagerOptions) {
    this.provider = opts.provider ?? 'gemini'
    this.mode = opts.mode ?? 'encounter'
    this.kickoffText = opts.kickoffText ?? ''
    this.echoPrevention = opts.echoPrevention ?? VoiceSessionSafety.DEFAULT_ECHO_PREVENTION
    this.captureLearnerTurns = opts.captureLearnerTurns ?? true
    this.sceneTransitionsEnabled = opts.sceneTransitionsEnabled ?? false
    this.brevityGuard = opts.brevityGuard ?? null
    this.cb = opts.callbacks
    this.audioIO = opts.audioIO
    this.scheduler = opts.scheduler ?? REAL_SCHEDULER
    this.nowNanos = opts.nowNanos ?? defaultNanoClock
    this.elapsedRealtime = opts.elapsedRealtimeMillis ?? (() => Math.floor(this.nowNanos() / 1_000_000))
    this.drainDefault = opts.finalTranscriptDrainMillis ?? VoiceManager.FINAL_TRANSCRIPT_DRAIN_MILLIS
    this.reconnectReadyTimeout = opts.reconnectReadyTimeoutMillis ?? VoiceManager.RECONNECT_READY_TIMEOUT_MILLIS
    this.sessionSafety = new VoiceSessionSafety(this.nowNanos)
    this.usesLiveMicrophone = shouldStartLiveMicrophone(opts.isMock, opts.apiKey)
    this.microphoneInitializationComplete = !this.usesLiveMicrophone
    this.client = this.newClient()
    // A Korean CPX station draws only from the calm Gemini voices (VoiceCatalog.GEMINI_CALM_VOICES).
    this.selectedVoice = VoiceCatalog.randomVoice(this.provider, VoiceCatalog.genderConstraintFor(this.mode, opts.caseJson ?? '{}'), undefined, this.mode)
    this.activeSystemPrompt = opts.systemPrompt
    this.activeVoice = this.selectedVoice
    this.sceneTransitionGate = this.usesLiveMicrophone
      ? new SceneTransitionGate()
      : new SceneTransitionGate({ maxProposals: 4, cooldownMillis: 5_000, leadInMillis: 0 })
  }

  private newClient(): VoiceClient {
    const c = this.opts.createClient(this.usesLiveMicrophone)
    c.setListener(this)
    if (this.sceneTransitionsEnabled) VoiceClients.enableSceneTransitions(c, true)
    return c
  }

  private delay(ms: number, job: Job | null = this.scope): Promise<void> {
    return ktDelay(ms, job, this.scheduler)
  }

  /** Launch a child job of the manager scope; failures never escape (SupervisorJob). */
  private launch(body: (job: Job) => Promise<void>): Job {
    const job = new Job(this.scope)
    const done = () => { this.completedJobs.add(job) }
    void body(job).then(done, done)
    return job
  }

  /**
   * Kotlin `Job.isActive` of a launched coroutine: false once its block has returned (VoiceManager.kt
   * :530 `micHealthJob?.isActive == true`, :948 `playbackCompletionJob?.isActive == true`, :1682
   * `reconnectJob?.takeIf { it.isActive }`). The ported `Job` only knows "cancelled", so completion
   * is tracked here; without it a finished reconnect loop blocked every later reconnect (UX-JRN-058).
   */
  private readonly completedJobs = new WeakSet<Job>()
  private running(job: Job | null): boolean {
    return job != null && job.isActive && !this.completedJobs.has(job)
  }

  planSpeed(requested: number): SpeedPlan {
    return Capabilities.planPlaybackSpeed(this.provider, requested)
  }

  setSpeed(speed: number): void {
    const plan = Capabilities.planPlaybackSpeed(this.provider, speed)
    this.currentProviderSpeed = plan.providerSpeed
    this.stretcher.setSpeed(plan.localSpeed)
    const target = this.client
    void VoiceClients.requestOutputSpeed(target, plan.providerSpeed).catch(() => {})
  }

  private sendOutbound(chunk: Uint8Array): void {
    if (!this.outboundOpen) return
    const target = () => this.client
    this.outboundChain = this.outboundChain.then(() => target().sendAudioChunk(chunk)).catch(() => {})
  }

  private onMicChunk = (chunk: Uint8Array): void => {
    if (!this.acceptingMicChunks) {
      this.cb.onMicLevel?.(0)
      return
    }
    const outbound = this.sessionSafety.prepareMicChunk(chunk, this.echoPrevention)
    const level = pcm16MicLevel(outbound)
    this.cb.onMicLevel?.(level)
    if (outbound === chunk && level >= MANUAL_TURN_SPEECH_LEVEL) this.learnerSpeechPending = true
    if (outbound === chunk && this.captureLearnerTurns) this.bufferLearnerTurnChunk(chunk)
    this.sendOutbound(outbound)
  }

  private onMicError = (message: string): void => {
    this.microphoneInitializationComplete = true
    this.updateMicGate({ microphoneAvailable: false })
    this.cb.onMicrophoneState?.(MicrophoneState.UNAVAILABLE)
    this.cb.onStatus(`Error: ${message}. Use Type instead while the voice connection stays open.`)
  }

  async start(): Promise<void> {
    if (this.shutdownStarted) return
    this.sessionSafety.startSession()
    this.acceptingPlayback = true
    this.microphoneInitializationComplete = !this.usesLiveMicrophone
    this.updateMicGate({ providerReady: false, microphoneAvailable: false })
    this.cb.onMicrophoneState?.(this.usesLiveMicrophone ? MicrophoneState.STARTING : MicrophoneState.OFF)
    this.cb.onConnectionState?.(VoiceConnectionState.CONNECTING)
    this.cb.onStatus('Connecting voice session...')
    await this.client.connect(this.activeSystemPrompt, this.opts.modelId, this.activeVoice.name)
    if (this.kickoffText.length !== 0) await VoiceClients.sendKickoffText(this.client, this.kickoffText)

    // Typed Demo and developer mock stay completely local: no microphone, no permission prompt.
    if (!this.usesLiveMicrophone) {
      this.updateMicGate({ microphoneAvailable: false })
      this.cb.onMicrophoneState?.(MicrophoneState.OFF)
      this.cb.onConnectionState?.(VoiceConnectionState.READY)
      this.cb.onStatus('Typed demo ready - microphone off')
      return
    }
    if (this.shutdownStarted) return
    this.outboundOpen = true
    const result = await this.audioIO.startRecording(this.onMicChunk, this.onMicError)
    if (result.ok) {
      this.microphoneInitializationComplete = true
      if (this.shutdownStarted) {
        this.audioIO.stopRecording()
        this.cb.onMicrophoneState?.(MicrophoneState.OFF)
        return
      }
      const canForward = this.updateMicGate({ microphoneAvailable: true })
      this.cb.onMicrophoneState?.(MicrophoneState.AVAILABLE)
      if (canForward) {
        this.startMicHealthCheck()
        if (this.kickoffText.length === 0) this.cb.onStatus('Listening')
      }
    } else {
      this.microphoneInitializationComplete = true
      this.updateMicGate({ microphoneAvailable: false })
      this.cb.onMicrophoneState?.(this.shutdownStarted ? MicrophoneState.OFF : MicrophoneState.UNAVAILABLE)
      this.cb.onStatus(`Error: Microphone could not start: ${result.error.message || result.error.name}. Use Type instead while the voice connection stays open.`)
    }
  }

  private startMicHealthCheck(): void {
    if (!this.acceptingMicChunks || this.running(this.micHealthJob)) return
    this.micHealthJob = this.launch(async (job) => {
      await this.delay(VoiceSessionSafety.MIC_WARNING_AFTER_MILLIS, job)
      if (this.acceptingMicChunks && this.sessionSafety.shouldEmitMicWarning() && !this.shutdownStarted) {
        this.cb.onStatus('Microphone warning: input stayed near zero for 12 seconds. Check microphone permission, input source, and volume.')
      }
    })
  }

  /** One typed learner turn (counts as a learner turn for the beta proposal corroboration). */
  async sendText(text: string): Promise<void> {
    if (text.trim().length !== 0) this.learnerSpokeSinceProposal = true
    await this.client.sendText(text)
  }

  /** Real mic mute: gates outbound audio without closing the socket. No-op without a live mic. */
  setMuted(muted: boolean): void {
    if (!this.usesLiveMicrophone) return
    if (this.updateMicGate({ mutedByUser: muted })) this.startMicHealthCheck()
  }

  /** End the current learner audio turn immediately instead of waiting for provider VAD. */
  async finishUserTurn(): Promise<boolean> {
    if (!this.usesLiveMicrophone || this.shutdownStarted || this.manuallyPaused || !this.providerReady || !this.learnerSpeechPending) {
      return false
    }
    this.learnerSpeechPending = false
    try {
      const sent = await VoiceClients.finishUserTurn(this.client)
      if (sent) this.cb.onStatus('Turn sent; waiting for the response')
      else this.learnerSpeechPending = true
      return sent
    } catch (error) {
      this.learnerSpeechPending = true
      throw error
    }
  }

  /** Cost-saving pause: release the microphone and close the provider connection. */
  async pause(): Promise<boolean> {
    if (!this.usesLiveMicrophone || this.shutdownStarted || this.manuallyPaused) return false
    this.manuallyPaused = true
    this.pendingManualResume = false
    this.reconnectJob?.cancel()
    this.reconnectJob = null
    this.pendingReconnectGate = null
    this.updateMicGate({ providerReady: false, microphoneAvailable: false })
    this.cb.onMicLevel?.(0)
    this.cb.onMicrophoneState?.(MicrophoneState.OFF)
    this.acceptingPlayback = false
    this.micHealthJob?.cancel()
    this.listeningStatusJob?.cancel()
    this.playbackCompletionJob?.cancel()
    this.playbackCompletionJob = null
    this.sessionSafety.markAiAudioInterrupted()
    this.learnerSpeechPending = false
    this.audioIO.stopRecording()
    // Audio captured before the pause must not leak into the fresh resumed socket.
    this.outboundOpen = false
    await this.outboundChain
    this.audioIO.stopPlayback()
    try { await this.client.close() } catch { /* runCatching */ }
    this.cb.onConnectionState?.(VoiceConnectionState.USER_PAUSED)
    this.cb.onStatus('Session paused; API connection closed')
    return true
  }

  /** Open a fresh provider session and restore recent transcript context before reopening input. */
  async resume(): Promise<boolean> {
    if (!this.usesLiveMicrophone || this.shutdownStarted || !this.manuallyPaused) return false
    this.manuallyPaused = false
    this.pendingManualResume = true
    this.acceptingPlayback = true
    this.microphoneInitializationComplete = false
    this.updateMicGate({ providerReady: false, microphoneAvailable: false })
    this.cb.onMicrophoneState?.(MicrophoneState.STARTING)
    this.cb.onConnectionState?.(VoiceConnectionState.CONNECTING)
    this.cb.onStatus('Resuming voice session...')
    const resumedClient = this.newClient()
    this.client = resumedClient
    try {
      await resumedClient.connect(this.activeSystemPrompt, this.opts.modelId, this.activeVoice.name)
      if (this.currentProviderSpeed !== 1.0) await VoiceClients.requestOutputSpeed(resumedClient, this.currentProviderSpeed)
      await this.restartMicrophoneAfterPause()
      return true
    } catch (error) {
      if (isCancellation(error)) throw error
      this.pendingManualResume = false
      this.manuallyPaused = true
      this.updateMicGate({ providerReady: false, microphoneAvailable: false })
      this.acceptingPlayback = false
      this.audioIO.stopRecording()
      try { await resumedClient.close() } catch { /* runCatching */ }
      this.cb.onMicrophoneState?.(MicrophoneState.OFF)
      this.cb.onConnectionState?.(VoiceConnectionState.USER_PAUSED)
      const e = error instanceof Error ? error : new Error(String(error))
      this.cb.onStatus(`Error: Could not resume voice session: ${e.message || e.name}`)
      return false
    }
  }

  private async restartMicrophoneAfterPause(): Promise<void> {
    if (this.shutdownStarted || this.manuallyPaused) return
    this.outboundOpen = true
    const result = await this.audioIO.startRecording(this.onMicChunk, this.onMicError)
    this.microphoneInitializationComplete = true
    if (result.ok) {
      if (this.shutdownStarted || this.manuallyPaused) {
        this.audioIO.stopRecording()
        this.cb.onMicrophoneState?.(MicrophoneState.OFF)
        return
      }
      const canForward = this.updateMicGate({ microphoneAvailable: true })
      this.cb.onMicrophoneState?.(MicrophoneState.AVAILABLE)
      if (canForward) this.startMicHealthCheck()
    } else {
      this.updateMicGate({ microphoneAvailable: false })
      this.cb.onMicrophoneState?.(MicrophoneState.UNAVAILABLE)
      this.cb.onStatus(`Error: Microphone could not restart: ${result.error.message || result.error.name}. Use Type instead while the voice connection stays open.`)
    }
  }

  private bufferLearnerTurnChunk(chunk: Uint8Array): void {
    const maxBytes = LearnerAudioStore.SAMPLE_RATE * 2 * LearnerAudioStore.MAX_TURN_SECONDS
    const remaining = maxBytes - this.pendingLearnerTurnBytes
    if (remaining <= 0) return
    const part = chunk.length <= remaining ? chunk : chunk.slice(0, remaining)
    this.pendingLearnerTurnAudio.push(part)
    this.pendingLearnerTurnBytes += part.length
  }

  private takeLearnerTurnAudio(): Uint8Array {
    const out = new Uint8Array(this.pendingLearnerTurnBytes)
    let offset = 0
    for (const part of this.pendingLearnerTurnAudio) { out.set(part, offset); offset += part.length }
    this.pendingLearnerTurnAudio = []
    this.pendingLearnerTurnBytes = 0
    return out
  }

  private updateMicGate(change: { providerReady?: boolean; microphoneAvailable?: boolean; mutedByUser?: boolean; awayOnErrand?: boolean }): boolean {
    if (change.providerReady !== undefined) this.providerReady = change.providerReady
    if (change.microphoneAvailable !== undefined) this.microphoneAvailable = change.microphoneAvailable
    if (change.mutedByUser !== undefined) this.mutedByUser = change.mutedByUser
    if (change.awayOnErrand !== undefined) this.awayOnErrand = change.awayOnErrand
    this.acceptingMicChunks = this.providerReady && this.microphoneAvailable && !this.mutedByUser && !this.awayOnErrand && !this.shutdownStarted
    if (!this.acceptingMicChunks) this.micHealthJob?.cancel()
    return this.acceptingMicChunks
  }

  /** Non-blocking stop: capture/playback close now, the transport closes without a drain. */
  stop(): void {
    if (this.beginShutdown()) void this.finishShutdown(0)
  }

  /** Stop capture, keep callbacks alive briefly so final transcripts drain, then close. */
  async stopAndDrain(drainMillis: number = this.drainDefault): Promise<void> {
    if (this.beginShutdown()) await this.finishShutdown(drainMillis)
    else await this.shutdownComplete
  }

  private beginShutdown(): boolean {
    if (this.shutdownStarted) return false
    this.shutdownStarted = true
    this.updateMicGate({ providerReady: false, microphoneAvailable: false })
    this.cb.onMicLevel?.(0)
    this.cb.onMicrophoneState?.(MicrophoneState.OFF)
    this.acceptingPlayback = false
    this.sessionSafety.stopSession()
    this.micHealthJob?.cancel()
    this.listeningStatusJob?.cancel()
    this.playbackCompletionJob?.cancel()
    this.reconnectJob?.cancel()
    this.outboundOpen = false
    this.cb.onStatus(this.usesLiveMicrophone ? 'Microphone stopped' : 'Closing typed demo...')
    try { this.audioIO.stopRecording() } catch (e) { this.cb.onStatus(`Error stopping microphone: ${(e as Error).message}`) }
    try { this.audioIO.stopPlayback() } catch (e) { this.cb.onStatus(`Error stopping playback: ${(e as Error).message}`) }
    return true
  }

  private async finishShutdown(drainMillis: number): Promise<void> {
    try {
      const bounded = Math.max(0, drainMillis)
      if (bounded > 0) {
        this.cb.onStatus('Draining final transcript...')
        await ktDelay(bounded, null, this.scheduler)
      }
      await this.outboundChain
      await this.client.close()
    } catch (error) {
      this.cb.onStatus(`Error closing voice session: ${(error as Error)?.message}`)
    } finally {
      this.cb.onStatus('Voice session closed')
      this.cb.onConnectionState?.(VoiceConnectionState.CLOSED)
      this.scope.cancel()
      this.shutdownResolve()
    }
  }

  // ── VoiceClientListener ──────────────────────────────────────────────────────────────────────

  onStatus(text: string): void { this.cb.onStatus(text) }

  onError(message: string): void { this.cb.onStatus(`Error: ${message}`) }

  onTranscript(role: string, text: string, isFinal: boolean): void {
    const learner = role === 'user' || role === 'doctor'
    if (isFinal && learner) this.learnerSpeechPending = false
    const learnerPcm = this.captureLearnerTurns && isFinal && learner ? this.takeLearnerTurnAudio() : null
    if (isFinal && text.trim().length !== 0) {
      this.recentTurns.push([role, text])
      while (this.recentTurns.length > VoiceManager.MAX_RESUME_TURNS) this.recentTurns.shift()
      if (learner) this.learnerSpokeSinceProposal = true
      if (this.usesLiveMicrophone && !learner && role !== SceneTransitionProtocol.NARRATOR_ROLE) {
        const note = this.brevityGuard?.onPartnerTurn(text) ?? null
        if (note != null) {
          const target = this.client
          void VoiceClients.seedHistory(target, [[SceneTransitionProtocol.NARRATOR_ROLE, note]]).catch(() => {})
        }
      }
    }
    this.cb.onTranscript(role, text, isFinal, learnerPcm)
  }

  onAudioReceived(pcmData: Uint8Array): void {
    if (!this.acceptingPlayback) return
    if (this.sessionSafety.markAiAudioStarted()) {
      this.learnerSpeechPending = false
      this.listeningStatusJob?.cancel()
      this.playbackCompletionJob?.cancel()
      this.playbackCompletionJob = null
      this.estimatedPlaybackEndNanos = this.nowNanos()
      this.providerTurnComplete = false
      this.cb.onAiTurnStarted?.()
      this.cb.onStatus(this.echoPrevention ? 'AI speaking - microphone echo guard active' : 'AI speaking - microphone open for interruption')
    }
    const stretched = this.stretcher.process(pcmData)
    if (stretched.length > 0 && this.acceptingPlayback && this.playPatientAudio(stretched)) this.noteQueuedPlayback(stretched.length)
  }

  onTurnComplete(): void {
    if (!this.acceptingPlayback) return
    if (!this.usesLiveMicrophone) {
      // Typed demo/mock has no audio clock to wait on: complete the turn immediately.
      this.cb.onTurnComplete?.()
      return
    }
    const remaining = this.stretcher.finish()
    if (remaining.length > 0 && this.acceptingPlayback && this.playPatientAudio(remaining)) this.noteQueuedPlayback(remaining.length)
    this.providerTurnComplete = true
    this.schedulePlaybackCompletion(true)
  }

  private noteQueuedPlayback(byteCount: number): void {
    const durationNanos = byteCount * 1_000_000_000 / (AUDIO_PLAYBACK_SAMPLE_RATE * PCM16_MONO_BYTES_PER_FRAME)
    const now = this.nowNanos()
    this.estimatedPlaybackEndNanos = Math.max(now, this.estimatedPlaybackEndNanos) + durationNanos
    this.schedulePlaybackCompletion()
  }

  private schedulePlaybackCompletion(restart = false): void {
    if (restart) {
      this.playbackCompletionJob?.cancel()
      this.playbackCompletionJob = null
    }
    if (this.running(this.playbackCompletionJob)) return
    this.playbackCompletionJob = this.launch(async (job) => {
      while (this.acceptingPlayback && !this.shutdownStarted && job.isActive) {
        const waitNanos = this.estimatedPlaybackEndNanos === Number.NEGATIVE_INFINITY
          ? 0
          : this.estimatedPlaybackEndNanos + (this.providerTurnComplete ? 0 : AUDIO_STREAM_IDLE_GRACE_MILLIS * 1_000_000) - this.nowNanos()
        if (waitNanos > 0) {
          await this.delay(Math.ceil(waitNanos / 1_000_000), job)
          continue
        }
        this.finishAudibleTurn()
        return
      }
    })
  }

  private finishAudibleTurn(): void {
    const turnToken = this.sessionSafety.markAiTurnCompleteIfActive()
    if (turnToken == null) return
    this.cb.onTurnComplete?.()
    this.listeningStatusJob?.cancel()
    if (!this.echoPrevention) {
      this.cb.onStatus(this.listeningStatus('Listening - barge-in enabled'))
      return
    }
    this.cb.onStatus('AI turn complete - echo guard active for 250 ms')
    this.listeningStatusJob = this.launch(async (job) => {
      await this.delay(VoiceSessionSafety.ECHO_TAIL_MILLIS, job)
      if (this.sessionSafety.canAnnounceListening(turnToken) && !this.shutdownStarted) this.cb.onStatus(this.listeningStatus('Listening'))
    })
  }

  onUsage(usage: VoiceApiUsage): void { this.cb.onUsage?.(usage) }

  onSessionReady(): void {
    if (this.shutdownStarted || this.manuallyPaused) return
    if (this.pendingManualResume) {
      this.pendingManualResume = false
      const resumedClient = this.client
      void (async () => {
        const recap = this.sceneRecap()
        const seedTurns: Array<readonly [string, string]> = recap.length === 0
          ? [...this.recentTurns] : [...this.recentTurns, [SceneTransitionProtocol.NARRATOR_ROLE, recap]]
        if (seedTurns.length > 0) { try { await VoiceClients.seedHistory(resumedClient, seedTurns) } catch { /* runCatching */ } }
        if (this.shutdownStarted || this.manuallyPaused || this.client !== resumedClient) return
        this.cb.onConnectionState?.(VoiceConnectionState.READY)
        if (this.updateMicGate({ providerReady: true })) this.startMicHealthCheck()
        this.cb.onStatus(this.listeningStatus('Resumed; you can keep talking'))
      })()
      return
    }
    this.cb.onConnectionState?.(VoiceConnectionState.READY)
    if (this.updateMicGate({ providerReady: true })) this.startMicHealthCheck()
    this.sceneTransitionGate.markSessionStart(this.elapsedRealtime())
    const gate = this.pendingReconnectGate
    this.pendingReconnectGate = null
    if (gate != null) {
      gate.resolve()
      this.cb.onStatus(!this.microphoneInitializationComplete ? 'Reconnected; starting microphone…' : this.listeningStatus('Reconnected — you can keep talking'))
      if (!this.resumedThisAttempt) {
        const recap = this.sceneRecap()
        const seedTurns: Array<readonly [string, string]> = recap.length === 0
          ? [...this.recentTurns] : [...this.recentTurns, [SceneTransitionProtocol.NARRATOR_ROLE, recap]]
        if (seedTurns.length > 0) void VoiceClients.seedHistory(this.client, seedTurns).catch(() => {})
      }
    } else {
      this.cb.onStatus(!this.microphoneInitializationComplete ? 'Voice connected; starting microphone…' : this.listeningStatus('Listening'))
    }
  }

  onSessionResumed(): void { this.resumedThisAttempt = true }

  private playPatientAudio(pcm: Uint8Array): boolean {
    const result = this.audioIO.playAudio(pcm)
    if (result.ok) {
      this.playbackErrorReported = false
      return true
    }
    if (!this.playbackErrorReported) {
      this.playbackErrorReported = true
      this.cb.onStatus(`Error: Patient audio playback failed: ${result.error.message || result.error.name}`)
    }
    return false
  }

  onAudioInterrupted(): void {
    if (!this.acceptingPlayback) return
    this.listeningStatusJob?.cancel()
    this.playbackCompletionJob?.cancel()
    this.playbackCompletionJob = null
    this.estimatedPlaybackEndNanos = Number.NEGATIVE_INFINITY
    this.providerTurnComplete = false
    this.sessionSafety.markAiAudioInterrupted()
    this.stretcher.reset()
    if (this.acceptingPlayback) this.audioIO.clearPlaybackQueue()
    this.cb.onStatus(this.listeningStatus('AI audio interrupted - listening'))
  }

  private listeningStatus(healthyStatus: string): string {
    if (!this.usesLiveMicrophone) return 'Typed demo ready - microphone off'
    if (!this.microphoneInitializationComplete) return 'Voice connected; starting microphone…'
    if (this.microphoneAvailable) return healthyStatus
    return 'Error: Voice connected, but the microphone is unavailable. Use Type instead.'
  }

  /**
   * Unexpected transport loss: gate the mic, report RECONNECTING, and retry connect with
   * exponential backoff, waiting for the provider's own readiness signal each attempt. Never
   * resends the kickoff. All attempts failing leaves the session (and transcript) as it was.
   */
  onConnectionLost(): void {
    if (this.shutdownStarted || this.manuallyPaused || !this.usesLiveMicrophone) return
    this.updateMicGate({ providerReady: false })
    this.cb.onConnectionState?.(VoiceConnectionState.RECONNECTING)
    if (this.running(this.reconnectJob)) return
    this.audioIO.clearPlaybackQueue()
    this.reconnectJob = this.launch(async (job) => {
      let delayMillis = VoiceSessionSafety.RECONNECT_BASE_DELAY_MILLIS
      for (let attempt = 1; attempt <= VoiceSessionSafety.RECONNECT_MAX_ATTEMPTS; attempt++) {
        if (this.shutdownStarted) return
        this.cb.onStatus(`Connection lost — your transcript is safe. Retrying… (attempt ${attempt} of ${VoiceSessionSafety.RECONNECT_MAX_ATTEMPTS})`)
        await this.delay(delayMillis, job)
        if (this.shutdownStarted) return
        let resolveGate!: () => void
        const gate = { promise: new Promise<void>((r) => { resolveGate = r }), resolve: () => resolveGate() }
        this.pendingReconnectGate = gate
        this.resumedThisAttempt = false
        let becameReady = false
        try {
          await this.client.connect(this.activeSystemPrompt, this.opts.modelId, this.activeVoice.name)
          becameReady = await Promise.race([
            gate.promise.then(() => true),
            this.delay(this.reconnectReadyTimeout, job).then(() => false),
          ])
        } catch (e) {
          if (isCancellation(e)) throw e
        } finally {
          if (this.pendingReconnectGate === gate) this.pendingReconnectGate = null
        }
        if (becameReady) return
        delayMillis = Math.min(delayMillis * 2, VoiceSessionSafety.RECONNECT_MAX_DELAY_MILLIS)
      }
      if (!this.shutdownStarted) {
        this.cb.onConnectionState?.(VoiceConnectionState.FAILED)
        this.cb.onStatus(`Couldn't reconnect after ${VoiceSessionSafety.RECONNECT_MAX_ATTEMPTS} attempts. Your transcript is saved — end the session to analyze what you have.`)
      }
    })
  }

  // ── Survival "Advanced Beta": scene transitions ─────────────────────────────────────────────

  onSceneTransitionProposed(proposal: SceneTransitionProposal): void {
    if (this.shutdownStarted) {
      this.reject(proposal, SceneTransitionOutcome.EXPIRED_UNANSWERED)
      return
    }
    const reason = SceneTransitionProtocol.rejectionReasonFor(proposal, this.currentCharacterKey !== ORIGINAL_CHARACTER_KEY)
    if (reason != null) {
      this.reject(proposal, SceneTransitionOutcome.NOT_APPLICABLE, reason)
      return
    }
    if (this.usesLiveMicrophone && proposal.type.requiresReconnect) {
      // PWA: the live character switch (fresh provider session with a new voice) is not ported.
      this.reject(proposal, SceneTransitionOutcome.NOT_APPLICABLE, 'A different person cannot join this conversation right now. Carry on with the current scene.')
      return
    }
    const learnerAsked = proposal.requestedByUser && this.learnerSpokeSinceProposal
    const admission = this.sceneTransitionGate.admit(proposal.type, this.elapsedRealtime(), learnerAsked)
    if (!admission.isAdmitted) {
      const note = learnerAsked
        ? 'The user did ask for this, but the scene has only just changed. Nothing is refused and nothing is used up — carry on, and if they still want it in a few seconds\' time, call this again with requested_by_user=true.'
        : admission.refusalOutcome.note
      this.reject(proposal, admission.refusalOutcome, note)
      return
    }
    if (learnerAsked) this.unchargedProposalIds.add(proposal.id)
    this.learnerSpokeSinceProposal = false
    this.cb.onSceneTransitionProposed?.(proposal)
  }

  private reject(proposal: SceneTransitionProposal, outcome: SceneTransitionOutcome, note = ''): void {
    void VoiceClients.respondToSceneTransition(this.client, proposal.id, outcome, note).catch(() => {})
    this.cb.onSceneTransitionRejected?.(proposal, outcome)
  }

  onSceneTransitionCancelled(id: string): void { this.cb.onSceneTransitionCancelled?.(id) }

  onSceneTransitionModeResolved(nonBlocking: boolean): void { this.cb.onSceneTransitionMode?.(nonBlocking) }

  async declineSceneTransition(proposal: SceneTransitionProposal, outcome: SceneTransitionOutcome): Promise<void> {
    const wasUncharged = this.unchargedProposalIds.delete(proposal.id)
    if (outcome === SceneTransitionOutcome.EXPIRED_UNANSWERED) this.sceneTransitionGate.refundUnanswered(proposal.type, wasUncharged)
    try { await VoiceClients.respondToSceneTransition(this.client, proposal.id, outcome) } catch { /* runCatching */ }
  }

  async beginSoloErrand(proposal: SceneTransitionProposal): Promise<void> {
    if (this.shutdownStarted) return
    try { await VoiceClients.respondToSceneTransition(this.client, proposal.id, SceneTransitionOutcome.ACCEPTED) } catch { /* runCatching */ }
    this.setAwayOnErrand(true)
  }

  private setAwayOnErrand(away: boolean): void {
    if (!this.usesLiveMicrophone) return
    if (this.updateMicGate({ awayOnErrand: away })) this.startMicHealthCheck()
  }

  canReturnToPreviousCharacter(): boolean {
    return this.sceneTransitionsEnabled && !this.shutdownStarted && this.currentCharacterKey !== ORIGINAL_CHARACTER_KEY
  }

  async returnToPreviousCharacter(): Promise<boolean> {
    if (!this.canReturnToPreviousCharacter()) return false
    const proposal = sceneTransitionProposal({ id: '', type: SceneTransitionType.RETURN_TO_PREVIOUS, title: '', description: '' })
    const stageDirection = SceneTransitionProtocol.stageDirectionFor(proposal)
    if (!this.usesLiveMicrophone) {
      this.adoptCharacter(proposal)
      try { await this.client.sendText(stageDirection) } catch { /* runCatching */ }
      this.cb.onSceneTransitionApplied?.(proposal)
      return true
    }
    return false
  }

  async acceptSceneTransition(proposal: SceneTransitionProposal): Promise<void> {
    if (this.shutdownStarted) return
    this.unchargedProposalIds.delete(proposal.id)
    this.setAwayOnErrand(false)
    try { await VoiceClients.respondToSceneTransition(this.client, proposal.id, SceneTransitionOutcome.ACCEPTED) } catch { /* runCatching */ }
    const stageDirection = SceneTransitionProtocol.stageDirectionFor(proposal)
    if (!proposal.type.requiresReconnect) {
      try { await this.client.sendText(stageDirection) } catch { /* runCatching */ }
      this.appliedSceneChanges.push(proposal)
      while (this.appliedSceneChanges.length > MAX_TRACKED_SCENE_CHANGES) this.appliedSceneChanges.shift()
      this.cb.onSceneTransitionApplied?.(proposal)
      return
    }
    if (!this.usesLiveMicrophone) {
      this.adoptCharacter(proposal)
      try { await this.client.sendText(stageDirection) } catch { /* runCatching */ }
      this.cb.onSceneTransitionApplied?.(proposal)
    }
  }

  private adoptCharacter(proposal: SceneTransitionProposal): void {
    const returning = proposal.type === SceneTransitionType.RETURN_TO_PREVIOUS
    const role = proposal.newCharacterRole.trim()
    this.currentCharacterKey = returning ? ORIGINAL_CHARACTER_KEY : (role.toLowerCase() || 'scene_character_1')
    this.appliedSceneChanges.length = 0
    this.cb.onSceneCharacterChanged?.(returning ? null : role)
  }

  private sceneRecap(): string {
    return SceneTransitionProtocol.sceneRecapFor([...this.appliedSceneChanges])
  }
}
