// Port of voice/Capabilities.kt — declared voice-backend capabilities and deterministic speed planning.

/** `data class VoiceBackendCapabilities` (Capabilities.kt:12). */
export interface VoiceBackendCapabilities {
  readonly backend: string
  readonly displayName: string
  readonly nativeSpeedMin: number | null
  readonly nativeSpeedMax: number | null
  readonly nativeSpeedTurnBoundaryOnly: boolean
  readonly accentControl: string
  readonly voiceControl: string
  readonly localSpeedBuffering: string
}

/** `val hasNativeSpeed get() = nativeSpeedMin != null && nativeSpeedMax != null` */
export const hasNativeSpeed = (c: VoiceBackendCapabilities): boolean => c.nativeSpeedMin != null && c.nativeSpeedMax != null

/** `data class SpeedPlan` (Capabilities.kt:25). */
export interface SpeedPlan {
  readonly requested: number
  readonly providerSpeed: number
  readonly localSpeed: number
  readonly bufferFullTurn: boolean
  readonly experimental: boolean
  readonly explanation: string
}

const BACKEND_CAPABILITIES: ReadonlyMap<string, VoiceBackendCapabilities> = new Map<string, VoiceBackendCapabilities>([
  ['openai', {
    backend: 'openai',
    displayName: 'OpenAI Realtime',
    nativeSpeedMin: 0.25,
    nativeSpeedMax: 1.5,
    nativeSpeedTurnBoundaryOnly: true,
    accentControl: 'prompt_or_custom_voice',
    voiceControl: 'built_in_or_custom_voice',
    localSpeedBuffering: 'residual_above_native_limit',
  }],
  ['gemini', {
    backend: 'gemini',
    displayName: 'Gemini Live',
    nativeSpeedMin: null,
    nativeSpeedMax: null,
    nativeSpeedTurnBoundaryOnly: false,
    accentControl: 'prompt_best_effort',
    voiceControl: 'prebuilt_voice',
    localSpeedBuffering: 'streaming_jitter_buffer',
  }],
  ['demo', {
    backend: 'demo',
    displayName: 'Typed demo',
    nativeSpeedMin: null,
    nativeSpeedMax: null,
    nativeSpeedTurnBoundaryOnly: false,
    accentControl: 'none',
    voiceControl: 'none',
    localSpeedBuffering: 'none',
  }],
  ['mock', {
    backend: 'mock',
    displayName: 'Mock',
    nativeSpeedMin: null,
    nativeSpeedMax: null,
    nativeSpeedTurnBoundaryOnly: false,
    accentControl: 'none',
    voiceControl: 'none',
    localSpeedBuffering: 'none',
  }],
])

let sttPausedDuringRouting = false

export const Capabilities = {
  BACKEND_CAPABILITIES,

  capabilitiesFor(backend: string): VoiceBackendCapabilities {
    return BACKEND_CAPABILITIES.get(backend) ?? BACKEND_CAPABILITIES.get('mock')!
  },

  /**
   * Split one learner-facing speed into provider and local components. OpenAI performs the
   * supported 0.25x-1.5x server-side and WSOLA supplies the residual; Gemini/demo stretch
   * locally; anything else has no live audio output. (Capabilities.kt:91)
   */
  planPlaybackSpeed(backend: string, requestedRaw: number): SpeedPlan {
    if (Number.isNaN(requestedRaw)) {
      return {
        requested: 1.0,
        providerSpeed: 1.0,
        localSpeed: 1.0,
        bufferFullTurn: false,
        experimental: false,
        explanation: 'Default speed due to NaN input',
      }
    }
    const requested = Math.min(2.5, Math.max(0.5, requestedRaw))
    const experimental = requested > 1.5
    const caps = Capabilities.capabilitiesFor(backend)

    if (backend === 'openai' && hasNativeSpeed(caps)) {
      const provider = Math.min(caps.nativeSpeedMax!, Math.max(caps.nativeSpeedMin!, requested))
      const local = requested / provider
      return {
        requested,
        providerSpeed: provider,
        localSpeed: local,
        bufferFullTurn: false,
        experimental,
        explanation: !experimental ? 'OpenAI native speed' : 'OpenAI 1.5x native speed plus experimental local residual',
      }
    }

    if (backend === 'gemini') {
      return {
        requested,
        providerSpeed: 1.0,
        localSpeed: requested,
        bufferFullTurn: false,
        experimental,
        explanation: 'Low-latency streaming local speed; Gemini has no native speed field',
      }
    }

    if (backend === 'demo') {
      return {
        requested,
        providerSpeed: 1.0,
        localSpeed: requested,
        bufferFullTurn: false,
        experimental,
        explanation: 'Demo backend local speed',
      }
    }

    return {
      requested,
      providerSpeed: 1.0,
      localSpeed: 1.0,
      bufferFullTurn: false,
      experimental,
      explanation: 'No live audio output',
    }
  },

  /**
   * `checkBluetoothSco(action)`: a SecurityException from the routing probe reads as "no SCO".
   * The browser has no SecurityException class; an error whose name is 'SecurityException' (or a
   * DOMException 'SecurityError'/'NotAllowedError', the web equivalents) maps to false, anything
   * else propagates like any other Kotlin exception.
   */
  checkBluetoothSco(action: () => boolean): boolean {
    try {
      return action()
    } catch (e) {
      const name = (e as { name?: string } | null)?.name
      if (name === 'SecurityException' || name === 'SecurityError' || name === 'NotAllowedError') return false
      throw e
    }
  },

  allocateAudioBuffer(minBufferSize: number, fallbackSize = 4096): Uint8Array {
    const size = minBufferSize <= 0 ? fallbackSize : minBufferSize
    return new Uint8Array(size)
  },

  onRoutingSwitchStarted(): void {
    sttPausedDuringRouting = true
  },

  onRoutingSwitchEnded(): void {
    sttPausedDuringRouting = false
  },

  isSttPausedDuringRouting(): boolean {
    return sttPausedDuringRouting
  },
}
