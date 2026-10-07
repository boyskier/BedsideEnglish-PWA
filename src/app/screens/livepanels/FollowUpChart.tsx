// Port of ui/screens/FollowUpChart.kt (LIVE_PANELS.md §2.11-§2.14): the clinician-visible half of
// a Patient Follow-up case. Only `clinician_brief` is ever rendered — `patient_private` is what
// only the simulated patient knows until asked. Used twice: the pre-visit review screen (Practice)
// and the mid-session chart sheet.
import { useMemo, type ReactNode } from 'react'
import { Card, ElevatedCard, ModalBottomSheet, SuggestionChip } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { useT } from '@/i18n'
import { JSONObject } from '@/lib/orgjson'
import { ktTrim } from '@/lib/kt'
import './livepanels.css'

/** FollowUpChart.kt:44 `JSONObject.followUpList(key)`: trimmed, blank entries dropped. */
export function followUpList(root: JSONObject, key: string): string[] {
  const array = root.optJSONArray(key)
  if (array == null) return []
  const out: string[] = []
  for (let index = 0; index < array.length(); index++) {
    const value = ktTrim(array.optString(index))
    if (value.length > 0) out.push(value)
  }
  return out
}

/** FollowUpChart.kt:51 `followUpEnglishHints()`: (category, question) pairs; blank questions dropped. */
export function followUpEnglishHints(root: JSONObject): Array<[category: string, question: string]> {
  const array = root.optJSONArray('follow_up_hints')
  if (array == null) return []
  const out: Array<[string, string]> = []
  for (let index = 0; index < array.length(); index++) {
    const hint = array.optJSONObject(index)
    if (hint == null) continue
    const question = ktTrim(hint.optString('question'))
    if (question.length > 0) out.push([ktTrim(hint.optString('category')), question])
  }
  return out
}

// @android ChartSectionCard
function ChartSectionCard({ title, children }: { title: string; children: ReactNode }) {
  const t = useT()
  return (
    <Card className="lp-full">
      <section className="lp-card-pad lp-stack--7" data-testid="chart-section" aria-label={t(title)}>
        <h3 className="type-title-medium lp-bold">{t(title)}</h3>
        {children}
      </section>
    </Card>
  )
}

// @android ChartListSection
function ChartListSection({ title, values }: { title: string; values: readonly string[] }) {
  if (values.length === 0) return null
  return (
    <ChartSectionCard title={title}>
      {values.map((value, i) => (
        <div key={i} className="lp-row lp-row--top">
          <span className="lp-bullet" aria-hidden="true">•</span>
          <span className="type-body-medium lp-grow">{value}</span>
        </div>
      ))}
    </ChartSectionCard>
  )
}

// @android FollowUpChartCards
/** The chart itself, as a plain (non-scrolling) column of cards so the caller decides how it scrolls. */
export function FollowUpChartCards({ root }: { root: JSONObject }) {
  const t = useT()
  const brief = useMemo(() => root.optJSONObject('clinician_brief') ?? new JSONObject(), [root])
  const name = ktTrim(root.optString('patient_name'))
  // Built from whatever the case actually declares: a missing age must not render as "0".
  const age = root.optInt('age', 0)
  const demographics = [age > 0 ? String(age) : '', ktTrim(root.optString('gender')), ktTrim(root.optString('follow_up_reason'))].filter((it) => it.length > 0)
  const followUpType = ktTrim(root.optString('follow_up_type'))
  const priorNote = ktTrim(brief.optString('prior_note'))
  return (
    <div className="lp-cards" data-testid="follow-up-chart">
      <ElevatedCard className="lp-full">
        <div className="lp-card-pad lp-stack--6" data-testid="chart-header">
          {name.length > 0 && <p className="type-title-large lp-bold">{name}</p>}
          {demographics.length > 0 && <p data-testid="chart-demographics">{demographics.join(' · ')}</p>}
          {followUpType.length > 0 && (
            <SuggestionChip className="lp-type-chip" disabled data-testid="chart-type" label={followUpType.split('_').join(' ').toUpperCase()} />
          )}
        </div>
      </ElevatedCard>
      {priorNote.length > 0 && (
        <ChartSectionCard title="Previous visit note">
          <p className="type-body-medium">{priorNote}</p>
        </ChartSectionCard>
      )}
      <ChartListSection title={t('Active problems')} values={followUpList(brief, 'active_problems')} />
      <ChartListSection title={t('Current medications')} values={followUpList(brief, 'current_medications')} />
      <ChartListSection title={t('Previous plan')} values={followUpList(brief, 'previous_plan')} />
      <ChartListSection title={t('Results and observations')} values={followUpList(brief, 'results_and_observations')} />
      <ChartListSection title={t('Your tasks today')} values={followUpList(brief, 'today_tasks')} />
    </div>
  )
}

// @android FollowUpEnglishPlanCard
/** Numbered example questions for an English-speaking-focus visit; hidden when the case has none. */
export function FollowUpEnglishPlanCard({ root }: { root: JSONObject }) {
  const t = useT()
  const hints = useMemo(() => followUpEnglishHints(root), [root])
  if (hints.length === 0) return null
  return (
    <ElevatedCard className="lp-full">
      <section className="lp-card-pad lp-stack--12" data-testid="follow-up-plan">
        <h3 className="type-title-medium lp-bold">{t('Conversation plan — example questions')}</h3>
        <p className="type-body-small lp-muted">{t('Use these as a route through the visit. You can say them in your own words.')}</p>
        {hints.map(([category, question], index) => (
          <div key={index} className="lp-stack lp-stack--3" data-testid="follow-up-hint">
            <span className="type-label-medium lp-bold lp-primary">{`${index + 1}. ${category.trim().length === 0 ? t('Question') : category}`}</span>
            <span className="type-body-medium">{question}</span>
          </div>
        ))}
      </section>
    </ElevatedCard>
  )
}

// @android FollowUpChartSheet
/**
 * Mid-session chart access over the live session's own `caseJson`. A malformed or absent case
 * must not take the session down with it — the sheet simply has nothing to show.
 */
export function FollowUpChartSheet({ caseJson, onDismiss }: { caseJson: string; onDismiss: () => void }) {
  const t = useT()
  const root = useMemo(() => {
    try { return new JSONObject(caseJson) } catch { return new JSONObject() }
  }, [caseJson])
  return (
    <ModalBottomSheet onDismissRequest={onDismiss} ariaLabel={t('Chart review')} dismissLabel={t('Close')} className="lp-sheet">
      <div className="lp-chart-sheet" data-testid="follow-up-chart-sheet">
        <div className="lp-row">
          <Icon name="Description" contentDescription={null} />
          <h2 className="type-title-large lp-bold">{t('Chart review')}</h2>
        </div>
        <FollowUpChartCards root={root} />
        {root.optString('practice_focus') === 'english_speaking' && <FollowUpEnglishPlanCard root={root} />}
      </div>
    </ModalBottomSheet>
  )
}
