// Port of ui/screens/FeedbackLayout.kt composables (FEEDBACK.md §2.7): the group accordion card,
// the nested sub-block and the saveable expansion state. Bodies appear/disappear instantly (§7).
import { useCallback, useId, useMemo, useState, type ReactNode } from 'react'
import { Icon } from '@/ui/icons/Icon'
import { decodeExpansion, defaultExpandedSections, encodeExpansion, type FeedbackSection } from './feedbackModel'

function Disclosure({ variant, title, headline, expanded, onToggle, expandLabel, collapseLabel, children }: {
  variant: 'card' | 'sub'; title: string; headline: string | null; expanded: boolean; onToggle: () => void
  expandLabel: string; collapseLabel: string; children: ReactNode
}) {
  const bodyId = useId()
  const card = variant === 'card'
  return (
    <section className={card ? 'fb-accordion' : 'fb-subblock'} data-expanded={expanded} aria-label={title}>
      <button type="button" className={card ? 'fb-accordion__header' : 'fb-subblock__header'} aria-expanded={expanded} aria-controls={bodyId} onClick={onToggle}>
        <span className="fb-grow fb-col fb-gap-2">
          <span className={card ? 'type-title-medium fb-bold' : 'fb-semibold'}>{title}</span>
          {headline != null && headline.trim() !== '' && (
            <span className={`${card ? 'type-body-small' : 'type-label-small'} fb-muted fb-lines-2`} data-testid="headline">{headline}</span>
          )}
        </span>
        <Icon name={expanded ? 'KeyboardArrowUp' : 'KeyboardArrowDown'} contentDescription={expanded ? collapseLabel : expandLabel} />
      </button>
      {expanded && <div id={bodyId} className={card ? 'fb-accordion__body' : 'fb-subblock__body'}>{children}</div>}
    </section>
  )
}

// @android FeedbackAccordionCard
/** A collapsible group card whose header always carries the group's headline numbers. */
export function FeedbackAccordionCard(props: {
  title: string; headline: string | null; expanded: boolean; onToggle: () => void; expandLabel: string; collapseLabel: string; children: ReactNode
}) {
  return <Disclosure variant="card" {...props} />
}

// @android FeedbackSubBlock
/** The same disclosure one level down (surfaceVariant @0.35, no card elevation). */
export function FeedbackSubBlock(props: {
  title: string; headline: string | null; expanded: boolean; onToggle: () => void; expandLabel: string; collapseLabel: string; children: ReactNode
}) {
  return <Disclosure variant="sub" {...props} />
}

export interface FeedbackExpansionState {
  isExpanded(section: FeedbackSection): boolean
  toggle(section: FeedbackSection): void
  expand(section: FeedbackSection): void
}

// @android rememberFeedbackExpansion
/**
 * Which groups are open (default {OVERVIEW}), encoded as comma-separated names and reset when
 * `key` changes (Android: rememberSaveable(everyday)). The screen stays mounted for the whole
 * visit, so component state is the PWA's "saveable" scope.
 */
export function useFeedbackExpansion(key: string): FeedbackExpansionState {
  const initial = encodeExpansion(defaultExpandedSections())
  const [state, setState] = useState({ key, encoded: initial })
  const encoded = state.key === key ? state.encoded : initial
  const setEncoded = useCallback((next: string) => setState({ key, encoded: next }), [key])
  return useMemo(() => {
    const expanded = decodeExpansion(encoded)
    return {
      isExpanded: (s) => expanded.has(s.name),
      toggle: (s) => {
        const next = new Set(expanded)
        if (next.has(s.name)) next.delete(s.name)
        else next.add(s.name)
        setEncoded([...next].join(','))
      },
      expand: (s) => {
        const next = new Set(expanded)
        next.add(s.name)
        setEncoded([...next].join(','))
      },
    }
  }, [encoded, setEncoded])
}
