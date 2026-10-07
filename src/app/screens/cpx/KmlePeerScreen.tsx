// ui/screens/KmlePeerScreen.kt: 친구와 역할극 (S52) — one phone between two students. The "doctor"
// reads the problem sheet, the partner reads the patient's role card (from the case's authored
// script), the phone records the station, and the recording is transcribed and graded by the same
// checklist as an AI-patient station. KOREAN_CPX.md §2.7, §8 (MediaRecorder, getUserMedia prompt,
// wake lock, Web Audio chime). Korean-only copy.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, CircularProgressIndicator, HorizontalDivider, IconButton, OutlinedButton, TabRow } from '@/ui/components'
import { useFlow } from '@/state/useFlow'
import type { KmleCpxLaunch, MainViewModel } from '@/state/MainViewModel'
import type { PeerRecording } from '@/state/cpx/KmleCpxController'
import { KmleCpx } from '@/domain/analysis/KmleCpx'
import { KmlePeer, type KmlePeerRoleCard } from '@/domain/analysis/KmlePeer'
import { StationChime } from '@/domain/ui/StationChime'
import { ktIsBlank } from '@/lib/kt'
import { peerRecordingLine } from './cpxModel'
import { useCpxPlatform, type PeerRecorderLike } from './CpxPlatform'
import { useCpxBack, type SetBackHandler } from './KmleCpxWidgets'
import { KmleProblemSheet } from './KmleProblemSheet'
import './cpx.css'

export interface KmlePeerScreenProps {
  viewModel: MainViewModel
  launch: KmleCpxLaunch
  /** `viewModel.closeKmlePeer()` */
  onClose: () => void
  /** Registers the screen-local `BackHandler(enabled = recording) {}` with the shell (ODDITY CPX-4). */
  setBackHandler?: SetBackHandler
}

const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e))

// @android KmlePeerScreen
export function KmlePeerScreen({ viewModel: vm, launch, onClose, setBackHandler }: KmlePeerScreenProps) {
  const platform = useCpxPlatform()
  const session = useMemo(() => KmleCpx.sessionCase(launch.caseJson), [launch.caseJson])
  const stage = useFlow(vm.kmlePeerStage)
  const error = useFlow(vm.kmlePeerError)
  const recorderRef = useRef<PeerRecorderLike | null>(null)
  const recorder = (): PeerRecorderLike => (recorderRef.current ??= platform.createPeerRecorder())
  const [recording, setRecording] = useState(false)
  const [recorded, setRecorded] = useState<PeerRecording | null>(null)
  const startedAt = useRef(0)
  const [elapsed, setElapsed] = useState(0)
  const elapsedRef = useRef(0)
  const [tab, setTab] = useState(0)
  const [startError, setStartError] = useState<string | null>(null)
  const stopping = useRef(false)
  const stationSeconds = Math.max(session?.common.stationMinutes ?? 12, 1) * 60

  const [hasMic, setHasMic] = useState(false)
  useEffect(() => {
    let alive = true
    void platform.hasMicrophonePermission().then((granted) => { if (alive) setHasMic(granted) }, () => {})
    return () => { alive = false }
  }, [platform])

  // DisposableEffect: leaving the screen releases the wake lock and drops a capture in progress.
  useEffect(() => () => {
    platform.keepScreenOn(false)
    recorderRef.current?.stopQuietly()
  }, [platform])

  // Same rule as the disabled back arrow: Back must not silently drop a station being recorded.
  useCpxBack(setBackHandler, recording ? () => {} : null)

  useEffect(() => {
    platform.keepScreenOn(recording)
    if (!recording) return
    let warned = false
    let ended = false
    const tick = () => {
      const now = Math.trunc((platform.now() - startedAt.current) / 1000)
      elapsedRef.current = now
      setElapsed(now)
      if (!warned && now >= stationSeconds - 120) {
        warned = true
        void StationChime.play(false)
      }
      // The recording does not stop at the station limit: it only chimes and labels the clock (ODDITY CPX-5).
      if (!ended && now >= stationSeconds) {
        ended = true
        void StationChime.play(true)
      }
    }
    tick()
    const id = setInterval(tick, 500)
    return () => clearInterval(id)
  }, [recording, platform, stationSeconds])

  const start = async () => {
    setStartError(null)
    if (!hasMic) {
      // The permission prompt; the learner taps again to start once it is granted.
      const request = await platform.requestMicrophone()
      setHasMic(request.granted)
      if (!request.granted && request.message) setStartError(`녹음을 시작하지 못했어요: ${request.message}`)
      return
    }
    try {
      await recorder().start()
      setRecorded(null)
      startedAt.current = platform.now()
      elapsedRef.current = 0
      setElapsed(0)
      setRecording(true)
    } catch (e) {
      setStartError(`녹음을 시작하지 못했어요: ${errorMessage(e)}`)
    }
  }

  const stopAndGrade = async () => {
    if (stopping.current) return
    stopping.current = true
    try {
      const file = await recorder().stop()
      setRecording(false)
      setRecorded(file)
      if (file == null) setStartError('녹음된 소리가 없어요. 마이크를 확인하고 다시 녹음해 주세요.')
      else void vm.gradeKmlePeerRecording(file, elapsedRef.current)
    } finally {
      stopping.current = false
    }
  }

  const busy = stage != null
  const line = peerRecordingLine(elapsed, stationSeconds)
  const shownError = error ?? startError

  return (
    <div className="cpx-peer" data-testid="cpx-peer">
      <header className="cpx-peer__bar">
        <IconButton icon="ArrowBack" contentDescription="닫기" disabled={recording || busy} onClick={onClose} />
        <div className="cpx-col cpx-grow">
          <h1 className="type-title-medium cpx-black">친구와 역할극 · AI 채점</h1>
          <p className="type-body-small cpx-muted" data-testid="cpx-peer-title">{launch.title}</p>
        </div>
      </header>
      <TabRow tabs={[{ label: '학생의사' }, { label: '환자 역할 (친구용)' }]} selectedTabIndex={tab} onSelect={setTab} ariaLabel="역할" />
      <div className="cpx-peer__body cpx-gap-12" role="tabpanel">
        {session == null ? (
          <p className="type-body-large">이 스테이션을 불러오지 못했어요.</p>
        ) : tab === 0 ? (
          <>
            <KmleProblemSheet card={session.situationCard} />
            <p className="type-body-small cpx-muted">
              휴대폰을 두 사람 사이에 두고 녹음을 시작하세요. 진찰은 실제로 하면서 무엇을 하는지 말로도 해 주세요 — 채점은 녹음된 말로만 합니다. 끝나면 받아 적은 대화로 체크리스트, PPI, 의학 내용을 채점합니다.
            </p>
          </>
        ) : (
          <RoleCardView card={KmlePeer.roleCard(session)} />
        )}
      </div>
      <footer className="cpx-peer__footer cpx-col cpx-gap-8">
        {busy ? (
          <div className="cpx-row cpx-center cpx-gap-10" role="status" data-testid="cpx-peer-stage">
            <CircularProgressIndicator size={20} strokeWidth={2} ariaLabel={null} />
            <span className="type-body-large">{stage === 'transcribing' ? '녹음을 받아 적는 중이에요…' : '채점하는 중이에요…'}</span>
          </div>
        ) : recording ? (
          <p className={`type-body-large cpx-bold cpx-recording-line${line.warn ? ' cpx-recording-line--warn' : ''}`} data-testid="cpx-peer-clock" role="timer">{line.text}</p>
        ) : null}
        {shownError != null && <p className="type-body-small cpx-error" role="alert" data-testid="cpx-peer-error">{shownError}</p>}
        <div className="cpx-row cpx-gap-8 cpx-equal">
          {!recording ? (
            <>
              <Button icon="Mic" disabled={busy || session == null} onClick={() => { void start() }}>
                {recorded == null ? '녹음 시작' : '다시 녹음'}
              </Button>
              {recorded != null && error != null && !busy && (
                <OutlinedButton onClick={() => { void vm.gradeKmlePeerRecording(recorded, elapsedRef.current) }}>다시 채점</OutlinedButton>
              )}
            </>
          ) : (
            <Button variant="danger" icon="Stop" onClick={() => { void stopAndGrade() }}>종료하고 채점</Button>
          )}
        </div>
      </footer>
    </div>
  )
}

