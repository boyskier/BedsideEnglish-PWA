// ui/screens/KmleCpxScreens.kt L800-L1206: the Korean CPX result card (S47) — overview with the
// six section bars, locked notice, problem sheet, safety flags, diagnosis, missed key items,
// feedback, disputable checklist sections, exam review, medical content, PPI, model lines and the
// transcript. KOREAN_CPX.md §2.5. Korean-only copy, verbatim from the Kotlin source.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Telemetry } from '@/domain/analysis/Telemetry'
import { Button, DropdownMenu, DropdownMenuItem, IconButton, LinearProgressIndicator } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { KmleCpx, type KmleCpxExamReviewRow, type KmleCpxSituationCard } from '@/domain/analysis/KmleCpx'
import {
  KmleCpxScorecard, type KmleCpxScorecardContentScore, type KmleCpxScorecardModelLine, type KmleCpxScorecardPpiScore,
  type KmleCpxScorecardSafetyFlag, type KmleCpxScorecardScorecard, type KmleCpxScorecardScoredItem,
  type KmleCpxScorecardSectionScore,
} from '@/domain/analysis/KmleCpxScorecard'
import type { KmleCpxResult } from '@/domain/ui/MainViewModelModels'
import type { TranscriptPair } from '@/domain/analysis/SessionMapper'
import { ktIsBlank } from '@/lib/kt'
import { ppiTone, ratingTone, scoreTone, statusTone } from './cpxModel'
import { ScorePill } from './KmleCpxWidgets'
import { KmleProblemSheet } from './KmleProblemSheet'
import './cpx.css'
import { PeAtlasLinks } from '@/app/screens/atlas/PeAtlasScreen'

export type KmleOverride = (key: string, status: string) => void

// @android AnswerKeyToggle
function AnswerKeyToggle({ label, children }: { label: string; children: ReactNode }) {
  return <details><summary>{label}</summary>{children}</details>
}

// @android AnswerKeyCard
function AnswerKeyCard({ answer: key }: { answer: import('@/domain/analysis/KmleCpx').KmleAnswerKey }) {
  return <ResultCard title="정답 — 이 환자의 실제 증례">
    <p className="type-body-small cpx-muted">증례 원문 그대로라 영어로 적혀 있습니다.</p>
    {key.diagnosis && <p>진단: {key.diagnosis}</p>}{key.oneLiner && <p>{key.oneLiner}</p>}
    {key.differentials.length > 0 && <div><h3>감별진단</h3>{key.differentials.map((v, i) => <p key={i}>• {v}</p>)}</div>}
    {key.redFlags.length > 0 && <div className="cpx-tone--missed cpx-tone-text"><h3>위험 신호</h3>{key.redFlags.map((v, i) => <p key={i}>• {v}</p>)}</div>}
    {key.history.length > 0 && <AnswerKeyToggle label={`환자 대본 — 물으면 나오는 병력 (${key.history.length})`}>
      {key.history.map((v, i) => <div key={i}><strong>{v.topic}</strong><p>{v.answer}</p></div>)}</AnswerKeyToggle>}
    {(key.assessment || key.plan) && <AnswerKeyToggle label="모범 평가·계획"><strong>{key.assessment}</strong><p>{key.plan}</p></AnswerKeyToggle>}
  </ResultCard>
}

export interface KmleCpxResultScreenProps {
  result: KmleCpxResult
  onClose: () => void
  onOverride?: KmleOverride | null
  /** PWA-ONLY (CPX-KEY-1): set when there is no key; offers the key page on an ungraded result. */
  onConnectKey?: (() => void) | null
}

