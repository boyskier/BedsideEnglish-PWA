// AiResponseReportDialog.kt + ContentIssueReportDialog.kt (SETTINGS_GUIDE_REPORTS.md §2.11, §2.12,
// §3.4, §4 "Reports"). Callers gate on the report endpoint; a submit is queued, never awaited.
import { useRef, useState, type ReactNode } from 'react'
import { AlertDialog, HorizontalDivider, OutlinedTextField, RadioButton, TextButton } from '@/ui/components'
import { useT } from '@/i18n'
import { ktIsBlank, ktTrim } from '@/lib/kt'
import { AiReportCategory, AiResponseReportClient } from '@/domain/reporting/AiResponseReportClient'
import { ContentIssueCategory, ContentIssueReportClient } from '@/domain/reporting/ContentIssueReportClient'
import { reportingRuntime, type ReportingRuntime } from '@/pwa/reportQueue'
import './settings.css'

function useReportId(runtime: ReportingRuntime): string {
  // remember { UUID.randomUUID().toString() }: one id per dialog instance, reused by every retry.
  const ref = useRef<string | null>(null)
  return ref.current ??= runtime.newReportId()
}

function SubmittedDialog({ title, body, reportId, onDismiss }: { title: string; body: string; reportId: string; onDismiss: () => void }) {
  const t = useT()
  return <AlertDialog onDismissRequest={onDismiss} title={title}
    text={<div className="set-report-body">
      <span>{body}</span>
      <strong className="set-report-label">{t('ai_report.report_id_label')}</strong>
      <span className="set-report-id type-body-small">{reportId}</span>
      <span className="type-body-small set-muted">{t('ai_report.report_id_help')}</span>
    </div>}
    confirmButton={<TextButton onClick={onDismiss}>{t('ai_report.close')}</TextButton>} />
}

function CategoryRows<C extends { name: string; labelKey: string }>({ group, entries, selected, onSelect }: {
  group: string; entries: readonly C[]; selected: C | null; onSelect: (c: C) => void
}) {
  const t = useT()
  return <div role="radiogroup" className="set-report-categories">
    {entries.map((item) => <RadioButton key={item.name} name={group} label={t(item.labelKey)} selected={selected === item} onSelect={() => onSelect(item)} />)}
  </div>
}

export interface AiResponseReportDialogProps {
  aiResponse: string
  surface: string
  provider: string
  model: string
  onDismiss: () => void
  reporting?: ReportingRuntime
}

// @android AiResponseReportDialog
export function AiResponseReportDialog({ aiResponse, surface, provider, model, onDismiss, reporting }: AiResponseReportDialogProps): ReactNode {
  const t = useT()
  const runtime = reporting ?? reportingRuntime()
  const reportId = useReportId(runtime)
  const [reportText, setReportText] = useState(() => ktTrim(aiResponse).slice(0, AiResponseReportClient.AI_RESPONSE_MAX))
  const [category, setCategory] = useState<AiReportCategory | null>(null)
  const [note, setNote] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [submitFailed, setSubmitFailed] = useState(false)

  if (submitted) {
    return <SubmittedDialog title={t('ai_report.success_title')} body={t('ai_report.success_body_queued')} reportId={reportId} onDismiss={onDismiss} />
  }
  const submit = () => {
    if (category == null) return
    setSubmitFailed(false)
    // Queued, not sent: delivery happens in the upload queue, so there is no spinner.
    try {
      new AiResponseReportClient(runtime.endpoint).submitInBackground(runtime.worker, {
        category, surface, aiResponse: reportText, provider, model, optionalNote: note, reportId, appVersion: runtime.appVersion,
      })
      setSubmitted(true)
    } catch {
      setSubmitFailed(true)
    }
  }
  return <AlertDialog onDismissRequest={onDismiss} title={t('ai_report.title')} className="set-report-dialog"
    text={<div className="set-report-body set-report-scroll">
      <span>{t('ai_report.instructions')}</span>
      <OutlinedTextField label={t('ai_report.response_label')} singleLine={false} minLines={5} maxLines={10} value={reportText}
        onValueChange={(v) => { setReportText(v.slice(0, AiResponseReportClient.AI_RESPONSE_MAX)); setSubmitFailed(false) }}
        supportingText={t('ai_report.response_count').replace('{n}', String(reportText.length))} />
      <span className="type-body-small set-error-text">{t('ai_report.sensitive_warning')}</span>
      <HorizontalDivider />
      <strong className="type-label-large set-report-label">{t('ai_report.category_label')}</strong>
      <CategoryRows group="ai-report-category" entries={AiReportCategory.entries} selected={category}
        onSelect={(item) => { setCategory(item); setSubmitFailed(false) }} />
      <OutlinedTextField label={t('ai_report.note_label')} singleLine={false} minLines={2} maxLines={4} value={note}
        onValueChange={(v) => { setNote(v.slice(0, AiResponseReportClient.OPTIONAL_NOTE_MAX)); setSubmitFailed(false) }}
        supportingText={t('ai_report.note_help').replace('{n}', String(note.length))} />
      <span className="type-body-small set-muted">{t('ai_report.privacy_note')}</span>
      {submitFailed && <span className="type-body-small set-error-text" role="alert">{t('ai_report.failure')}</span>}
    </div>}
    dismissButton={<TextButton onClick={onDismiss}>{t('ai_report.cancel')}</TextButton>}
    confirmButton={<TextButton disabled={category == null || ktIsBlank(reportText)} onClick={submit}>{t('ai_report.submit')}</TextButton>} />
}

