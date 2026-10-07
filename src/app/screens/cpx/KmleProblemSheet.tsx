// ui/screens/KmleCpxScreens.kt L509-L639: the 2026 exam-format problem sheet (shared by the
// pre-station dialog S49, the in-station sheet S50, the result card S47 and peer mode S52) and the
// in-station "문제지" dialog with the beginner checklist hint and the findings revealed so far.
// KOREAN_CPX.md §2.2 / §2.3. Korean-only copy, verbatim from the Kotlin source.
import { useMemo } from 'react'
import { AlertDialog, TextButton } from '@/ui/components'
import { KmleCpx, type KmleCpxSessionCase, type KmleCpxSituationCard } from '@/domain/analysis/KmleCpx'
import { SpScript } from '@/domain/analysis/SpScript'
import { ktIsBlank } from '@/lib/kt'
import './cpx.css'

export interface KmleProblemSheetProps {
  card: KmleCpxSituationCard
  /** Show the practice-only complaint box (`kmle_cpx_show_complaint`); the 2026 sheet has none. */
  complaintHint?: boolean
}

// @android KmleProblemSheet
/**
 * The problem sheet in the exam's layout: title with the time limit, one line with age, sex, name
 * and place, the vital signs, pre-encounter results, and the boxed task list.
 */
export function KmleProblemSheet({ card, complaintHint = false }: KmleProblemSheetProps) {
  return (
    <section className="cpx-sheet" data-testid="cpx-problem-sheet" aria-label={card.title}>
      <p className="type-title-medium cpx-black">{card.title}</p>
      <p className="type-body-large cpx-semibold">{card.intro}</p>
      {complaintHint && !ktIsBlank(card.complaintHint) && (
        <p className="cpx-sheet__hint type-body-medium" data-testid="cpx-complaint-hint">{`주호소 (연습용 힌트): ${card.complaintHint}`}</p>
      )}
      {card.vitals.length > 0 && (
        <div className="cpx-sheet__block" data-testid="cpx-sheet-vitals">
          <p className="type-label-large cpx-bold">[활력징후]</p>
          {card.vitals.map((line, i) => <p key={i} className="type-body-medium">{`• ${line}`}</p>)}
        </div>
      )}
      {card.results.length > 0 && (
        <div className="cpx-sheet__block" data-testid="cpx-sheet-results">
          <p className="type-label-large cpx-bold">[검사 결과]</p>
          {card.results.map((line, i) => <p key={i} className="type-body-medium">{`• ${line}`}</p>)}
        </div>
      )}
      <div className="cpx-sheet__tasks" data-testid="cpx-sheet-tasks">
        <p className="type-body-medium cpx-bold">{card.taskIntro}</p>
        {card.tasks.map((task, i) => <p key={i} className="type-body-medium">{`- ${task}`}</p>)}
      </div>
    </section>
  )
}

export interface KmleStationSheetProps {
  session: KmleCpxSessionCase
  revealedManeuvers: readonly string[]
  showFindings: boolean
  showComplaint: boolean
  showChecklistHint?: boolean
  onDismiss: () => void
}

// @android KmleStationSheet
/**
 * The in-station sheet: the problem sheet stays "on the desk" for the whole station; below it the
 * beginner checklist hint (when enabled) and the findings of the examinations performed so far.
 */
export function KmleStationSheet({ session, revealedManeuvers, showFindings, showComplaint, showChecklistHint = false, onDismiss }: KmleStationSheetProps) {
  const script = session.script
  const findings = useMemo(
    () => (script == null ? [] : SpScript.findingsFor(script, revealedManeuvers)),
    [script, revealedManeuvers],
  )
  return (
    <AlertDialog
      onDismissRequest={onDismiss}
      className="cpx-dialog"
      title={<span className="cpx-black">문제지</span>}
      confirmButton={<TextButton onClick={onDismiss}>닫기</TextButton>}
      text={
        <div className="cpx-dialog__body cpx-gap-12">
          <KmleProblemSheet card={session.situationCard} complaintHint={showComplaint} />
          {showChecklistHint && (
            <div className="cpx-col cpx-gap-4" data-testid="cpx-checklist-hint">
              <p className="type-label-large cpx-primary">체크리스트 힌트 (초보용)</p>
              {session.checklist.filter((it) => it.key !== KmleCpx.SECTION_PPI && it.key !== KmleCpx.SECTION_CONTENT).map((section) => (
                <div key={section.key} className="cpx-col cpx-gap-2" data-section={section.key}>
                  <p className="type-label-medium cpx-bold">{section.label}</p>
                  {section.items.map((ci) => (
                    <div key={ci.key} className="cpx-col">
                      <p className={`type-body-small ${ci.item.key ? 'cpx-bold' : 'cpx-normal'}`}>{`• ${ci.item.text}` + (ci.item.key ? ' ★' : '')}</p>
                      {!ktIsBlank(ci.item.say) && <p className="type-label-small cpx-primary cpx-pre">{`  "${ci.item.say}"`}</p>}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
          {showFindings && script != null && script.exam.length > 0 && (
            <div className="cpx-col cpx-gap-4" data-testid="cpx-findings">
              <p className="type-label-large cpx-primary">진찰 소견 (학습용)</p>
              {findings.length === 0 && (
                <p className="type-body-small cpx-muted">
                  아직 진찰한 부위가 없어요. "배를 눌러 보겠습니다"처럼 무엇을 어떻게 진찰하는지 말하면 소견이 여기에 나타납니다.
                </p>
              )}
              {findings.map((f, i) => {
                const painful = SpScript.painful(f)
                return (
                  <div key={`${f.maneuver}-${i}`} className="cpx-col" data-testid="cpx-finding">
                    <p className={`type-body-medium cpx-semibold${painful ? ' cpx-tone--missed cpx-tone-text' : ''}`}>
                      {session.maneuverKo(f.maneuver) + (painful ? ' · 통증 있음' : '')}
                    </p>
                    <p className="type-body-small cpx-muted">{f.finding}</p>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      }
    />
  )
}

/** The live-session panel slot (ActiveSessionView `panels.KmleStationSheet`): parses the snapshot. */
export function KmleStationSheetPanel(p: {
  caseJson: string; revealedManeuvers: readonly string[]; showFindings: boolean; showComplaint: boolean
  showChecklistHint: boolean; onDismiss: () => void
}) {
  const session = useMemo(() => KmleCpx.sessionCase(p.caseJson), [p.caseJson])
  if (session == null) return null
  return (
    <KmleStationSheet
      session={session} revealedManeuvers={p.revealedManeuvers} showFindings={p.showFindings}
      showComplaint={p.showComplaint} showChecklistHint={p.showChecklistHint} onDismiss={p.onDismiss}
    />
  )
}
