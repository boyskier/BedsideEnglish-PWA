// Port of ui/screens/PronunciationPracticeUi.kt (specified in LABS_DEBRIEF.md; used by
// REVIEW_SAYIT.md §2.6/§2.7/§2.11 and the Feedback redo panel): the perception discrimination
// quiz and the listen → record → replay → AI-check attempt panel. Built here by the SRS port
// before the LAB/FB ports land; a later merge dedupes any second copy.
import { useEffect, useMemo, useRef, useState } from 'react'
import { useT } from '@/i18n'
import { Button, LinearProgressIndicator, OutlinedButton, Surface } from '@/ui/components'
import { AttemptRecorder, ATTEMPT_SAMPLE_RATE } from '@/domain/voice/AttemptRecorder'
import { AudioEffects } from '@/domain/voice/AudioEffects'
import { PhraseBlanks } from '@/domain/analysis/PhraseBlanks'
import { PronunciationAudioQualityAnalyzer, type PronunciationAudioQuality } from '@/domain/analysis/PronunciationAudioQuality'
import { SpeakingAttemptJudge, type SpeakingJudgment } from '@/domain/analysis/SpeakingAttemptJudge'
import { isGeminiQuotaError } from '@/domain/api/GeminiService'
import { equalsIgnoreCase } from '@/domain/api/KtStrings'
import { ModelSpeechControl, useSpeechPractice, type PcmPlayback } from './speechPractice'
import './shared.css'

// @android PerceptionDiscriminationQuiz
/**
 * Perception-first quiz: one hidden word of a minimal pair is spoken; three correct in a row
 * unlocks production.
 */
export function PerceptionDiscriminationQuiz({ pair, ttsReady, onSpeak, onPassed }: {
  pair: readonly [string, string]
  ttsReady: boolean
  onSpeak: (word: string) => void
  onPassed: () => void
}) {
  const t = useT()
  const platform = useSpeechPractice()
  const [state, setState] = useState<{ pairKey: string; spokenWord: string | null; streak: number; lastCorrect: boolean | null }>(
    { pairKey: pair.join('|'), spokenWord: null, streak: 0, lastCorrect: null })
  // remember(pair): a new pair starts over.
  const s = state.pairKey === pair.join('|') ? state : { pairKey: pair.join('|'), spokenWord: null, streak: 0, lastCorrect: null }

  const playRandom = () => {
    const word = platform.random() < 0.5 ? pair[0] : pair[1]
    setState({ ...s, spokenWord: word, lastCorrect: null })
    onSpeak(word)
  }
  const choose = (option: string) => {
    const correct = s.spokenWord != null && equalsIgnoreCase(option, s.spokenWord)
    if (correct) {
      const streak = s.streak + 1
      setState({ ...s, lastCorrect: true, streak, spokenWord: null })
      if (streak >= 3) onPassed()
    } else {
      setState({ ...s, lastCorrect: false, streak: 0, spokenWord: null })
    }
  }

  return (
    <div className="shared-stack shared-stack--8" data-testid="discrimination-quiz">
      <span className="type-label-large shared-bold">{t('pron.discern_title')}</span>
      <span className="type-body-small shared-muted">{t('pron.discern_prompt')}</span>
      <div>
        <OutlinedButton icon="PlayArrow" disabled={!ttsReady} onClick={playRandom}>
          {s.spokenWord == null ? t('pron.discern_play') : t('pron.discern_replay')}
        </OutlinedButton>
      </div>
      {s.spokenWord != null && (
        <div className="shared-row shared-row--8">
          {[pair[0], pair[1]].map((option, i) => (
            <Button key={i} className="shared-grow" onClick={() => choose(option)}>{option}</Button>
          ))}
        </div>
      )}
      {s.lastCorrect != null && (
        <span className={['type-label-small', s.lastCorrect ? 'shared-primary' : 'shared-error'].join(' ')}>
          {s.lastCorrect ? t('pron.discern_correct') : t('pron.discern_wrong')}
        </span>
      )}
      <span className="type-label-small shared-muted">{t('pron.discern_progress').replace('{n}', String(Math.min(s.streak, 3)))}</span>
    </div>
  )
}

