// Port of ui/screens/DashboardScreen.kt — the clinical ("All features") Home, tab 0. HOME.md §2A is
// the item order; the stage (DEMO / NEW / RETURNING / POWER) decides which items exist.
//
// Web adaptations (HOME.md §8): rememberSaveable → useSaveable (in-memory + sessionStorage, never
// the settings store); the clock is injectable; IconButtons/headers are ≥44 px targets; the
// 96 px bottom *scroll* padding (+ safe-area inset) keeps the last card clear of the coach FAB;
// the weekly share card goes through navigator.share / a PNG download.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Button, IconButton, LinearProgressIndicator, OutlinedButton, TextButton } from '@/ui/components'
import { Collapse } from '@/ui/components/Transitions'
import { HorizontalDivider } from '@/ui/components/Divider'
import { Icon, type MaterialIconName } from '@/ui/icons/Icon'
import { useSaveable } from '@/ui/theme/saveable'
import { useT } from '@/i18n'
import { useFlow } from '@/state/useFlow'
import type { MainViewModel } from '@/state/MainViewModel'
import type { TabIndex } from '@/app/shell/ShellController'
import type { SessionEntity } from '@/domain/db/Entities'
import { SessionRecovery } from '@/domain/db/SessionRecovery'
import { addLocalDays, localIsoFormat, localWallClockMs } from '@/domain/ui/DashboardAnalysis'
import { LifetimeStatsEngine, localTodayEpochDay } from '@/domain/analysis/LifetimeStats'
import { MistakeGenomeEngine, type MistakeGenome, type MistakeGenomeTrend } from '@/domain/analysis/MistakeGenome'
import { ConfidenceTrendEngine, type ConfidenceTrend, type ConfidenceWindow } from '@/domain/analysis/ConfidenceTrendEngine'
import { VocabularyTracker, type VocabularyCoverage } from '@/domain/analysis/VocabularyTracker'
import { clinicalTranscriptsWithPythonRoles } from '@/domain/analysis/SessionMapper'
import { DemoTour, type DemoCaseInfo } from '@/domain/analysis/DemoTour'
import { Telemetry } from '@/domain/analysis/Telemetry'
import type { MissionBasis } from '@/domain/analysis/DailyMissionEngine'
import type { CategoryProfile, CategoryTrend } from '@/domain/analysis/L1Stats'
import type { ErrorTrackerStatsValue } from '@/domain/analysis/ErrorTrackerStats'
import type { ProgressReport } from '@/domain/analysis/ProgressReport'
import { ShareCardImage } from '@/domain/export/ShareCardImage'
import { shareBitmapCard, type ShareCardPlatform } from '@/pwa/shareCard'
import { jFormat } from '@/lib/kt'
import {
  HOME_DIAGNOSTIC_PRIORITIES, HOME_PROGRESS_BULLETS, HOME_ROADMAP_CARDS, HOME_VOCAB_TERMS, INSIGHTS_HABIT_THRESHOLD,
  INSIGHT_GROUP_PATHWAY, INSIGHT_GROUP_STANDING, INSIGHT_GROUP_WEAK_SPOTS, categoryLabel, dashStage, dayOfYear,
  dueReviewCount, errorClusterFigure, errorTrend as buildErrorTrend, heroGuidedStep, latestPresentationLaunch,
  masteredThisWeek as countMasteredThisWeek, pathwayValue as buildPathwayValue, recoveryAgeLabel, standingValue as buildStandingValue,
  timeOfDayGreetingKey, topErrorClusters, trendArrow, trendFigure, weakSpotsSummary as buildWeakSpotsSummary,
  weakSpotsValue as buildWeakSpotsValue, weeklyCost, weeklyCostText,
} from './dashboardModel'
import { startGuidedStep, startMissionRoute, startRoadmapRoute, startRouteCase, type DashboardRouteHost } from './dashboardRoutes'
import './home.css'
import { HomeScreenTip } from '@/pwa/HomeScreenTip'

export interface DashboardScreenProps {
  viewModel: MainViewModel
  onNavigateToTab: (tab: TabIndex) => void
  onStartCase: (id: string, name: string, json: string) => void
  onStartExam?: (id: string, name: string, json: string) => void
  onOpenSettings?: () => void
  onOpenImport?: () => void
  /** Device local clock (HOME.md §8 "clock 주입"); read once per mount for the greeting and windows. */
  clock?: () => Date
  shareCardPlatform?: ShareCardPlatform
}

/** `var x by rememberSaveable(key) { mutableStateOf(initial) }`; remount with a new React key to re-key. */
function SaveableFlag({ saveKey, initial, children }: { saveKey: string; initial: boolean; children: (value: boolean, set: (v: boolean) => void) => ReactNode }) {
  const [value, setValue] = useSaveable<boolean>(saveKey, initial)
  return <>{children(value, setValue)}</>
}

