// Port of DebriefScreen.kt:59-451, both post-session Speaking Tutor and standalone English Coach.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { MainViewModel } from '@/state/MainViewModel'
import { useFlow } from '@/state/useFlow'
import { TutorPromptBuilder, type RoleText, type TutorMode } from '@/domain/analysis/TutorPromptBuilder'
import { LearnerProfile } from '@/domain/analysis/LearnerProfile'
import { ApiError } from '@/domain/api/ApiError'
import { Dictation } from '@/domain/voice/Dictation'
import { useSpeechPractice, useEnglishTtsHandle } from '@/app/screens/shared/speechPractice'
import { VoiceWaveform } from '@/app/screens/live/VoiceWaveform'
import { IconButton, TextButton } from '@/ui/components'
import './lab.css'

export interface DebriefScreenProps {
  viewModel: MainViewModel
  standalone: boolean
  everyday: boolean
  onNavigateBack: () => void
  /** Deterministic seams for provider and microphone tests. */
  reply?: (prompt: string, systemInstruction: string) => Promise<string>
  transcribe?: (pcm: Uint8Array) => Promise<string>
  setBackHandler?: (handler: (() => void) | null) => void
}

function audioLevel(chunk: Uint8Array): number {
  let peak = 0
  for (let i = 0; i + 1 < chunk.length; i += 128) {
    const raw = chunk[i] | (chunk[i + 1] << 8)
    peak = Math.max(peak, Math.abs(raw >= 32768 ? raw - 65536 : raw) / 32768)
  }
  return Math.min(1, peak)
}