type AttemptPhase = 'IDLE' | 'RECORDING' | 'RECORDED' | 'JUDGING'

/** Peak mic level under which a recording in progress is treated as "nothing is reaching the app". */
const QUIET_MIC_LEVEL = 0.08

/** Shorter than this (0.5 s of 16 kHz PCM16) and a recording is not handed to take keepers. */
const MIN_KEEPABLE_PCM_BYTES = 16_000

/** Localized, actionable line for a recording the offline gate refused. */
function micQualityHintKey(quality: PronunciationAudioQuality): string | null {
  const R = PronunciationAudioQualityAnalyzer.Reason
  switch (quality.reasonCode) {
    case R.NO_AUDIO: case R.TOO_SHORT: return 'pron.quality_too_short'
    case R.TOO_QUIET: return 'pron.quality_too_quiet'
    case R.CLIPPED: return 'pron.quality_clipped'
    case R.BROADBAND_NOISE: case R.LOW_SNR: return 'pron.quality_noisy'
    case R.NO_SPEECH: return 'pron.quality_no_speech'
    default: return null
  }
}

export interface PronunciationAttemptPanelProps {
  targetText: string
  ttsReady: boolean
  onSpeakTarget: () => void
  /** null = no AI check available (the panel degrades to self-comparison). */
  judge: ((pcm: Uint8Array) => Promise<SpeakingJudgment | null>) | null
  onVerdict?: ((judgment: SpeakingJudgment) => void) | null
  /** Each finished recording (≥0.5 s), for callers that keep takes (Say It). */
  onAttemptRecorded?: ((pcm: Uint8Array) => void) | null
}

// @android PronunciationAttemptPanel
/** Listen → record → replay → (optionally) AI-check loop for one target sentence. */
export function PronunciationAttemptPanel({ targetText, ttsReady, onSpeakTarget, judge, onVerdict = null, onAttemptRecorded = null }: PronunciationAttemptPanelProps) {
  // remember(targetText): every per-attempt state resets when the target changes.
  return <AttemptPanelBody key={targetText} targetText={targetText} ttsReady={ttsReady} onSpeakTarget={onSpeakTarget} judge={judge} onVerdict={onVerdict} onAttemptRecorded={onAttemptRecorded} />
}

