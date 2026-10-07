// Port of ListeningLabScreen.kt:68-617 (inline Practice host, LAB-7 overlay retired).
import { useEffect, useMemo, useRef, useState } from 'react'
import type { MainViewModel } from '@/state/MainViewModel'
import type { ActiveSessionState } from '@/domain/ui/MainViewModelModels'
import { useFlow } from '@/state/useFlow'
import { ListeningDrillEngine, listeningAttemptToAnalysisMap } from '@/domain/analysis/ListeningDrillEngine'
import { PromptBuilder } from '@/domain/analysis/PromptBuilder'
import { WsolaStretcher } from '@/domain/voice/WsolaStretcher'
import type { PcmPlayback } from '@/app/screens/shared/speechPractice'
import { Button, CircularProgressIndicator, FilterChip, HorizontalDivider, IconButton, OutlinedButton } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { useListeningPlatform } from './ListeningPlatform'
import './lab.css'

interface Detail { key: string; label: string; answers: string[] }
interface Drill { id: string; category: string | null; difficulty: number; context: string; transcript: string; details: Detail[]; receptive_tags: string[]; accent_candidates: string[]; raw: Record<string, unknown> }
function str(v: unknown, fallback = ''): string { return typeof v === 'string' ? v : fallback }
function parseDrill(json: string): Drill {
  let raw: Record<string, unknown>
  try { const parsed: unknown = JSON.parse(json); raw = parsed != null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {} } catch { raw = {} }
  const details = Array.isArray(raw.details) ? raw.details.filter((v): v is Record<string, unknown> => v != null && typeof v === 'object' && !Array.isArray(v)).map((d) => ({
    key: str(d.key), label: str(d.label).trim() || str(d.key), answers: Array.isArray(d.answers) ? d.answers.map((a) => str(a)) : [],
  })) : []
  return {
    id: str(raw.id, 'unknown'), category: str(raw.category).trim() || null, difficulty: typeof raw.difficulty === 'number' ? raw.difficulty : 1,
    context: str(raw.context, 'Listen carefully.'), transcript: str(raw.transcript), details,
    receptive_tags: Array.isArray(raw.receptive_tags) ? raw.receptive_tags.map((v) => str(v)) : [],
    accent_candidates: Array.isArray(raw.accent_candidates) ? raw.accent_candidates.map((v) => str(v)).filter(Boolean) : [], raw,
  }
}

type Score = Map<string, unknown>
function resultRows(score: Score | null): Map<string, unknown>[] { const rows = score?.get('detail_results'); return Array.isArray(rows) ? rows as Map<string, unknown>[] : [] }

