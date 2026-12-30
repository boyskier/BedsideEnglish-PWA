// ui/screens/KmleStudyScreen.kt: 공부하기 (S53) — every station's checklist as a study sheet (no
// API, no microphone) and the learner's own most-missed items across graded stations — and the
// station study sheet (S54). The sheet is the app's own rubric, the same one the grader uses.
// KOREAN_CPX.md §2.9, §2.10. Korean-only copy.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Button, IconButton } from '@/ui/components'
import { useSaveable } from '@/ui/theme/saveable'
import { useFlow } from '@/state/useFlow'
import type { MainViewModel } from '@/state/MainViewModel'
import { KmleCpx, type KmleCpxCommon, type KmleCpxItem, type KmleCpxPresentation } from '@/domain/analysis/KmleCpx'
import { ktIsBlank } from '@/lib/kt'
import { groupBy, weakItems, type WeakItem } from './cpxModel'
import { useCpxBack, type SetBackHandler } from './KmleCpxWidgets'
import { KmleOsceScreen } from './KmleOsceScreen'
import './cpx.css'
import { PeAtlasDialog } from '@/app/screens/atlas/PeAtlasScreen'

export interface KmleStudyScreenProps {
  viewModel: MainViewModel
  onClose: () => void
  onPractice: (presentation: KmleCpxPresentation) => void
  setBackHandler?: SetBackHandler
  /** Stations the host already loaded, so a sheet reopened after S49 shows at once instead of the empty list. */
  initialPresentations?: KmleCpxPresentation[]
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

// @android KmleStudyScreen
export function KmleStudyScreen({ viewModel: vm, onClose, onPractice, setBackHandler, initialPresentations }: KmleStudyScreenProps) {
  const sessions = useFlow(vm.kmleSessions)
  const [presentations, setPresentations] = useState<KmleCpxPresentation[]>(initialPresentations ?? [])
  const [common, setCommon] = useState<KmleCpxCommon | null>(null)
  useEffect(() => {
    let alive = true
    void (async () => {
      const list = await vm.loadKmlePresentations()
      if (alive) setPresentations(list)
      const rubric = await vm.loadKmleCommon()
      if (alive) setCommon(rubric)
    })().catch((e: unknown) => vm.handleUiException('loading the CPX study sheets', e))
    return () => { alive = false }
  }, [vm])
  // rememberSaveable: kept across the S49 dialog, which takes this screen out of composition.
  const [openId, setOpenId] = useSaveable<string | null>('cpx:study:openId', null)
  const [showOsce, setShowOsce] = useSaveable('cpx:study:showOsce', false)
  const [showAtlas, setShowAtlas] = useState(false)
  const weak = useMemo(() => weakItems(sessions), [sessions])
  const open = presentations.find((it) => it.id === openId) ?? null

  // One level owns Back: the OSCE screen registers its own; else the open sheet, else the list.
  useCpxBack(setBackHandler, showOsce ? null : open != null ? () => setOpenId(null) : onClose)

  if (showOsce) return <KmleOsceScreen viewModel={vm} onClose={() => setShowOsce(false)} setBackHandler={setBackHandler} />

  if (open != null) {
    return (
      <StationStudySheet
        p={open}
        common={common}
        weak={weak.filter((it) => it.presentationId === open.id || it.presentationId === '')}
        onBack={() => setOpenId(null)}
        onPractice={() => onPractice(open)}
      />
    )
  }

  // toSortedMap(): official items in ascending (UTF-16 code unit) order.
  const official = [...groupBy(presentations.filter((it) => !ktIsBlank(it.kmleItem)), (it) => it.kmleItem)].sort((a, b) => compare(a[0], b[0]))
  const extra = presentations.filter((it) => ktIsBlank(it.kmleItem))

  return (
    <div className="cpx-screen cpx-study cpx-gap-10" data-testid="cpx-study">
      {showAtlas && <PeAtlasDialog lang="ko" onDismiss={() => setShowAtlas(false)} />}
      <div className="cpx-row cpx-center">
        <IconButton icon="ArrowBack" contentDescription="뒤로" onClick={onClose} />
        <h1 className="type-title-large cpx-black">공부하기</h1>
      </div>
      <button type="button" className="cpx-osce-entry" onClick={() => setShowOsce(true)} data-testid="cpx-osce-entry">
        <span className="type-title-small cpx-black">기본진료술기 (OSCE) 체크리스트</span>
        <span className="type-body-small">심폐소생술, 제세동, 기관삽관, 드레싱, 국소마취, 봉합, 정맥주사·수혈, 정맥·동맥 채혈 — 단계별 셀프 체크와 12분 타이머</span>
      </button>
      <button type="button" className="cpx-osce-entry" onClick={() => setShowAtlas(true)}><strong>신체진찰 아틀라스 (P/E)</strong><span>검사별 움직이는 그림, 하는 법, 환자 안내 멘트, 양성·음성의 의미 — 영어(IMG) 안내도 함께</span></button>
      {weak.length > 0 && (
        <ResultLikeCard title="내가 자주 놓치는 항목" testId="cpx-weak-card">
          <p className="type-body-small cpx-muted">채점된 스테이션에서 누락·부분 수행이 많았던 항목입니다.</p>
          {weak.slice(0, 10).map((w, i) => (
            <div key={i} className="cpx-col" data-testid="cpx-weak-row">
              <p className="type-body-medium cpx-semibold cpx-pre">{`${w.text}  · ${w.missed}/${w.seen}회 놓침`}</p>
              {!ktIsBlank(w.say) && <p className="type-body-small cpx-primary">{`예: ${w.say}`}</p>}
            </div>
          ))}
        </ResultLikeCard>
      )}
      <SectionHeader text={`국시 임상표현 (${official.length}개 항목)`} />
      {official.map(([item, stations]) => stations.map((p) => (
        <StudyRow key={`study_${p.id}`} p={p} subtitle={item} onClick={() => setOpenId(p.id)} />
      )))}
      {extra.length > 0 && (
        <>
          <SectionHeader text="보충 스테이션 (국시 목록 밖)" />
          {extra.map((p) => <StudyRow key={`study_extra_${p.id}`} p={p} subtitle={p.category} onClick={() => setOpenId(p.id)} />)}
        </>
      )}
    </div>
  )
}

// @android SectionHeader
export function SectionHeader({ text }: { text: string }) {
  return <h2 className="cpx-group-header type-title-small cpx-bold cpx-primary" data-testid="cpx-study-header">{text}</h2>
}

// @android StudyRow
/** One station: title over the official item (or, for a supplementary station, its category). */
export function StudyRow({ p, subtitle, onClick }: { p: KmleCpxPresentation; subtitle: string; onClick: () => void }) {
  return (
    <button type="button" className="cpx-card cpx-card--study" onClick={onClick} data-testid="cpx-study-row" data-presentation-id={p.id}>
      <span className="cpx-col cpx-grow">
        <span className="type-title-small cpx-bold">{p.title}</span>
        <span className="type-body-small cpx-muted">{subtitle}</span>
      </span>
    </button>
  )
}

// @android ResultLikeCard
/** A titled bordered card (16dp radius, 16dp padding, 8dp spacing), like the result screen's. */
export function ResultLikeCard({ title, children, testId }: { title: string; children?: ReactNode; testId?: string }) {
  return (
    <section className="cpx-result-card" data-testid={testId ?? 'cpx-study-card'} aria-label={title}>
      <h2 className="type-title-small cpx-black">{title}</h2>
      {children}
    </section>
  )
}

export interface StationStudySheetProps {
  p: KmleCpxPresentation
  common: KmleCpxCommon | null
  weak: readonly WeakItem[]
  onBack: () => void
  onPractice: () => void
}

// @android StationStudySheet
/** S54: one station's differential flow, own weak items, checklist items, grader notes and the common flow. */
export function StationStudySheet({ p, common, weak, onBack, onPractice }: StationStudySheetProps) {
  const groupLabels = new Map(p.groups.map((it) => [it.key, it.label]))
  const relevantWeak = weak.slice(0, 5)
  const commonLines = common == null
    ? []
    : [...common.opening, ...common.historyBefore, ...common.historyAfter, ...common.examBefore, ...common.examAfter, ...common.education]
  return (
    <div className="cpx-screen cpx-study-sheet cpx-gap-12" data-testid="cpx-study-sheet" data-presentation-id={p.id}>
      <div className="cpx-row cpx-center">
        <IconButton icon="ArrowBack" contentDescription="뒤로" onClick={onBack} />
        <div className="cpx-col cpx-grow">
          <h1 className="type-title-large cpx-black">{p.title}</h1>
          <p className="type-body-small" data-testid="cpx-study-sheet-subtitle">{[p.kmleItem, p.englishTitle].filter((it) => !ktIsBlank(it)).join(' · ')}</p>
        </div>
      </div>
      <Button fullWidth onClick={onPractice}>이 증상으로 연습하기</Button>
      {p.groups.length > 0 && (
        <ResultLikeCard title="문제 해결 흐름 (감별 범주)">
          {p.groups.map((g) => (
            <div key={g.key} className="cpx-col">
              <p className="type-body-medium cpx-bold">{g.label}</p>
              <p className="type-body-small cpx-muted">{g.examples.join(' · ')}</p>
            </div>
          ))}
        </ResultLikeCard>
      )}
      {relevantWeak.length > 0 && (
        <ResultLikeCard title="이 스테이션에서 내가 놓친 것" testId="cpx-station-weak-card">
          {relevantWeak.map((it, i) => <p key={i} className="type-body-medium" data-testid="cpx-station-weak-row">{`• ${it.text} (${it.missed}/${it.seen})`}</p>)}
        </ResultLikeCard>
      )}
      <StudyItems title="병력청취 (증상별 항목)" items={p.history} groupLabels={groupLabels} />
      {p.tasks.includes(KmleCpx.TASK_EXAM) && p.physicalExam.length > 0 && <StudyItems title="신체진찰" items={p.physicalExam} groupLabels={groupLabels} />}
      {p.tasks.includes(KmleCpx.TASK_EDUCATION) && p.education.length > 0 && <StudyItems title="환자교육 (증상별 항목)" items={p.education} groupLabels={groupLabels} />}
      {p.graderNotes.length > 0 && (
        <ResultLikeCard title="검사·치료 핵심 (채점 기준)">
          {p.graderNotes.map((it, i) => <p key={i} className="type-body-medium">{`• ${it}`}</p>)}
        </ResultLikeCard>
      )}
      {common != null && (
        <ResultLikeCard title="모든 스테이션 공통 흐름" testId="cpx-common-flow-card">
          {commonLines.map((item, i) => (
            <div key={i} className="cpx-col">
              <p className="type-body-medium">{`• ${item.text}`}</p>
              {!ktIsBlank(item.say) && <p className="type-body-small cpx-primary cpx-pre">{`  예: ${item.say}`}</p>}
            </div>
          ))}
        </ResultLikeCard>
      )}
      <div className="cpx-spacer-24" />
    </div>
  )
}

/** `(tags.joinToString(", ") + if (conditional) " · 해당 시" else "").trim(' ', '·')`. */
export function studyTagLine(tags: readonly string[], conditional: boolean): string {
  const raw = tags.join(', ') + (conditional ? ' · 해당 시' : '')
  let start = 0
  let end = raw.length
  const strip = (c: string) => c === ' ' || c === '·'
  while (start < end && strip(raw[start])) start++
  while (end > start && strip(raw[end - 1])) end--
  return raw.slice(start, end)
}

// @android StudyItems
/** A rubric card: each item (key items bold red with ★), its group tags, its model line. */
export function StudyItems({ title, items, groupLabels }: { title: string; items: readonly KmleCpxItem[]; groupLabels: ReadonlyMap<string, string> }) {
  return (
    <ResultLikeCard title={title} testId="cpx-study-items">
      {items.map((item) => {
        const tags = item.tags.map((it) => groupLabels.get(it)).filter((it): it is string => it != null)
        return (
          <div key={item.id} className="cpx-col" data-testid="cpx-study-item">
            <p className={`type-body-medium ${item.key ? 'cpx-bold cpx-tone--missed cpx-tone-text' : 'cpx-normal'}`} data-key-item={String(item.key)}>{item.text + (item.key ? ' ★' : '')}</p>
            {(tags.length > 0 || item.conditional) && <p className="type-label-small cpx-muted" data-testid="cpx-study-tags">{studyTagLine(tags, item.conditional)}</p>}
            {!ktIsBlank(item.say) && <p className="type-body-small cpx-primary">{`"${item.say}"`}</p>}
          </div>
        )
      })}
      <p className="type-label-small cpx-muted">★ 놓치면 안 되는 항목</p>
    </ResultLikeCard>
  )
}
