// ui/screens/KmleMockScreen.kt: the mock-exam circuit (S51). Between stations it shows the lobby
// (never the next room's problem sheet — the exam posts it inside the room, so it appears only
// once the learner "enters"), and after the last station the summary with the estimated verdict.
// Station cards stay hidden until the end, as on exam day. KOREAN_CPX.md §2.6. Korean-only copy.
import { useState } from 'react'
import { AlertDialog, Button, LinearProgressIndicator, TextButton } from '@/ui/components'
import { useFlow } from '@/state/useFlow'
import type { KmleCpxLaunch, KmleMockExam, MainViewModel } from '@/state/MainViewModel'
import { mockCurrent, mockIndex } from '@/state/cpx/KmleCpxController'
import { KmleCpx } from '@/domain/analysis/KmleCpx'
import { KmleCpxScorecard } from '@/domain/analysis/KmleCpxScorecard'
import type { CpxTone } from './cpxModel'
import './cpx.css'

export interface KmleMockExamScreenProps {
  viewModel: MainViewModel
  mock: KmleMockExam
  /** `startGated { startSession("kmle_cpx", …, launch.caseJson) }` with the mock-tagged snapshot. */
  onEnter: (launch: KmleCpxLaunch) => void
}

// @android KmleMockExamScreen
export function KmleMockExamScreen({ viewModel: vm, mock, onEnter }: KmleMockExamScreenProps) {
  const sessions = useFlow(vm.kmleSessions)
  const [confirmQuit, setConfirmQuit] = useState(false)

  if (mock.finished) {
    const rows = mock.sessionIds.map((id) => sessions.find((it) => it.id === id) ?? null)
    const scores = rows.map((s) => (s == null ? null : KmleCpxScorecard.build(s.rawCaseJson, s.rawEvalJson)?.overall ?? null))
    const verdict = KmleCpx.mockVerdict(scores)
    return (
      <div className="cpx-screen cpx-screen--narrow cpx-gap-10" data-testid="cpx-mock-summary">
        <section className={`cpx-mock-verdict cpx-mock-verdict--${verdict.passed ? 'pass' : 'fail'} cpx-col cpx-gap-6`} data-testid="cpx-mock-verdict" data-passed={String(verdict.passed)}>
          <h1 className="type-title-large cpx-black">모의고사 결과</h1>
          <p className="type-title-medium cpx-bold" data-testid="cpx-mock-total">{`${verdict.total} / ${verdict.max}점 · 통과 스테이션 ${verdict.stationsPassed} / ${scores.length}`}</p>
          <p className={`type-body-large cpx-black cpx-tone--${verdict.passed ? 'done' : 'missed'} cpx-tone-text`} data-tone={verdict.passed ? 'done' : 'missed'} data-testid="cpx-mock-estimate">
            {verdict.passed ? '추정 결과: 합격권' : '추정 결과: 불합격권'}
          </p>
          <p className="type-body-small cpx-muted" data-testid="cpx-mock-note">
            {`참고용 추정입니다. 실제 시험은 스테이션마다 전문가 패널이 정한 기준점수의 합과 통과 스테이션 수로 판정하며, 기준점수는 공개되지 않습니다. 여기서는 총점 ${KmleCpx.MOCK_TOTAL_CUT_PERCENT}% 이상, 스테이션 ${KmleCpx.MOCK_STATION_CUT}점 이상을 ${verdict.stationsNeeded}개 이상으로 계산했습니다.`}
          </p>
          {scores.some((it) => it == null) && (
            <p className="type-body-small cpx-error" data-testid="cpx-mock-unscored-note">채점되지 않은 스테이션은 0점으로 계산했어요. 기록에서 '채점하기'를 누르면 다시 채점할 수 있어요.</p>
          )}
        </section>
        {rows.map((session, i) => {
          const score = scores[i]
          const tone: CpxTone = score == null ? 'gray' : score >= KmleCpx.MOCK_STATION_CUT ? 'done' : 'missed'
          return (
            <button
              key={i} type="button" className="cpx-card cpx-card--mock" disabled={session == null} data-testid="cpx-mock-row"
              onClick={() => { if (session != null) vm.openKmleResult(session) }}
            >
              <span className="cpx-col cpx-grow">
                <span className="type-title-small cpx-bold">{mock.launches[i]?.title ?? `${i + 1}번`}</span>
                <span className="type-body-small cpx-muted">{(score ?? 0) >= KmleCpx.MOCK_STATION_CUT ? '통과(추정)' : '미통과(추정)'}</span>
              </span>
              <span className={`type-body-large cpx-black cpx-tone--${tone} cpx-tone-text`} data-tone={tone} data-testid="cpx-mock-score">{score != null ? `${score}점` : '미채점'}</span>
            </button>
          )
        })}
        <Button fullWidth onClick={() => vm.abandonKmleMockExam()}>모의고사 마치기</Button>
      </div>
    )
  }

  const next = mockCurrent(mock)
  if (next == null) return null
  const index = mockIndex(mock)
  return (
    <div className="cpx-mock-lobby" data-testid="cpx-mock-lobby">
      <h1 className="type-title-large cpx-black">모의고사 진행 중</h1>
      <p className="type-title-medium cpx-bold cpx-primary" data-testid="cpx-mock-room">{`시험실 ${index + 1} / ${mock.launches.length}`}</p>
      <LinearProgressIndicator progress={index / mock.launches.length} ariaLabel="모의고사 진행" />
      <p className="type-body-medium" data-testid="cpx-mock-instructions">
        {index === 0
          ? '실제 시험처럼 진행합니다. 스테이션마다 12분이 지나면 자동으로 끝나고, 진찰 소견이나 힌트는 보이지 않습니다. 결과는 마지막 스테이션이 끝난 뒤 한꺼번에 보여 드려요.'
          : '다음 시험실로 이동하세요. 실제 시험에서는 3분 동안 다음 방 앞에서 기다립니다. 준비되면 입실하세요.'}
      </p>
      <div className="cpx-grow" />
      <Button fullWidth className="cpx-mock-enter cpx-bold" onClick={() => onEnter(next)}>입실 · 시험 시작</Button>
      <div className="cpx-row cpx-center-x">
        <TextButton onClick={() => setConfirmQuit(true)}>모의고사 중단</TextButton>
      </div>
      {confirmQuit && (
        <AlertDialog
          onDismissRequest={() => setConfirmQuit(false)}
          title="모의고사를 중단할까요?"
          text="지금까지 본 스테이션은 기록에 남습니다."
          confirmButton={
            <TextButton onClick={() => {
              setConfirmQuit(false)
              vm.abandonKmleMockExam()
            }}>중단</TextButton>
          }
          dismissButton={<TextButton onClick={() => setConfirmQuit(false)}>계속</TextButton>}
        />
      )}
    </div>
  )
}