// @android KmleCpxResultScreen
export function KmleCpxResultScreen({ result, onClose, onOverride = null, onConnectKey = null }: KmleCpxResultScreenProps) {
  const card = result.scorecard
  // PWA-ONLY (CPX-KEY-1): the page scroll belongs to the document here, so a station picked far down the
  // home list opened its result halfway. A new result starts at the top, as on Android.
  useEffect(() => { document.documentElement.scrollTop = 0 }, [result.sessionId])
  const sectionPercent = (key: string) => card.sections.find((it) => it.key === key)?.percent ?? null
  return (
    <div className="cpx-result" data-testid="cpx-result">
      <header className="cpx-result__bar">
        <IconButton icon="ArrowBack" contentDescription="닫기" onClick={onClose} />
        <h1 className="type-title-medium cpx-black">CPX 채점 결과</h1>
      </header>
      <div className="cpx-result__scroll cpx-gap-12">
        {/* PWA-ONLY (ANDROID_ODDITIES CPX-PC-1): `display: contents` on a phone; a wide window puts
            the score summary beside the item-by-item checklist. */}
        <div className="cpx-result__aside">
        {card.locked && onConnectKey != null && <ConnectKeyCard onConnect={onConnectKey} />}
        <OverviewCard result={result} />
        {card.locked && (
          <InfoCard
            title="채점되지 않았어요"
            body="분석용 API 키가 없어 채점하지 못했습니다. 설정에서 키를 입력한 뒤 CPX 기록에서 '채점하기'를 누르세요. 아래 체크리스트로 스스로 점검해 볼 수 있습니다."
          />
        )}
        {card.situationCard != null && <ProblemSheetCard sheet={card.situationCard} />}
        {card.answerKey != null && <AnswerKeyCard answer={card.answerKey} />}
        {card.safetyFlags.length > 0 && <SafetyCard flags={card.safetyFlags} />}
        {!card.locked && card.content.length > 0 && <DiagnosisCard card={card} />}
        {card.missedKeyItems.length > 0 && <MissedKeyCard items={card.missedKeyItems} />}
        {(!ktIsBlank(card.summary) || card.strengths.length > 0 || card.improvements.length > 0) && <FeedbackTextCard card={card} />}
        </div>
        <div className="cpx-result__main">
        {!card.locked && onOverride != null && (
          <p className="type-body-small cpx-muted" data-testid="cpx-override-hint">
            채점이 틀렸다고 생각하면 항목의 상태 표시를 눌러 고칠 수 있어요. 점수가 다시 계산됩니다.
          </p>
        )}
        {card.sections.filter((it) => it.items.length > 0).map((section) => (
          <SectionCard key={section.key} section={section} onOverride={card.locked ? null : onOverride} />
        ))}
        {result.examReview.length > 0 && <ExamReviewCard rows={result.examReview} />}
        {!card.locked && (
          <>
            {card.content.length > 0 && <ContentCard content={card.content} percent={sectionPercent(KmleCpx.SECTION_CONTENT)} />}
            <PpiCard ppi={card.ppi} percent={sectionPercent(KmleCpx.SECTION_PPI)} />
          </>
        )}
        {card.modelLines.length > 0 && <ModelLinesCard lines={card.modelLines} />}
        <TranscriptCard transcript={result.transcript} />
        {!ktIsBlank(card.disclaimer) && <p className="type-label-small cpx-muted" data-testid="cpx-disclaimer">{card.disclaimer}</p>}
        <Button fullWidth onClick={onClose}>닫기</Button>
        <div className="cpx-spacer-24" />
        </div>
      </div>
    </div>
  )
}

/** PWA-ONLY (CPX-KEY-1): the way on from the sample patient, while the learner still has the station in mind. */
function ConnectKeyCard({ onConnect }: { onConnect: () => void }) {
  useEffect(() => { Telemetry.track('setup_step_viewed', { step: 'locked_result', entry: 'kmle_result' }) }, [])
  return (
    <section className="cpx-connect-card cpx-col cpx-gap-8" data-testid="cpx-connect-card" aria-labelledby="cpx-connect-card-title">
      <h2 id="cpx-connect-card-title" className="type-title-medium cpx-black">이제 AI 환자와 직접 해 보세요</h2>
      <p className="type-body-medium">무료 키를 연결하면 AI 환자가 내 질문에 답하고, 진료가 끝나면 채점까지 해 드려요. 카드 등록은 필요 없어요.</p>
      <Button fullWidth onClick={onConnect}>무료 키 연결하기</Button>
    </section>
  )
}

// @android ResultCard
/** A titled bordered card (16dp radius, outlineVariant border, 16dp padding, 8dp spacing). */
export function ResultCard({ title, children, testId }: { title: string; children?: ReactNode; testId?: string }) {
  return (
    <section className="cpx-result-card" data-testid={testId ?? 'cpx-result-card'} aria-label={title}>
      <h2 className="type-title-small cpx-black">{title}</h2>
      {children}
    </section>
  )
}

