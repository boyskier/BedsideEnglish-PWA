// Port of ui/screens/ApiCostAnalyticsScreen.kt (HISTORY_IMPORT_COST.md §2.11-§2.13): locally
// recorded analysis + voice + other-API cost per session with exact-vs-estimated labelling, plus
// the static per-model pricing reference. No time-window filter and no per-provider aggregate
// table (parity with Android, UX-HIST-092). A pure function of the passed lists.
import { useMemo, useState } from 'react'
import { Dialog, HorizontalDivider, IconButton, ScrollableTabRow, TextButton } from '@/ui/components'
import { Icon, type MaterialIconName } from '@/ui/icons/Icon'
import { useT } from '@/i18n'
import { jFormat } from '@/lib/kt'
import { CostTracker, type LlmModelPricing, type SessionCostReport, type VoiceModelPricing } from '@/domain/analysis/CostTracker'
import type { ApiUsageEventEntity, SessionEntity } from '@/domain/db/Entities'
import { useSaveable } from '@/ui/theme/saveable'
import { GOOGLE_AI_STUDIO_USAGE_URL, buildCostAnalytics, costCardFacts, grouped, usd4 } from './historyModel'
import { useHistoryPlatform } from './HistoryPlatform'
import './history.css'

export interface ApiCostAnalyticsScreenProps {
  sessions: readonly SessionEntity[]
  apiUsageEvents?: readonly ApiUsageEventEntity[]
  onClose: () => void
}

// @android ApiCostAnalyticsScreen
export function ApiCostAnalyticsScreen({ sessions, apiUsageEvents = [], onClose }: ApiCostAnalyticsScreenProps) {
  const t = useT()
  const platform = useHistoryPlatform()
  const [showPricingReference, setShowPricingReference] = useState(false)
  const a = useMemo(() => buildCostAnalytics(sessions, apiUsageEvents), [sessions, apiUsageEvents])

  return (
    <div className="hist-cost" data-testid="cost-screen">
      <div className="hist-row hist-between" data-testid="cost-header">
        <div className="hist-row hist-gap-12 hist-grow">
          <div className="hist-cost-tile" aria-hidden="true">
            <Icon name="Analytics" contentDescription={null} size={24} tint="var(--color-primary)" />
          </div>
          <div className="hist-col">
            <h1 className="type-title-large hist-extrabold hist-on-bg">{t('cost.title')}</h1>
            <p className="type-body-small hist-muted">{t('cost.subtitle')}</p>
          </div>
        </div>
        <IconButton icon="Close" contentDescription={t('common.close')} className="hist-close" onClick={onClose} />
      </div>

      <div className="hist-kpis" data-testid="cost-kpis">
        <KpiCard
          title={t('cost.total_cost_title') + (a.containsEstimates ? ' · ' + t('Estimated') : '')}
          value={usd4(a.totalCostUsd)}
          subtitle={jFormat(t('cost.analysis_voice_subtitle_format'), a.totalAnalysisCostUsd, a.totalVoiceCostUsd) +
            (a.otherApiCostUsd > 0.0 ? jFormat(' / Other: $%.4f', a.otherApiCostUsd) : '')}
          icon="MonetizationOn" accent="var(--color-primary)"
        />
        <KpiCard
          title={t('cost.sessions_analyzed_title')}
          value={jFormat(t('cost.sessions_value_format'), a.reports.length)}
          subtitle={jFormat(t('cost.avg_per_session_format'), a.reports.length > 0 ? a.totalCostUsd / a.reports.length : 0.0)}
          icon="Assessment" accent="var(--color-secondary)"
        />
      </div>

      <section className="hist-token-card" data-testid="cost-tokens">
        <div className="hist-row hist-between">
          <span className="type-label-medium hist-bold hist-muted">{t('cost.token_usage_title')}</span>
          <span className="type-label-small hist-bold hist-primary">{jFormat(t('cost.total_tokens_format'), a.totalInputTokens + a.totalOutputTokens)}</span>
        </div>
        <div className="hist-row hist-around">
          <TokenMetricItem label={t('cost.input_token_label')} count={a.totalInputTokens} color="var(--color-primary)" />
          <TokenMetricItem label={t('cost.output_token_label')} count={a.totalOutputTokens} color="var(--color-tertiary)" />
        </div>
      </section>

      {apiUsageEvents.length > 0 && (
        <section className="hist-other-calls" data-testid="cost-other-calls">
          <span className="type-label-medium hist-bold">{t('Other API calls')}</span>
          {apiUsageEvents.slice(0, 3).map((event) => (
            <div key={event.id} className="hist-row hist-between" data-testid="other-call">
              <span className="type-body-small hist-muted">{`${event.provider} · ${event.operation}` + (event.estimated ? ' · ' + t('Estimated') : '')}</span>
              <span className="type-body-small hist-bold">{usd4(event.costUsd)}</span>
            </div>
          ))}
        </section>
      )}

      <div className="hist-col hist-gap-2" data-testid="cost-breakdown-header">
        <h2 className="type-title-small hist-bold">{t('cost.tab_sessions')}</h2>
        <div className="hist-row hist-end hist-equal">
          <TextButton icon="OpenInNew" onClick={() => platform.openExternal(GOOGLE_AI_STUDIO_USAGE_URL)}>
            <span className="type-label-medium hist-lines-1">{t('cost.ai_studio_link')}</span>
          </TextButton>
          <TextButton icon="MenuBook" onClick={() => setShowPricingReference(true)}>
            <span className="type-label-medium hist-lines-1">{t('cost.pricing_reference_link')}</span>
          </TextButton>
        </div>
      </div>

      {a.reports.length === 0
        ? <EmptySessionCostState />
        : a.reports.map((report) => (
          <SessionCostCard key={report.sessionId ?? report.createdAt} report={report} session={report.sessionId != null ? a.sessionsById.get(report.sessionId) : undefined} />
        ))}

      {/* Clears the bottom navigation and the mic FAB (96dp). */}
      <div className="hist-spacer-96" data-testid="cost-bottom-spacer" />

      {showPricingReference && <PricingReferenceDialog onDismiss={() => setShowPricingReference(false)} />}
    </div>
  )
}