// @android DashboardScreen
export function DashboardScreen({
  viewModel, onNavigateToTab, onStartCase, onStartExam = onStartCase, onOpenSettings = () => {}, onOpenImport = () => {},
  clock = () => new Date(), shareCardPlatform,
}: DashboardScreenProps) {
  const t = useT()
  const sessions = useFlow(viewModel.sessions)
  const apiUsageEvents = useFlow(viewModel.apiUsageEvents)
  const errorItems = useFlow(viewModel.errorItems)
  const dashboardAnalysis = useFlow(viewModel.dashboardAnalysis)
  const importCardDismissed = useFlow(viewModel.importCardDismissed)
  const dismissedRecoverySessionIds = useFlow(viewModel.dismissedRecoverySessionIds)
  const voiceBackend = useFlow(viewModel.voiceBackend)
  const openedInsightGroups = useFlow(viewModel.openedInsightGroups)

  // `remember {}` values: captured once per Home mount (ODDITY HOME-4 KEEP).
  const [mount] = useState(() => {
    const now = clock()
    return {
      greetingKey: timeOfDayGreetingKey(now.getHours(), dayOfYear(now)),
      nowIsoForDue: localIsoFormat(now),
      nowIsoForTrend: localIsoFormat(now),
      weekAgoIso: localIsoFormat(addLocalDays(now, -7)),
      priorAgoIso: localIsoFormat(addLocalDays(now, -14)),
    }
  })

  const streakCount = useMemo(() => LifetimeStatsEngine.computeStreak(sessions, localTodayEpochDay(clock().getTime())), [sessions])
  const dueReviews = useMemo(() => dueReviewCount(errorItems, mount.nowIsoForDue), [errorItems, mount])
  const mistakeGenomeReport = useMemo(() => MistakeGenomeEngine.buildMistakeGenome(errorItems), [errorItems])
  const mistakeGenomeTrend = useMemo(() => MistakeGenomeEngine.buildRecurrenceTrend(errorItems, clock().getTime()), [errorItems])

  const { sessionMaps, errorProfiles, guidedPath, diagnosticProfile, errorStats, progressReport, mission, roadmapCards } = dashboardAnalysis

  const totalAnalyzed = useMemo(() => LifetimeStatsEngine.totalSessionsAnalyzed(sessions), [sessions])
  const confidenceTrend = useMemo(
    () => ConfidenceTrendEngine.computeTrend(sessions, mount.nowIsoForTrend, mount.weekAgoIso, mount.priorAgoIso), [sessions, mount])
  const masteredThisWeek = useMemo(() => countMasteredThisWeek(errorItems, mount.weekAgoIso), [errorItems, mount])

  // Classification and transcripts from the same `sessions` snapshot, never dashboardAnalysis.sessionMaps.
  const clinicalTranscripts = useMemo(() => clinicalTranscriptsWithPythonRoles(sessions), [sessions])
  const latestLaunch = useMemo(() => latestPresentationLaunch(sessions), [sessions])
  const [wordlist, setWordlist] = useState('')
  useEffect(() => {
    let live = true
    void viewModel.loadAsset('oet_wordlist.json').then((text) => { if (live) setWordlist(text) })
    return () => { live = false }
  }, [viewModel])
  const vocabCoverage = useMemo(
    () => VocabularyTracker.calculateVocabularyCoverage(() => wordlist, clinicalTranscripts), [wordlist, clinicalTranscripts])

  const routeHost: DashboardRouteHost = {
    loadAsset: (path) => viewModel.loadAsset(path),
    buildReviewSessionCase: () => viewModel.buildReviewSessionCase(),
    onStartCase, onStartExam, onNavigateToTab,
    latestPresentationLaunch: latestLaunch,
  }

  const isDemo = voiceBackend === 'demo'
  const isLiveBackend = voiceBackend !== 'demo' && voiceBackend !== 'mock'
  const cost = useMemo(() => weeklyCost(sessions, apiUsageEvents, mount.weekAgoIso), [sessions, apiUsageEvents, mount])
  const completedDemo = useMemo(() => viewModel.getCompletedDemoCaseIds(), [sessions, viewModel])
  const [demoDone, demoTotal] = DemoTour.tourProgress(completedDemo)
  const demoComplete = DemoTour.isTourComplete(completedDemo)
  const nextDemoCase = useMemo(() => {
    const nextId = DemoTour.getFirstUnseenDemoCaseId(completedDemo)
    return DemoTour.DEMO_CASES.find((it) => it.id === nextId) ?? null
  }, [completedDemo])

  const stage = dashStage(voiceBackend, sessions.length)
  const insightsHabitReached = stage === 'RETURNING' && totalAnalyzed >= INSIGHTS_HABIT_THRESHOLD
  const showActions = stage === 'RETURNING' || stage === 'POWER'
  const showInsights = showActions

  const errorTrend = useMemo(() => buildErrorTrend(sessionMaps), [sessionMaps])
  const thisWeekTrend = confidenceTrend.thisWeek
  const hasPathwayGroup = roadmapCards.length > 0
  const hasWeakSpotsGroup = mistakeGenomeReport.totalItems > 0 || errorProfiles.size > 0

  const pathwayValue = buildPathwayValue(roadmapCards, mission.title)
  const standingValue = useMemo(() => buildStandingValue(diagnosticProfile, vocabCoverage.percentage), [diagnosticProfile, vocabCoverage])
  const weakSpotsValue = buildWeakSpotsValue(mistakeGenomeReport, errorProfiles)
  const weakSpotsSummary = useMemo(
    () => buildWeakSpotsSummary(mistakeGenomeReport, mistakeGenomeTrend, t), [mistakeGenomeReport, mistakeGenomeTrend, t])

  // `remember(sessions) { LocalDateTime.now() }`, then SessionRecovery.firstRecoverable.
  const nowForRecovery = useMemo(() => localWallClockMs(clock()), [sessions])
  const recoverableSession = useMemo(
    () => SessionRecovery.firstRecoverable(sessions, dismissedRecoverySessionIds, nowForRecovery),
    [sessions, dismissedRecoverySessionIds, nowForRecovery])

  const heroStep = stage === 'NEW' ? heroGuidedStep(guidedPath.nextStep, guidedPath.steps) : null

  return (
    <div className="home-list" data-testid="dashboard" data-stage={stage}>
      {recoverableSession !== null && stage !== 'DEMO' && (
        <RecoveryCard
          session={recoverableSession}
          ageLabel={recoveryAgeLabel(recoverableSession, nowForRecovery, t)}
          onAnalyze={() => viewModel.retrySessionAnalysis(recoverableSession)}
          onDismiss={() => viewModel.dismissRecoverySessionCard(recoverableSession.id)}
        />
      )}

      <div className="home-header" data-home-item="header">
        <div className="home-header__text">
          <h1 className="home-header__greeting type-title-large">{t(mount.greetingKey)}</h1>
          <p className="home-header__subline type-body-medium">
            {stage === 'NEW' ? t("Let's get your first case in")
              : stage === 'DEMO' ? t('Demo tour — scripted practice patients')
                : t('session.ready_for_session')}
          </p>
        </div>
        {stage === 'DEMO' ? (
          <span className="home-badge home-badge--demo type-label-large" data-testid="demo-badge">{t('DEMO')}</span>
        ) : streakCount > 0 ? (
          <span className="home-badge home-badge--streak type-label-large" data-testid="streak-badge">
            <Icon name="LocalFireDepartment" contentDescription={t('Streak')} />
            <span>{streakCount === 1 ? '1 Day' : `${streakCount} Days`}</span>
          </span>
        ) : null}
      </div>

      {/* PWA-ONLY (DRIFT_LOG 2026-11-14): iPhone/iPad Safari "Add to Home Screen" tip. */}
      <HomeScreenTip savedSessionCount={sessions.filter((it) => it.deletedAt == null).length} />

      {latestLaunch !== null && stage !== 'DEMO' && (
        <SaveableFlag key={`nudge:${latestLaunch.sourceSessionId ?? -1}`} saveKey={`home:presentationNudgeDismissed:${latestLaunch.sourceSessionId ?? -1}`} initial={false}>
          {(dismissed, setDismissed) => dismissed ? null : (
            <PresentationNudge
              patientTitle={latestLaunch.title}
              onPresent={() => {
                Telemetry.track('team_communication_started', { surface: 'home_nudge', task: 'attending_presentation' })
                setDismissed(true)
                onStartCase(latestLaunch.id, latestLaunch.title, latestLaunch.caseJson)
              }}
              onDismiss={() => setDismissed(true)}
            />
          )}
        </SaveableFlag>
      )}

      {stage === 'DEMO' && (
        <DemoTourHero
          done={demoDone}
          total={demoTotal}
          tourComplete={demoComplete}
          nextCase={nextDemoCase}
          onPlayNext={() => { if (nextDemoCase) viewModel.startDemoSession(nextDemoCase.id) }}
          onOpenSettings={onOpenSettings}
        />
      )}
      {stage === 'NEW' && (
        <GetStartedHero
          guidedStepTitle={heroStep?.title ?? null}
          onStartGuided={() => { if (heroStep) void startGuidedStep(routeHost, heroStep) }}
          onBrowsePractice={() => onNavigateToTab(1)}
        />
      )}

      {!importCardDismissed && (
        <div className="home-import" data-home-item="import">
          <button type="button" className="home-import__body" onClick={onOpenImport}>
            <Icon name="ContentPaste" contentDescription={null} tint="var(--color-primary)" />
            <span className="home-import__text">
              <span className="type-title-small home-bold">{t('dashboard.import_card_title')}</span>
              <span className="type-body-small home-muted">{t('dashboard.import_card_body')}</span>
            </span>
          </button>
          <IconButton
            icon="Close"
            contentDescription={t('dashboard.import_card_dismiss')}
            tint="var(--color-on-surface-variant)"
            onClick={() => viewModel.setImportCardDismissed(true)}
          />
        </div>
      )}

      {showActions && (
        <div className="home-actions" data-home-item="actions">
          <section className="home-card home-card--secondary home-mission" data-home-action="mission">
            <div className="home-row home-row--gap8">
              <Icon name="Assignment" contentDescription={t('Mission')} tint="var(--color-primary)" />
              <span className="type-label-large home-extrabold home-primary">{t('DAILY ADAPTIVE MISSION')}</span>
            </div>
            <h2 className="type-title-large home-bold home-mission__title">{mission.title}</h2>
            <p className="type-body-medium home-mission__reason">{mission.reason}</p>
            {mission.basis !== null && <MissionBasisNote basis={mission.basis} />}
            <Button
              className="home-mission__cta"
              onClick={() => {
                if (mission.priority === 'srs_review') onNavigateToTab(2)
                else void startMissionRoute(routeHost, mission.route, mission.title)
              }}
            >
              <span className="home-row home-row--gap8">
                <span>{mission.cta.toUpperCase()}</span>
                <Icon name="PlayArrow" contentDescription={t('Start')} />
              </span>
            </Button>
          </section>

          <ClinicalCommunicationQuickStarts
            onStartSbar={() => void startRouteCase(routeHost, 'encounter', 'drills', 'handover_night_shift', null, 'SBAR phone handover')}
            onStartConsult={() => void startRouteCase(routeHost, 'encounter', 'team_communication', 'consult_cardio_stable', null, 'Request a consult')}
            onStartReadBack={() => void startRouteCase(routeHost, 'encounter', 'drills', 'drill_clarify_orders', null, 'Clarify and read back')}
          />

          {dueReviews > 0 && mission.priority !== 'srs_review' && (
            <section className="home-card home-srs" data-home-action="srs">
              <div className="home-srs__text">
                <span className="type-label-small home-bold home-error">{t('SPACED REPETITION (SRS)')}</span>
                <span className="type-title-medium home-bold">{`${dueReviews} ` + t('Speech Mistakes Pending')}</span>
              </div>
              <Button variant="danger" onClick={() => onNavigateToTab(2)}>{t('PRACTICE')}</Button>
            </section>
          )}

          {isLiveBackend && (
            <div className="home-cost" data-home-action="cost">
              <Icon name="Savings" contentDescription={null} size={18} tint="var(--color-primary)" />
              <span className="type-label-medium home-muted home-cost__label">{t('early.weekly_cost_label')}</span>
              <span className="type-title-small home-bold home-cost__amount">{weeklyCostText(cost.usd, cost.estimated, t)}</span>
            </div>
          )}
        </div>
      )}

      {showInsights && hasPathwayGroup && (
        <SaveableFlag key={`pathway:${stage}:${insightsHabitReached}`} saveKey={`home:pathwayExpanded:${stage}:${insightsHabitReached}`} initial={insightsHabitReached}>
          {(expanded, setExpanded) => (
            <InsightsGroup
              groupKey={INSIGHT_GROUP_PATHWAY}
              title={t('feedback.next_practice_tab')}
              subtitle={t('dashboard.group.pathway_note')}
              value={pathwayValue}
              hintSeen={openedInsightGroups.has(INSIGHT_GROUP_PATHWAY)}
              icon="Route"
              expanded={expanded}
              onToggle={() => {
                const next = !expanded
                setExpanded(next)
                if (next) viewModel.markInsightGroupOpened(INSIGHT_GROUP_PATHWAY)
              }}
            >
              <div className="home-block">
                <h3 className="type-title-small home-bold home-muted">{t('Clinical English Roadmap')}</h3>
                <div className="home-stack home-stack--8">
                  {roadmapCards.slice(0, HOME_ROADMAP_CARDS).map((card) => (
                    <button
                      key={card.key}
                      type="button"
                      className="home-card home-card--secondary home-roadmap-card"
                      data-roadmap-card={card.key}
                      onClick={() => void startRoadmapRoute(routeHost, card.route, card.title)}
                    >
                      <span className="type-label-small home-bold home-primary">{card.status}</span>
                      <span className="type-title-medium home-bold">{card.title}</span>
                      <span className="type-body-medium home-roadmap-card__reason">{card.reason}</span>
                      <span className="type-label-large home-bold home-primary home-roadmap-card__cta">{card.cta}</span>
                    </button>
                  ))}
                </div>
              </div>
            </InsightsGroup>
          )}
        </SaveableFlag>
      )}

      {showInsights && (
        <SaveableFlag key={`standing:${stage}`} saveKey={`home:standingExpanded:${stage}`} initial={false}>
          {(expanded, setExpanded) => (
            <InsightsGroup
              groupKey={INSIGHT_GROUP_STANDING}
              title={t('dashboard.group.standing')}
              subtitle={t('dashboard.group.standing_note')}
              value={standingValue}
              hintSeen={openedInsightGroups.has(INSIGHT_GROUP_STANDING)}
              icon="Assessment"
              expanded={expanded}
              onToggle={() => {
                const next = !expanded
                setExpanded(next)
                if (next) viewModel.markInsightGroupOpened(INSIGHT_GROUP_STANDING)
              }}
            >
              <DiagnosticProfileCard profile={diagnosticProfile} />
              <ProgressCards
                totalAnalyzed={totalAnalyzed}
                thisWeekTrend={thisWeekTrend}
                confidenceTrend={confidenceTrend}
                masteredThisWeek={masteredThisWeek}
                streakCount={streakCount}
                errorStats={errorStats}
                progressReport={progressReport}
                errorTrend={errorTrend}
                today={mount.nowIsoForTrend.slice(0, 10)}
                shareCardPlatform={shareCardPlatform}
              />
              <VocabCard coverage={vocabCoverage} />
            </InsightsGroup>
          )}
        </SaveableFlag>
      )}

      {showInsights && (
        <SaveableFlag key={`weak:${stage}`} saveKey={`home:weakSpotsExpanded:${stage}`} initial={false}>
          {(expanded, setExpanded) => (
            <InsightsGroup
              groupKey={INSIGHT_GROUP_WEAK_SPOTS}
              title={t('dashboard.group.weak_spots')}
              subtitle={t('dashboard.group.weak_spots_note')}
              value={weakSpotsValue}
              hintSeen={openedInsightGroups.has(INSIGHT_GROUP_WEAK_SPOTS)}
              collapsedSummary={weakSpotsSummary}
              icon="TrackChanges"
              expanded={expanded}
              onToggle={() => {
                const next = !expanded
                setExpanded(next)
                if (next) viewModel.markInsightGroupOpened(INSIGHT_GROUP_WEAK_SPOTS)
              }}
            >
              {mistakeGenomeReport.totalItems > 0 && <MistakeGenomeCard report={mistakeGenomeReport} trend={mistakeGenomeTrend} />}
              {errorProfiles.size > 0 && <ErrorClustersCard errorProfiles={errorProfiles} />}
              {!hasWeakSpotsGroup && (
                <section className="home-card home-card--variant home-stack home-stack--4" data-testid="weak-spots-empty">
                  <span className="type-title-small home-bold home-muted">{t('error_tracker.no_mistakes')}</span>
                  <span className="type-body-small home-muted">
                    {t("Not enough data yet — finish a few more practice sessions and I'll build a personalised drill from your specific mistakes.")}
                  </span>
                </section>
              )}
            </InsightsGroup>
          )}
        </SaveableFlag>
      )}
    </div>
  )
}

