// Port of Android ui/components/Disclosure.kt — the progressive-disclosure primitives shared by
// Preferences and Onboarding: keep "what is this and what is it set to?" visible, put detail one
// deliberate tap away.
import { useId, type ReactNode } from 'react'
import { Icon, type MaterialIconName } from '../icons/Icon'
import { useSaveable } from '../theme/saveable'
import { Collapse } from './Transitions'
import { HorizontalDivider } from './Divider'

export interface SettingsSectionProps {
  icon: MaterialIconName
  title: string
  /** Live one-line summary of the group's current values; hidden when blank. */
  summary: string
  expanded: boolean
  onToggle: () => void
  /** Compose `onClickLabel` when collapsed / expanded (announced as the action). */
  expandLabel?: string | null
  collapseLabel?: string | null
  className?: string
  /** heading level for the title (Compose `semantics { heading() }`), default 3. */
  headingLevel?: 2 | 3 | 4
  children: ReactNode
}

// @android SettingsSection
export function SettingsSection({
  icon, title, summary, expanded, onToggle, expandLabel = null, collapseLabel = null,
  className, headingLevel = 3, children,
}: SettingsSectionProps) {
  const bodyId = useId()
  const actionLabel = expanded ? collapseLabel : expandLabel
  return (
    // Surface(shape = 16.dp, color = surface, tonalElevation = 1.dp)
    <section className={['md-settings-section', className ?? ''].filter(Boolean).join(' ')}>
      <div role="heading" aria-level={headingLevel} className="md-settings-section__heading">
        <button
          type="button"
          className="md-settings-section__header"
          aria-expanded={expanded}
          aria-controls={expanded ? bodyId : undefined}
          {...(actionLabel ? { 'aria-description': actionLabel } : {})}
          onClick={onToggle}
        >
          <span className="md-settings-section__icon" aria-hidden="true">
            <Icon name={icon} contentDescription={null} size={19} />
          </span>
          <span className="md-settings-section__text">
            <span className="md-settings-section__title type-title-small">{title}</span>
            {summary.trim() !== '' && (
              <span className="md-settings-section__summary type-label-small">{summary}</span>
            )}
          </span>
          <Icon
            name={expanded ? 'ExpandLess' : 'ExpandMore'}
            contentDescription={null}
            className="md-settings-section__chevron"
          />
        </button>
      </div>
      <Collapse open={expanded} id={bodyId}>
        <HorizontalDivider color="var(--color-surface-variant)" />
        <div className="md-settings-section__body">{children}</div>
      </Collapse>
    </section>
  )
}

export interface InlineDisclosureProps {
  title: string
  initiallyExpanded?: boolean
  dense?: boolean
  /**
   * rememberSaveable key. Android keys by `title` within its composition; the PWA needs a
   * screen-scoped string so two screens with the same title do not share state. Defaults to the
   * title.
   */
  saveKey?: string
  className?: string
  children: ReactNode
}

// @android InlineDisclosure
export function InlineDisclosure({ title, initiallyExpanded = false, dense = false, saveKey, className, children }: InlineDisclosureProps) {
  const [expanded, setExpanded] = useSaveable<boolean>(`inline-disclosure:${saveKey ?? title}`, initiallyExpanded)
  const bodyId = useId()
  return (
    <div className={['md-inline-disclosure', dense ? 'md-inline-disclosure--dense' : '', className ?? ''].filter(Boolean).join(' ')}>
      <button
        type="button"
        className="md-inline-disclosure__header"
        aria-expanded={expanded}
        aria-controls={expanded ? bodyId : undefined}
        onClick={() => setExpanded((v) => !v)}
      >
        <span className={['md-inline-disclosure__title', dense ? 'type-label-large' : 'type-title-small'].join(' ')}>{title}</span>
        <Icon name={expanded ? 'ExpandLess' : 'ExpandMore'} contentDescription={null} size={20} />
      </button>
      <Collapse open={expanded} id={bodyId}>
        <div className="md-inline-disclosure__body">{children}</div>
      </Collapse>
    </div>
  )
}
