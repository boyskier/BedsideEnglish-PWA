// ui/screens/KmleCpxScreens.kt L102-L506 and L641-L716: the Korean CPX home (S45) — hero card with
// stats, the free-key card, the mock-exam card, the 증상별 / 전체 케이스 pickers — and the
// pre-station problem-sheet dialog (S49). KOREAN_CPX.md §2.1, §2.2, §3. Korean-only copy.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertDialog, Button, CircularProgressIndicator, FilterChip, OutlinedButton, OutlinedTextField, Switch, TextButton,
} from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { useSaveable } from '@/ui/theme/saveable'
import { useFlow } from '@/state/useFlow'
import type { KmleCpxLaunch, MainViewModel } from '@/state/MainViewModel'
import { launchScope, launchSituationCard, type KmleCaseRow, type KmlePrefs } from '@/state/cpx/KmleCpxController'
import { KmleCpx, type KmleCpxPresentation } from '@/domain/analysis/KmleCpx'
import { ktIsBlank } from '@/lib/kt'
import { caseRowSubtitle, filterCaseRows, groupBy, homeStats, systemLabel } from './cpxModel'
import { useCpxPlatform } from './CpxPlatform'
import { GroupHeader, LoadingRow, ScorePill, type SetBackHandler } from './KmleCpxWidgets'
import { KmleProblemSheet } from './KmleProblemSheet'
import { KmleStudyScreen } from './KmleStudyScreen'
import './cpx.css'
import { useCpxEntry } from '@/pwa/cpxEntry'
import { groupedPresentations, matchesPresentation } from '@/domain/content/cpxNavigation'
import { CpxWebsiteEntry, CpxWebsiteKeyDialog } from './CpxWebsiteEntry'
import { HomeScreenTip } from '@/pwa/HomeScreenTip'

export const AI_STUDIO_KEY_URL = 'https://aistudio.google.com/apikey'
/** PWA-ONLY: our step-by-step Gemini key guide (real AI Studio screenshots), offered next to the AI Studio button. */
export const KEY_GUIDE_URL_KO = 'https://bedsideenglish.com/gemini-api-free-tier?lang=ko#getting-a-key'
export const KEY_GUIDE_URL_EN = 'https://bedsideenglish.com/gemini-api-free-tier?lang=en#getting-a-key'

/** The three numbered steps of the free-key card (one Text with line breaks, KmleCpxScreens.kt:262). */
const FREE_KEY_STEPS = `1. aistudio.google.com 에 Google 계정으로 로그인
2. 'Get API key' → 'Create API key'
3. 키를 복사해 설정 → API 키에 붙여넣기`

export interface KmleCpxHomeScreenProps {
  viewModel: MainViewModel
  /** `startGated { startSession("kmle_cpx", caseId, title, caseJson) }` */
  onStart: (launch: KmleCpxLaunch) => void
  onOpenHistory: () => void
  /** Default: `viewModel.openKmlePeer`. */
  onStartPeer?: (launch: KmleCpxLaunch) => void
  onOpenSettings?: () => void
  /** Registers the study / OSCE Back steps with the shell. */
  setBackHandler?: SetBackHandler
  /** `Collection.random()` for "안 해 본 임상표현 하기" (tests pass a fixed one). */
  random?: () => number
}