// @android KpiCard
function KpiCard({ title, value, subtitle, icon, accent }: { title: string; value: string; subtitle: string; icon: MaterialIconName; accent: string }) {
  return (
    <section className="hist-kpi" data-testid="kpi-card">
      <div className="hist-row hist-between hist-gap-6">
        <span className="type-label-medium hist-muted hist-lines-2 hist-grow" data-testid="kpi-title">{title}</span>
        <Icon name={icon} contentDescription={null} size={18} tint={accent} />
      </div>
      <span className="type-headline-small hist-black" data-testid="kpi-value">{value}</span>
      <span className="type-body-small hist-muted hist-lines-1" data-testid="kpi-subtitle">{subtitle}</span>
    </section>
  )
}

// @android TokenMetricItem
function TokenMetricItem({ label, count, color }: { label: string; count: number; color: string }) {
  return (
    <div className="hist-col hist-center-items" data-testid="token-metric">
      <span className="type-label-small hist-muted">{label}</span>
      <span className="type-title-medium hist-bold" style={{ color }}>{grouped(count)}</span>
    </div>
  )
}

// @android EmptySessionCostState
function EmptySessionCostState() {
  const t = useT()
  return (
    <div className="hist-empty" data-testid="cost-empty">
      <Icon name="HistoryToggleOff" contentDescription={null} size={48} tint="color-mix(in srgb, var(--color-on-surface-variant) 40%, transparent)" />
      <p className="type-body-medium hist-muted">{t('cost.empty_sessions')}</p>
    </div>
  )
}