function RecoveryCard({ session, ageLabel, onAnalyze, onDismiss }: { session: SessionEntity; ageLabel: string; onAnalyze: () => void; onDismiss: () => void }) {
  const t = useT()
  return (
    <section className="home-recovery" data-home-item="recovery">
      <span className="type-title-large" aria-hidden="true">🌙</span>
      <div className="home-recovery__text">
        <span className="type-body-medium home-bold">{t('Session interrupted') + ' ' + ageLabel}</span>
        <span className="type-label-small home-muted">{`"${session.caseName}" — ` + t('dashboard.recovery_card_note')}</span>
      </div>
      {/* One decision, not two: there is deliberately no "Resume" (DashboardScreen.kt:522). */}
      <TextButton onClick={onAnalyze}>{t('Analyze')}</TextButton>
      <IconButton icon="Close" contentDescription={t('checkin.dismiss')} onClick={onDismiss} />
    </section>
  )
}

// @android PresentationNudge
function PresentationNudge({ patientTitle, onPresent, onDismiss }: { patientTitle: string; onPresent: () => void; onDismiss: () => void }) {
  const t = useT()
  useEffect(() => {
    Telemetry.track('team_communication_exposed', { surface: 'home_nudge', task: 'attending_presentation' })
  }, [patientTitle])
  return (
    <section className="home-nudge" data-home-item="nudge">
      <Icon name="RecordVoiceOver" contentDescription={null} tint="var(--color-on-primary-container)" />
      <div className="home-nudge__text">
        <span className="type-body-medium home-bold">{t('Ready to present this case?')}</span>
        <span className="type-label-small home-nudge__patient">{patientTitle}</span>
      </div>
      <TextButton onClick={onPresent}>{t('Present')}</TextButton>
      <IconButton icon="Close" contentDescription={t('Dismiss')} onClick={onDismiss} />
    </section>
  )
}

