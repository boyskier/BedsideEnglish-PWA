// Port of reporting/ContentIssueReportClient.kt.
//
// Sends a reference to bundled learning content through the existing AI-report web app. The case
// body is deliberately omitted: a stable content id is enough to locate bundled data, and not
// transmitting it prevents custom/imported patient material from leaking into reports.
import { JSONObject } from '@/lib/orgjson'
import { ktIsBlank, ktTrim } from '@/lib/kt'
import type { HttpTransport } from '@/domain/api/HttpTransport'
import { IllegalArgumentException, ReportTransport } from './ReportTransport'
import type { ReportUploadWorker } from './ReportUploadWorker'

export interface ContentIssueCategoryEntry { readonly name: string; readonly wireValue: string; readonly labelKey: string }
const category = (name: string, wireValue: string, labelKey: string): ContentIssueCategoryEntry => Object.freeze({ name, wireValue, labelKey })

export const ContentIssueCategory = {
  MEDICAL_INACCURACY: category('MEDICAL_INACCURACY', 'medical_inaccuracy', 'content_report.category.medical'),
  TYPO_OR_GRAMMAR: category('TYPO_OR_GRAMMAR', 'typo_or_grammar', 'content_report.category.typo'),
  INCONSISTENT_CONTENT: category('INCONSISTENT_CONTENT', 'inconsistent_content', 'content_report.category.inconsistent'),
  INAPPROPRIATE_CONTENT: category('INAPPROPRIATE_CONTENT', 'inappropriate_content', 'content_report.category.inappropriate'),
  OTHER: category('OTHER', 'other', 'content_report.category.other'),
  get entries(): ContentIssueCategoryEntry[] {
    return [this.MEDICAL_INACCURACY, this.TYPO_OR_GRAMMAR, this.INCONSISTENT_CONTENT, this.INAPPROPRIATE_CONTENT, this.OTHER]
  },
}
export type ContentIssueCategory = ContentIssueCategoryEntry

export interface ContentIssueReport {
  category: ContentIssueCategory
  contentType: string
  contentId: string
  contentTitle: string
  surface: string
  optionalNote: string
  reportId: string
  appVersion: string
}

export class ContentIssueReportClient {
  static readonly OPTIONAL_NOTE_MAX = 500
  static readonly REPORT_TYPE = 'content_issue'
  private static readonly REPORT_ID_MAX = 100
  private static readonly CONTENT_TYPE_MAX = 50
  private static readonly CONTENT_ID_MAX = 100
  private static readonly CONTENT_TITLE_MAX = 200
  private static readonly SURFACE_MAX = 50
  private static readonly APP_VERSION_MAX = 30

  constructor(private readonly endpoint: string, private readonly httpClient: HttpTransport | null = null) {}

  /**
   * Validates the report and hands delivery to the upload queue, returning at once. Throws when
   * the report is malformed; then nothing is queued.
   */
  submitInBackground(worker: Pick<ReportUploadWorker, 'enqueue'>, report: ContentIssueReport): void {
    this.validate(report)
    void worker.enqueue(report.reportId, this.reportJson(report).toString(), this.endpoint)
  }

  /** Sends the report and waits for the endpoint's verdict. */
  async submit(report: ContentIssueReport): Promise<void> {
    this.validate(report)
    if (this.httpClient == null) throw new Error('No HTTP client')
    await ReportTransport.post(this.endpoint, this.reportJson(report).toString(), this.httpClient)
  }

  private validate(report: ContentIssueReport): void {
    ReportTransport.requireSupportedEndpoint(this.endpoint)
    if (ktIsBlank(report.contentId)) throw new IllegalArgumentException('Content id cannot be blank')
  }

  reportJson(report: ContentIssueReport): JSONObject {
    const C = ContentIssueReportClient
    return new JSONObject()
      .put('reportType', C.REPORT_TYPE)
      .put('reportId', ktTrim(report.reportId).slice(0, C.REPORT_ID_MAX))
      .put('contentType', ktTrim(report.contentType).slice(0, C.CONTENT_TYPE_MAX))
      .put('contentId', ktTrim(report.contentId).slice(0, C.CONTENT_ID_MAX))
      .put('contentTitle', ktTrim(report.contentTitle).slice(0, C.CONTENT_TITLE_MAX))
      .put('issueCategory', report.category.wireValue)
      .put('surface', ktTrim(report.surface).slice(0, C.SURFACE_MAX))
      .put('optionalNote', ktTrim(report.optionalNote).slice(0, C.OPTIONAL_NOTE_MAX))
      .put('appVersion', ktTrim(report.appVersion).slice(0, C.APP_VERSION_MAX))
  }
}
