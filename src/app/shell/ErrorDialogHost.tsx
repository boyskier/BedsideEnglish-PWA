// Port of ui/screens/ErrorDialogUi.kt — the friendly, recoverable error dialog fed by
// MainViewModel.uiError. Content/dedup/redaction live in domain/analysis/ErrorDialog.ts.
import { useEffect, useState } from 'react'
import { AlertDialog, Button, TextButton } from '@/ui/components'
import { useT } from '@/i18n'
import { useFlow } from '@/state/useFlow'
import type { MainViewModel } from '@/state/MainViewModel'
import {
  REPORT_ISSUE_URL, isKeyIssue, providerDisplayName, type ErrorDialogContent,
} from '@/domain/analysis/ErrorDialog'

export interface ErrorDialogPlatform {
  copyText(text: string): Promise<void> | void
  openUrl(url: string): void
}

export const browserErrorDialogPlatform: ErrorDialogPlatform = {
  copyText: (text) => navigator.clipboard?.writeText(text),
  openUrl: (url) => { window.open(url, '_blank', 'noopener') },
}

// @android ErrorDialogHost
export function ErrorDialogHost({ viewModel, onOpenPreferences, platform = browserErrorDialogPlatform }: {
  viewModel: MainViewModel
  onOpenPreferences: (provider: string | null) => void
  platform?: ErrorDialogPlatform
}) {
  const content = useFlow(viewModel.uiError)
  if (!content) return null
  return (
    <ErrorDialogView
      content={content}
      platform={platform}
      onDismiss={() => viewModel.dismissUiError()}
      onOpenPreferences={() => onOpenPreferences(content.provider)}
    />
  )
}

/** Kotlin `String.format("%s", …)` for the one-placeholder copy used here. */
function format1(template: string, arg: string): string {
  return template.replace('%s', arg)
}

// @android ErrorDialogView
function ErrorDialogView({ content, platform, onDismiss, onOpenPreferences }: {
  content: ErrorDialogContent
  platform: ErrorDialogPlatform
  onDismiss: () => void
  onOpenPreferences: () => void
}) {
  const t = useT()
  const [copied, setCopied] = useState(false)
  useEffect(() => { setCopied(false) }, [content])
  const keyIssue = isKeyIssue(content)
  const providerName = providerDisplayName(content.provider)
  const title = keyIssue
    ? (providerName != null ? format1(t('Check your %s API key'), providerName) : t('Check your API key'))
    : content.headline
  return (
    <AlertDialog
      onDismissRequest={onDismiss}
      className="error-dialog"
      title={<span className="error-dialog__title">{title}</span>}
      text={
        <div className="error-dialog__text">
          {keyIssue && (
            <p className="type-body-small error-dialog__key-hint">
              {providerName != null
                ? format1(t('This looks like an invalid or expired %s API key rather than a bug — your session content is already saved. Open Preferences to check the key.'), providerName)
                : t('This looks like an invalid or expired API key rather than a bug — your session content is already saved. Open Preferences to check the key.')}
            </p>
          )}
          <p className="type-body-small error-dialog__body">{content.body}</p>
          <pre className="type-label-small error-dialog__detail" data-testid="error-detail" tabIndex={0}>{content.detail}</pre>
        </div>
      }
      confirmButton={keyIssue
        ? <Button onClick={onOpenPreferences}>{t('Open Preferences')}</Button>
        : <Button onClick={onDismiss}>{t('Continue')}</Button>}
      dismissButton={
        <div className="error-dialog__secondary">
          <TextButton onClick={() => { void Promise.resolve(platform.copyText(content.detail)).catch(() => {}); setCopied(true) }}>
            {copied ? t('Copied!') : t('Copy details')}
          </TextButton>
          <TextButton onClick={() => { try { platform.openUrl(REPORT_ISSUE_URL) } catch { /* no handler: ignore */ } }}>
            {t('Report on GitHub')}
          </TextButton>
        </div>
      }
    />
  )
}
