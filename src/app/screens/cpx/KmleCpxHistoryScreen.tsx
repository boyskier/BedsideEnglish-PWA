// ui/screens/KmleCpxScreens.kt L718-L798: the Korean CPX history (S46) — one card per practice
// record (newest first, repository order), re-grade for ungraded rows, and soft delete with a
// confirm. KOREAN_CPX.md §2.4. Korean-only copy.
import { useMemo, useState } from 'react'
import { AlertDialog, CircularProgressIndicator, IconButton, TextButton } from '@/ui/components'
import { useFlow } from '@/state/useFlow'
import type { MainViewModel } from '@/state/MainViewModel'
import type { SessionEntity } from '@/domain/db/Entities'
import { isRecord, shortDate, storedOverall } from './cpxModel'
import { ScorePill } from './KmleCpxWidgets'
import './cpx.css'

// @android KmleCpxHistoryScreen
export function KmleCpxHistoryScreen({ viewModel: vm }: { viewModel: MainViewModel }) {
  const sessions = useFlow(vm.kmleSessions)
  const background = useFlow(vm.backgroundAnalysisSessionIds)
  const rows = useMemo(() => sessions.filter(isRecord).map((it): [SessionEntity, number | null] => [it, storedOverall(it)]), [sessions])
  const [confirmDelete, setConfirmDelete] = useState<SessionEntity | null>(null)

  return (
    <div className="cpx-screen cpx-history cpx-gap-10" data-testid="cpx-history">
      <h1 className="type-title-large cpx-black">CPX 채점 기록</h1>
      {rows.length === 0 && (
        <p className="type-body-large cpx-muted">아직 기록이 없습니다. 홈에서 증상을 골라 첫 스테이션을 시작해 보세요.</p>
      )}
      {rows.map(([session, overall]) => {
        const graded = overall != null
        const inProgress = background.has(session.id)
        return (
          // The whole card opens the result (Compose `clickable` on the Surface); the title button is
          // its keyboard / screen-reader target, and the row actions do not bubble into it.
          <div
            key={session.id} className="cpx-card cpx-card--history" data-testid="cpx-history-row" data-session-id={session.id}
            onClick={() => vm.openKmleResult(session)}
          >
            <div className="cpx-col cpx-grow">
              <button type="button" className="cpx-card__open">
                <span className="type-title-small cpx-bold">{session.caseName}</span>
                <span className="type-body-small cpx-muted" data-testid="cpx-history-subtitle">
                  {shortDate(session.createdAt) + ` · ${Math.trunc(session.durationSeconds / 60)}분`}
                </span>
              </button>
              {!graded && !inProgress && session.learnerTurnCount > 0 && (
                <TextButton className="cpx-grade-button" onClick={(e) => { e.stopPropagation(); vm.retrySessionAnalysis(session) }}>채점하기</TextButton>
              )}
            </div>
            {inProgress
              ? <CircularProgressIndicator size={22} strokeWidth={2} ariaLabel="채점 중" />
              : <ScorePill score={overall} />}
            <IconButton
              icon="Delete" contentDescription="기록 삭제" tint="var(--color-on-surface-variant)"
              onClick={(e) => { e.stopPropagation(); setConfirmDelete(session) }}
            />
          </div>
        )
      })}

      {confirmDelete != null && (
        <AlertDialog
          onDismissRequest={() => setConfirmDelete(null)}
          title="기록 삭제"
          text={`'${confirmDelete.caseName}' 기록을 휴지통으로 옮길까요?`}
          confirmButton={
            <TextButton onClick={() => {
              void vm.deleteKmleSession(confirmDelete.id)
              setConfirmDelete(null)
            }}>삭제</TextButton>
          }
          dismissButton={<TextButton onClick={() => setConfirmDelete(null)}>취소</TextButton>}
        />
      )}
    </div>
  )
}