// @android SessionCostCard
function SessionCostCard({ report, session }: { report: SessionCostReport; session: SessionEntity | undefined }) {
  const t = useT()
  // Saveable so an expanded card stays expanded after it scrolls away and back.
  const [expanded, setExpanded] = useSaveable<boolean>(`hist:cost-card:${report.sessionId ?? report.createdAt}`, false)
  const { usedAnalysisApi, usedVoiceApi, estimated, badgeProvider } = costCardFacts(report, session)
  const voiceName = session?.voiceModel != null && session.voiceModel.trim() !== '' ? session.voiceModel : report.voiceBackend
  const voiceDetail = !usedVoiceApi
    ? t('cost.no_voice_cost')
    : session?.voiceUsageExact === true
      ? `${voiceName} | ` + jFormat('In %,d / Out %,d tokens', report.voiceEstimatedInputTokens, report.voiceEstimatedOutputTokens)
      : jFormat(t('cost.voice_model_seconds_format'), voiceName, report.voiceAudioSeconds) + ' · ' + t('Estimated')
  return (
    <button type="button" className="hist-cost-card" aria-expanded={expanded} data-testid="session-cost-card" onClick={() => setExpanded(!expanded)}>
      <div className="hist-row hist-between hist-gap-8">
        <div className="hist-row hist-gap-8 hist-grow">
          <ProviderBadge provider={badgeProvider} />
          <span className="type-title-small hist-bold hist-lines-1" data-testid="cost-card-name">
            {report.caseName.trim() !== '' ? report.caseName : `Encounter #${report.sessionId ?? ''}`}
          </span>
        </div>
        <div className="hist-col hist-end-items">
          <span className="type-title-medium hist-extrabold hist-primary" data-testid="cost-card-total">{usd4(report.totalCostUsd)}</span>
          {estimated && <span className="type-label-small hist-bold hist-tertiary" data-testid="cost-card-estimated">{t('Estimated')}</span>}
        </div>
        <Icon name="ExpandMore" contentDescription={null} size={18} tint="var(--color-on-surface-variant)" className={expanded ? 'hist-rotate-180' : ''} />
      </div>
      <div className="hist-spacer-8" />
      <CostBreakdownRow icon="🧠" label={t('cost.section_analysis')} testId="cost-analysis"
        detail={usedAnalysisApi
          ? jFormat(t('cost.model_tokens_format'), report.analysisModel.trim() === '' ? 'default' : report.analysisModel, report.claudeInputTokens, report.claudeOutputTokens)
          : t('cost.no_api_used')}
        cost={report.claudeCostUsd} muted={!usedAnalysisApi} />
      <div className="hist-spacer-4" />
      <CostBreakdownRow icon="🎙" label={t('cost.section_voice')} testId="cost-voice" detail={voiceDetail} cost={report.voiceCostUsd} muted={!usedVoiceApi} />
      {expanded && (
        <div className="hist-cost-details" data-testid="cost-card-details">
          <HorizontalDivider />
          <span className="type-body-small hist-muted">{jFormat(t('cost.duration_format'), Math.trunc(report.durationSeconds / 60), report.durationSeconds % 60)}</span>
          {usedAnalysisApi && report.claudeCachedInputTokens > 0 && (
            <span className="type-body-small hist-muted">{jFormat(t('cost.cached_tokens_format'), report.claudeCachedInputTokens)}</span>
          )}
          {report.notes.map((note) => <span key={note} className="type-body-small hist-muted">{`• ${note}`}</span>)}
        </div>
      )}
    </button>
  )
}

// @android CostBreakdownRow
function CostBreakdownRow({ icon, label, detail, cost, muted, testId }: { icon: string; label: string; detail: string; cost: number; muted: boolean; testId: string }) {
  return (
    <div className="hist-row hist-between hist-gap-8" data-testid={testId} data-muted={muted}>
      <div className="hist-row hist-grow hist-gap-6">
        <span className="type-label-small">{icon}</span>
        <div className="hist-col">
          <span className="type-label-small hist-bold hist-muted">{label}</span>
          <span className={`type-body-small hist-lines-2 ${muted ? 'hist-muted-70' : 'hist-on-surface'}`} data-testid={`${testId}-detail`}>{detail}</span>
        </div>
      </div>
      <span className={`type-label-medium hist-bold ${muted ? 'hist-muted-70' : 'hist-tertiary'}`} data-testid={`${testId}-cost`}>{muted ? '$0.0000' : usd4(cost)}</span>
    </div>
  )
}

const BADGE_COLORS: Record<string, string> = {
  claude: 'var(--color-tertiary)', gemini: 'var(--color-primary)', openai: 'var(--color-secondary)',
}

// @android ProviderBadge
function ProviderBadge({ provider }: { provider: string }) {
  const t = useT()
  const key = provider.toLowerCase()
  const label = key === 'claude' ? 'Claude' : key === 'gemini' ? 'Gemini' : key === 'openai' ? 'OpenAI'
    : key === 'demo' ? 'Demo' : key === 'skipped' ? t('No Analysis') : provider.toUpperCase()
  const color = BADGE_COLORS[key] ?? 'var(--color-on-surface-variant)'
  return (
    <span className="hist-badge type-label-small hist-bold" data-testid="provider-badge"
      style={{ color, background: `color-mix(in srgb, ${color} 15%, transparent)` }}>{label}</span>
  )
}

const PRICING_TABS: readonly { id: string; key: string; accent: string }[] = [
  { id: 'claude', key: 'cost.tab_claude_pricing', accent: 'var(--color-tertiary)' },
  { id: 'gemini', key: 'cost.tab_gemini_pricing', accent: 'var(--color-primary)' },
  { id: 'openai', key: 'cost.tab_openai_pricing', accent: 'var(--color-secondary)' },
]

