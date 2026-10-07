// Port of ui/screens/TranscriptAudioUi.kt PlayableTranscript and ui/SoapNoteText.kt SoapNoteText
// (FEEDBACK.md §2.7.5, §6 "SOAP formatting"). One shared player per list; tap plays/stops the
// learner's own clip; a 500 ms press (or right-click) copies the line (§8).
import { useEffect, useRef, useState } from 'react'
import { HorizontalDivider } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { useT } from '@/i18n'
import { SceneTransitionProtocol } from '@/domain/voice/SceneTransition'
import { annotateSoapNote } from '@/domain/ui/SoapNoteText'
import { formatClipDuration, type StoredTranscriptTurn } from './feedbackModel'
import { useClipLookups, useFeedbackPlatform, type ClipPlayer } from './FeedbackPlatform'

// @android SoapNoteText
/** SOAP text with every "Not elicited" in the error colour and bold. */
export function SoapNoteText({ note }: { note: string }) {
  return (
    <p className="fb-soap type-body-medium" data-testid="soap-note">
      {annotateSoapNote(note).map((seg, i) => seg.marked
        ? <strong key={i} className="fb-error" data-marker="not-elicited">{seg.text}</strong>
        : <span key={i}>{seg.text}</span>)}
    </p>
  )
}

// @android PlayableTranscript
export function PlayableTranscript({ turns, onCopied }: { turns: readonly StoredTranscriptTurn[]; onCopied: () => void }) {
  const t = useT()
  const platform = useFeedbackPlatform()
  useClipLookups(platform)
  const player = useRef<ClipPlayer | null>(null)
  const [playingIndex, setPlayingIndex] = useState<number | null>(null)
  const [playbackErrorIndex, setPlaybackErrorIndex] = useState<number | null>(null)
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const longPressed = useRef(false)

  useEffect(() => () => { player.current?.pause(); player.current = null }, [])

  const copy = (text: string) => {
    void platform.copyText(text).then(onCopied, () => {})
  }
  const toggle = (index: number, url: string | null) => {
    if (url == null) return
    const p = player.current ??= platform.createPlayer()
    if (playingIndex === index) {
      p.pause()
      setPlayingIndex(null)
      return
    }
    setPlaybackErrorIndex(null)
    p.pause()
    p.onended = () => setPlayingIndex(null)
    p.onerror = () => { setPlayingIndex(null); setPlaybackErrorIndex(index) }
    p.src = url
    setPlayingIndex(index)
    p.play().catch(() => { setPlayingIndex(null); setPlaybackErrorIndex(index) })
  }

  return (
    <div className="fb-col" data-testid="playable-transcript">
      {turns.map((turn, index) => {
        if (turn.role === SceneTransitionProtocol.NARRATOR_ROLE) {
          return (
            <div key={index} className="fb-col fb-gap-8">
              <p className="type-label-medium fb-italic fb-center fb-muted" data-role="narrator">{turn.text}</p>
              <HorizontalDivider />
            </div>
          )
        }
        const url = turn.role === 'doctor' && turn.learnerAudioPath != null ? platform.resolveClip(turn.learnerAudioPath) : null
        const hasAudio = turn.role === 'doctor' && url != null
        const hint = [
          ...(hasAudio && turn.learnerAudioDurationMs > 0 ? [formatClipDuration(turn.learnerAudioDurationMs), t('feedback.tap_to_play')] : []),
          t('feedback.hold_to_copy'),
        ].join(' · ')
        const playing = playingIndex === index
        return (
          <div key={index} className="fb-col fb-gap-8">
            <div
              className="fb-turn"
              role={hasAudio ? 'button' : undefined}
              tabIndex={0}
              data-testid={`turn-${index}`}
              onPointerDown={() => {
                longPressed.current = false
                pressTimer.current = setTimeout(() => { longPressed.current = true; copy(turn.text) }, platform.longPressMs)
              }}
              onPointerUp={() => { if (pressTimer.current) clearTimeout(pressTimer.current) }}
              onPointerLeave={() => { if (pressTimer.current) clearTimeout(pressTimer.current) }}
              onContextMenu={(e) => { e.preventDefault(); if (pressTimer.current) clearTimeout(pressTimer.current); if (!longPressed.current) copy(turn.text); longPressed.current = true }}
              onClick={() => { if (longPressed.current) { longPressed.current = false; return } if (hasAudio) toggle(index, url) }}
              onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && hasAudio) { e.preventDefault(); toggle(index, url) } }}
            >
              {hasAudio
                ? <Icon name={playing ? 'Stop' : 'PlayArrow'} contentDescription={playing ? t('feedback.audio_stop') : t('feedback.audio_play')} tint="var(--color-primary)" />
                : <span className="fb-spacer-24" aria-hidden="true" />}
              <div className="fb-grow fb-col fb-gap-2">
                <div className="fb-row">
                  <span className={`type-label-medium fb-bold ${turn.role === 'doctor' ? 'fb-primary' : 'fb-secondary'}`}>
                    {turn.role === 'doctor' ? t('feedback.transcript_you') : t('feedback.transcript_ai')}
                  </span>
                  <span className="type-label-small fb-muted fb-pre">{'  ' + hint}</span>
                </div>
                <p className="type-body-medium">{turn.text}</p>
                {turn.role === 'doctor' && !hasAudio && <p className="type-label-small fb-muted">{t('feedback.audio_unavailable')}</p>}
                {playbackErrorIndex === index && <p className="type-label-small fb-error" role="alert">{t('feedback.audio_playback_failed')}</p>}
              </div>
            </div>
            <HorizontalDivider />
          </div>
        )
      })}
    </div>
  )
}
