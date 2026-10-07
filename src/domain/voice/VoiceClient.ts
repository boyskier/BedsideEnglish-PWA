// Port of voice/VoiceClient.kt — the provider-neutral voice transport contract.
// `suspend fun` -> Promise-returning methods; interface default methods -> optional members plus
// the `voiceClientDefaults` / `listenerDefaults` helpers that reproduce Kotlin's default bodies.
import type { SceneTransitionOutcome, SceneTransitionProposal } from './SceneTransition'
import type { VoiceApiUsage } from './VoiceApiUsage'

/** Provider connection phase kept separate from human-readable status copy. (VoiceClient.kt:4) */
export const VoiceConnectionState = {
  CONNECTING: 'CONNECTING',
  READY: 'READY',
  USER_PAUSED: 'USER_PAUSED',
  RECONNECTING: 'RECONNECTING',
  FAILED: 'FAILED',
  CLOSED: 'CLOSED',
} as const
export type VoiceConnectionState = (typeof VoiceConnectionState)[keyof typeof VoiceConnectionState]
/** `VoiceConnectionState.entries` in declaration (ordinal) order. */
export const VoiceConnectionStateEntries: readonly VoiceConnectionState[] = [
  'CONNECTING', 'READY', 'USER_PAUSED', 'RECONNECTING', 'FAILED', 'CLOSED',
]

/** (VoiceClient.kt:6) */
export const MicrophoneState = {
  STARTING: 'STARTING',
  AVAILABLE: 'AVAILABLE',
  UNAVAILABLE: 'UNAVAILABLE',
  OFF: 'OFF',
} as const
export type MicrophoneState = (typeof MicrophoneState)[keyof typeof MicrophoneState]
export const MicrophoneStateEntries: readonly MicrophoneState[] = ['STARTING', 'AVAILABLE', 'UNAVAILABLE', 'OFF']

/**
 * (VoiceClient.kt:8) `voice` is the provider-specific prebuilt voice name — blank means the
 * provider's own default. The optional members are Kotlin interface methods with default bodies;
 * call them through [VoiceClients] so an implementation that omits one gets the Kotlin default.
 */
export interface VoiceClient {
  setListener(listener: VoiceClientListener): void
  connect(systemPrompt: string, model: string, voice: string): Promise<void>
  sendAudioChunk(pcmData: Uint8Array): Promise<void>
  sendText(text: string): Promise<void>
  close(): Promise<void>
  /** Default `false` (transports with no live audio turn, e.g. the offline mock). */
  finishUserTurn?(): Promise<boolean>
  /** Default no-op. */
  sendKickoffText?(text: string): Promise<void>
  /** Default no-op. */
  requestOutputSpeed?(speed: number): Promise<void>
  /** Default no-op. `turns` is (role, text) in chronological order. */
  seedHistory?(turns: ReadonlyArray<readonly [string, string]>): Promise<void>
  /** Default no-op. */
  enableSceneTransitions?(enabled: boolean): void
  /** Default no-op. `note` blank keeps the outcome's default note. */
  respondToSceneTransition?(id: string, outcome: SceneTransitionOutcome, note?: string): Promise<void>
}

/** Kotlin default-method dispatch for [VoiceClient]'s optional members. */
export const VoiceClients = {
  finishUserTurn: (c: VoiceClient): Promise<boolean> => (c.finishUserTurn ? c.finishUserTurn() : Promise.resolve(false)),
  sendKickoffText: (c: VoiceClient, text: string): Promise<void> =>
    (c.sendKickoffText ? c.sendKickoffText(text) : Promise.resolve()),
  requestOutputSpeed: (c: VoiceClient, speed: number): Promise<void> =>
    (c.requestOutputSpeed ? c.requestOutputSpeed(speed) : Promise.resolve()),
  seedHistory: (c: VoiceClient, turns: ReadonlyArray<readonly [string, string]>): Promise<void> =>
    (c.seedHistory ? c.seedHistory(turns) : Promise.resolve()),
  enableSceneTransitions: (c: VoiceClient, enabled: boolean): void => { c.enableSceneTransitions?.(enabled) },
  respondToSceneTransition: (c: VoiceClient, id: string, outcome: SceneTransitionOutcome, note = ''): Promise<void> =>
    (c.respondToSceneTransition ? c.respondToSceneTransition(id, outcome, note) : Promise.resolve()),
}

/** (VoiceClient.kt:92) Optional members default to no-ops, like the Kotlin interface. */
export interface VoiceClientListener {
  onStatus(text: string): void
  onError(message: string): void
  onTranscript(role: string, text: string, isFinal: boolean): void
  onAudioReceived(pcmData: Uint8Array): void
  /** Audible-turn boundary; must precede a completed assistant transcript from the same event. */
  onTurnComplete(): void
  onUsage?(usage: VoiceApiUsage): void
  onAudioInterrupted?(): void
  onConnectionLost?(): void
  onSessionReady?(): void
  onSessionResumed?(): void
  onSceneTransitionProposed?(proposal: SceneTransitionProposal): void
  onSceneTransitionCancelled?(id: string): void
  onSceneTransitionModeResolved?(nonBlocking: boolean): void
}
