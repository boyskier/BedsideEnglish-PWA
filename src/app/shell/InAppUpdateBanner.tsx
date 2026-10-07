// Port of update/UpdateBanner.kt — the bottom update banner (Downloading / Installing /
// ReadyToInstall). Renders nothing without a controller or in Idle. The shell hides it during a
// live session (UX-SHELL-075).
import { LinearProgressIndicator, TextButton } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { useT } from '@/i18n'
import { useFlow } from '@/state/useFlow'
import { IDLE, type InAppUpdateController } from '@/pwa/InAppUpdateManager'
import type { StateFlow } from '@/state/flow'

const IDLE_FLOW: StateFlow<typeof IDLE> = { value: IDLE, subscribe: () => () => {} }

// @android InAppUpdateBanner
export function InAppUpdateBanner({ controller, className }: { controller: InAppUpdateController | null; className?: string }) {
  const t = useT()
  const state = useFlow(controller?.state ?? IDLE_FLOW)
  if (!controller) return null
  const classes = (extra: string) => ['update-banner', extra, className ?? ''].filter(Boolean).join(' ')
  switch (state.kind) {
    case 'Idle':
      return null
    case 'Downloading': {
      const percent = Math.round(state.fraction * 100)
      const label = t('update.downloading').replace('{percent}', String(percent))
      return (
        <div className={classes('update-banner--progress')} role="status">
          <p className="type-label-medium update-banner__muted">{label}</p>
          {/* Indeterminate while the fraction is unknown (≤ 0). */}
          <LinearProgressIndicator progress={state.fraction <= 0 ? undefined : state.fraction} ariaLabel={label} />
        </div>
      )
    }
    case 'Installing':
      return (
        <div className={classes('update-banner--progress update-banner--installing')} role="status">
          <p className="type-label-medium update-banner__muted">{t('update.installing')}</p>
        </div>
      )
    case 'ReadyToInstall':
      return (
        <div className={classes('update-banner--ready')} role="region" aria-label={t('update.ready_title')}>
          <div className="update-banner__title-row">
            <Icon name="SystemUpdate" contentDescription={null} size={18} />
            <p className="type-title-small update-banner__title">{t('update.ready_title')}</p>
          </div>
          <p className="type-body-small">{t('update.ready_body')}</p>
          <div className="update-banner__actions">
            <TextButton onClick={() => controller.snoozeUpdate()}>{t('update.later')}</TextButton>
            <TextButton className="update-banner__restart" onClick={() => controller.completeUpdate()}>{t('update.restart')}</TextButton>
          </div>
        </div>
      )
  }
}
