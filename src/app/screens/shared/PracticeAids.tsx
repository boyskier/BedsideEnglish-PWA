// Small practice-aid composables shared by Feedback, History, Say It and the live panels:
//  - PhrasebookRecapCard / KeepExpressionButton  (EverydayPhrasebookUi.kt:515 / :573, REVIEW_SAYIT.md)
//  - OpenBookUsedBadge                           (OpenBookSheet.kt:689, LIVE_PANELS.md)
// Ported here (FB port) because the feedback screen is their first host; SRS/LIVEP reuse them.
import { Icon } from '@/ui/icons/Icon'
import { TextButton } from '@/ui/components'
import { useT } from '@/i18n'
import type { EverydayPhrase, PhrasebookAidsUsed } from '@/domain/analysis/EverydayPhrasebook'
import { openBookAidsAny, type OpenBookAidsUsed } from '@/domain/analysis/OpenBookEngine'
import './shared.css'

// @android PhrasebookRecapCard
/** Which offered expressions the learner said; the drill for the rest is one tap away. */
export function PhrasebookRecapCard({ aids, onOpenDrill }: { aids: PhrasebookAidsUsed | null; onOpenDrill?: ((unused: EverydayPhrase[]) => void) | null }) {
  const t = useT()
  if (aids == null || (aids.offered.length === 0 && !aids.any)) return null
  const unused = aids.unused
  return (
    <section className="shared-recap" aria-label={t('phrasebook.recap.title')}>
      <p className="type-title-small shared-bold">{t('phrasebook.recap.title')}</p>
      <p className="type-body-small shared-muted">
        {aids.used.length === 0
          ? t('phrasebook.recap.none')
          : t('phrasebook.recap.used').replace('{n}', String(aids.used.length)).replace('{m}', String(aids.offered.length))}
      </p>
      {aids.used.map((line) => (
        <div key={line} className="shared-row shared-gap-6">
          <Icon name="CheckCircle" contentDescription={null} size={14} tint="var(--color-primary)" />
          <span className="type-body-small">“{line}”</span>
        </div>
      ))}
      {onOpenDrill != null && unused.length > 0 && (
        <TextButton className="shared-text-12" onClick={() => onOpenDrill(unused)}>{t('phrasebook.recap.drill')}</TextButton>
      )}
    </section>
  )
}

// @android KeepExpressionButton
/** "Keep this" → My Phrasebook; shows "In your phrasebook" in place once kept. */
export function KeepExpressionButton({ kept, onKeep }: { kept: boolean; onKeep: () => void }) {
  const t = useT()
  if (kept) {
    return (
      <span className="shared-row shared-gap-4 shared-kept">
        <Icon name="CheckCircle" contentDescription={null} size={14} tint="var(--color-primary)" />
        <span className="type-label-small shared-primary">{t('phrasebook.kept')}</span>
      </span>
    )
  }
  return (
    <TextButton className="shared-keep" onClick={onKeep}>
      <span className="shared-row shared-gap-4"><Icon name="AddCircleOutline" contentDescription={null} size={14} /><span className="shared-text-11">{t('phrasebook.keep')}</span></span>
    </TextButton>
  )
}

/** OpenBookLevel.CHECKLIST.step — what a briefing already hands over. */
const CHECKLIST_STEP = 3

// @android OpenBookUsedBadge
/** Names the Open Book scaffold when it was used; renders nothing otherwise. */
export function OpenBookUsedBadge({ aids }: { aids: OpenBookAidsUsed | null }) {
  const t = useT()
  if (aids == null || !openBookAidsAny(aids)) return null
  const parts: string[] = []
  if (aids.briefed) parts.push(t('openbook.badge.briefed'))
  const briefedLevel = aids.briefed ? CHECKLIST_STEP : 0
  if (aids.level > briefedLevel) parts.push(t('openbook.badge').replace('%d', String(aids.level)))
  if (aids.closingLevel > 0) parts.push(t('openbook.badge.closing'))
  return (
    <span className="shared-openbook-badge type-label-small" data-testid="openbook-badge">
      <Icon name="MenuBook" contentDescription={null} size={12} />
      <span>{parts.join(' · ')}</span>
    </span>
  )
}
