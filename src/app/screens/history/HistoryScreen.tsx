// Port of ui/screens/HistoryScreen.kt list half (HISTORY_IMPORT_COST.md §2.1-§2.4, §5): the
// session list with search + mode filter, score trend, cost overlay, trash and restore. The
// read-only replay lives in SessionDetailScreen.tsx.
//
// State retention (§7, ODDITY HIST-2): the query and mode chip are saveable (useSaveable: they
// survive navigation and a reload); the open detail, cost overlay and dialogs are plain state.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AlertDialog, Button, CircularProgressIndicator, FilterChip, IconButton, OutlinedButton, OutlinedTextField, TextButton } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { useT } from '@/i18n'
import { useFlow } from '@/state/useFlow'
import type { MainViewModel } from '@/state/MainViewModel'
import type { EverydayPhrase } from '@/domain/analysis/EverydayPhrasebook'
import type { SessionEntity } from '@/domain/db/Entities'
import type { TabIndex } from '@/app/shell/ShellController'
import { roundToInt } from '@/lib/kt'
import { useSaveable } from '@/ui/theme/saveable'
import {
  HistoryModeFilter, averageSessionScore, datePart, filterHistorySessions, formatScoreDelta, historyModeFilterByName,
  historyModeKey, isUnanalyzedSession, scoreTrendPoints, trendDeltaOf, visibleHistoryModeFilters,
} from './historyModel'
import { ApiCostAnalyticsScreen } from './ApiCostAnalyticsScreen'
import { SessionDetailScreen } from './SessionDetailScreen'
import { useHistoryPlatform } from './HistoryPlatform'
import './history.css'

export interface HistoryScreenProps {
  viewModel: MainViewModel
  onNavigateToTab: (tab: TabIndex) => void
  /** `startGated { startSession("presentation", id, name, json) }` */
  onStartCase: (id: string, name: string, json: string) => void
  onOpenPhraseDrill?: (phrases: EverydayPhrase[]) => void
  /** The screen's BackHandler (cost overlay → close; detail → close; else the host's default). */
  setBackHandler?: (handler: (() => void) | null) => void
}