// @android InfoCard
/** Title + body card (the locked notice). */
export function InfoCard({ title, body }: { title: string; body: string }) {
  return (
    <ResultCard title={title} testId="cpx-info-card">
      <p className="type-body-medium">{body}</p>
    </ResultCard>
  )
}

// @android OverviewCard
/** Door note · practice scope, the overall number out of 100, and every section's weight, percent and bar. */
export function OverviewCard({ result }: { result: KmleCpxResult }) {
  const card = result.scorecard
  const scope = ktIsBlank(card.scopeLabel) ? '' : `연습 범위: ${card.scopeLabel}`
  const overallTone = scoreTone(card.overall)
  return (
    <ResultCard title={result.caseName} testId="cpx-overview">
      <p className="type-body-medium cpx-muted" data-testid="cpx-overview-line">{[card.doorNote, scope].filter((it) => !ktIsBlank(it)).join(' · ')}</p>
      <p className="cpx-row cpx-bottom">
        <span className={`type-display-small cpx-black cpx-tone--${overallTone} cpx-tone-text`} data-tone={overallTone} data-testid="cpx-overall">
          {card.overall != null ? String(card.overall) : '—'}
        </span>
        <span className="type-title-medium cpx-overall-max cpx-pre">{' / 100'}</span>
      </p>
      {card.sections.map((section) => {
        const tone = scoreTone(section.percent)
        return (
          <div key={section.key} className="cpx-col" data-testid="cpx-overview-section" data-section={section.key}>
            <div className="cpx-row cpx-between">
              <span className="type-body-small">{`${section.label} (${Math.trunc(section.weight)}%)`}</span>
              <span className="type-body-small cpx-bold">{section.percent != null ? `${section.percent}` : '—'}</span>
            </div>
            <div className={`cpx-section-bar cpx-tone--${tone}`} data-tone={tone}>
              <LinearProgressIndicator progress={(section.percent ?? 0) / 100} color="var(--cpx-tone)" ariaLabel={section.label} />
            </div>
          </div>
        )
      })}
    </ResultCard>
  )
}

function severityLabel(severity: string): string {
  switch (severity) {
    case 'critical': return '심각'
    case 'minor': return '경미'
    default: return '주의'
  }
}

// @android SafetyCard
/** Patient-safety flags on errorContainer: "[심각|경미|주의] issue" and the quoted line. */
export function SafetyCard({ flags }: { flags: readonly KmleCpxScorecardSafetyFlag[] }) {
  return (
    <section className="cpx-safety-card" data-testid="cpx-safety-card" aria-label="환자 안전 경고">
      <div className="cpx-row cpx-center cpx-gap-6">
        <Icon name="Warning" contentDescription={null} tint="var(--color-error)" />
        <h2 className="type-title-small cpx-black">환자 안전 경고</h2>
      </div>
      {flags.map((flag, i) => (
        <div key={i} className="cpx-col cpx-gap-8">
          <p className="type-body-medium cpx-semibold">{`[${severityLabel(flag.severity)}] ${flag.issue}`}</p>
          {!ktIsBlank(flag.quote) && <p className="type-body-small">{`“${flag.quote}”`}</p>}
        </div>
      ))}
    </section>
  )
}

// @android DiagnosisCard
/** The learner's stated diagnosis against the actual one. */
export function DiagnosisCard({ card }: { card: KmleCpxScorecardScorecard }) {
  return (
    <ResultCard title="진단" testId="cpx-diagnosis-card">
      <LabeledLine label="내가 말한 추정진단" value={ktIsBlank(card.studentDiagnosis) ? '말하지 않음' : card.studentDiagnosis} />
      <LabeledLine label="실제 진단" value={ktIsBlank(card.actualDiagnosis) ? '—' : card.actualDiagnosis} />
    </ResultCard>
  )
}

// @android LabeledLine
/** Label (labelSmall, onSurfaceVariant) over value (bodyLarge SemiBold). */
export function LabeledLine({ label, value }: { label: string; value: string }) {
  return (
    <div className="cpx-col" data-testid="cpx-labeled-line">
      <span className="type-label-small cpx-muted">{label}</span>
      <span className="type-body-large cpx-semibold">{value}</span>
    </div>
  )
}

