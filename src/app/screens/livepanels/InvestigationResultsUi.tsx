// Port of ui/screens/InvestigationResultsUi.kt (LIVE_PANELS.md §2.15-§2.19): the pre-encounter
// results page, the mid-session "Tests & results" sheet, the "Result available" banner and the
// shared results table. Every value is case-authored; nothing here asks a model for a result.
import { Button, Card, HorizontalDivider, IconButton, ModalBottomSheet, OutlinedButton, TextButton } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { useT } from '@/i18n'
import { InvestigationResults, type ClinicalResult, type InvestigationEvent } from '@/domain/analysis/InvestigationResults'
import { ktIsNotBlank } from '@/lib/kt'
import './livepanels.css'

/** The colour role a result flag maps to. */
export type FlagColorRole = 'error' | 'tertiary' | 'onSurface'

// @android flagColor
/** critical → error; high / low / abnormal / positive → tertiary; anything else → onSurface (case-insensitive). */
export function flagColor(flag: string): FlagColorRole {
  switch (flag.toLowerCase()) {
    case 'critical': return 'error'
    case 'high':
    case 'low':
    case 'abnormal':
    case 'positive': return 'tertiary'
    default: return 'onSurface'
  }
}

const FLAG_CLASS: Record<FlagColorRole, string> = { error: 'lp-flag--error', tertiary: 'lp-flag--tertiary', onSurface: 'lp-flag--on-surface' }

/** Kotlin `replaceFirstChar(Char::uppercase)`. */
function capitalizeFirst(text: string): string {
  return text.length === 0 ? text : text[0].toUpperCase() + text.slice(1)
}

// @android ClinicalResultsTable
/** Test / Result / Reference table; value coloured by flag, note on its own line below the row. */
export function ClinicalResultsTable({ results }: { results: readonly ClinicalResult[] }) {
  const t = useT()
  return (
    <Card color="color-mix(in srgb, var(--color-surface-variant) 42%, transparent)" className="lp-full">
      <div className="lp-table" role="table" data-testid="results-table">
        <div className="lp-table__row type-label-small lp-bold" role="row">
          <span className="lp-table__test" role="columnheader">{t('Test')}</span>
          <span className="lp-table__result" role="columnheader">{t('Result')}</span>
          <span className="lp-table__reference" role="columnheader">{t('Reference')}</span>
        </div>
        {results.map((result) => {
          const detail = [result.specimen, result.collectedAt].filter((it) => ktIsNotBlank(it)).join(' · ')
          const role = flagColor(result.flag)
          return (
            <div key={result.id} role="rowgroup" data-testid="result-row" data-result-id={result.id}>
              <div className="lp-table__divider"><HorizontalDivider /></div>
              <div className="lp-table__row" role="row">
                <div className="lp-table__test" role="cell">
                  <span className="type-body-small lp-semibold">{result.test}</span>
                  {ktIsNotBlank(detail) && <span className="type-label-small lp-muted" data-testid="result-detail">{detail}</span>}
                </div>
                <div className="lp-table__result" role="cell">
                  <span className={`type-body-small lp-bold ${FLAG_CLASS[role]}`} data-testid="result-value" data-flag-color={role}>{InvestigationResults.valueWithUnit(result)}</span>
                  {ktIsNotBlank(result.flag) && (
                    <span className={`type-label-small ${FLAG_CLASS[role]}`} data-testid="result-flag" data-flag-color={role}>{capitalizeFirst(result.flag)}</span>
                  )}
                </div>
                <span className="lp-table__reference type-body-small lp-muted" role="cell" data-testid="result-reference">
                  {ktIsNotBlank(result.referenceRange) ? result.referenceRange : '—'}
                </span>
              </div>
              {ktIsNotBlank(result.note) && <p className="type-label-small lp-muted" data-testid="result-note">{result.note}</p>}
            </div>
          )
        })}
      </div>
    </Card>
  )
}

// @android PreEncounterResultsScreen
/** Practice → Encounter: the results the clinician already has, before the conversation starts. */
export function PreEncounterResultsScreen({ caseName, results, onBack, onStart }: {
  caseName: string; results: readonly ClinicalResult[]; onBack: () => void; onStart: () => void
}) {
  const t = useT()
  return (
    <div className="lp-pre" data-testid="pre-encounter-results">
      <header className="lp-pre__header">
        <IconButton icon="ArrowBack" contentDescription={t('Back')} tint="var(--palette-light-surface)" onClick={onBack} />
        <div className="lp-grow">
          <p className="type-label-medium lp-pre__eyebrow">{t('Results available before the encounter')}</p>
          <h1 className="type-body-large lp-bold">{caseName}</h1>
        </div>
      </header>
      <div className="lp-pre__body">
        <p className="type-body-medium lp-muted">
          {t('Review only the case-relevant results already available to the clinician. You can reopen them during the conversation.')}
        </p>
        <ClinicalResultsTable results={results} />
      </div>
      <div className="lp-pre__start">
        <Button fullWidth onClick={onStart}>{t('Start encounter')}</Button>
      </div>
    </div>
  )
}