// @android HistoryScreen
export function HistoryScreen({ viewModel: vm, onNavigateToTab, onStartCase, onOpenPhraseDrill = () => {}, setBackHandler }: HistoryScreenProps) {
  const t = useT()
  const platform = useHistoryPlatform()
  const sessions = useFlow(vm.sessions)
  const backgroundAnalysisSessionIds = useFlow(vm.backgroundAnalysisSessionIds)
  const apiUsageEvents = useFlow(vm.apiUsageEvents)
  const [selectedSession, setSelectedSession] = useState<SessionEntity | null>(null)
  const [pendingTrashSession, setPendingTrashSession] = useState<SessionEntity | null>(null)
  const [showTrashDialog, setShowTrashDialog] = useState(false)
  const [showCostAnalytics, setShowCostAnalytics] = useState(false)
  const [caseNameQuery, setCaseNameQuery] = useSaveable<string>('hist:query', '')
  const [modeFilterName, setModeFilterName] = useSaveable<string>('hist:mode', HistoryModeFilter.ALL.name)
  const modeFilter = historyModeFilterByName(modeFilterName)
  const visibleSessions = useMemo(() => filterHistorySessions(sessions, caseNameQuery, modeFilter), [sessions, caseNameQuery, modeFilter])
  const clearFilters = () => { setCaseNameQuery(''); setModeFilterName(HistoryModeFilter.ALL.name) }

  // Back precedence (§7): cost overlay, then detail, then the host default.
  useEffect(() => {
    if (!setBackHandler) return
    setBackHandler(showCostAnalytics ? () => setShowCostAnalytics(false) : selectedSession != null ? () => setSelectedSession(null) : null)
  }, [setBackHandler, showCostAnalytics, selectedSession])
  useEffect(() => () => setBackHandler?.(null), [setBackHandler])

  if (showCostAnalytics) {
    return <ApiCostAnalyticsScreen sessions={sessions} apiUsageEvents={apiUsageEvents} onClose={() => setShowCostAnalytics(false)} />
  }

  if (selectedSession != null) {
    return (
      <SessionDetailScreen
        session={selectedSession}
        allSessions={sessions}
        viewModel={vm}
        onClose={() => setSelectedSession(null)}
        onOpenPhraseDrill={(phrases) => { setSelectedSession(null); onOpenPhraseDrill(phrases) }}
        onPresentToAttending={(launch) => {
          setSelectedSession(null)
          onNavigateToTab(1)
          onStartCase(launch.id, launch.title, launch.json)
        }}
      />
    )
  }

  return (
    <div className="hist-list" data-testid="history-screen">
      <h1 className="type-display-medium hist-extrabold hist-primary">{t('menu.history')}</h1>
      <p className="type-body-medium hist-on-bg-60">{t('Review your past medical scenarios, check rubrics, and inspect SOAP notes.')}</p>

      <HistoryFilterBar
        query={caseNameQuery}
        selectedMode={modeFilter}
        visibleCount={visibleSessions.length}
        totalCount={sessions.length}
        nursingTrackEnabled={platform.nursingTrackEnabled}
        onQueryChange={setCaseNameQuery}
        onModeChange={(m) => setModeFilterName(m.name)}
        onClear={clearFilters}
      />

      {visibleSessions.length > 0 && <ScoreTrendChart sessions={visibleSessions} />}

      <div className="hist-row hist-between" data-testid="history-actions">
        <OutlinedButton icon="Analytics" shape={10} className="hist-cost-btn" onClick={() => setShowCostAnalytics(true)}>{t('📊 API Cost & Pricing (2026)')}</OutlinedButton>
        <TextButton onClick={() => { void vm.loadTrash(); setShowTrashDialog(true) }}>{t('🗑 Trash')}</TextButton>
      </div>

      {sessions.length === 0 ? (
        <div className="hist-empty" data-testid="history-empty">
          <Icon name="History" contentDescription={t('No sessions')} size={64} tint="color-mix(in srgb, var(--color-primary) 30%, transparent)" />
          <p className="type-title-medium hist-bold">{t('No Sessions Completed Yet')}</p>
          <p className="type-body-medium hist-on-bg-50 hist-center">{t('Go to the Practice tab to start your first clinical history-taking session!')}</p>
          <Button onClick={() => onNavigateToTab(1)}>{t('▶ START: FIRST ENCOUNTER')}</Button>
        </div>
      ) : visibleSessions.length === 0 ? (
        <div className="hist-empty" data-testid="history-no-match">
          <Icon name="SearchOff" contentDescription={null} size={48} tint="var(--color-on-surface-variant)" />
          <p>{t('No sessions match this search and mode filter.')}</p>
          <TextButton onClick={clearFilters}>{t('history.clear_btn')}</TextButton>
        </div>
      ) : (
        <>
          <p className="type-label-small hist-bold hist-muted">{t('RECENT SESSIONS')}</p>
          {visibleSessions.map((session) => (
            <SessionHistoryRow
              key={session.id}
              session={session}
              isAnalyzingInBackground={backgroundAnalysisSessionIds.has(session.id)}
              onClick={() => setSelectedSession(session)}
              onTrash={() => setPendingTrashSession(session)}
              onRetryAnalysis={() => vm.retrySessionAnalysis(session)}
            />
          ))}
        </>
      )}

      {showTrashDialog && <TrashDialog viewModel={vm} onDismiss={() => setShowTrashDialog(false)} />}

      {pendingTrashSession != null && (
        <MoveSessionToTrashDialog
          session={pendingTrashSession}
          onConfirm={() => {
            // Android's `selectedSession?.id == session.id` branch is unreachable here (ODDITY HIST-5).
            void vm.trashSession(pendingTrashSession.id)
            setPendingTrashSession(null)
          }}
          onDismiss={() => setPendingTrashSession(null)}
        />
      )}
    </div>
  )
}

// @android HistoryFilterBar
function HistoryFilterBar({ query, selectedMode, visibleCount, totalCount, nursingTrackEnabled, onQueryChange, onModeChange, onClear }: {
  query: string; selectedMode: HistoryModeFilter; visibleCount: number; totalCount: number; nursingTrackEnabled: boolean
  onQueryChange: (q: string) => void; onModeChange: (m: HistoryModeFilter) => void; onClear: () => void
}) {
  const t = useT()
  return (
    <section className="hist-filter" data-testid="history-filter-bar">
      <OutlinedTextField
        value={query}
        onValueChange={onQueryChange}
        singleLine
        label={t('history.search_label')}
        placeholder={t('Search case name')}
        leadingIcon="Search"
        trailing={query.length > 0 ? <IconButton icon="Clear" contentDescription={t('history.clear_btn')} onClick={() => onQueryChange('')} /> : undefined}
      />
      <div className="hist-chips" data-testid="mode-chips">
        {visibleHistoryModeFilters(nursingTrackEnabled).map((mode) => (
          <FilterChip key={mode.name} selected={selectedMode === mode} label={t(mode.label)} onClick={() => onModeChange(mode)} />
        ))}
      </div>
      <div className="hist-row hist-between">
        <span className="type-label-small hist-muted" data-testid="history-count">{`${visibleCount} / ${totalCount} ` + t('sessions')}</span>
        {(query.length > 0 || selectedMode !== HistoryModeFilter.ALL) && <TextButton onClick={onClear}>{t('history.clear_btn')}</TextButton>}
      </div>
    </section>
  )
}

