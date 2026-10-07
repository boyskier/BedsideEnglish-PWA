// Material3 OutlinedTextField (42 uses) and ExposedDropdownMenuBox-with-read-only-field (14) as a
// native <select> (iOS shows its own picker). Input text is ≥16px so iOS Safari does not zoom on
// focus (UX-DS-010), while labels/supporting text keep their type tokens.
import { forwardRef, useId, useState, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react'
import { Icon, type MaterialIconName } from '../icons/Icon'

interface FieldChrome {
  label?: string
  placeholder?: string
  supportingText?: ReactNode
  isError?: boolean
  leadingIcon?: MaterialIconName
  /** Slot for a trailing IconButton (e.g. clear, visibility toggle). */
  trailing?: ReactNode
  className?: string
}

export interface OutlinedTextFieldProps
  extends FieldChrome,
    Omit<InputHTMLAttributes<HTMLInputElement> & TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange' | 'placeholder' | 'className'> {
  value: string
  onValueChange: (value: string) => void
  /** singleLine = true → <input>; false → auto-growing <textarea>. */
  singleLine?: boolean
  minLines?: number
  maxLines?: number
  type?: string
}

export const OutlinedTextField = forwardRef<HTMLInputElement | HTMLTextAreaElement, OutlinedTextFieldProps>(function OutlinedTextField(
  {
    label, placeholder, supportingText, isError = false, leadingIcon, trailing, className,
    value, onValueChange, singleLine = true, minLines = 1, maxLines, type = 'text', id, disabled, readOnly,
    onFocus, onBlur, ...rest
  },
  ref,
) {
  const autoId = useId()
  const fieldId = id ?? autoId
  const supportId = `${fieldId}-support`
  const [focused, setFocused] = useState(false)
  const floated = focused || value !== '' || !!placeholder
  const common = {
    id: fieldId,
    value,
    disabled,
    readOnly,
    placeholder,
    'aria-invalid': isError || undefined,
    'aria-describedby': supportingText ? supportId : undefined,
    onFocus: (e: React.FocusEvent<HTMLInputElement & HTMLTextAreaElement>) => { setFocused(true); onFocus?.(e) },
    onBlur: (e: React.FocusEvent<HTMLInputElement & HTMLTextAreaElement>) => { setFocused(false); onBlur?.(e) },
    className: 'md-textfield__input',
  }
  return (
    <div
      className={[
        'md-textfield', focused ? 'md-textfield--focused' : '', isError ? 'md-textfield--error' : '',
        disabled ? 'md-textfield--disabled' : '', floated ? 'md-textfield--floated' : '', className ?? '',
      ].filter(Boolean).join(' ')}
    >
      <div className="md-textfield__box">
        {leadingIcon && <Icon name={leadingIcon} contentDescription={null} className="md-textfield__leading" />}
        <div className="md-textfield__field">
          {label && <label htmlFor={fieldId} className="md-textfield__label">{label}</label>}
          {singleLine ? (
            <input
              ref={ref as React.Ref<HTMLInputElement>}
              type={type}
              {...(rest as InputHTMLAttributes<HTMLInputElement>)}
              {...common}
              onChange={(e) => onValueChange(e.target.value)}
            />
          ) : (
            <textarea
              ref={ref as React.Ref<HTMLTextAreaElement>}
              rows={minLines}
              {...(rest as TextareaHTMLAttributes<HTMLTextAreaElement>)}
              {...common}
              style={maxLines ? { maxHeight: `calc(${maxLines} * var(--type-body-large-line) + 2 * 16px)` } : undefined}
              onChange={(e) => onValueChange(e.target.value)}
            />
          )}
        </div>
        {trailing && <div className="md-textfield__trailing">{trailing}</div>}
      </div>
      {supportingText && (
        <div id={supportId} className="md-textfield__support type-body-small" role={isError ? 'alert' : undefined}>
          {supportingText}
        </div>
      )}
    </div>
  )
})

export interface SelectOption<T extends string = string> {
  value: T
  label: string
  disabled?: boolean
}

export interface OutlinedSelectProps<T extends string = string> extends FieldChrome {
  value: T
  options: SelectOption<T>[]
  onValueChange: (value: T) => void
  disabled?: boolean
  id?: string
}

/** ExposedDropdownMenuBox + read-only OutlinedTextField + DropdownMenuItem list → native select. */
export function OutlinedSelect<T extends string = string>({
  label, supportingText, isError = false, leadingIcon, className, value, options, onValueChange, disabled, id,
}: OutlinedSelectProps<T>) {
  const autoId = useId()
  const fieldId = id ?? autoId
  const supportId = `${fieldId}-support`
  return (
    <div className={['md-textfield', 'md-textfield--floated', 'md-textfield--select', isError ? 'md-textfield--error' : '', disabled ? 'md-textfield--disabled' : '', className ?? ''].filter(Boolean).join(' ')}>
      <div className="md-textfield__box">
        {leadingIcon && <Icon name={leadingIcon} contentDescription={null} className="md-textfield__leading" />}
        <div className="md-textfield__field">
          {label && <label htmlFor={fieldId} className="md-textfield__label">{label}</label>}
          <select
            id={fieldId}
            className="md-textfield__input"
            value={value}
            disabled={disabled}
            aria-invalid={isError || undefined}
            aria-describedby={supportingText ? supportId : undefined}
            onChange={(e) => onValueChange(e.target.value as T)}
          >
            {options.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
          </select>
        </div>
        <Icon name="ExpandMore" contentDescription={null} className="md-textfield__trailing-icon" />
      </div>
      {supportingText && <div id={supportId} className="md-textfield__support type-body-small">{supportingText}</div>}
    </div>
  )
}