// @android MissedKeyCard
/** Critical items that were missed or only partly done, each with its model line. */
export function MissedKeyCard({ items }: { items: readonly KmleCpxScorecardScoredItem[] }) {
  return (
    <ResultCard title="놓친 핵심 항목" testId="cpx-missed-key-card">
      {items.map((item) => (
        <div key={item.key} className="cpx-col">
          <p className="type-body-medium">{`• ${item.text} (${KmleCpxScorecard.statusLabel(item.status)})`}</p>
          {!ktIsBlank(item.say) && <p className="type-body-small cpx-primary cpx-pre">{`  예: ${item.say}`}</p>}
        </div>
      ))}
    </ResultCard>
  )
}

// @android FeedbackTextCard
/** 총평: summary, then 잘한 점 (green) and 다음에 고칠 점 (red) bullets. */
export function FeedbackTextCard({ card }: { card: KmleCpxScorecardScorecard }) {
  return (
    <ResultCard title="총평" testId="cpx-feedback-card">
      {!ktIsBlank(card.summary) && <p className="type-body-medium">{card.summary}</p>}
      {card.strengths.length > 0 && (
        <>
          <p className="type-label-large cpx-tone--done cpx-tone-text" data-tone="done">잘한 점</p>
          {card.strengths.map((it, i) => <p key={`s${i}`} className="type-body-medium">{`• ${it}`}</p>)}
        </>
      )}
      {card.improvements.length > 0 && (
        <>
          <p className="type-label-large cpx-tone--missed cpx-tone-text" data-tone="missed">다음에 고칠 점</p>
          {card.improvements.map((it, i) => <p key={`i${i}`} className="type-body-medium">{`• ${it}`}</p>)}
        </>
      )}
    </ResultCard>
  )
}

// @android SectionCard
/** One expandable checklist section; only 병력청취 starts expanded. */
export function SectionCard({ section, onOverride = null }: { section: KmleCpxScorecardSectionScore; onOverride?: KmleOverride | null }) {
  const [expanded, setExpanded] = useState(section.key === KmleCpx.SECTION_HISTORY)
  const done = section.items.filter((it) => it.status === KmleCpx.STATUS_DONE).length
  const counted = section.items.filter((it) => KmleCpxScorecard.credit(it.status) != null).length
  return (
    <section className="cpx-result-card" data-testid="cpx-section-card" data-section={section.key} aria-label={section.label}>
      <button type="button" className="cpx-expand-header" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <span className="cpx-col cpx-grow">
          <span className="type-title-small cpx-black">{section.label}</span>
          <span className="type-body-small cpx-muted" data-testid="cpx-section-count">{counted > 0 ? `수행 ${done} / ${counted} 항목` : '채점된 항목 없음'}</span>
        </span>
        <ScorePill score={section.percent} />
        <Icon name={expanded ? 'ExpandLess' : 'ExpandMore'} contentDescription={expanded ? '접기' : '펼치기'} />
      </button>
      {expanded && section.items.map((item) => <ChecklistRow key={item.key} item={item} onOverride={onOverride} />)}
    </section>
  )
}

const OVERRIDE_STATUSES = [KmleCpx.STATUS_DONE, KmleCpx.STATUS_PARTIAL, KmleCpx.STATUS_MISSED, KmleCpx.STATUS_NA] as const