const CHART_HEIGHT = 160

/** Width of the chart container (ResizeObserver); the Canvas math is index-based in x. */
function useWidth(fallback = 320): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(fallback)
  useLayoutEffect(() => {
    const el = ref.current
    if (el == null) return
    const measure = () => { const w = el.clientWidth; if (w > 0) setWidth(w) }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, width]
}

// @android ScoreTrendChart
function ScoreTrendChart({ sessions }: { sessions: readonly SessionEntity[] }) {
  const t = useT()
  const points = useMemo(() => scoreTrendPoints(sessions), [sessions])
  const [ref, width] = useWidth()
  const delta = points.length >= 2 ? trendDeltaOf(points.map((it) => it.score)) : 0
  const scores = points.map((it) => it.score)
  const stepX = width / Math.max(1, scores.length - 1)
  const yFor = (score: number) => CHART_HEIGHT * (1 - Math.min(1, Math.max(0, score / 100)))
  const line = scores.map((s, i) => `${i === 0 ? 'M' : 'L'}${stepX * i},${yFor(s)}`).join(' ')
  const fill = scores.length > 0 ? `M0,${CHART_HEIGHT} ` + scores.map((s, i) => `L${stepX * i},${yFor(s)}`).join(' ') + ` L${stepX * (scores.length - 1)},${CHART_HEIGHT} Z` : ''
  return (
    <section className="hist-trend" data-testid="score-trend">
      <div className="hist-row hist-between">
        <span className="type-label-small hist-bold hist-primary">{t('SCORE TREND')}</span>
        {points.length >= 2 && (
          <span className="type-label-small hist-semibold" data-testid="trend-delta" data-tone={delta >= 0 ? 'primary' : 'error'}
            style={{ color: delta >= 0 ? 'var(--color-primary)' : 'var(--color-error)' }}>
            {formatScoreDelta(delta) + ' ' + t('vs. earlier sessions')}
          </span>
        )}
      </div>
      <div className="hist-spacer-12" />
      {points.length < 2 ? (
        <div className="hist-trend-empty">
          <p className="type-body-small hist-muted hist-center">{t('Complete a few more analyzed sessions to see your score trend.')}</p>
        </div>
      ) : (
        <>
          <div ref={ref} className="hist-trend-canvas">
            <svg width={width} height={CHART_HEIGHT} viewBox={`0 0 ${width} ${CHART_HEIGHT}`} role="img" aria-label={t('SCORE TREND')} data-testid="trend-svg">
              {[0, 50, 100].map((g) => (
                <line key={g} x1={0} x2={width} y1={yFor(g)} y2={yFor(g)} data-grid={g} className="hist-trend-grid" />
              ))}
              <path d={fill} className="hist-trend-fill" />
              <path d={line} className="hist-trend-line" />
              {scores.map((s, i) => (
                <circle key={i} cx={stepX * i} cy={yFor(s)} r={3.5} className="hist-trend-dot" data-score={s} data-testid="trend-dot" />
              ))}
            </svg>
          </div>
          <div className="hist-row hist-between">
            <span className="type-label-small hist-muted" data-testid="trend-first-date">{datePart(points[0].createdAt)}</span>
            <span className="type-label-small hist-muted" data-testid="trend-last-date">{datePart(points[points.length - 1].createdAt)}</span>
          </div>
        </>
      )}
    </section>
  )
}

// @android MoveSessionToTrashDialog
function MoveSessionToTrashDialog({ session, onConfirm, onDismiss }: { session: SessionEntity; onConfirm: () => void; onDismiss: () => void }) {
  const t = useT()
  return (
    <AlertDialog
      onDismissRequest={onDismiss}
      title={t('history.trash_title')}
      text={<span className="hist-pre-wrap" data-testid="trash-confirm-text">{t('history.trash_confirm').replace('{count}', '1') + `\n\n${session.caseName}`}</span>}
      confirmButton={<Button onClick={onConfirm}>{t('history.trash_btn')}</Button>}
      dismissButton={<TextButton onClick={onDismiss}>{t('Cancel')}</TextButton>}
    />
  )
}

