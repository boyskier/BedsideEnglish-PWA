// Material3 FilterChip (31), AssistChip (7), SuggestionChip (1). Visual chip is 32dp tall with
// 8dp corners; the button hit area is 48px (DESIGN_SYSTEM.md §4 "Chips can look 32px tall but
// need 48px hit area").
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { Icon, type MaterialIconName } from '../icons/Icon'

interface ChipBase extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'children'> {
  label: ReactNode
  leadingIcon?: MaterialIconName
  trailingIcon?: MaterialIconName
}

export interface FilterChipProps extends ChipBase {
  selected: boolean
}

/** FilterChip: toggles; selected shows the Check leading icon on secondaryContainer. */
export const FilterChip = forwardRef<HTMLButtonElement, FilterChipProps>(function FilterChip(
  { selected, label, leadingIcon, trailingIcon, className, ...rest }, ref,
) {
  const lead: MaterialIconName | undefined = selected ? (leadingIcon ?? 'Check') : leadingIcon
  return (
    <button
      ref={ref}
      type="button"
      aria-pressed={selected}
      className={['md-chip', 'md-chip--filter', selected ? 'md-chip--selected' : '', className ?? ''].filter(Boolean).join(' ')}
      {...rest}
    >
      <span className="md-chip__container type-label-large">
        {lead && <Icon name={lead} contentDescription={null} size={18} />}
        <span className="md-chip__label">{label}</span>
        {trailingIcon && <Icon name={trailingIcon} contentDescription={null} size={18} />}
      </span>
    </button>
  )
})

/** AssistChip: an action (outlined, leading icon in primary). */
export const AssistChip = forwardRef<HTMLButtonElement, ChipBase>(function AssistChip(
  { label, leadingIcon, trailingIcon, className, ...rest }, ref,
) {
  return (
    <button ref={ref} type="button" className={['md-chip', 'md-chip--assist', className ?? ''].filter(Boolean).join(' ')} {...rest}>
      <span className="md-chip__container type-label-large">
        {leadingIcon && <Icon name={leadingIcon} contentDescription={null} size={18} className="md-chip__lead" />}
        <span className="md-chip__label">{label}</span>
        {trailingIcon && <Icon name={trailingIcon} contentDescription={null} size={18} />}
      </span>
    </button>
  )
})

/** SuggestionChip: a suggested input/reply (outlined, no default icon). */
export const SuggestionChip = forwardRef<HTMLButtonElement, ChipBase>(function SuggestionChip(
  { label, leadingIcon, className, ...rest }, ref,
) {
  return (
    <button ref={ref} type="button" className={['md-chip', 'md-chip--suggestion', className ?? ''].filter(Boolean).join(' ')} {...rest}>
      <span className="md-chip__container type-label-large">
        {leadingIcon && <Icon name={leadingIcon} contentDescription={null} size={18} />}
        <span className="md-chip__label">{label}</span>
      </span>
    </button>
  )
})