// @android DebriefScreen
export function DebriefScreen({ viewModel, standalone, everyday, onNavigateBack, reply, transcribe, setBackHandler }: DebriefScreenProps) {
  const platform = useSpeechPractice()
  const tts = useEnglishTtsHandle()
  const capture = useMemo(() => platform.createCapture(), [platform])
  const errors = useFlow(viewModel.errorItems)
  const transcript = useFlow(viewModel.lastCompletedTranscript)
  const evaluation = useFlow(viewModel.lastEvaluation)
  const geminiKey = useFlow(viewModel.geminiApiKey)
  const openAiKey = useFlow(viewModel.openAiApiKey)
  const model = useFlow(viewModel.geminiModel)
  const sttAvailable = openAiKey.trim() !== '' || geminiKey.trim() !== ''
  const title = everyday || standalone ? 'English Coach' : 'Speaking Tutor'
  const [mode, setMode] = useState<TutorMode>('GUIDED_PRACTICE')
  const modeRef = useRef(mode); modeRef.current = mode
  const modeChats = useRef(new Map<TutorMode, RoleText[]>())
  const modeDrafts = useRef(new Map<TutorMode, string>())
  const opener = useMemo(() => standalone ? TutorPromptBuilder.standaloneOpener(mode) : TutorPromptBuilder.opener(everyday), [standalone, everyday, mode])
  const [chat, setChat] = useState<RoleText[]>([['tutor', opener]])
  const chatRef = useRef<RoleText[]>(chat)
  chatRef.current = chat
  const [voiceReplyEnabled, setVoiceReplyEnabled] = useState(true)
  const [typing, setTyping] = useState(!sttAvailable)
  const [textInput, setTextInput] = useState('')
  const [recording, setRecording] = useState(false)
  const [micLevel, setMicLevel] = useState(0)
  const [voiceStatus, setVoiceStatus] = useState('')
  const [sttBusy, setSttBusy] = useState(false)
  const [tutorLoading, setTutorLoading] = useState(false)
  const loadingRef = useRef(false)
  const leavingRef = useRef(false)
  const leaveRef = useRef<() => void>(() => {})
  const backHandler = useMemo(() => () => leaveRef.current(), [])
  const recordingRef = useRef(false)
  const chunks = useRef<Uint8Array[]>([])
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const lastBubbleRef = useRef<HTMLDivElement>(null)
  const openerSpoken = useRef(false)
  const apiReply = reply ?? ((prompt: string, system: string) => viewModel.lab.gemini.generateContent(geminiKey, model, prompt, system))
  const apiTranscribe = transcribe ?? ((pcm: Uint8Array) => Dictation.transcribePcm16(
    { openai: viewModel.lab.openai, gemini: viewModel.lab.gemini }, pcm, openAiKey, geminiKey))

  useEffect(() => {
    if (tts.ready && voiceReplyEnabled && !openerSpoken.current) { openerSpoken.current = true; tts.speak(opener) }
  }, [tts.ready, voiceReplyEnabled, opener])
  useEffect(() => { lastBubbleRef.current?.scrollIntoView?.({ behavior: typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'end' }) }, [chat.length, tutorLoading])
  useEffect(() => () => { capture.stopRecording(); tts.stop() }, [capture])

  const sendTurn = async (message: string) => {
    const clean = message.trim()
    if (clean === '' || loadingRef.current || leavingRef.current || recordingRef.current) return
    const requestMode = modeRef.current
    loadingRef.current = true
    const next: RoleText[] = [...chatRef.current, ['user', clean]]
    chatRef.current = next; setChat(next); setTextInput(''); setTutorLoading(true)
    const prompt = TutorPromptBuilder.turnPrompt(everyday, LearnerProfile.distill(errors),
      standalone ? '' : evaluation?.summaryFeedback ?? '', standalone ? '' : evaluation?.soapNote ?? '',
      standalone ? [] : transcript, next, requestMode)
    try {
      const response = await apiReply(prompt, TutorPromptBuilder.systemInstruction(everyday, requestMode))
      if (leavingRef.current) return
      const updated: RoleText[] = [...chatRef.current, ['tutor', response]]
      chatRef.current = updated; setChat(updated)
      if (voiceReplyEnabled) tts.speak(response)
    } catch (e) {
      if (!leavingRef.current) {
        const updated: RoleText[] = [...chatRef.current, ['tutor', `Sorry, I couldn't reply right now. ${ApiError.userMessage(e)}`]]
        chatRef.current = updated; setChat(updated)
      }
    } finally { loadingRef.current = false; if (!leavingRef.current) setTutorLoading(false) }
  }

  const startRecording = async () => {
    if (recordingRef.current || sttBusy || loadingRef.current) return
    tts.stop(); setVoiceStatus(''); chunks.current = []
    if (!platform.micPermissionGranted() && !await platform.requestMicPermission()) return
    const result = await capture.startRecording((chunk) => { chunks.current.push(chunk); setMicLevel(audioLevel(chunk)) }, (message) => { setVoiceStatus(message); recordingRef.current = false; setRecording(false) })
    if (!result.ok) { setVoiceStatus('Microphone could not start.'); return }
    recordingRef.current = true; setRecording(true)
  }
  const stopRecording = async () => {
    if (!recordingRef.current) return
    recordingRef.current = false; capture.stopRecording(); setRecording(false); setMicLevel(0); setSttBusy(true)
    const length = chunks.current.reduce((n, c) => n + c.length, 0)
    const pcm = new Uint8Array(length)
    let pos = 0; for (const c of chunks.current) { pcm.set(c, pos); pos += c.length }
    chunks.current = []
    try {
      const recognized = await apiTranscribe(pcm)
      if (recognized.trim() !== '') await sendTurn(recognized)
      else setVoiceStatus("Didn't catch that — hold the mic and speak.")
    } catch (e) { setVoiceStatus(ApiError.userMessage(e, "Couldn't understand that — try again.")) }
    finally { setSttBusy(false) }
  }
  const leaveDebrief = () => {
    if (leavingRef.current) return
    leavingRef.current = true
    capture.stopRecording(); tts.stop()
    if (standalone) {
      modeChats.current.set(modeRef.current, chatRef.current)
      for (const history of modeChats.current.values()) void viewModel.finalizeStandaloneCoach(history)
    }
    else void viewModel.finalizeDebrief(chatRef.current, '')
    onNavigateBack()
  }
  leaveRef.current = leaveDebrief
  useEffect(() => { setBackHandler?.(backHandler); return () => setBackHandler?.(null) }, [setBackHandler, backHandler])

  // Android DebriefScreen: per-mode history/drafts, no switching while a turn is in flight.
  const switchMode = (nextMode: TutorMode) => {
    if (recordingRef.current || sttBusy || loadingRef.current || leavingRef.current || nextMode === mode) return
    tts.stop(); modeChats.current.set(mode, chatRef.current); modeDrafts.current.set(mode, textInput)
    const history = modeChats.current.get(nextMode) ?? [['tutor', TutorPromptBuilder.standaloneOpener(nextMode)]]
    modeRef.current = nextMode; chatRef.current = history; setChat(history)
    setTextInput(modeDrafts.current.get(nextMode) ?? ''); setVoiceStatus(''); setMode(nextMode)
  }
  const inputHint = mode === 'FREE_CORRECTION' ? 'Say anything, or type…' : 'Say it back, or type…'

  return <section className="lab-debrief" data-testid="debrief-screen">
    <header className="lab-debrief-top"><IconButton icon="ArrowBack" contentDescription="Back" onClick={leaveDebrief} />
      {standalone ? <div className="lab-coach-title"><h1 className="type-title-large">{title}</h1><span aria-hidden="true">▾</span>
        <select aria-label="English Coach mode" value={mode} disabled={recording || sttBusy || tutorLoading}
          onChange={(e) => switchMode(e.target.value as TutorMode)}>
          <option value="GUIDED_PRACTICE">Guided practice</option><option value="FREE_CORRECTION">Free correction</option>
        </select></div> : <h1 className="type-title-large">{title}</h1>}
      <IconButton icon={voiceReplyEnabled ? 'VolumeUp' : 'VolumeOff'} contentDescription={voiceReplyEnabled ? 'Mute tutor voice' : 'Unmute tutor voice'}
        onClick={() => { if (voiceReplyEnabled) tts.stop(); setVoiceReplyEnabled(!voiceReplyEnabled) }} /></header>
    <div className="lab-chat" role="log" aria-label={title}>{chat.map(([role, text], i) => <div key={i} className={`lab-bubble lab-bubble--${role}`}>
      <strong className="type-label-small">{role === 'user' ? 'YOU' : (everyday || standalone) ? 'ENGLISH COACH' : 'SPEAKING TUTOR'}</strong>
      <p className="type-body-medium">{text}</p></div>)}
      {tutorLoading && <div className="lab-bubble lab-bubble--tutor">Tutor is thinking...</div>}
      <div ref={lastBubbleRef} /></div>
    {(recording || voiceStatus !== '') && <p className={`type-label-small lab-voice-status ${recording ? 'lab-primary' : 'lab-error'}`}>{recording ? "Listening — tap the mic again when you're done." : voiceStatus}</p>}
    <div className="lab-composer"><div className="lab-speaking-row">
      {sttAvailable && <IconButton icon={recording ? 'Stop' : 'Mic'} contentDescription={recording ? 'Stop recording' : 'Speak your answer'} disabled={tutorLoading || sttBusy}
        onClick={() => { void (recording ? stopRecording() : startRecording()) }} />}
      <div className="type-body-small lab-muted lab-speaking-middle">{recording
        ? <VoiceWaveform level={micLevel} active reducedMotion={false} color="var(--color-error)" height={32} />
        : sttBusy ? 'Transcribing your answer…' : sttAvailable ? 'Tap the mic and say it out loud.' : 'Type your answer below.'}</div>
      {sttAvailable && <TextButton disabled={recording} onClick={() => { setTyping(!typing); if (!typing) setTimeout(() => inputRef.current?.focus(), 0) }}>{typing ? 'Hide typing' : '⌨ Type instead'}</TextButton>}
    </div>
      {(typing || !sttAvailable) && <div className="lab-typing"><textarea ref={inputRef} aria-label={inputHint} placeholder={inputHint} rows={3} value={textInput} disabled={recording || sttBusy} onChange={(e) => setTextInput(e.target.value)} />
        <IconButton icon="Send" contentDescription="Send" disabled={recording || sttBusy || tutorLoading} onClick={() => { void sendTurn(textInput) }} /></div>}
    </div>
  </section>
}