// @android ClinicalCommunicationQuickStarts
function ClinicalCommunicationQuickStarts({ onStartSbar, onStartConsult, onStartReadBack }: { onStartSbar: () => void; onStartConsult: () => void; onStartReadBack: () => void }) {
  const t = useT()
  const [expanded, setExpanded] = useSaveable<boolean>('home:wardCommunicationExpanded', false)
  useEffect(() => {
    Telemetry.track('team_communication_exposed', { surface: 'home', task: 'quick_starts' })
  }, [])
  return (
    <section className="home-card home-card--filled home-quickstarts" data-home-action="ward">
      <button type="button" className="home-quickstarts__header" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <Icon name="Groups" contentDescription={null} tint="var(--color-primary)" />
        <span className="home-quickstarts__text">
          <span className="type-body-large home-bold">{t('Ward communication')}</span>
          <span className="type-label-small home-muted">{t('SBAR, consult, and order read-back shortcuts')}</span>
        </span>
        <Icon name={expanded ? 'ExpandLess' : 'ExpandMore'} contentDescription={expanded ? t('Collapse') : t('Expand')} />
      </button>
      <Collapse open={expanded}>
        <div className="home-quickstarts__body">
          <HorizontalDivider />
          <div className="home-flow-row" data-testid="quickstart-buttons">
            <OutlinedButton className="home-nowrap" onClick={onStartSbar}>{t('SBAR')}</OutlinedButton>
            <OutlinedButton className="home-nowrap" onClick={onStartConsult}>{t('Consult')}</OutlinedButton>
            <OutlinedButton className="home-nowrap" onClick={onStartReadBack}>{t('Read-back')}</OutlinedButton>
          </div>
        </div>
      </Collapse>
    </section>
  )
}