function AttemptPanelBody({ targetText, ttsReady, onSpeakTarget, judge, onVerdict, onAttemptRecorded }: PronunciationAttemptPanelProps) {
  const t = useT()
  const platform = useSpeechPractice()
  const recorder = useMemo(() => new AttemptRecorder(platform.createCapture()), [platform])
  const [phase, setPhase] = useState<AttemptPhase>('IDLE')
  const [attempt, setAttempt] = useState<Uint8Array | null>(null)
  const [judgment, setJudgment] = useState<SpeakingJudgment | null>(null)
  const [judgeFailed, setJudgeFailed] = useState(false)
  const [judgeFailReason, setJudgeFailReason] = useState<string | null>(null)
  const [micError, setMicError] = useState<string | null>(null)
  const [isPlayingAttempt, setIsPlayingAttempt] = useState(false)
  const [micLevel, setMicLevel] = useState(0)
  const [peakLevel, setPeakLevel] = useState(0)
  const [quality, setQuality] = useState<PronunciationAudioQuality | null>(null)
  const [hasMicPermission, setHasMicPermission] = useState(() => platform.micPermissionGranted())
  const playback = useRef<PcmPlayback | null>(null)
  const mounted = useRef(true)

  const stopAttemptPlayback = () => {
    try { playback.current?.stop() } catch { /* runCatching */ }
    playback.current = null
    setIsPlayingAttempt(false)
  }

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      recorder.cancel()
      try { playback.current?.stop() } catch { /* runCatching */ }
      playback.current = null
    }
  }, [recorder])

  const startRecording = async () => {
    stopAttemptPlayback()
    // The model phrase would otherwise be recorded instead of the learner.
    ModelSpeechControl.stopSpeaking()
    setJudgment(null)
    setJudgeFailed(false)
    setJudgeFailReason(null)
    setMicError(null)
    setQuality(null)
    setMicLevel(0)
    setPeakLevel(0)
    let error: string | null = null
    const started = await recorder.start(
      (level) => {
        if (!mounted.current) return
        setMicLevel(level)
        setPeakLevel((p) => (level > p ? level : p))
      },
      (message) => { error = message; if (mounted.current) setMicError(message) },
    )
    if (!mounted.current) return
    setPhase(started ? 'RECORDING' : 'IDLE')
    if (!started && error == null) setMicError(t('pron.mic_failed'))
  }

  const finishRecording = () => {
    const pcm = recorder.stop()
    setAttempt(pcm)
    setMicLevel(0)
    setPhase('RECORDED')
    if (pcm.length >= MIN_KEEPABLE_PCM_BYTES) onAttemptRecorded?.(pcm)
    // The verdict only drives a hint line, so it can land a frame later.
    setTimeout(() => { if (mounted.current) setQuality(PronunciationAudioQualityAnalyzer.analyze(pcm, ATTEMPT_SAMPLE_RATE)) }, 0)
  }

  const checkWithAi = async (recorded: Uint8Array) => {
    if (judge == null) return
    setPhase('JUDGING')
    setJudgeFailed(false)
    setJudgeFailReason(null)
    const payload = AudioEffects.normalizeForSpeech(recorded, ATTEMPT_SAMPLE_RATE)
    const result = await judge(payload)
    if (!mounted.current) return
    setJudgment(result)
    setJudgeFailed(result == null)
    setJudgeFailReason(result == null ? SpeakingAttemptJudge.lastFailureReason : null)
    setPhase('RECORDED')
    if (result != null) onVerdict?.(result)
  }

  const recorded = attempt
  const qualityHint = quality != null && !quality.accepted && !judgeFailed ? micQualityHintKey(quality) : null
  const outcomeLabel = (v: SpeakingJudgment) => {
    switch (v.outcome) {
      case 'COMFORTABLE': return t('pron.outcome_comfortable')
      case 'EFFORTFUL': return t('pron.outcome_effortful')
      case 'CRITICAL_MISMATCH': return t('pron.outcome_critical')
      default: return t('pron.outcome_unassessable')
    }
  }
  const verdictColor = (v: SpeakingJudgment) => {
    switch (v.outcome) {
      case 'COMFORTABLE': return 'color-mix(in srgb, var(--color-primary-container) 50%, transparent)'
      case 'CRITICAL_MISMATCH': return 'color-mix(in srgb, var(--color-error-container) 60%, transparent)'
      default: return 'color-mix(in srgb, var(--color-secondary-container) 60%, transparent)'
    }
  }
  const failText = () => {
    const quotaHit = isGeminiQuotaError(judgeFailReason)
    const recordingHint = quality != null && !quality.accepted ? micQualityHintKey(quality) : null
    if (quotaHit) return t('pron.judge_failed_quota')
    if (recordingHint != null) return t(recordingHint)
    return t('pron.judge_failed')
  }

  return (
    <div className="shared-stack shared-stack--8" data-testid="attempt-panel" data-phase={phase}>
      {PhraseBlanks.hasBlank(targetText) && <span className="type-label-small shared-muted">{t('pron.blank_hint')}</span>}
      <div className="shared-flow shared-flow--8">
        <OutlinedButton icon="PlayArrow" disabled={!ttsReady} onClick={onSpeakTarget}>{t('pron.listen_target')}</OutlinedButton>
        {phase === 'RECORDING' && <Button icon="Stop" onClick={finishRecording}>{t('pron.stop')}</Button>}
        {(phase === 'IDLE' || phase === 'RECORDED') && (
          <OutlinedButton
            icon="Mic"
            onClick={() => {
              if (hasMicPermission) void startRecording()
              else void platform.requestMicPermission().then((granted) => { if (mounted.current) setHasMicPermission(granted) })
            }}
          >
            {t(phase === 'RECORDED' ? 'pron.re_record' : 'pron.record')}
          </OutlinedButton>
        )}
      </div>

      {!hasMicPermission && phase === 'IDLE' && <span className="type-label-small shared-muted">{t('pron.mic_permission')}</span>}
      {micError != null && <span className="type-label-small shared-error">{micError}</span>}
      {phase === 'RECORDING' && (
        <>
          <span className="type-label-small shared-primary">{t('pron.recording_hint')}</span>
          <LinearProgressIndicator
            progress={Math.min(1, Math.max(0, micLevel))}
            ariaLabel={null}
            color={peakLevel < QUIET_MIC_LEVEL ? 'var(--color-error)' : 'var(--color-primary)'}
          />
          {peakLevel < QUIET_MIC_LEVEL && <span className="type-label-small shared-error">{t('pron.mic_silent')}</span>}
        </>
      )}

      {phase === 'RECORDED' && recorded != null && (
        <>
          <div className="shared-flow shared-flow--8">
            <OutlinedButton
              icon={isPlayingAttempt ? 'Stop' : 'PlayArrow'}
              onClick={() => {
                if (isPlayingAttempt) {
                  stopAttemptPlayback()
                } else {
                  stopAttemptPlayback()
                  const p = platform.playPcm(recorded, ATTEMPT_SAMPLE_RATE, () => { if (mounted.current) setIsPlayingAttempt(false) })
                  playback.current = p
                  setIsPlayingAttempt(p != null)
                }
              }}
            >
              {t('pron.play_attempt')}
            </OutlinedButton>
            {judge != null && <Button onClick={() => void checkWithAi(recorded)}>{t('pron.check_ai')}</Button>}
          </div>
          {qualityHint != null && <span className="type-label-small shared-error">{t(qualityHint)}</span>}
          {judge == null && <span className="type-label-small shared-muted">{t('pron.judge_unavailable')}</span>}
        </>
      )}

      {phase === 'JUDGING' && (
        <>
          <LinearProgressIndicator ariaLabel={t('pron.judging')} />
          <span className="type-label-small">{t('pron.judging')}</span>
        </>
      )}
      {judgeFailed && <span className="type-label-small shared-error" data-testid="judge-failed">{failText()}</span>}

      {judgment != null && (
        <Surface color={verdictColor(judgment)} shape={8} className="shared-verdict" role="status">
          <div className="shared-stack shared-stack--3">
            <span className="type-label-large shared-bold">{judgment.pass ? `✓ ${outcomeLabel(judgment)}` : `↻ ${outcomeLabel(judgment)}`}</span>
            {judgment.intendedText.trim() !== '' && (
              <>
                <span className="type-label-small">{t('pron.intended_label')}</span>
                <span className="type-body-medium">{judgment.intendedText}</span>
              </>
            )}
            {judgment.heardTranscript.trim() !== '' && (
              <>
                <span className="type-label-small">{t('pron.heard_label')}</span>
                <span className="type-body-medium shared-semibold">{`“${judgment.heardTranscript}”`}</span>
              </>
            )}
            {judgment.criticalDifferences.length > 0 && (
              <>
                <span className="type-label-medium shared-error shared-bold">{t('pron.critical_difference')}</span>
                {judgment.criticalDifferences.map((d, i) => (
                  <span key={i} className="type-body-small">{`• ${d.expected} → ${d.heard != null && d.heard.trim() !== '' ? d.heard : t('pron.not_heard')}`}</span>
                ))}
              </>
            )}
            {judgment.feedback.trim() !== '' && <span className="type-body-small">{judgment.feedback}</span>}
            {judgment.focusWords.length > 0 && (
              <span className="type-body-small shared-semibold">{`${t('pron.focus_words')} ${judgment.focusWords.join(', ')}`}</span>
            )}
            <span className="type-label-small shared-muted">
              {t(judgment.heardTranscript.trim() !== '' ? 'pron.blind_judge_principle' : 'pron.judge_principle')}
            </span>
          </div>
        </Surface>
      )}
    </div>
  )
}