// @android ListeningLabScreen
export function ListeningLabScreen({ viewModel, activeSession, onBack }: { viewModel: MainViewModel; activeSession: ActiveSessionState; onBack: () => void }) {
  const platform = useListeningPlatform()
  const drill = useMemo(() => parseDrill(activeSession.caseJson), [activeSession.caseJson])
  const attempts = useFlow(viewModel.listeningAttempts)
  const geminiKey = useFlow(viewModel.geminiApiKey)
  const cloud = geminiKey.trim() !== ''
  const [ttsReady, setTtsReady] = useState(() => platform.ttsReady())
  useEffect(() => platform.onTtsReadyChange(() => setTtsReady(platform.ttsReady())), [platform])
  const accentChoices = drill.accent_candidates.length > 0 ? drill.accent_candidates : PromptBuilder.ACCENT_KEYS
  const [accent, setAccent] = useState(accentChoices[0] ?? 'us')
  const [gender, setGender] = useState('')
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [submitted, setSubmitted] = useState(false)
  const committing = useRef(false)
  const [score, setScore] = useState<Score | null>(null)
  const [replays, setReplays] = useState(0)
  const [cleanReplays, setCleanReplays] = useState(0)
  const [playedOnce, setPlayedOnce] = useState(false)
  const [repairs, setRepairs] = useState<string[]>([])
  const [attemptId, setAttemptId] = useState<number | null>(null)
  const [status, setStatus] = useState('')
  const [ratings, setRatings] = useState<(number | null)[]>([null, null, null])
  const [ratingsSaved, setRatingsSaved] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [synthesizing, setSynthesizing] = useState(false)
  const [playbackError, setPlaybackError] = useState(false)
  const clip = useRef<{ accent: string; gender: string; pcm: Uint8Array; rate: number; voice: string } | null>(null)
  const player = useRef<PcmPlayback | null>(null)
  const progress = ListeningDrillEngine.progressSummary(attempts.map(listeningAttemptToAnalysisMap))
  const resultByKey = new Map(resultRows(score).map((r) => [String(r.get('key') ?? ''), r]))

  useEffect(() => () => { platform.stopDevice(); player.current?.stop() }, [platform])
  const stop = () => { platform.stopDevice(); player.current?.stop(); player.current = null; setPlaying(false) }
  const device = (rate: number) => {
    if (!ttsReady || drill.transcript === '') return
    setPlaying(true)
    platform.speakDevice(drill.transcript, rate, () => setPlaying(false))
  }
  const playCloud = (pcm: Uint8Array, sampleRate: number, rate: number) => {
    let data = pcm
    if (rate !== 1) {
      try {
        const stretch = new WsolaStretcher(sampleRate)
        stretch.setSpeed(rate)
        const a = stretch.process(pcm); const b = stretch.finish()
        data = new Uint8Array(a.length + b.length); data.set(a); data.set(b, a.length)
      } catch { device(rate); return }
    }
    setPlaying(true)
    player.current = platform.playPcm(data, sampleRate, () => { player.current = null; setPlaying(false) })
    if (!player.current) { setPlaying(false); setPlaybackError(true) }
  }
  const speak = async (rate: number, nextRepairs = repairs, nextClean = cleanReplays) => {
    if (drill.transcript === '' || playing || synthesizing) return
    const nextReplays = playedOnce ? replays + 1 : replays
    setPlayedOnce(true); setReplays(nextReplays); setPlaybackError(false)
    if (attemptId != null) void viewModel.logListeningAssistance(attemptId, nextReplays, nextClean, 1, nextRepairs)
    if (!cloud) { device(rate); return }
    const cached = clip.current
    if (cached && cached.accent === accent && cached.gender === gender) { playCloud(cached.pcm, cached.rate, rate); return }
    setSynthesizing(true)
    try {
      const narration = await viewModel.synthesizeListeningNarration(drill.id, drill.transcript, accent, gender)
      if (!narration) { device(rate); return }
      clip.current = { accent, gender, pcm: narration.pcm, rate: narration.sampleRate, voice: narration.voiceName }
      playCloud(narration.pcm, narration.sampleRate, rate)
    } finally { setSynthesizing(false) }
  }
  const askRepeat = () => { const next = [...repairs, 'repeat']; setRepairs(next); void speak(1, next) }
  const askSlow = () => { const next = [...repairs, 'slow']; const clean = cleanReplays + 1; setRepairs(next); setCleanReplays(clean); void speak(.8, next, clean) }
  const commit = () => {
    if (submitted || committing.current) return
    const trimmed = Object.fromEntries(drill.details.map((d) => [d.key, (answers[d.key] ?? '').trim()]))
    if (Object.values(trimmed).every((v) => v === '')) { setStatus('Type what you heard before checking the transcript.'); return }
    const result = ListeningDrillEngine.scoreDetailRecall(drill.raw, trimmed)
    const answerText = drill.details.filter((d) => trimmed[d.key] !== '').map((d) => `${d.label}: ${trimmed[d.key]}`).join('; ')
    const mergedRepairs = [...new Set([...repairs, ...ListeningDrillEngine.detectRepairStrategies(answerText)].filter(Boolean))]
    setRepairs(mergedRepairs); setStatus(''); committing.current = true
    void viewModel.saveListeningAttempt({
      drillId: drill.id, category: drill.category, difficulty: drill.difficulty, skillTags: drill.receptive_tags,
      score: Number(result.get('details_correct') ?? 0), total: Number(result.get('details_total') ?? 0),
      replayCount: replays, cleanReplayCount: cleanReplays, repairStrategies: mergedRepairs,
      accent, voiceName: clip.current?.voice ?? null, provider: clip.current ? 'gemini' : null,
      audioSource: clip.current ? 'generated_tts' : 'device_tts',
      onSaved(id) {
        setAttemptId(id); setSubmitted(true); setScore(result)
        void viewModel.logListeningAssistance(id, replays, cleanReplays, 1, mergedRepairs)
      },
    })
  }
  const saveRatings = () => {
    if (attemptId == null) return
    void viewModel.saveListeningRatings(attemptId, ratings[0], ratings[1], ratings[2])
    setRatingsSaved(true)
  }
  const toggleRating = (i: number, value: number) => setRatings((current) => current.map((v, j) => i === j ? (v === value ? null : value) : v))

  return <section className="lab-screen lab-stack" data-testid="listening-lab">
    <header className="lab-header"><IconButton icon="ArrowBack" contentDescription="Back" onClick={onBack} />
      <h2 className="type-headline-small lab-primary">🎧 {drill.category ? drill.category[0].toUpperCase() + drill.category.slice(1) : 'Listening'} · Level {drill.difficulty}</h2></header>
    <p className="type-body-small lab-muted">Progress: {String(progress.get('details_correct'))}/{String(progress.get('details_total'))} exact details · {String(progress.get('first_pass_successes'))} first-pass clips · {String(progress.get('repair_count'))} repairs · next focus: {String(progress.get('weakest_tag') ?? '—')}</p>
    <div className="lab-context"><span className="type-label-medium">Context</span><p className="type-body-large">{drill.context}</p></div>
    {cloud && <div className="lab-pickers"><label>Accent<select aria-label="Accent" value={accent} disabled={submitted} onChange={(e) => { setAccent(e.target.value); clip.current = null }}>{accentChoices.map((a) => <option key={a} value={a}>{PromptBuilder.accentLabel(a)}</option>)}</select></label>
      <label>Voice<select aria-label="Voice" value={gender} disabled={submitted} onChange={(e) => { setGender(e.target.value); clip.current = null }}><option value="">Random</option><option value="female">Female</option><option value="male">Male</option></select></label></div>}
    <div className="lab-playback"><Button disabled={(!ttsReady && !cloud) || synthesizing} icon={synthesizing ? undefined : playing ? 'Stop' : 'PlayArrow'} onClick={() => playing ? stop() : void speak(1)}>{synthesizing ? <><CircularProgressIndicator size={18} strokeWidth={2} /> Loading…</> : playing ? 'Stop' : 'Play'}</Button>
      <OutlinedButton disabled={(!ttsReady && !cloud) || playing || synthesizing} onClick={askRepeat}>↻ Ask to repeat</OutlinedButton>
      <OutlinedButton disabled={(!ttsReady && !cloud) || playing || synthesizing} onClick={askSlow}>🐢 More slowly</OutlinedButton></div>
    {playbackError && <p className="type-body-small lab-error">Couldn't play that clip — try again.</p>}
    <p className="type-body-small lab-muted">ⓘ Using "repeat" or "slower" is a skill, not a penalty — it schedules an assisted rep.</p>
    <HorizontalDivider />
    <h3 className="type-title-medium">Commit what you heard</h3>
    <p className="type-body-small lab-muted">Type the exact names, numbers, times, prices, or directions you heard.</p>
    {drill.details.map((d) => { const result = resultByKey.get(d.key); const correct = result?.get('correct') === true; return <div key={d.key} className="lab-detail-field">
      <label>{d.label}<input aria-label={d.label} value={answers[d.key] ?? ''} disabled={submitted} onChange={(e) => setAnswers({ ...answers, [d.key]: e.target.value })} />{submitted && <Icon name={correct ? 'CheckCircle' : 'Cancel'} contentDescription={correct ? 'Correct' : 'Incorrect'} tint={correct ? 'var(--color-primary)' : 'var(--color-error)'} />}</label>
      {submitted && !correct && d.answers.length > 0 && <p className="type-body-small lab-error">Correct answers: {d.answers.join(', ')}</p>}
    </div> })}
    {status !== '' && <p className="type-body-small lab-error">{status}</p>}
    {!submitted ? <Button className="lab-full" onClick={commit}>✓ Commit answer before revealing</Button> : <>
      <div className="lab-result"><strong className="type-title-large">Score: {String(score?.get('details_correct') ?? 0)} / {String(score?.get('details_total') ?? 0)}</strong>
        <p className="type-body-small">Replays: {replays} · Repairs: {[...new Set(repairs)].join(', ') || 'none'}</p>
        {resultRows(score).some((r) => r.get('correct') !== true) && <p className="type-body-small">Missed: {resultRows(score).filter((r) => r.get('correct') !== true).map((r) => String(r.get('label') ?? '')).join(', ')}</p>}
        <span className="type-label-medium">Transcript:</span><p className="type-body-large">{drill.transcript}</p></div>
      <div className="lab-ratings"><span className="type-label-medium">Optional field validation (1–5)</span>
        {['Ordinary/real', 'Accent match', 'Naturalness'].map((label, i) => <RatingRow key={label} label={label} value={ratings[i]} onChange={(v) => toggleRating(i, v)} />)}
        <Button onClick={saveRatings}>{ratingsSaved ? 'Ratings saved' : 'Save ratings'}</Button></div>
      <Button className="lab-full" onClick={onBack}>End Drill</Button>
    </>}
  </section>
}

// @android RatingRow
function RatingRow({ label, value, onChange }: { label: string; value: number | null; onChange: (value: number) => void }) {
  return <div className="lab-rating-row"><span className="type-body-medium">{label}</span><div>{[1, 2, 3, 4, 5].map((n) => <FilterChip key={n} label={String(n)} selected={value === n} onClick={() => onChange(n)} />)}</div></div>
}