function DiagnosticProfileCard({ profile }: { profile: ReadonlyMap<string, unknown> }) {
  const t = useT()
  const diagnosed = profile.get('has_profile') === true
  const level = profile.get('level')
  const overall = profile.get('overall')
  const summary = profile.get('summary')
  const priorities = Array.isArray(profile.get('priorities')) ? (profile.get('priorities') as unknown[]).map(String) : []
  return (
    <div className="home-block" data-testid="diagnostic-profile">
      <h3 className="type-title-small home-bold home-muted">{t('Diagnostic Profile')}</h3>
      <section className="home-card home-card--surface home-stack home-stack--4">
        <span className="type-title-medium home-bold">{level == null ? '' : String(level)}</span>
        {diagnosed
          ? <span className="type-body-small home-muted">{t('Overall') + ` ${overall == null ? '—' : String(overall)}/10`}</span>
          : <span className="type-body-medium home-muted">{summary == null ? '' : String(summary)}</span>}
        {priorities.slice(0, HOME_DIAGNOSTIC_PRIORITIES).map((p, i) => (
          <span key={i} className="type-body-small">{`• ${p}`}</span>
        ))}
      </section>
    </div>
  )
}

function VocabCard({ coverage }: { coverage: VocabularyCoverage }) {
  const t = useT()
  const recentlyUnlocked = [...coverage.unlocked].reverse().slice(0, HOME_VOCAB_TERMS).map((it) => it.laymanTerm).join(' · ')
  const stillLocked = coverage.locked.slice(0, HOME_VOCAB_TERMS).map((it) => it.laymanTerm).join(' · ')
  return (
    <div className="home-block" data-testid="vocab">
      <h3 className="type-title-small home-bold home-muted">{t('OET Layman Vocab Dashboard')}</h3>
      {/* fillMaxWidth like its sibling cards (ODDITY HOME-8). */}
      <section className="home-card home-card--surface home-stack home-stack--4 home-full-width" data-testid="vocab-card">
        <span className="type-title-medium home-bold">{`${coverage.usedCount} / ${coverage.totalCount} (${coverage.percentage}%)`}</span>
        <LinearProgressIndicator progress={coverage.percentage / 100} ariaLabel={t('OET Layman Vocab Dashboard')} className="home-vocab__bar" />
        {recentlyUnlocked.length > 0 && <VocabTermLine label={t('Unlocked')} terms={recentlyUnlocked} labelColor="var(--color-secondary)" />}
        {stillLocked.length > 0 && <VocabTermLine label={t('Still locked')} terms={stillLocked} labelColor="var(--color-on-surface-variant)" />}
      </section>
    </div>
  )
}