// @android ChecklistRow
/** One checklist item with its status badge; the badge opens the override menu when disputable. */
export function ChecklistRow({ item, onOverride = null }: { item: KmleCpxScorecardScoredItem; onOverride?: KmleOverride | null }) {
  const [menu, setMenu] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const tone = statusTone(item.status)
  const label = KmleCpxScorecard.statusLabel(item.status) + (item.overridden ? '*' : '')
  const badgeClass = `cpx-badge cpx-tone--${tone} type-label-small cpx-bold`
  return (
    <div className="cpx-row cpx-top cpx-gap-8" data-testid="cpx-checklist-row" data-key={item.key}>
      <div className="cpx-badge-box">
        {onOverride != null ? (
          // The hit area is padded to the 48px minimum without changing the badge's visual size (§8).
          <button ref={anchor} type="button" className="cpx-badge-button" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(true)}>
            <span className={badgeClass} data-tone={tone} data-testid="cpx-status-badge">{label}</span>
          </button>
        ) : (
          <span className={badgeClass} data-tone={tone} data-testid="cpx-status-badge">{label}</span>
        )}
        {onOverride != null && (
          <DropdownMenu expanded={menu} onDismissRequest={() => setMenu(false)} anchorRef={anchor} ariaLabel="판정 고치기">
            {OVERRIDE_STATUSES.map((s) => (
              <DropdownMenuItem
                key={s}
                text={KmleCpxScorecard.statusLabel(s)}
                onClick={() => {
                  setMenu(false)
                  onOverride(item.key, s)
                }}
              />
            ))}
          </DropdownMenu>
        )}
      </div>
      <div className="cpx-col cpx-grow">
        <p className={`type-body-medium ${item.critical ? 'cpx-semibold' : 'cpx-normal'}`} data-testid="cpx-checklist-text">{item.text + (item.critical ? ' ★' : '')}</p>
        {!ktIsBlank(item.evidence) && <p className="type-body-small cpx-muted">{item.evidence}</p>}
        {item.overridden && <p className="type-label-small cpx-muted">* 내가 고친 판정</p>}
        {!ktIsBlank(item.say) && item.status !== KmleCpx.STATUS_DONE && item.status !== KmleCpx.STATUS_NA && (
          <p className="type-body-small cpx-primary" data-testid="cpx-checklist-say">{`예: ${item.say}`}</p>
        )}
      </div>
    </div>
  )
}

// @android ContentCard
/** 진단·계획 (의학 내용): each point's rating label in its rating colour, then the comment. */
export function ContentCard({ content, percent }: { content: readonly KmleCpxScorecardContentScore[]; percent: number | null }) {
  return (
    <ResultCard title={`진단·계획 (의학 내용)${percent != null ? ` · ${percent}점` : ''}`} testId="cpx-content-card">
      {content.map((c) => {
        const tone = ratingTone(c.rating)
        return (
          <div key={c.id} className="cpx-col" data-testid="cpx-content-row">
            <div className="cpx-row cpx-center">
              <span className="type-body-medium cpx-semibold cpx-grow">{c.label}</span>
              <span className={`type-label-large cpx-bold cpx-tone--${tone} cpx-tone-text`} data-tone={tone} data-testid="cpx-content-rating">{KmleCpxScorecard.ratingLabel(c.rating)}</span>
            </div>
            {!ktIsBlank(c.comment) && <p className="type-body-small cpx-muted">{c.comment}</p>}
          </div>
        )
      })}
    </ResultCard>
  )
}

/** PPI value: "—" unrated; the level name on the 4-level scale; "n / scale" for a legacy snapshot. */
export function ppiValue(p: Pick<KmleCpxScorecardPpiScore, 'score' | 'level' | 'scale'>): string {
  if (p.score == null) return '—'
  return !ktIsBlank(p.level) && !p.level.endsWith('점') ? p.level : `${p.score} / ${p.scale}`
}

// @android PpiCard
/** 환자-의사 관계 (PPI): the confidence note first, then each domain's level in its colour. */
export function PpiCard({ ppi, percent }: { ppi: readonly KmleCpxScorecardPpiScore[]; percent: number | null }) {
  return (
    <ResultCard title={`환자-의사 관계 (PPI)${percent != null ? ` · ${percent}점` : ''}`} testId="cpx-ppi-card">
      <p className="type-body-small cpx-muted" data-testid="cpx-ppi-note">
        PPI는 실제 시험에서 표준화 환자가 직접 느낀 대로 평가합니다. 여기서는 대화 기록만으로 추정하므로 말투·표정·태도는 반영되지 않고, 정확도가 체크리스트보다 낮을 수 있어요.
      </p>
      {ppi.map((p) => {
        const tone = ppiTone(p.score, p.scale)
        return (
          <div key={p.id} className="cpx-col" data-testid="cpx-ppi-row">
            <div className="cpx-row cpx-center">
              <span className="type-body-medium cpx-semibold cpx-grow">{p.label}</span>
              <span className={`type-label-large cpx-bold cpx-tone--${tone} cpx-tone-text`} data-tone={tone} data-testid="cpx-ppi-value">{ppiValue(p)}</span>
            </div>
            {!ktIsBlank(p.comment) && <p className="type-body-small cpx-muted">{p.comment}</p>}
          </div>
        )
      })}
    </ResultCard>
  )
}

