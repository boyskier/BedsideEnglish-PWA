// A compact listen → record → AI-check panel for one target sentence, used by the feedback redo
// loop, shadowing and blind-audio retries. It follows PronunciationAttemptPanel's flow and copy
// (PronunciationPracticeUi.kt:274, LABS_DEBRIEF.md) but is NOT the full port (no level meter,
// no attempt playback, no audio-quality gate, no quota-specific failure copy), so it carries no
// @android marker; the LAB port owns the faithful PronunciationAttemptPanel.
import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { Button, OutlinedButton } from '@/ui/components'
import { useT } from '@/i18n'
import type { AudioIO } from '@/domain/voice/AudioIO'
import type { SpeakingJudgment } from '@/domain/analysis/SpeakingAttemptJudge'
import './shared.css'

/** Microphone capture for attempts (BrowserAudioIO in the app; tests inject a fake). */
export const AttemptAudioContext = createContext<(() => AudioIO) | null>(null)

type Phase = 'IDLE' | 'RECORDING' | 'RECORDED' | 'JUDGING'

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
  let o = 0
  for (const c of chunks) { out.set(c, o); o += c.length }
  return out
}

export function AttemptPanel({ targetText, ttsReady, onSpeakTarget, judge, onVerdict }: {
  targetText: string
  ttsReady: boolean
  onSpeakTarget: () => void
  judge: ((pcm: Uint8Array) => Promise<SpeakingJudgment | null>) | null
  onVerdict?: (verdict: SpeakingJudgment) => void
}) {
  const t = useT()
  const audioFactory = useContext(AttemptAudioContext)
  const [phase, setPhase] = useState<Phase>('IDLE')
  const [micError, setMicError] = useState<string | null>(null)
  const [judgment, setJudgment] = useState<SpeakingJudgment | null>(null)
  const [judgeFailed, setJudgeFailed] = useState(false)
  const io = useRef<AudioIO | null>(null)
  const chunks = useRef<Uint8Array[]>([])
  const attempt = useRef<Uint8Array | null>(null)

  useEffect(() => () => io.current?.stopRecording(), [])
  useEffect(() => { setPhase('IDLE'); setJudgment(null); setJudgeFailed(false); attempt.current = null }, [targetText])

  const start = async () => {
    setMicError(null)
    const audio = audioFactory?.() ?? null
    if (audio == null) { setMicError(t('pron.mic_failed')); return }
    io.current = audio
    chunks.current = []
    const started = await audio.startRecording((c) => { chunks.current.push(c) }, () => setMicError(t('pron.mic_failed')))
    if (started.ok) setPhase('RECORDING')
    else { setPhase('IDLE'); setMicError(t('pron.mic_failed')) }
  }
  const stop = () => {
    io.current?.stopRecording()
    attempt.current = concat(chunks.current)
    setJudgment(null)
    setJudgeFailed(false)
    setPhase('RECORDED')
  }
  const check = async () => {
    const pcm = attempt.current
    if (judge == null || pcm == null) return
    setPhase('JUDGING')
    let result: SpeakingJudgment | null = null
    try { result = await judge(pcm) } catch { result = null }
    setJudgment(result)
    setJudgeFailed(result == null)
    setPhase('RECORDED')
    if (result != null) onVerdict?.(result)
  }
  const outcomeLabel = (j: SpeakingJudgment) => {
    switch (j.outcome) {
      case 'COMFORTABLE': return t('pron.outcome_comfortable')
      case 'EFFORTFUL': return t('pron.outcome_effortful')
      case 'CRITICAL_MISMATCH': return t('pron.outcome_critical')
      default: return t('pron.outcome_unassessable')
    }
  }

  return (
    <div className="shared-attempt" data-testid="attempt-panel">
      <div className="shared-row shared-gap-8 shared-wrap">
        <OutlinedButton icon="PlayArrow" disabled={!ttsReady} onClick={onSpeakTarget}>{t('pron.listen_target')}</OutlinedButton>
        {phase === 'RECORDING'
          ? <Button variant="danger" icon="Stop" onClick={stop}>{t('pron.stop')}</Button>
          : <OutlinedButton icon="Mic" disabled={phase === 'JUDGING'} onClick={() => { void start() }}>{t(phase === 'RECORDED' ? 'pron.re_record' : 'pron.record')}</OutlinedButton>}
      </div>
      {micError != null && <p className="type-label-small shared-error">{micError}</p>}
      {phase === 'RECORDING' && <p className="type-label-small shared-muted">{t('pron.recording_hint')}</p>}
      {phase === 'RECORDED' && (judge != null
        ? <Button onClick={() => { void check() }}>{t('pron.check_ai')}</Button>
        : <p className="type-label-small shared-muted">{t('pron.judge_unavailable')}</p>)}
      {phase === 'JUDGING' && <p className="type-label-small">{t('pron.judging')}</p>}
      {judgeFailed && <p className="type-label-small shared-error">{t('pron.judge_failed')}</p>}
      {judgment != null && (
        <div className="shared-verdict" data-testid="attempt-verdict">
          <p className="type-title-small shared-bold">{judgment.pass ? `✓ ${outcomeLabel(judgment)}` : `↻ ${outcomeLabel(judgment)}`}</p>
          {judgment.feedback.trim() !== '' && <p className="type-body-small">{judgment.feedback}</p>}
        </div>
      )}
    </div>
  )
}