// @android VocabTermLine
function VocabTermLine({ label, terms, labelColor }: { label: string; terms: string; labelColor: string }) {
  return (
    <div className="home-vocab-line">
      <span className="type-label-medium home-bold" style={{ color: labelColor }}>{label}</span>
      <span className="type-body-small home-muted home-clamp-2">{terms}</span>
    </div>
  )
}

function MistakeGenomeCard({ report, trend }: { report: MistakeGenome; trend: MistakeGenomeTrend }) {
  const t = useT()
  return (
    <div className="home-block" data-testid="genome">
      <h3 className="type-title-small home-bold home-muted">{t('Your common mistakes')}</h3>
      <section className="home-card home-card--surface home-stack home-stack--4">
        <span className="type-body-small home-muted">{report.advice}</span>
        {report.topCategories.slice(0, 3).map((pattern) => {
          const movement = trend.categories.find((it) => it.category === pattern.category)
          const shown = movement !== undefined && trend.hasPriorWindow && movement.shareDeltaPoints !== 0 ? movement : null
          return (
            <div key={pattern.category} className="home-row home-row--between" data-genome-row={pattern.category}>
              <span className="type-body-large home-medium">{pattern.label}</span>
              <span className="home-row home-row--gap6">
                {shown !== null && (
                  <span className={`type-label-medium home-bold ${shown.improved ? 'home-success' : 'home-danger'}`} data-testid="genome-movement">
                    {jFormat('%s%.1f%%p', shown.improved ? '▼' : '▲', Math.abs(shown.shareDeltaPoints))}
                  </span>
                )}
                <span className="home-chip home-chip--error type-label-medium home-bold">{`${pattern.percentage}%`}</span>
              </span>
            </div>
          )
        })}
        {trend.hasData && (
          <span className="type-label-small home-muted" data-testid="genome-window">
            {trend.hasPriorWindow
              ? t('dashboard.genome_window_delta').replaceAll('{days}', String(trend.windowDays))
                .replaceAll('{recent}', String(trend.recentTotal)).replaceAll('{prior}', String(trend.priorTotal))
              : t('dashboard.genome_window_first').replaceAll('{days}', String(trend.windowDays))
                .replaceAll('{recent}', String(trend.recentTotal))}
          </span>
        )}
      </section>
    </div>
  )
}

function ErrorClustersCard({ errorProfiles }: { errorProfiles: ReadonlyMap<string, CategoryProfile> }) {
  const t = useT()
  const top = topErrorClusters(errorProfiles)
  const maxCount = Math.max(...top.map(([, p]) => p.count))
  return (
    <div className="home-block" data-testid="error-clusters">
      <h3 className="type-title-small home-bold home-muted">{t('dashboard.confirmed_error_patterns')}</h3>
      <p className="type-body-small home-muted">{t('dashboard.confirmed_error_patterns_note')}</p>
      <section className="home-card home-card--surface home-stack home-stack--8">
        {top.map(([key, profile]) => (
          <div key={key} className="home-stack home-stack--2" data-cluster={key}>
            <div className="home-row home-row--between">
              <span className="type-body-medium home-medium">{categoryLabel(key)}</span>
              <span className="type-label-medium home-muted">{errorClusterFigure(profile)}</span>
            </div>
            <div className="home-bar">
              <div className="home-bar__fill" data-fraction={maxCount > 0 ? profile.count / maxCount : 0} style={{ width: `${(maxCount > 0 ? profile.count / maxCount : 0) * 100}%` }} />
            </div>
          </div>
        ))}
      </section>
    </div>
  )
}