// @android ProblemSheetCard
/** The problem sheet as the learner saw it, collapsed by default; shown with the complaint hint. */
export function ProblemSheetCard({ sheet }: { sheet: KmleCpxSituationCard }) {
  const [expanded, setExpanded] = useState(false)
  return (
    <section className="cpx-result-card" data-testid="cpx-sheet-card" aria-label="문제지">
      <button type="button" className="cpx-expand-header" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <span className="type-title-small cpx-black cpx-grow">문제지</span>
        <Icon name={expanded ? 'ExpandLess' : 'ExpandMore'} contentDescription={expanded ? '접기' : '펼치기'} />
      </button>
      {expanded && <KmleProblemSheet card={sheet} complaintHint />}
    </section>
  )
}

// @android ExamReviewCard
/** Every scripted finding, marked by whether the learner examined for it. */
export function ExamReviewCard({ rows }: { rows: readonly KmleCpxExamReviewRow[] }) {
  const done = rows.filter((it) => it.performed).length
  return (
    <ResultCard title={`이 환자의 실제 진찰 소견 (진찰함 ${done} / ${rows.length})`} testId="cpx-exam-review-card">
      <p className="type-body-small cpx-muted">
        학습용 소견입니다. 실제 시험에서는 표준화 환자의 반응이나 모형으로 확인합니다. 소견은 의무기록처럼 영어로 적혀 있습니다.
      </p>
      {rows.map((row, i) => {
        const tone = row.performed ? 'done' : 'gray'
        return (
          <div key={`${row.maneuver}-${i}`} className="cpx-row cpx-top cpx-gap-8" data-testid="cpx-exam-review-row">
            <span className={`cpx-badge cpx-badge--wide cpx-tone--${tone} type-label-small cpx-bold`} data-tone={tone}>{row.performed ? '진찰함' : '안 함'}</span>
            <div className="cpx-col cpx-grow">
              <p className={`type-body-medium cpx-semibold${row.painful ? ' cpx-tone--missed cpx-tone-text' : ''}`} data-testid="cpx-exam-review-name">
                {row.name + (row.painful ? ' · 압통/통증 있음' : '')}
              </p>
              <p className="type-body-small cpx-muted">{row.finding}</p>
              <PeAtlasLinks maneuvers={[row.maneuver]} lang="ko" />
            </div>
          </div>
        )
      })}
    </ResultCard>
  )
}

// @android ModelLinesCard
/** 이렇게 말해 보세요: each situation (if any) and the better line in curly quotes. */
export function ModelLinesCard({ lines }: { lines: readonly KmleCpxScorecardModelLine[] }) {
  return (
    <ResultCard title="이렇게 말해 보세요" testId="cpx-model-lines-card">
      {lines.map((line, i) => (
        <div key={i} className="cpx-col cpx-gap-8">
          {!ktIsBlank(line.situation) && <p className="type-label-medium cpx-muted">{line.situation}</p>}
          <p className="type-body-medium cpx-semibold">{`“${line.better}”`}</p>
        </div>
      ))}
    </ResultCard>
  )
}

// @android TranscriptCard
/** 대화 기록, collapsed by default: "나: …" for doctor turns (SemiBold), "환자: …" for the rest. */
export function TranscriptCard({ transcript }: { transcript: readonly TranscriptPair[] }) {
  const [expanded, setExpanded] = useState(false)
  return (
    <section className="cpx-result-card cpx-gap-6" data-testid="cpx-transcript-card" aria-label="대화 기록">
      <button type="button" className="cpx-expand-header" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <span className="type-title-small cpx-black cpx-grow">대화 기록</span>
        <Icon name={expanded ? 'ExpandLess' : 'ExpandMore'} contentDescription={expanded ? '접기' : '펼치기'} />
      </button>
      {expanded && transcript.filter(([, text]) => !ktIsBlank(text)).map(([role, text], i) => {
        const doctor = role === 'doctor'
        return <p key={i} className={`type-body-small ${doctor ? 'cpx-semibold' : 'cpx-normal'}`} data-testid="cpx-transcript-turn">{(doctor ? '나: ' : '환자: ') + text}</p>
      })}
    </section>
  )
}
