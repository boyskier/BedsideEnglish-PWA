// Material3 LinearProgressIndicator (19) / CircularProgressIndicator (20).
// progress omitted → indeterminate. Exposed as role=progressbar with 0–100 values.
export interface ProgressProps {
  /** 0..1; undefined → indeterminate. Values are clamped like Compose (coerceIn(0f, 1f)). */
  progress?: number
  /** Accessible name (e.g. "Downloading update… 40%"); decorative spinners pass null. */
  ariaLabel?: string | null
  /** Indicator color (CSS / role var); default primary. */
  color?: string
  /** Track color; default secondaryContainer for linear (Material3 1.3), transparent for circular. */
  trackColor?: string
  className?: string
}

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0)

function a11y(progress: number | undefined, ariaLabel: string | null | undefined) {
  if (ariaLabel === null) return { 'aria-hidden': true as const }
  return {
    role: 'progressbar',
    'aria-label': ariaLabel,
    'aria-valuemin': 0,
    'aria-valuemax': 100,
    'aria-valuenow': progress === undefined ? undefined : Math.round(clamp01(progress) * 100),
  }
}

export function LinearProgressIndicator({ progress, ariaLabel, color, trackColor, className }: ProgressProps) {
  const determinate = progress !== undefined
  return (
    <div
      className={['md-linear-progress', determinate ? '' : 'md-linear-progress--indeterminate', className ?? ''].filter(Boolean).join(' ')}
      style={{ background: trackColor }}
      {...a11y(progress, ariaLabel)}
    >
      <div
        className="md-linear-progress__bar"
        style={{ background: color, width: determinate ? `${clamp01(progress) * 100}%` : undefined }}
      />
    </div>
  )
}

export interface CircularProgressProps extends ProgressProps {
  /** diameter in dp (Material default 40). */
  size?: number
  strokeWidth?: number
}

export function CircularProgressIndicator({ progress, ariaLabel, color, trackColor, className, size = 40, strokeWidth = 4 }: CircularProgressProps) {
  const determinate = progress !== undefined
  const r = (size - strokeWidth) / 2
  const c = 2 * Math.PI * r
  const dash = determinate ? c * clamp01(progress) : c * 0.25
  return (
    <svg
      className={['md-circular-progress', determinate ? '' : 'md-circular-progress--indeterminate', className ?? ''].filter(Boolean).join(' ')}
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      {...a11y(progress, ariaLabel)}
    >
      {trackColor && <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={trackColor} strokeWidth={strokeWidth} />}
      <circle
        className="md-circular-progress__arc"
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={color ?? 'var(--color-primary)'}
        strokeWidth={strokeWidth}
        strokeDasharray={`${dash} ${c}`}
        strokeLinecap="butt"
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
    </svg>
  )
}