export interface ContentIssueReportDialogProps {
  contentType: string
  contentId: string
  contentTitle: string
  surface: string
  onDismiss: () => void
  reporting?: ReportingRuntime
}

// @android ContentIssueReportDialog
export function ContentIssueReportDialog({ contentType, contentId, contentTitle, surface, onDismiss, reporting }: ContentIssueReportDialogProps): ReactNode {
  const t = useT()
  const runtime = reporting ?? reportingRuntime()
  const reportId = useReportId(runtime)
  const [category, setCategory] = useState<ContentIssueCategory | null>(null)
  const [note, setNote] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [submitFailed, setSubmitFailed] = useState(false)

  if (submitted) {
    return <SubmittedDialog title={t('content_report.success_title')} body={t('content_report.success_body_queued')} reportId={reportId} onDismiss={onDismiss} />
  }
  const submit = () => {
    if (category == null) return
    setSubmitFailed(false)
    try {
      new ContentIssueReportClient(runtime.endpoint).submitInBackground(runtime.worker, {
        category, contentType, contentId, contentTitle, surface, optionalNote: note, reportId, appVersion: runtime.appVersion,
      })
      setSubmitted(true)
    } catch {
      setSubmitFailed(true)
    }
  }
  return <AlertDialog onDismissRequest={onDismiss} title={t('content_report.title')} className="set-report-dialog"
    text={<div className="set-report-body set-report-scroll">
      <span>{t('content_report.instructions')}</span>
      <strong>{contentTitle}</strong>
      <span className="type-body-small set-muted">{`${contentType} · ${contentId}`}</span>
      <HorizontalDivider />
      <strong className="type-label-large set-report-label">{t('content_report.category_label')}</strong>
      <CategoryRows group="content-report-category" entries={ContentIssueCategory.entries} selected={category}
        onSelect={(item) => { setCategory(item); setSubmitFailed(false) }} />
      <OutlinedTextField label={t('content_report.note_label')} singleLine={false} minLines={3} maxLines={6} value={note}
        onValueChange={(v) => { setNote(v.slice(0, ContentIssueReportClient.OPTIONAL_NOTE_MAX)); setSubmitFailed(false) }}
        supportingText={t('content_report.note_help').replace('{n}', String(note.length))} />
      <span className="type-body-small set-muted">{t('content_report.privacy_note')}</span>
      {submitFailed && <span className="type-body-small set-error-text" role="alert">{t('content_report.failure')}</span>}
    </div>}
    dismissButton={<TextButton onClick={onDismiss}>{t('ai_report.cancel')}</TextButton>}
    confirmButton={<TextButton disabled={category == null} onClick={submit}>{t('content_report.submit')}</TextButton>} />
}