// @android PricingReferenceDialog
/** Static per-1M-token reference prices, behind an explicit link rather than beside real usage. */
function PricingReferenceDialog({ onDismiss }: { onDismiss: () => void }) {
  const t = useT()
  const [selected, setSelected] = useState(0)
  const tab = PRICING_TABS[selected]
  return (
    <Dialog onDismissRequest={onDismiss} ariaLabel={t('cost.pricing_reference_title')} className="hist-pricing">
      <div className="hist-row hist-between hist-pricing-header">
        <h2 className="type-title-medium hist-bold">{t('cost.pricing_reference_title')}</h2>
        <IconButton icon="Close" contentDescription={t('common.close')} onClick={onDismiss} />
      </div>
      <ScrollableTabRow tabs={PRICING_TABS.map((it) => ({ label: t(it.key) }))} selectedTabIndex={selected} onSelect={setSelected} />
      <div className="hist-pricing-body">
        <ProviderPricingTable provider={tab.id} title={t(tab.key)} accent={tab.accent} />
      </div>
    </Dialog>
  )
}

// @android ProviderPricingTable
/** `catalog` defaults to CostTracker's ALL_MODEL_PRICING / VOICE_MODEL_PRICING. */
export function ProviderPricingTable({ provider, title, accent, catalog }: {
  provider: string; title: string; accent: string
  catalog?: { models: readonly LlmModelPricing[]; voiceModels: readonly VoiceModelPricing[] }
}) {
  const t = useT()
  const sameProvider = (it: { provider: string }) => it.provider.toLowerCase() === provider.toLowerCase()
  const models = (catalog?.models ?? CostTracker.ALL_MODEL_PRICING).filter(sameProvider)
  const voiceModels = (catalog?.voiceModels ?? CostTracker.VOICE_MODEL_PRICING).filter(sameProvider)
  return (
    <div className="hist-col hist-gap-10" data-testid="pricing-table">
      <div className="hist-pricing-chip" style={{ background: `color-mix(in srgb, ${accent} 10%, transparent)` }}>
        <Icon name="Info" contentDescription={null} size={20} tint={accent} />
        <span className="type-label-medium hist-bold" style={{ color: accent }} data-testid="pricing-header">{jFormat(t('cost.pricing_table_header_format'), title)}</span>
      </div>
      {voiceModels.map((pricing) => (
        <section key={`voice:${pricing.aliases[0] ?? ''}`} className="hist-pricing-card" data-testid="voice-pricing-card"
          style={{ borderColor: `color-mix(in srgb, ${accent} 50%, transparent)` }}>
          <span className="type-title-small hist-extrabold hist-mono">{pricing.aliases[0] ?? ''}</span>
          <span className="type-label-small hist-muted">{t('Realtime voice · standard paid-tier list price')}</span>
          <HorizontalDivider />
          <div className="hist-row hist-between">
            <PricingRateCell label={t('Text in')} value={jFormat('$%.2f / 1M', pricing.textInputPricePer1M)} />
            <PricingRateCell label={t('Audio in')} value={jFormat('$%.2f / 1M', pricing.audioInputPricePer1M)} />
          </div>
          <div className="hist-row hist-between">
            <PricingRateCell label={t('Text out')} value={jFormat('$%.2f / 1M', pricing.textOutputPricePer1M)} />
            <PricingRateCell label={t('Audio out')} value={jFormat('$%.2f / 1M', pricing.audioOutputPricePer1M)} />
          </div>
        </section>
      ))}
      {models.map((pricing) => (
        <section key={`text:${pricing.displayName}`} className="hist-pricing-card" data-testid="text-pricing-card">
          <div className="hist-row hist-between hist-gap-8">
            <span className="type-title-small hist-extrabold hist-on-surface">{pricing.displayName}</span>
            {pricing.aliases.length > 0 && <span className="type-label-small hist-mono hist-muted">{pricing.aliases[0]}</span>}
          </div>
          <HorizontalDivider />
          <div className="hist-row hist-between">
            <PricingRateCell label={t('cost.input_rate_label')} value={jFormat('$%.4f / 1M', pricing.inputPricePer1M)} />
            <PricingRateCell label={t('cost.output_rate_label')} value={jFormat('$%.4f / 1M', pricing.outputPricePer1M)} />
            <PricingRateCell label={t('cost.cache_rate_label')}
              value={pricing.cachePricePer1M != null ? jFormat('$%.4f / 1M', pricing.cachePricePer1M) : t('cost.rate_not_applicable')} />
          </div>
        </section>
      ))}
    </div>
  )
}

// @android PricingRateCell
function PricingRateCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="hist-col" data-testid="rate-cell">
      <span className="type-label-small hist-muted">{label}</span>
      <span className="type-body-small hist-bold hist-on-surface">{value}</span>
    </div>
  )
}