// @android ProgressCards
function ProgressCards({
  totalAnalyzed, thisWeekTrend, confidenceTrend, masteredThisWeek, streakCount, errorStats, progressReport, errorTrend, today, shareCardPlatform,
}: {
  totalAnalyzed: number
  thisWeekTrend: ConfidenceWindow | null
  confidenceTrend: ConfidenceTrend
  masteredThisWeek: number
  streakCount: number
  errorStats: ErrorTrackerStatsValue
  progressReport: ProgressReport
  errorTrend: CategoryTrend[]
  today: string
  shareCardPlatform?: ShareCardPlatform
}) {
  const t = useT()
  let confidence: ReactNode = null
  if (totalAnalyzed > 0 && thisWeekTrend !== null) {
    const minutesText = thisWeekTrend.totalSpeakingMinutes > 0 ? String(Math.floor(thisWeekTrend.totalSpeakingMinutes + 0.5)) : '—'
    const wpmDelta = ConfidenceTrendEngine.pctDelta(thisWeekTrend.avgWpm, confidenceTrend.priorWeek?.avgWpm ?? null)
    const fillerDelta = ConfidenceTrendEngine.pctDelta(thisWeekTrend.avgFillerRate, confidenceTrend.priorWeek?.avgFillerRate ?? null, true)
    const deltaParts: string[] = []
    if (wpmDelta !== null && wpmDelta > 0) deltaParts.push(t('words/min ↑') + ` ${wpmDelta}%`)
    if (fillerDelta !== null && fillerDelta > 0) deltaParts.push(t('hesitation ↓') + ` ${fillerDelta}%`)
    confidence = (
      <section className="home-card home-card--surface home-stack home-stack--4" data-testid="confidence-card">
        <span className="type-title-medium home-bold home-primary">{t('Confidence This Week')}</span>
        <span className="type-body-medium">
          {t('You spoke') + ` ${minutesText} ` + t('min across') + ` ${thisWeekTrend.sessionCount} ` + t('session(s) this week.')}
        </span>
        {deltaParts.length > 0 && <span className="type-body-small home-bold home-secondary home-pre" data-testid="confidence-delta">{deltaParts.join('   ')}</span>}
        {masteredThisWeek > 0 && <span className="type-body-small home-muted">{t('Errors graduated this week:') + ` ${masteredThisWeek}`}</span>}
        <TextButton
          className="home-share"
          icon="Share"
          onClick={() => {
            void shareBitmapCard(
              (canvas) => ShareCardImage.renderWeeklyCard(canvas, {
                sessionCount: thisWeekTrend.sessionCount,
                totalSpeakingMinutes: thisWeekTrend.totalSpeakingMinutes,
                avgWpm: thisWeekTrend.avgWpm,
                streak: streakCount,
                avgFillerRate: thisWeekTrend.avgFillerRate,
                mastered: errorStats.mastered,
                active: errorStats.active,
              }, today),
              'weekly_confidence_card.png',
              t('Share your weekly progress'),
              shareCardPlatform,
            ).catch((e: unknown) => console.error('Sharing the weekly card failed', e))
          }}
        >
          {t('Share')}
        </TextButton>
      </section>
    )
  }
  return (
    <div className="home-stack home-stack--16" data-testid="progress-cards">
      {confidence}
      {progressReport.hasData && (
        <div className="home-block" data-testid="progress-report">
          <h3 className="type-title-small home-bold home-muted">{t('Progress Report')}</h3>
          <section className="home-card home-card--surface home-stack home-stack--4">
            <span className="type-title-medium home-bold">{progressReport.headline}</span>
            <span className="type-body-medium home-muted">{progressReport.summary}</span>
            {progressReport.bullets.slice(0, HOME_PROGRESS_BULLETS).map((bullet, i) => (
              <span key={i} className="type-body-small">{`• ${bullet}`}</span>
            ))}
          </section>
        </div>
      )}
      {errorTrend.length > 0 && (
        <div className="home-block" data-testid="error-trend">
          <h3 className="type-title-small home-bold home-muted">{t('dashboard.error_trend_title')}</h3>
          <p className="type-body-small home-muted">{t('dashboard.error_trend_note')}</p>
          <section className="home-card home-card--surface home-stack home-stack--8">
            {errorTrend.map((trend) => {
              const tone = trendArrow(trend).tone
              return (
                <div key={trend.category} className="home-row home-row--between" data-trend={trend.category}>
                  <span className="type-body-medium home-medium">{categoryLabel(trend.category)}</span>
                  <span className={`type-label-medium home-bold home-trend--${tone}`}>{trendFigure(trend)}</span>
                </div>
              )
            })}
          </section>
        </div>
      )}
    </div>
  )
}

// @android MissionBasisNote
function MissionBasisNote({ basis }: { basis: MissionBasis }) {
  const [expanded, setExpanded] = useSaveable<boolean>(`home:missionBasisExpanded:${basis.label}`, false)
  return (
    <div className="home-basis" role="button" tabIndex={0} aria-expanded={expanded} data-testid="mission-basis"
      onClick={() => setExpanded(!expanded)}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setExpanded(!expanded) } }}
    >
      <div className="home-row">
        <Icon name="AutoAwesome" contentDescription={null} size={14} className="home-basis__icon" />
        <span className="type-label-medium home-basis__label">{basis.label}</span>
        <Icon name={expanded ? 'ExpandLess' : 'ExpandMore'} contentDescription={null} size={16} className="home-basis__chevron" />
      </div>
      <Collapse open={expanded}>
        <p className="type-body-small home-basis__detail">{basis.detail}</p>
      </Collapse>
    </div>
  )
}