// @android RoleCardView
/** The partner's role card: who they are, the acting rules, the script and the exam reactions. */
export function RoleCardView({ card }: { card: KmlePeerRoleCard }) {
  const ice: [string, string][] = ([['생각', card.ideas], ['걱정', card.concerns], ['기대', card.expectations]] as [string, string][])
    .filter(([, text]) => !ktIsBlank(text))
  return (
    <>
      <p className="cpx-role-warning type-body-small cpx-bold" data-testid="cpx-role-warning">학생의사 역할은 이 화면을 보지 마세요. 환자 역할을 맡은 친구만 읽습니다.</p>
      <section className="cpx-role-card cpx-col cpx-gap-6" data-testid="cpx-role-card">
        <p className="type-title-medium cpx-black">{card.who}</p>
        <p className="type-body-medium" data-testid="cpx-role-speaker">{card.speakerNote}</p>
        {!ktIsBlank(card.complaint) && <p className="type-body-medium cpx-semibold">{`오늘 온 이유: ${card.complaint}`}</p>}
        <HorizontalDivider />
        <p className="type-label-large cpx-primary">연기 규칙</p>
        {card.rules.map((rule, i) => <p key={i} className="type-body-small" data-testid="cpx-role-rule">{`• ${rule}`}</p>)}
        {ice.length > 0 && (
          <>
            <HorizontalDivider />
            <p className="type-label-large cpx-primary">생각 · 걱정 · 기대 (물어보면 말하기, 병명은 말하지 않기)</p>
            {ice.map(([label, text]) => <p key={label} className="type-body-small">{`${label}: ${text}`}</p>)}
          </>
        )}
      </section>
      {card.facts.length > 0 ? (
        <section className="cpx-role-card cpx-col cpx-gap-6" data-testid="cpx-role-script">
          <p className="type-label-large cpx-primary">대본 (그 주제를 물으면 한국어로 짧게)</p>
          {card.facts.map((fact, i) => (
            <div key={i} className="cpx-col" data-testid="cpx-role-fact">
              <p className="type-label-medium cpx-bold">{fact.topic}</p>
              <p className="type-body-small">{fact.answer}</p>
            </div>
          ))}
        </section>
      ) : (
        <p className="type-body-small cpx-muted">
          이 증례에는 아직 상세 대본이 없어요. 위의 생각·걱정·기대와 상식적인 선에서 연기하고, 모르는 건 "잘 모르겠어요"로 답하세요.
        </p>
      )}
      {card.examReactions.length > 0 && (
        <section className="cpx-role-card cpx-col cpx-gap-4" data-testid="cpx-role-reactions">
          <p className="type-label-large cpx-primary">진찰 반응표</p>
          {card.examReactions.map(([name, pain], i) => (
            <p key={i} className={`type-body-small ${pain ? 'cpx-semibold cpx-tone--missed cpx-tone-text' : 'cpx-normal'}`} data-testid="cpx-role-reaction" data-pain={String(pain)}>
              {`• ${name}: ` + (pain ? '아파하기 ("아, 거기 아파요")' : '아프지 않음')}
            </p>
          ))}
        </section>
      )}
    </>
  )
}
