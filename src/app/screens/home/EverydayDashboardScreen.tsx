// Port of ui/screens/EverydayDashboardScreen.kt — the Everyday-English Home (HOME.md §2B): a
// deliberately separate surface so the all-features dashboard stays stable. Hard-coded English
// ("START HERE", "Have a real-life conversation", "Explore practice", "Change practice experience")
// is kept verbatim (ODDITY HOME-2 KEEP); bottom scroll padding 96 px clears the coach FAB (HOME-7).
import { useMemo } from 'react'
import { Button, OutlinedButton } from '@/ui/components'
import { Icon, type MaterialIconName } from '@/ui/icons/Icon'
import { useT } from '@/i18n'
import { useFlow } from '@/state/useFlow'
import type { MainViewModel } from '@/state/MainViewModel'
import { LifetimeStatsEngine, localTodayEpochDay } from '@/domain/analysis/LifetimeStats'
import './home.css'
import { HomeScreenTip } from '@/pwa/HomeScreenTip'

export interface EverydayDashboardScreenProps {
  viewModel: MainViewModel
  onStartConversation: () => void
  onOpenPracticeMode: (mode: string) => void
  onOpenPronunciation: () => void
  onOpenSettings: () => void
  clock?: () => Date
}

const EVERYDAY_SESSION_MODES: ReadonlySet<string> = new Set(['survival', 'listening', 'lounge'])

// @android EverydayDashboardScreen
export function EverydayDashboardScreen({
  viewModel, onStartConversation, onOpenPracticeMode, onOpenPronunciation, onOpenSettings, clock = () => new Date(),
}: EverydayDashboardScreenProps) {
  const t = useT()
  const sessions = useFlow(viewModel.sessions)
  const voiceBackend = useFlow(viewModel.voiceBackend)
  const sayItProgress = useFlow(viewModel.sayItProgress)
  const completedSessions = useMemo(() => sessions.filter((it) => it.deletedAt == null), [sessions])
  const everydaySessions = useMemo(() => completedSessions.filter((it) => EVERYDAY_SESSION_MODES.has(it.mode)).length, [completedSessions])
  const streak = useMemo(() => LifetimeStatsEngine.computeStreak(completedSessions, localTodayEpochDay(clock().getTime())), [completedSessions])
  const masteredPhrases = useMemo(() => [...sayItProgress.values()].filter((it) => it.mastered).length, [sayItProgress])
  const demo = voiceBackend === 'demo'

  return (
    <div className="home-list home-list--everyday" data-testid="everyday-dashboard">
      <div className="home-everyday-title" data-everyday-item="title">
        <h1 className="type-headline-medium home-black">{t('Everyday English')}</h1>
        <p className="type-body-large home-muted">{t('Build confidence through real-life conversations, focused listening, and speaking practice.')}</p>
      </div>

      {/* PWA-ONLY (DRIFT_LOG 2026-11-14): iPhone/iPad Safari "Add to Home Screen" tip. */}
      <HomeScreenTip savedSessionCount={completedSessions.length} />

      <section className="home-everyday-hero" data-everyday-item="hero">
        <span className="home-everyday-hero__pill">
          <Icon name="AutoAwesome" contentDescription={null} size={15} tint="var(--color-on-primary)" />
          <span className="type-label-small home-black">START HERE</span>
        </span>
        <h2 className="type-headline-small home-black">Have a real-life conversation</h2>
        <p className="type-body-medium">
          {demo
            ? t('Try a prepared Survival English conversation. No API key or microphone is required.')
            : t('Step into an everyday situation and respond naturally in your own words.')}
        </p>
        <Button icon="PlayArrow" fullWidth onClick={onStartConversation}>
          <span className="home-bold">{demo ? t('Start an everyday demo') : t('Start a conversation')}</span>
        </Button>
      </section>

      <div className="home-stat-row" data-everyday-item="stats">
        <StatCard label={t('Everyday sessions')} value={String(everydaySessions)} icon="Forum" />
        <StatCard label={t('Day streak')} value={String(streak)} icon="LocalFireDepartment" />
        {/* The only tile that measures something kept, not just showing up. */}
        <StatCard label={t('Expressions learned')} value={String(masteredPhrases)} icon="RecordVoiceOver" />
      </div>

      <h2 className="type-title-medium home-extrabold" data-everyday-item="explore">Explore practice</h2>
      <EverydayFeatureCard icon="Explore" title={t('Survival English')}
        body={t('Longer, changing scenes that can move forward or introduce someone new.')}
        onClick={() => onOpenPracticeMode('survival')} />
      <EverydayFeatureCard icon="Headphones" title={t('Listening Lab')}
        body={t('Train accents, numbers, times, and the details people say quickly.')}
        onClick={() => onOpenPracticeMode('listening')} />
      <EverydayFeatureCard icon="Forum" title={t('tab.free_talk')}
        body={t('Talk about anything you like. Your partner keeps every reply to one short line, so you do most of the talking.')}
        onClick={() => onOpenPracticeMode('free_talk')} />
      <EverydayFeatureCard icon="Coffee" title={t('Free English Lounge')}
        body={t('Keep a casual conversation going, discuss an article, or practise disagreement.')}
        onClick={() => onOpenPracticeMode('lounge')} />
      <EverydayFeatureCard icon="RecordVoiceOver" title={t('Say It: Everyday')}
        body={t('Drill the expressions that keep a conversation going — and the ones you kept from your own feedback.')}
        onClick={() => onOpenPracticeMode('sayit_everyday')} />
      <EverydayFeatureCard icon="Mic" title={t('Pronunciation Lab')}
        body={t('Work on clarity and the sounds that most affect understanding.')}
        onClick={onOpenPronunciation} />

      <OutlinedButton icon="Tune" fullWidth onClick={onOpenSettings} data-everyday-item="change-experience">
        Change practice experience
      </OutlinedButton>
    </div>
  )
}

// @android StatCard
function StatCard({ label, value, icon }: { label: string; value: string; icon: MaterialIconName }) {
  return (
    <div className="home-stat" data-stat={label}>
      <Icon name={icon} contentDescription={null} tint="var(--color-primary)" />
      <span className="type-headline-small home-black home-stat__value">{value}</span>
      <span className="type-label-medium home-muted">{label}</span>
    </div>
  )
}

// @android EverydayFeatureCard
function EverydayFeatureCard({ icon, title, body, onClick }: { icon: MaterialIconName; title: string; body: string; onClick: () => void }) {
  const t = useT()
  return (
    <button type="button" className="home-feature" data-everyday-card={title} onClick={onClick}>
      <span className="home-feature__icon" aria-hidden="true">
        <Icon name={icon} contentDescription={null} tint="var(--color-on-secondary-container)" />
      </span>
      <span className="home-feature__text">
        <span className="type-title-small home-bold">{title}</span>
        <span className="type-body-small home-muted">{body}</span>
      </span>
      <Icon name="ChevronRight" contentDescription={t('Open') + ` ${title}`} tint="var(--color-on-surface-variant)" />
    </button>
  )
}