// @android KmleCpxHomeScreen
export function KmleCpxHomeScreen({ viewModel: vm, onStart, onOpenHistory, onStartPeer, onOpenSettings, setBackHandler, random = Math.random }: KmleCpxHomeScreenProps) {
  const platform = useCpxPlatform()
  const { entry, clear: clearEntry } = useCpxEntry()
  const geminiKey = useFlow(vm.geminiApiKey)
  const allSessions = useFlow(vm.kmleSessions)
  const kmlePrefs = useFlow(vm.kmlePrefs)
  const preparingMock = useFlow(vm.kmleMockPreparing)
  const [studying, setStudying] = useSaveable('cpx:home:studying', false)
  const [presentations, setPresentations] = useState<KmleCpxPresentation[] | null>(null)
  const [poolSizes, setPoolSizes] = useState<ReadonlyMap<string, number>>(new Map())
  useEffect(() => {
    let alive = true
    void (async () => {
      const list = await vm.loadKmlePresentations()
      if (alive) setPresentations(list)
      const sizes = await vm.kmlePoolSizes()
      if (alive) setPoolSizes(sizes)
    })().catch((e: unknown) => vm.handleUiException('loading the CPX stations', e))
    return () => { alive = false }
  }, [vm])

  // "전체 케이스" lists the whole case library; loaded only once the learner opens that view.
  const [browseAll, setBrowseAll] = useSaveable('cpx:home:browseAll', false)
  const [caseRows, setCaseRows] = useState<KmleCaseRow[] | null>(null)
  const [query, setQuery] = useSaveable('cpx:home:query', '')
  const [stationQuery, setStationQuery] = useState(entry && !entry.error ? entry.title : '')
  const [stationGroup, setStationGroup] = useState('')
  const [keyRequiredLaunch, setKeyRequiredLaunch] = useState<KmleCpxLaunch | null>(null)
  const clearStationEntry = () => { clearEntry(); setStationQuery(''); setStationGroup(''); setStudying(false); setBrowseAll(false) }
  const caseRowsRequested = useRef(false)
  useEffect(() => {
    if (entry || !browseAll || caseRowsRequested.current) return
    caseRowsRequested.current = true
    let alive = true
    void vm.loadKmleCaseRows().then((rows) => { if (alive) setCaseRows(rows) })
      .catch((e: unknown) => { caseRowsRequested.current = false; vm.handleUiException('loading the CPX cases', e) })
    return () => { alive = false }
  }, [browseAll, vm, entry])

  const stats = useMemo(() => homeStats(allSessions, presentations), [allSessions, presentations])

  const [preparing, setPreparing] = useState<string | null>(null)
  const preparingRef = useRef<string | null>(null)
  const [pendingLaunch, setPendingLaunch] = useState<KmleCpxLaunch | null>(null)
  const [pendingTitle, setPendingTitle] = useState('')
  // Set only for a station pick, where "다른 환자" draws another case from the same station.
  const [pendingRetry, setPendingRetry] = useState<(() => void) | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  const prepare = useCallback((key: string, title: string, load: () => Promise<KmleCpxLaunch | null>, retry: (() => void) | null) => {
    // Single-flight: every other pick is ignored until this one is done.
    if (preparingRef.current != null) return
    preparingRef.current = key
    setPreparing(key)
    void (async () => {
      let launch: KmleCpxLaunch | null = null
      try {
        launch = await load()
      } catch {
        launch = null
      }
      preparingRef.current = null
      if (!mounted.current) return
      setPreparing(null)
      if (launch == null) {
        setLoadError(`'${title}' 증례를 불러오지 못했습니다.`)
      } else {
        setPendingTitle(title)
        setPendingRetry(() => retry)
        setPendingLaunch(launch)
      }
    })()
  }, [])

  const preparePresentation = useCallback((p: KmleCpxPresentation) => {
    prepare(p.id, p.title, () => vm.prepareKmleCpxSession(p.id), () => preparePresentation(p))
  }, [prepare, vm])

  const prepareCase = useCallback((row: KmleCaseRow) => {
    prepare(row.caseId, row.presentationTitle, () => vm.prepareKmleCpxCase(row.caseId), null)
  }, [prepare, vm])

  // The study screen's own state is saveable, so the open station sheet survives the S49 dialog,
  // which takes the study screen out of composition (ODDITY CPX-8, UX-CPX-141).
  if (studying && pendingLaunch == null && !entry) {
    return (
      <>
        <KmleStudyScreen viewModel={vm} onClose={() => setStudying(false)} onPractice={preparePresentation} setBackHandler={setBackHandler} initialPresentations={presentations ?? undefined} />
        {loadError != null && <LoadFailureDialog message={loadError} onDismiss={() => setLoadError(null)} />}
      </>
    )
  }

  const pick = <T,>(items: readonly T[]): T => items[Math.min(items.length - 1, Math.floor(random() * items.length))]
  const onMockFailed = () => setLoadError('모의고사 스테이션을 불러오지 못했습니다.')
  const filtered = caseRows == null ? [] : filterCaseRows(caseRows, query)
  const stations = (presentations ?? []).filter((p) => entry && !entry.error ? p.id === entry.id : matchesPresentation(p, stationQuery))
  const stationGroups = groupedPresentations(stations, stationGroup)
  const entryPresentation = presentations?.find((p) => p.id === entry?.id)

  return (
    <div className="cpx-screen cpx-home cpx-gap-10" data-testid="cpx-home">
      {/* PWA-ONLY (ANDROID_ODDITIES CPX-PC-1): the two wrappers are `display: contents` on a phone,
          so the Android column is unchanged; a wide window shows a header band + full-width station grid. */}
      <div className="cpx-home__top">
      {entry && <CpxWebsiteEntry entry={entry} presentation={entryPresentation} preparing={preparing != null} onPrepare={() => { if (entryPresentation) preparePresentation(entryPresentation) }} onClear={clearStationEntry} />}
      {/* PWA-ONLY (DRIFT_LOG 2026-11-14): iPhone/iPad Safari "Add to Home Screen" tip (Korean CPX copy). */}
      {!entry && <HomeScreenTip savedSessionCount={allSessions.length} language="ko" />}
      <section className="cpx-hero">
        <div className="cpx-row cpx-center cpx-gap-8">
          <Icon name="MedicalServices" contentDescription={null} tint="var(--color-primary)" />
          <h1 className="type-title-large cpx-black">CPX 연습 (한국어)</h1>
        </div>
        <p className="type-body-medium cpx-top-6">
          증상이나 케이스를 고르면 국시 형식의 문제지를 보여 드려요. 표준화 환자와 한국어로 병력청취, 신체진찰, 설명까지 진행하면 체크리스트, 환자-의사 관계(PPI), 의학 내용으로 채점합니다. 병력청취만 연습할 수도 있어요.
        </p>
        <div className="cpx-row cpx-gap-16 cpx-top-10" data-testid="cpx-stats">
          <StatBlock label="연습한 스테이션" value={`${stats.records.length}회`} />
          <StatBlock label="최근 10회 평균" value={stats.recentMean != null ? `${stats.recentMean}점` : '—'} />
          {stats.officialItems.size > 0 && <StatBlock label="국시 임상표현" value={`${stats.practicedItems.size} / ${stats.officialItems.size}`} />}
        </div>
        <div className="cpx-row cpx-gap-8 cpx-top-10 cpx-wrap">
          <OutlinedButton onClick={onOpenHistory}>채점 기록 보기</OutlinedButton>
          <OutlinedButton onClick={() => { if (entry) clearStationEntry(); setStudying(true) }}>공부하기</OutlinedButton>
        </div>
        {stats.untried.size > 0 && (
          <div className="cpx-top-6">
            <Button onClick={() => preparePresentation(pick(pick([...stats.untried.values()])))}>
              {`안 해 본 임상표현 하기 (${stats.untried.size}개 남음)`}
            </Button>
          </div>
        )}
      </section>

      {ktIsBlank(geminiKey) && (
        <section className="cpx-free-key cpx-col cpx-gap-6" data-testid="cpx-free-key">
          <h2 className="type-title-medium cpx-black">무료로 시작하기</h2>
          <p className="type-body-medium">
            이 앱은 무료이고 광고가 없어요. AI 환자와 채점은 본인의 Gemini API 키로 돌아가는데, Google AI Studio의 무료 키로 비용 없이 연습할 수 있어요.
          </p>
          <p className="type-body-small cpx-pre-line">{FREE_KEY_STEPS}</p>
          <p className="type-label-small cpx-free-key__note">
            무료 등급에서는 Google이 대화를 서비스 개선에 쓸 수 있어요. 실제 환자 정보나 개인 정보는 말하지 마세요. 키 없이도 '공부하기'는 쓸 수 있어요.
          </p>
          <div className="cpx-row cpx-gap-8 cpx-wrap">
            <Button onClick={() => platform.openExternal(AI_STUDIO_KEY_URL)}>무료 키 만들기</Button>
            <OutlinedButton onClick={() => onOpenSettings?.()}>설정 열기</OutlinedButton>
            <TextButton data-testid="cpx-free-key-guide" onClick={() => platform.openExternal(KEY_GUIDE_URL_KO)}>키 발급 가이드 보기</TextButton>
          </div>
        </section>
      )}

      <section className="cpx-mock-card cpx-col cpx-gap-6" data-testid="cpx-mock-card">
        <h2 className="type-title-medium cpx-black">실전 모의고사</h2>
        <p className="type-body-small">국시처럼 서로 다른 임상표현 스테이션을 연달아 봅니다. 12분 자동 종료, 힌트 없음, 결과는 마지막에 한꺼번에.</p>
        <div className="cpx-row cpx-center cpx-gap-8 cpx-wrap">
          <Button disabled={preparingMock} onClick={() => { void vm.startKmleMockExam(9, onMockFailed) }}>9개 스테이션</Button>
          <OutlinedButton disabled={preparingMock} onClick={() => { void vm.startKmleMockExam(3, onMockFailed) }}>빠르게 3개</OutlinedButton>
          {preparingMock && <CircularProgressIndicator size={20} strokeWidth={2} ariaLabel="모의고사 준비 중" />}
        </div>
      </section>
      </div>

      <div className="cpx-home__main">
      <div className="cpx-row cpx-gap-8" role="group" aria-label="보기">
        <FilterChip selected={entry != null || !browseAll} onClick={() => setBrowseAll(false)} label="증상별" />
        <FilterChip selected={entry == null && browseAll} onClick={() => { if (entry) clearStationEntry(); setBrowseAll(true) }} label="전체 케이스" />
      </div>

      {entry && browseAll && <TextButton onClick={() => setBrowseAll(false)}>연결된 임상표현 보기</TextButton>}
      {entry || !browseAll ? (
        <>
        <OutlinedTextField value={stationQuery} onValueChange={(value) => { if (entry) clearStationEntry(); setStationQuery(value); setStationGroup('') }} label="임상표현 검색" singleLine />
        {!entry && <div className="cpx-row cpx-wrap cpx-gap-6" role="group" aria-label="계통별 임상표현">
          <FilterChip selected={!stationGroup} onClick={() => setStationGroup('')} label="전체" />
          {groupedPresentations(presentations ?? []).map(([label]) => <FilterChip key={label} selected={stationGroup === label} onClick={() => setStationGroup(label)} label={label} />)}
        </div>}
        <p className="type-body-small cpx-muted" role="status">{`${new Set(stationGroups.flatMap(([, ps]) => ps.map((p) => p.id))).size}개 임상표현`}</p>
        {
        presentations == null ? <LoadingRow />
          : stationGroups.length === 0 ? <p className="type-body-large cpx-muted">표시할 증상이 없습니다.</p>
            : stationGroups.map(([category, group]) => (
              <section key={`header_${category}`} className="cpx-col cpx-gap-10 cpx-card-group" data-category={category}>
                <GroupHeader text={category} />
                {group.map((p) => (
                  <PresentationCard
                    key={p.id}
                    presentation={p}
                    caseCount={poolSizes.get(p.id) ?? p.caseIds.length}
                    latestScore={stats.latestByPresentation.get(p.id) ?? null}
                    loading={preparing === p.id}
                    onClick={() => preparePresentation(p)}
                  />
                ))}
              </section>
            ))}
        </>
      ) : (
        <>
          <OutlinedTextField value={query} onValueChange={setQuery} label="증상, 진료과, 나이로 찾기" singleLine />
          {caseRows == null ? <LoadingRow /> : (
            <>
              <p className="type-body-small cpx-muted" data-testid="cpx-case-count">{`${filtered.length}개 케이스 · 진단은 채점 후에 공개됩니다`}</p>
              {[...groupBy(filtered, (it) => it.system)].map(([system, group]) => (
                <section key={`system_${system}`} className="cpx-col cpx-gap-10 cpx-card-group" data-system={system}>
                  <GroupHeader text={`${systemLabel(system)} (${group.length})`} />
                  {group.map((row) => (
                    <CaseRowCard
                      key={`case_${row.caseId}`}
                      row={row}
                      played={stats.playedCaseIds.has(row.caseId)}
                      loading={preparing === row.caseId}
                      onClick={() => prepareCase(row)}
                    />
                  ))}
                </section>
              ))}
            </>
          )}
        </>
      )}
      </div>

      {pendingLaunch != null && (
        <DoorNoteDialog
          title={pendingTitle}
          launch={pendingLaunch}
          prefs={kmlePrefs}
          onPrefs={(prefs) => vm.updateKmlePrefs(prefs)}
          onScope={(scope) => setPendingLaunch(vm.rescopeKmleLaunch(pendingLaunch, scope))}
          onPeer={() => {
            const launch = pendingLaunch
            setPendingLaunch(null)
            if (onStartPeer) onStartPeer(launch)
            else vm.openKmlePeer(launch)
          }}
          onStart={() => {
            const launch = pendingLaunch
            setPendingLaunch(null)
            if (ktIsBlank(geminiKey) && (entry || vm.voiceBackend.value === 'demo')) { setKeyRequiredLaunch(launch); return }
            if (entry) vm.updateVoiceBackend('gemini')
            onStart(launch)
          }}
          onAnotherPatient={pendingRetry == null ? null : () => {
            setPendingLaunch(null)
            pendingRetry()
          }}
          onDismiss={() => setPendingLaunch(null)}
        />
      )}
      {keyRequiredLaunch && <CpxWebsiteKeyDialog
        onSettings={() => { setKeyRequiredLaunch(null); onOpenSettings?.() }}
        onDemo={() => { const launch = keyRequiredLaunch; setKeyRequiredLaunch(null); vm.updateVoiceBackend('demo'); onStart(launch) }}
        onDismiss={() => setKeyRequiredLaunch(null)}
      />}
      {loadError != null && <LoadFailureDialog message={loadError} onDismiss={() => setLoadError(null)} />}
    </div>
  )
}

