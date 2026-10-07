// The live-session mic control's visual mechanics (MainActivity.kt ActiveSessionView mic bar,
// L2371–2440), extracted as a primitive for the live-session screen:
//  - 56dp circle; DangerRedStrong when the mic is enabled and unmuted, onSurfaceVariant otherwise;
//  - while listening for the learner's turn: a pulsing ring (scale 1→1.35, alpha 0.35→0, 1200ms
//    linear, restart) — under reduced motion a static 2dp ring at 40% instead (UX-DS-013);
//  - contentDescription "Mute microphone" / "Unmute microphone" (translation keys);
//  - the state text next to it ("Listening to you…" etc.) is rendered by the caller, so the
//    recording state is never color-only.
import { useReducedMotion, motionSpec, MotionDurations } from '../theme/Motion'
import { Icon } from '../icons/Icon'

export interface MicButtonProps {
  /** activeSession.voiceConnectionState == READY && microphoneState == AVAILABLE */
  enabled: boolean
  muted: boolean
  /** turnState == YOUR_TURN */
  listening: boolean
  onToggleMute: () => void
  /** `t` from LocalTranslate: resolves "Mute microphone" / "Unmute microphone". */
  t: (key: string) => string
}

export function MicButton({ enabled, muted, listening, onToggleMute, t }: MicButtonProps) {
  const reduced = useReducedMotion()
  const pulseMs = motionSpec(MotionDurations.micPulseMs, reduced)
  const active = enabled && !muted
  return (
    <span className="md-mic" data-listening={listening ? 'true' : 'false'}>
      {listening && (
        reduced
          ? <span className="md-mic__ring md-mic__ring--static" data-pulse="static" aria-hidden="true" />
          : <span className="md-mic__ring md-mic__ring--pulse" data-pulse="animated" style={{ animationDuration: `${pulseMs}ms` }} aria-hidden="true" />
      )}
      <button
        type="button"
        className={['md-mic__button', active ? 'md-mic__button--active' : 'md-mic__button--inactive'].join(' ')}
        aria-label={muted ? t('Unmute microphone') : t('Mute microphone')}
        disabled={!enabled}
        onClick={onToggleMute}
      >
        <Icon name={muted ? 'MicOff' : 'Mic'} contentDescription={null} />
      </button>
    </span>
  )
}
