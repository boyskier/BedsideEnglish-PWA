// Material3 TabRow (1) / ScrollableTabRow (2) / Tab (4) and SingleChoiceSegmentedButtonRow (1) /
// SegmentedButton (2). Arrow keys move between tabs/segments (roving tabindex).
import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import { Icon, type MaterialIconName } from '../icons/Icon'

function rovingKeys(e: KeyboardEvent<HTMLElement>, count: number, index: number, select: (i: number) => void, container: HTMLElement | null, itemSelector: string) {
  let next = -1
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (index + 1) % count
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (index - 1 + count) % count
  else if (e.key === 'Home') next = 0
  else if (e.key === 'End') next = count - 1
  if (next < 0) return
  e.preventDefault()
  select(next)
  const items = container?.querySelectorAll<HTMLElement>(itemSelector)
  items?.[next]?.focus()
}

export interface TabSpec {
  label: string
  icon?: MaterialIconName
  /** id of the panel this tab controls, when the screen renders one. */
  controls?: string
  disabled?: boolean
}

export interface TabRowProps {
  tabs: TabSpec[]
  selectedTabIndex: number
  onSelect: (index: number) => void
  scrollable?: boolean
  ariaLabel?: string
  className?: string
}

export function TabRow({ tabs, selectedTabIndex, onSelect, scrollable = false, ariaLabel, className }: TabRowProps) {
  const ref = useRef<HTMLDivElement>(null)
  return (
    <div
      ref={ref}
      role="tablist"
      aria-label={ariaLabel}
      className={['md-tab-row', scrollable ? 'md-tab-row--scrollable' : '', className ?? ''].filter(Boolean).join(' ')}
    >
      {tabs.map((t, i) => (
        <button
          key={i}
          type="button"
          role="tab"
          aria-selected={i === selectedTabIndex}
          aria-controls={t.controls}
          tabIndex={i === selectedTabIndex ? 0 : -1}
          disabled={t.disabled}
          className={['md-tab', i === selectedTabIndex ? 'md-tab--selected' : ''].filter(Boolean).join(' ')}
          onClick={() => onSelect(i)}
          onKeyDown={(e) => rovingKeys(e, tabs.length, i, onSelect, ref.current, '[role="tab"]')}
        >
          {t.icon && <Icon name={t.icon} contentDescription={null} />}
          <span className="type-title-small">{t.label}</span>
        </button>
      ))}
    </div>
  )
}

export function ScrollableTabRow(props: Omit<TabRowProps, 'scrollable'>) {
  return <TabRow {...props} scrollable />
}

export interface SegmentSpec<T extends string = string> {
  value: T
  label: ReactNode
  /** Accessible name when the label is not plain text. */
  ariaLabel?: string
}

export interface SegmentedButtonRowProps<T extends string = string> {
  segments: SegmentSpec<T>[]
  selected: T
  onSelect: (value: T) => void
  ariaLabel: string
  className?: string
}

/** SingleChoiceSegmentedButtonRow: a radiogroup; the selected segment shows a Check icon. */
export function SingleChoiceSegmentedButtonRow<T extends string = string>({ segments, selected, onSelect, ariaLabel, className }: SegmentedButtonRowProps<T>) {
  const ref = useRef<HTMLDivElement>(null)
  const index = Math.max(0, segments.findIndex((s) => s.value === selected))
  return (
    <div ref={ref} role="radiogroup" aria-label={ariaLabel} className={['md-segmented', className ?? ''].filter(Boolean).join(' ')}>
      {segments.map((s, i) => {
        const isSel = s.value === selected
        return (
          <button
            key={s.value}
            type="button"
            role="radio"
            aria-checked={isSel}
            aria-label={s.ariaLabel}
            tabIndex={i === index ? 0 : -1}
            className={['md-segment', isSel ? 'md-segment--selected' : ''].filter(Boolean).join(' ')}
            onClick={() => onSelect(s.value)}
            onKeyDown={(e) => rovingKeys(e, segments.length, i, (n) => onSelect(segments[n].value), ref.current, '[role="radio"]')}
          >
            <span className="md-segment__container type-label-large">
              {isSel && <Icon name="Check" contentDescription={null} size={18} />}
              <span>{s.label}</span>
            </span>
          </button>
        )
      })}
    </div>
  )
}
