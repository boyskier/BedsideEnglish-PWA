// Material3 Switch (4), Checkbox (4), RadioButton (6), Slider (4). Native inputs keep VoiceOver
// semantics (switch/checkbox/radio/adjustable); each control sits in a ≥48px row/target.
import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from 'react'

interface ToggleBase extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'checked' | 'onChange' | 'children'> {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  /** Visible label rendered next to the control (the whole row is the target). */
  label?: ReactNode
  /** Accessible name when there is no visible label (e.g. a Switch trailing a ListItem). */
  ariaLabel?: string
}

export const Switch = forwardRef<HTMLInputElement, ToggleBase>(function Switch(
  { checked, onCheckedChange, label, ariaLabel, className, disabled, ...rest }, ref,
) {
  return (
    <label className={['md-toggle-row', 'md-switch', checked ? 'md-switch--on' : '', disabled ? 'md-toggle-row--disabled' : '', className ?? ''].filter(Boolean).join(' ')}>
      {label != null && <span className="md-toggle-row__label type-body-large">{label}</span>}
      <input
        ref={ref}
        type="checkbox"
        role="switch"
        checked={checked}
        aria-checked={checked}
        aria-label={ariaLabel}
        disabled={disabled}
        className="md-switch__input"
        onChange={(e) => onCheckedChange(e.target.checked)}
        {...rest}
      />
      <span className="md-switch__track" aria-hidden="true"><span className="md-switch__thumb" /></span>
    </label>
  )
})

export const Checkbox = forwardRef<HTMLInputElement, ToggleBase>(function Checkbox(
  { checked, onCheckedChange, label, ariaLabel, className, disabled, ...rest }, ref,
) {
  return (
    <label className={['md-toggle-row', 'md-checkbox', disabled ? 'md-toggle-row--disabled' : '', className ?? ''].filter(Boolean).join(' ')}>
      <input
        ref={ref}
        type="checkbox"
        checked={checked}
        aria-label={ariaLabel}
        disabled={disabled}
        className="md-checkbox__input"
        onChange={(e) => onCheckedChange(e.target.checked)}
        {...rest}
      />
      {label != null && <span className="md-toggle-row__label type-body-large">{label}</span>}
    </label>
  )
})

export interface RadioButtonProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'checked' | 'onChange' | 'children'> {
  selected: boolean
  onSelect: () => void
  name: string
  label?: ReactNode
  ariaLabel?: string
}

export const RadioButton = forwardRef<HTMLInputElement, RadioButtonProps>(function RadioButton(
  { selected, onSelect, name, label, ariaLabel, className, disabled, ...rest }, ref,
) {
  return (
    <label className={['md-toggle-row', 'md-radio', disabled ? 'md-toggle-row--disabled' : '', className ?? ''].filter(Boolean).join(' ')}>
      <input
        ref={ref}
        type="radio"
        name={name}
        checked={selected}
        aria-label={ariaLabel}
        disabled={disabled}
        className="md-radio__input"
        onChange={(e) => { if (e.target.checked) onSelect() }}
        {...rest}
      />
      {label != null && <span className="md-toggle-row__label type-body-large">{label}</span>}
    </label>
  )
})

export interface SliderProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange' | 'min' | 'max' | 'step'> {
  value: number
  onValueChange: (value: number) => void
  /** Compose `valueRange`. */
  valueRange?: [number, number]
  /**
   * Compose `steps` = number of discrete ticks *between* the ends (0 = continuous).
   * step size = (max - min) / (steps + 1).
   */
  steps?: number
  /** Called once when the user lifts the thumb (Compose onValueChangeFinished). */
  onValueChangeFinished?: () => void
  /** Accessible name (Slider has no built-in label). */
  ariaLabel: string
  /** Spoken value, e.g. "1.25x" (aria-valuetext). */
  valueText?: string
}

export function sliderStep(valueRange: [number, number], steps: number): number | 'any' {
  if (steps <= 0) return 'any'
  return (valueRange[1] - valueRange[0]) / (steps + 1)
}

export const Slider = forwardRef<HTMLInputElement, SliderProps>(function Slider(
  { value, onValueChange, valueRange = [0, 1], steps = 0, onValueChangeFinished, ariaLabel, valueText, className, id, ...rest }, ref,
) {
  const autoId = useId()
  const [min, max] = valueRange
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0
  return (
    <input
      ref={ref}
      id={id ?? autoId}
      type="range"
      className={['md-slider', className ?? ''].filter(Boolean).join(' ')}
      min={min}
      max={max}
      step={sliderStep(valueRange, steps)}
      value={value}
      aria-label={ariaLabel}
      aria-valuetext={valueText}
      style={{ ['--md-slider-fill' as string]: `${pct}%` }}
      onChange={(e) => onValueChange(Number(e.target.value))}
      onPointerUp={() => onValueChangeFinished?.()}
      onKeyUp={() => onValueChangeFinished?.()}
      {...rest}
    />
  )
})
