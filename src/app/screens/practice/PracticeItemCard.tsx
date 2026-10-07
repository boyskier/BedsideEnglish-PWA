// PracticeScreen.kt:3271-3449 — the shared case card (PRACTICE.md §2.16) and its tag pill.
import { useRef, useState, type KeyboardEvent } from 'react'
import { DropdownMenu, DropdownMenuItem, HorizontalDivider, IconButton } from '@/ui/components'
import { Icon, type MaterialIconName } from '@/ui/icons/Icon'
import { useT } from '@/i18n'
import { EncounterCaseTag } from '@/domain/ui/EncounterCaseTags'

export interface PracticeItemCardProps {
  title: string
  description: string
  contextLabel?: string | null
  icon: MaterialIconName | null
  /** Non-null only for Encounter cards (with `onToggleEncounterTag`). */
  encounterTags?: ReadonlySet<EncounterCaseTag> | null
  onToggleEncounterTag?: ((tag: EncounterCaseTag) => void) | null
  onReportContent?: (() => void) | null
  onClick: () => void
}

// @android PracticeItemCard
export function PracticeItemCard({ title, description, contextLabel = null, icon, encounterTags = null, onToggleEncounterTag = null, onReportContent = null, onClick }: PracticeItemCardProps) {
  const t = useT()
  const [tagMenuExpanded, setTagMenuExpanded] = useState(false)
  const menuAnchor = useRef<HTMLButtonElement>(null)
  const isEncounterCard = encounterTags != null && onToggleEncounterTag != null
  const tags = encounterTags ?? new Set<EncounterCaseTag>()
  const favorite = tags.has(EncounterCaseTag.FAVORITE)
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick() }
  }
  return (
    // Card(onClick) with nested icon buttons: a focusable row, since a <button> cannot hold buttons.
    <div className="prac-item-card" role="button" tabIndex={0} onClick={onClick} onKeyDown={onKey} data-testid="practice-item-card">
      {icon != null && (
        <span className="prac-item-card__icon" aria-hidden="true">
          <Icon name={icon} contentDescription={null} size={24} />
        </span>
      )}
      <div className="prac-item-card__body">
        {contextLabel != null && <span className="prac-item-card__context type-label-small">{contextLabel}</span>}
        <span className="prac-item-card__title type-title-medium">{title}</span>
        <span className="prac-item-card__description type-body-small">{description}</span>
        {isEncounterCard && (tags.has(EncounterCaseTag.TODO) || tags.has(EncounterCaseTag.DIFFICULT)) && (
          <span className="prac-item-card__badges">
            {tags.has(EncounterCaseTag.TODO) && <EncounterTagBadge label={t('Do later')} color="secondaryContainer" />}
            {tags.has(EncounterCaseTag.DIFFICULT) && <EncounterTagBadge label={t('Difficult')} color="errorContainer" />}
          </span>
        )}
      </div>
      {isEncounterCard ? (
        <div className="prac-item-card__actions" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <IconButton
            icon={favorite ? 'Star' : 'StarBorder'}
            contentDescription={favorite ? t('Remove from favorites') : t('Add to favorites')}
            tint={favorite ? 'var(--color-primary)' : 'var(--color-on-surface-variant)'}
            data-tint={favorite ? 'primary' : 'onSurfaceVariant'}
            onClick={() => onToggleEncounterTag?.(EncounterCaseTag.FAVORITE)}
          />
          <div className="prac-menu-anchor">
            <IconButton
              ref={menuAnchor}
              icon="MoreVert"
              contentDescription={t('Case tags')}
              tint="var(--color-on-surface-variant)"
              aria-haspopup="menu"
              aria-expanded={tagMenuExpanded}
              onClick={() => setTagMenuExpanded(true)}
            />
            <DropdownMenu expanded={tagMenuExpanded} onDismissRequest={() => setTagMenuExpanded(false)} anchorRef={menuAnchor} ariaLabel={t('Case tags')}>
              {([[EncounterCaseTag.TODO, t('Do later')], [EncounterCaseTag.DIFFICULT, t('Difficult')]] as const).map(([tag, label]) => (
                <DropdownMenuItem
                  key={tag.storageValue}
                  text={label}
                  leadingIcon={tags.has(tag) ? 'Check' : 'Add'}
                  onClick={() => { onToggleEncounterTag?.(tag); setTagMenuExpanded(false) }}
                />
              ))}
              {onReportContent != null && (
                <>
                  <HorizontalDivider />
                  <DropdownMenuItem
                    text={t('content_report.action')}
                    leadingIcon="Flag"
                    onClick={() => { setTagMenuExpanded(false); onReportContent() }}
                  />
                </>
              )}
            </DropdownMenu>
          </div>
        </div>
      ) : (
        <div className="prac-item-card__trailing">
          {onReportContent != null && (
            // Non-encounter (Nursing) cards get their own report button (ODDITY PRAC-3).
            <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
              <IconButton icon="Flag" contentDescription={t('content_report.action')} tint="var(--color-on-surface-variant)" onClick={onReportContent} />
            </span>
          )}
          <Icon name="ChevronRight" contentDescription="Start" tint="var(--color-primary)" />
        </div>
      )}
    </div>
  )
}

// @android EncounterTagBadge
export function EncounterTagBadge({ label, color }: { label: string; color: 'secondaryContainer' | 'errorContainer' }) {
  return (
    <span className={`prac-tag-badge prac-tag-badge--${color} type-label-small`} data-color={color}>{label}</span>
  )
}