// @android InvestigationOrderRow
function InvestigationOrderRow({ event, actionLabel, onAction }: { event: InvestigationEvent; actionLabel: string; onAction: () => void }) {
  return (
    <Card color="color-mix(in srgb, var(--color-surface-variant) 42%, transparent)" className="lp-full">
      <div className="lp-order-row" data-testid="investigation-row" data-event-id={event.id}>
        <span className="type-body-medium lp-semibold lp-grow">{event.title}</span>
        <OutlinedButton onClick={onAction}>{actionLabel}</OutlinedButton>
      </div>
    </Card>
  )
}

export interface InvestigationResultsSheetProps {
  availableResults: readonly ClinicalResult[]
  authoredEvents: readonly InvestigationEvent[]
  pendingEvents: readonly InvestigationEvent[]
  revealedEvents: readonly InvestigationEvent[]
  onOrder: (eventId: string) => void
  onViewResult: (eventId: string) => void
  onDismiss: () => void
}

// @android InvestigationResultsSheet
/** "Tests & results": an event appears in exactly one of Order / Results available / Reviewed. */
export function InvestigationResultsSheet(p: InvestigationResultsSheetProps) {
  const t = useT()
  const activeIds = new Set([...p.pendingEvents, ...p.revealedEvents].map((it) => it.id))
  const orderableEvents = p.authoredEvents.filter((it) => !activeIds.has(it.id))
  return (
    <ModalBottomSheet onDismissRequest={p.onDismiss} ariaLabel={t('Tests & results')} dismissLabel={t('Close')} className="lp-sheet">
      <div className="lp-results-sheet" data-testid="investigation-sheet">
        <div className="lp-row">
          <Icon name="Science" contentDescription={null} className="lp-primary" />
          <h2 className="type-title-large lp-bold">{t('Tests & results')}</h2>
        </div>
        {p.availableResults.length > 0 && (
          <section className="lp-stack lp-stack--12" data-testid="section-available" aria-label={t('Available before encounter')}>
            <h3 className="type-label-large">{t('Available before encounter')}</h3>
            <ClinicalResultsTable results={p.availableResults} />
          </section>
        )}
        {orderableEvents.length > 0 && (
          <section className="lp-stack lp-stack--12" data-testid="section-orderable" aria-label={t('Order during encounter')}>
            <h3 className="type-label-large">{t('Order during encounter')}</h3>
            {orderableEvents.map((event) => (
              <InvestigationOrderRow key={event.id} event={event} actionLabel={t('Order')} onAction={() => p.onOrder(event.id)} />
            ))}
          </section>
        )}
        {p.pendingEvents.length > 0 && (
          <section className="lp-stack lp-stack--12" data-testid="section-pending" aria-label={t('Results available')}>
            <h3 className="type-label-large">{t('Results available')}</h3>
            {p.pendingEvents.map((event) => (
              <InvestigationOrderRow key={event.id} event={event} actionLabel={t('View result')} onAction={() => p.onViewResult(event.id)} />
            ))}
          </section>
        )}
        {p.revealedEvents.length > 0 && (
          <section className="lp-stack lp-stack--12" data-testid="section-revealed" aria-label={t('Reviewed results')}>
            <h3 className="type-label-large">{t('Reviewed results')}</h3>
            {p.revealedEvents.map((event) => (
              <div key={event.id} className="lp-stack lp-stack--12" data-testid="revealed-event" data-event-id={event.id}>
                {/* Same labelLarge style as the section headers (ODDITY LIVEP-6). */}
                <p className="type-label-large">{event.title}</p>
                <ClinicalResultsTable results={event.results} />
              </div>
            ))}
          </section>
        )}
        <div className="lp-spacer-16" aria-hidden="true" />
      </div>
    </ModalBottomSheet>
  )
}

// @android InvestigationResultPrompt
/** The inline "Result available" banner under the live header (first pending event only). */
export function InvestigationResultPrompt({ event, onView }: { event: InvestigationEvent; onView: () => void }) {
  const t = useT()
  return (
    <div className="lp-prompt" data-testid="investigation-prompt" data-event-id={event.id}>
      <Icon name="Science" contentDescription={null} />
      <div className="lp-stack lp-grow">
        <span className="type-body-small lp-bold">{t('Result available')}</span>
        <span className="type-label-small lp-prompt__title" data-testid="investigation-prompt-title">{event.title}</span>
      </div>
      <TextButton onClick={onView}><span className="lp-bold">{t('View result')}</span></TextButton>
    </div>
  )
}
