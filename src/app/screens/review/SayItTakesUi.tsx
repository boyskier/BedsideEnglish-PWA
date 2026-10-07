// Port of ui/screens/SayItTakesUi.kt (REVIEW_SAYIT.md §2.13): one shared kept-take player per
// screen and the "My recordings" disclosure of a phrase's playable takes.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useT } from '@/i18n'
import { IconButton, InlineDisclosure } from '@/ui/components'
import { SayItTakeLog, type SayItTake } from '@/domain/analysis/SayItTakeLog'
import { ModelSpeechControl, useSpeechPractice } from '@/app/screens/shared/speechPractice'
import './review.css'

export interface SavedTakePlayer {
  playingPath: string | null
  failedPath: string | null
  toggle(take: SayItTake, resolvedPath: string): void
  stop(): void
}

type LoadClip = (resolvedPath: string) => Promise<{ bytes: Uint8Array; mimeType: string } | null>

// @android rememberSavedTakePlayer
/** One player shared by every phrase card on a screen; released when the screen goes away. */
export function useSavedTakePlayer(load: LoadClip): SavedTakePlayer {
  const platform = useSpeechPractice()
  const player = useMemo(() => platform.createClipPlayer(), [platform])
  const [playingPath, setPlayingPath] = useState<string | null>(null)
  const [failedPath, setFailedPath] = useState<string | null>(null)
  const playingRef = useRef<string | null>(null)
  const generation = useRef(0)
  const mounted = useRef(true)
  const setPlaying = (p: string | null) => { playingRef.current = p; if (mounted.current) setPlayingPath(p) }

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      generation.current++
      try { player.release() } catch { /* runCatching */ }
      playingRef.current = null
    }
  }, [player])

  const stop = useCallback(() => {
    generation.current++
    try { player.stop() } catch { /* runCatching */ }
    setPlaying(null)
  }, [player]) // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = useCallback((take: SayItTake, resolvedPath: string) => {
    if (playingRef.current === take.path) {
      stop()
      return
    }
    // The model voice and the learner's own take must never play at once.
    ModelSpeechControl.stopSpeaking()
    try { player.stop() } catch { /* reset */ }
    const mine = ++generation.current
    if (mounted.current) setFailedPath(null)
    setPlaying(take.path)
    const fail = () => {
      if (mine !== generation.current) return
      setPlaying(null)
      if (mounted.current) setFailedPath(take.path)
    }
    load(resolvedPath).then((clip) => {
      if (mine !== generation.current) return
      if (clip == null) { fail(); return }
      player.play(clip.bytes, clip.mimeType, () => { if (mine === generation.current) setPlaying(null) }, fail)
    }, fail)
  }, [player, load, stop]) // eslint-disable-line react-hooks/exhaustive-deps

  return { playingPath, failedPath, toggle, stop }
}

/** Blank until an AI check has graded the take. */
function takeOutcomeMark(outcome: string): string | null {
  switch (outcome) {
    case 'COMFORTABLE': return '✓'
    case 'EFFORTFUL': case 'CRITICAL_MISMATCH': return '↻'
    default: return null
  }
}

/** DateTimeFormatter "MM/dd HH:mm" in the device zone; "—" when unknown. */
export function formatTakeTimestamp(epochMillis: number): string {
  if (epochMillis <= 0 || !Number.isFinite(epochMillis)) return '—'
  const d = new Date(epochMillis)
  if (Number.isNaN(d.getTime())) return '—'
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** "m:ss", at least one second. */
export function formatTakeDuration(durationMs: number): string {
  const seconds = Math.max(1, Math.trunc(durationMs / 1000))
  return `${Math.trunc(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

// @android SavedTakesSection
/** The learner's kept recordings for one phrase; takes whose audio is gone are not offered. */
export function SavedTakesSection({ takes, resolve, player, onDelete, saveKey }: {
  takes: readonly SayItTake[]
  resolve: (path: string) => Promise<string | null>
  player: SavedTakePlayer
  onDelete: (take: SayItTake) => void
  /** rememberSaveable scope for the disclosure (the phrase id). */
  saveKey: string
}) {
  const t = useT()
  const [playable, setPlayable] = useState<Array<[SayItTake, string]>>([])
  useEffect(() => {
    let cancelled = false
    void Promise.all(takes.map(async (take) => {
      const file = await resolve(take.path).catch(() => null)
      return file == null ? null : [take, file] as [SayItTake, string]
    })).then((rows) => { if (!cancelled) setPlayable(rows.filter((r): r is [SayItTake, string] => r != null)) })
    return () => { cancelled = true }
  }, [takes, resolve])
  if (playable.length === 0) return null

  return (
    <InlineDisclosure title={t('sayit.takes_show')} dense saveKey={`sayit-takes:${saveKey}`}>
      <div className="srs-stack" data-testid="saved-takes">
        {playable.map(([take, file]) => {
          const isPlaying = player.playingPath === take.path
          const mark = takeOutcomeMark(take.outcome)
          let text = formatTakeTimestamp(take.recordedAt)
          if (take.durationMs > 0) text += ` · ${formatTakeDuration(take.durationMs)}`
          if (mark != null) text += `  ${mark}`
          return (
            <div key={take.path} className="sayit-takes-row" data-testid="take-row" data-playing={String(isPlaying)}>
              <IconButton
                icon={isPlaying ? 'Stop' : 'PlayArrow'}
                contentDescription={t(isPlaying ? 'feedback.audio_stop' : 'feedback.audio_play')}
                tint="var(--color-primary)"
                onClick={() => player.toggle(take, file)}
              />
              <div className="srs-grow srs-stack">
                <span className={['type-label-medium', 'srs-muted', isPlaying ? 'srs-bold' : ''].filter(Boolean).join(' ')} data-testid="take-text">{text}</span>
                {player.failedPath === take.path && <span className="type-label-small srs-error">{t('feedback.audio_playback_failed')}</span>}
              </div>
              <IconButton
                icon="Delete"
                iconSize={18}
                contentDescription={t('sayit.take_delete')}
                tint="var(--color-on-surface-variant)"
                onClick={() => {
                  if (isPlaying) player.stop()
                  onDelete(take)
                }}
              />
            </div>
          )
        })}
        <span className="type-label-small srs-muted">{t('sayit.takes_note').replace('{n}', String(SayItTakeLog.MAX_PER_PHRASE))}</span>
      </div>
    </InlineDisclosure>
  )
}