// @android TrashDialog
function TrashDialog({ viewModel: vm, onDismiss }: { viewModel: MainViewModel; onDismiss: () => void }) {
  const t = useT()
  const trash = useFlow(vm.trashSessions)
  return (
    <AlertDialog
      onDismissRequest={onDismiss}
      className="hist-trash-dialog"
      title={<span className="type-title-large hist-extrabold">{t('🗑 Trash')}</span>}
      text={trash.length === 0 ? <span>{t('Trash is empty.')}</span> : (
        <div className="hist-col hist-gap-8 hist-trash-list" data-testid="trash-list">
          {trash.map((session) => (
            <div key={session.id} className="hist-row hist-between" data-testid="trash-row">
              <div className="hist-col hist-grow">
                <span className="type-body-medium hist-bold">{session.caseName}</span>
                <span className="type-label-small hist-muted">{session.createdAt}</span>
              </div>
              <TextButton onClick={() => { void vm.restoreSession(session.id) }}>{t('Restore')}</TextButton>
            </div>
          ))}
        </div>
      )}
      confirmButton={<Button onClick={onDismiss}>{t('history.close')}</Button>}
      // No confirmation: only rows already past the 7-day recovery promise go (ODDITY HIST-4).
      dismissButton={<OutlinedButton onClick={() => { void vm.purgeOldTrash(7) }}>{t('Empty old trash (7d+)')}</OutlinedButton>}
    />
  )
}

// @android SessionHistoryRow
function SessionHistoryRow({ session, isAnalyzingInBackground, onClick, onTrash, onRetryAnalysis }: {
  session: SessionEntity; isAnalyzingInBackground: boolean; onClick: () => void; onTrash: () => void; onRetryAnalysis: () => void
}) {
  const t = useT()
  const unanalyzed = isUnanalyzedSession(session)
  // Rounded once, like Feedback's overall score; the same Int drives the ≥ 85 highlight (ODDITY HIST-8).
  const avg = roundToInt(averageSessionScore(session))
  const high = avg >= 85
  return (
    <article className="hist-row-card" data-testid="history-row" data-session-id={session.id} onClick={onClick}>
      <div className="hist-row hist-between hist-gap-8">
        <button type="button" className="hist-row-main" onClick={(e) => { e.stopPropagation(); onClick() }}>
          <span className="type-title-medium hist-bold" data-testid="row-case-name">{session.caseName}</span>
          <span className="hist-row hist-gap-8 hist-row-meta" data-testid="row-meta">
            <span className="type-label-small hist-secondary">{t('history.col_mode') + `: ${historyModeKey(session).toUpperCase()}`}</span>
            <span className="type-label-small hist-light-gray">•</span>
            <span className="type-label-small hist-on-surface-50">{datePart(session.createdAt)}</span>
          </span>
        </button>
        <div className="hist-row hist-gap-4">
          {!unanalyzed && (
            <span className={`hist-pill hist-bold ${high ? 'hist-pill--high' : 'hist-pill--normal'}`} data-testid="score-pill" data-high={high}>{`${avg}%`}</span>
          )}
          <IconButton icon="DeleteOutline" contentDescription={t('history.trash_btn')} tint="var(--color-error)" onClick={(e) => { e.stopPropagation(); onTrash() }} />
        </div>
      </div>
      {isAnalyzingInBackground ? (
        <div className="hist-row hist-gap-8 hist-status" data-testid="row-analyzing">
          <CircularProgressIndicator size={16} strokeWidth={2} ariaLabel={null} />
          <span className="type-label-small hist-bold hist-primary">{t('Analyzing in background')}</span>
        </div>
      ) : unanalyzed ? (
        <div className="hist-row hist-between hist-status" data-testid="row-unanalyzed">
          <span className="hist-unanalyzed type-label-small hist-bold">{t('Unanalyzed')}</span>
          {/* Nothing the learner said means nothing to score (ODDITY VMB-5, UX-VMB-111). */}
          {session.learnerTurnCount > 0 && (
            <TextButton icon="Refresh" onClick={(e) => { e.stopPropagation(); onRetryAnalysis() }}>{t('Retry analysis')}</TextButton>
          )}
        </div>
      ) : null}
    </article>
  )
}