// @android DemoTourHero
function DemoTourHero({ done, total, tourComplete, nextCase, onPlayNext, onOpenSettings }: {
  done: number; total: number; tourComplete: boolean; nextCase: DemoCaseInfo | null; onPlayNext: () => void; onOpenSettings: () => void
}) {
  const t = useT()
  return (
    <section className="home-card home-card--secondary home-hero" data-home-item="hero" data-hero="demo">
      <span className="type-label-large home-extrabold home-primary">
        {tourComplete
          ? t('dash.demo_finished_label')
          : t('dash.demo_tour_label').replaceAll('{n}', String(Math.min(done, total))).replaceAll('{total}', String(total))}
      </span>
      <div className="home-dots" data-testid="demo-dots">
        {Array.from({ length: total }, (_, i) => (
          <span key={i} className={`home-dot ${i < done ? 'home-dot--filled' : ''}`} data-filled={i < done} />
        ))}
      </div>
      {!tourComplete && nextCase !== null ? (
        <>
          <span className="type-title-medium home-bold">{t('dash.demo_next_label').replaceAll('{patient}', `${nextCase.emoji} ${nextCase.label}`)}</span>
          <span className="type-body-medium home-hero__body">{nextCase.description}</span>
          <Button icon="PlayArrow" onClick={onPlayNext}>{t('dash.demo_next_cta')}</Button>
        </>
      ) : (
        <>
          <span className="type-title-medium home-bold">{t('demo_next.complete_title')}</span>
          <span className="type-body-medium home-hero__body">{t('dash.demo_finished')}</span>
          <Button icon="LockOpen" onClick={onOpenSettings}>{t('dash.demo_unlock_cta')}</Button>
          <TextButton onClick={onPlayNext}>{t('dash.demo_replay')}</TextButton>
          <span className="type-label-small home-hero__hint">{t('dash.demo_survival_hint')}</span>
        </>
      )}
    </section>
  )
}

// @android GetStartedHero
function GetStartedHero({ guidedStepTitle, onStartGuided, onBrowsePractice }: { guidedStepTitle: string | null; onStartGuided: () => void; onBrowsePractice: () => void }) {
  const t = useT()
  return (
    <section className="home-card home-card--secondary home-hero" data-home-item="hero" data-hero="get-started">
      <span className="type-label-large home-extrabold home-primary">{t('dash.get_started.start_here')}</span>
      <span className="type-title-large home-bold">{t('dash.get_started.ready_title')}</span>
      <ol className="home-steps">
        <HowItWorksStep number="1" text={t('dash.get_started.step1')} />
        <HowItWorksStep number="2" text={t('dash.get_started.step2')} />
        <HowItWorksStep number="3" text={t('dash.get_started.step3')} />
      </ol>
      <Button icon="PlayArrow" fullWidth onClick={guidedStepTitle !== null ? onStartGuided : onBrowsePractice}>
        {guidedStepTitle !== null
          ? t('dash.get_started.start_guided').replaceAll('{step}', guidedStepTitle.toUpperCase())
          : t('dash.get_started.browse_cases')}
      </Button>
      {guidedStepTitle !== null && (
        <TextButton className="home-center" onClick={onBrowsePractice}>{t('dash.get_started.browse_all')}</TextButton>
      )}
      <span className="type-label-small home-hero__hint">{t('early.hero_type_hint')}</span>
    </section>
  )
}

// @android HowItWorksStep
function HowItWorksStep({ number, text }: { number: string; text: string }) {
  return (
    <li className="home-step">
      <span className="home-step__number type-label-small home-bold" aria-hidden="true">{number}</span>
      <span className="type-body-medium">{text}</span>
    </li>
  )
}

// @android InsightsGroup
function InsightsGroup({ groupKey, title, subtitle, value, hintSeen, icon, expanded, onToggle, collapsedSummary = null, children }: {
  groupKey: string
  title: string
  subtitle: string
  value: string | null
  hintSeen: boolean
  icon: MaterialIconName
  expanded: boolean
  onToggle: () => void
  collapsedSummary?: string | null
  children: ReactNode
}) {
  const t = useT()
  const hasSummary = collapsedSummary !== null && collapsedSummary.trim() !== ''
  const hasValue = value !== null && value.trim() !== ''
  return (
    <section className="home-group" data-home-item="group" data-group={groupKey} data-expanded={expanded}>
      <button type="button" className="home-group__header" aria-expanded={expanded} onClick={onToggle}>
        <Icon name={icon} contentDescription={null} tint="var(--color-primary)" />
        <span className="home-group__titles">
          <span className="type-title-medium home-extrabold home-primary home-ellipsis">{title}</span>
          {!expanded && hasSummary ? (
            <span className="type-label-small home-semibold home-group__summary home-clamp-2" data-testid="group-summary">{collapsedSummary}</span>
          ) : !expanded && !hintSeen ? (
            <span className="type-label-small home-muted home-ellipsis" data-testid="group-hint">{subtitle}</span>
          ) : null}
        </span>
        {!expanded && !hasSummary && hasValue && (
          <span className="home-group__chip type-label-medium home-bold" data-testid="group-chip">{value}</span>
        )}
        <Icon name={expanded ? 'ExpandLess' : 'ExpandMore'} contentDescription={expanded ? t('Collapse') : t('Expand')} tint="var(--color-primary)" />
      </button>
      <Collapse open={expanded}>
        <div className="home-group__content">{children}</div>
      </Collapse>
    </section>
  )
}