/** The "불러오기 실패" alert (KmleCpxScreens.kt:394-401): one "확인" button. */
function LoadFailureDialog({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  return (
    <AlertDialog
      onDismissRequest={onDismiss}
      title="불러오기 실패"
      text={message}
      confirmButton={<TextButton onClick={onDismiss}>확인</TextButton>}
    />
  )
}

// @android CaseRowCard
/** One case in 전체 케이스: patient · complaint, then station · difficulty · 연습함. No diagnosis. */
export function CaseRowCard({ row, played, loading, onClick }: { row: KmleCaseRow; played: boolean; loading: boolean; onClick: () => void }) {
  return (
    <button type="button" className="cpx-card cpx-card--case" disabled={loading} onClick={onClick} data-testid="cpx-case-row" data-case-id={row.caseId}>
      <span className="cpx-col cpx-grow">
        <span className="type-body-large cpx-semibold">{`${KmleCpx.patientLabel(row.age, row.gender)} · ${row.doorComplaint}`}</span>
        <span className="type-body-small cpx-muted">{caseRowSubtitle(row, played)}</span>
      </span>
      {loading && <CircularProgressIndicator size={22} strokeWidth={2} ariaLabel="불러오는 중" />}
    </button>
  )
}

// @android StatBlock
/** Label (labelSmall, onSurfaceVariant) over value (titleMedium Bold). */
export function StatBlock({ label, value }: { label: string; value: string }) {
  return (
    <div className="cpx-col" data-testid="cpx-stat" data-label={label}>
      <span className="type-label-small cpx-muted">{label}</span>
      <span className="type-title-medium cpx-bold">{value}</span>
    </div>
  )
}

// @android PresentationCard
/** One station in 증상별: title, "증례 N개 · groups" on one line, spinner or the latest score pill. */
export function PresentationCard({ presentation, caseCount, latestScore, loading, onClick }: {
  presentation: KmleCpxPresentation; caseCount: number; latestScore: number | null; loading: boolean; onClick: () => void
}) {
  return (
    <button type="button" className="cpx-card cpx-card--station" disabled={loading} onClick={onClick} data-testid="cpx-presentation-card" data-presentation-id={presentation.id}>
      <span className="cpx-col cpx-grow">
        <span className="type-title-medium cpx-bold">{presentation.title}</span>
        <span className="type-body-small cpx-muted cpx-lines-1" data-testid="cpx-presentation-subtitle">
          {`증례 ${caseCount}개 · ` + presentation.groups.map((it) => it.label).join(' · ')}
        </span>
      </span>
      {loading ? <CircularProgressIndicator size={22} strokeWidth={2} ariaLabel="불러오는 중" /> : latestScore != null ? <ScorePill score={latestScore} /> : null}
    </button>
  )
}

export interface DoorNoteDialogProps {
  title: string
  launch: KmleCpxLaunch
  prefs: KmlePrefs
  onPrefs: (prefs: KmlePrefs) => void
  onScope: (scope: string) => void
  onPeer: () => void
  onStart: () => void
  /** null for a case picked in 전체 케이스 (no "다른 환자"). */
  onAnotherPatient: (() => void) | null
  onDismiss: () => void
}

// @android DoorNoteDialog
/** S49: the problem sheet, the practice scope chips, the four practice switches and the actions. */
export function DoorNoteDialog({ title, launch, prefs, onPrefs, onScope, onPeer, onStart, onAnotherPatient, onDismiss }: DoorNoteDialogProps) {
  const card = useMemo(() => launchSituationCard(launch), [launch])
  return (
    <AlertDialog
      onDismissRequest={onDismiss}
      className="cpx-dialog cpx-door-dialog"
      title={<span className="cpx-black">{title}</span>}
      text={
        <div className="cpx-dialog__body cpx-gap-10">
          {card != null
            ? <KmleProblemSheet card={card} complaintHint={prefs.showComplaint} />
            : <p className="cpx-door-note type-title-medium" data-testid="cpx-door-note">{launch.doorNote ?? ''}</p>}
          <p className="type-label-large cpx-primary">연습 범위</p>
          <div className="cpx-row cpx-wrap cpx-gap-6" role="group" aria-label="연습 범위">
            {KmleCpx.SCOPES.map((scope) => (
              <FilterChip key={scope} selected={launchScope(launch) === scope} onClick={() => onScope(scope)} label={KmleCpx.scopeLabel(scope)} />
            ))}
          </div>
          <PrefSwitch label="주호소 미리 보기 (학교 실습 형식)" checked={prefs.showComplaint} onChange={(it) => onPrefs({ ...prefs, showComplaint: it })} />
          <PrefSwitch label="진찰하면 소견 보여 주기 (학습용)" checked={prefs.showFindings} onChange={(it) => onPrefs({ ...prefs, showFindings: it })} />
          <PrefSwitch label="실전 타이머: 시간이 끝나면 자동 종료" checked={prefs.strictTimer} onChange={(it) => onPrefs({ ...prefs, strictTimer: it })} />
          <PrefSwitch label="진료 중 체크리스트 힌트 보기 (초보용)" checked={prefs.showChecklistHint} onChange={(it) => onPrefs({ ...prefs, showChecklistHint: it })} />
          <p className="type-body-small cpx-muted">
            2026년 국시처럼 문제지에는 주호소가 없습니다. 환자에게 직접 물어보세요. 환자는 물어본 것에만 짧게 대답합니다. 신체진찰은 무엇을 어떻게 하는지 말로 하세요. 종료 2분 전에 알려 드립니다.
          </p>
        </div>
      }
      // One column for every action: a multi-button confirm slot collides with the dismiss row on a phone.
      confirmButton={
        <div className="cpx-door-actions" data-testid="cpx-door-actions">
          <Button fullWidth onClick={onStart}>입실 · AI 환자와 시작</Button>
          <OutlinedButton fullWidth onClick={onPeer}>친구와 역할극 (AI 채점)</OutlinedButton>
          <div className="cpx-row cpx-end">
            {onAnotherPatient != null && <TextButton onClick={onAnotherPatient}>다른 환자</TextButton>}
            <TextButton onClick={onDismiss}>취소</TextButton>
          </div>
        </div>
      }
    />
  )
}

// @android PrefSwitch
/** A labelled switch whose whole row toggles it. */
export function PrefSwitch({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return <Switch className="cpx-pref-switch" checked={checked} onCheckedChange={onChange} label={<span className="type-body-medium">{label}</span>} />
}
