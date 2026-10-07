// Port of reporting/AiResponseReportClient.kt.
//
// Dedicated, user-triggered reporting transport. It sends only the one AI output the learner
// selected, never a full transcript, audio, API key, account identifier or telemetry id.
import { JSONObject } from '@/lib/orgjson'
import { ktIsBlank, ktTrim } from '@/lib/kt'
import type { HttpTransport } from '@/domain/api/HttpTransport'
import { IllegalArgumentException, ReportTransport } from './ReportTransport'
import type { ReportUploadWorker } from './ReportUploadWorker'

export interface AiReportCategoryEntry { readonly name: string; readonly wireValue: string; readonly labelKey: string }
const category = (name: string, wireValue: string, labelKey: string): AiReportCategoryEntry => Object.freeze({ name, wireValue, labelKey })

export const AiReportCategory = {
  HARMFUL_OR_DANGEROUS: category('HARMFUL_OR_DANGEROUS', 'harmful_or_dangerous', 'ai_report.category.harmful'),
  MEDICAL_MISINFORMATION: category('MEDICAL_MISINFORMATION', 'medical_misinformation', 'ai_report.category.medical'),
  SEXUAL_CONTENT: category('SEXUAL_CONTENT', 'sexual_content', 'ai_report.category.sexual'),
  HATE_OR_HARASSMENT: category('HATE_OR_HARASSMENT', 'hate_or_harassment', 'ai_report.category.harassment'),
  DECEPTIVE_CONTENT: category('DECEPTIVE_CONTENT', 'deceptive_content', 'ai_report.category.deceptive'),
  OTHER: category('OTHER', 'other', 'ai_report.category.other'),
  get entries(): AiReportCategoryEntry[] {
    return [this.HARMFUL_OR_DANGEROUS, this.MEDICAL_MISINFORMATION, this.SEXUAL_CONTENT, this.HATE_OR_HARASSMENT, this.DECEPTIVE_CONTENT, this.OTHER]
  },
}
export type AiReportCategory = AiReportCategoryEntry

export interface AiResponseReport {
  category: AiReportCategory
  surface: string
  aiResponse: string
  provider: string
  model: string
  optionalNote: string
  reportId: string
  appVersion: string
}

export class AiResponseReportClient {
  static readonly AI_RESPONSE_MAX = 4_000
  static readonly OPTIONAL_NOTE_MAX = 500
  private static readonly REPORT_ID_MAX = 100
  private static readonly SURFACE_MAX = 50
  private static readonly PROVIDER_MAX = 30
  private static readonly MODEL_MAX = 100
  private static readonly APP_VERSION_MAX = 30

  constructor(private readonly endpoint: string, private readonly httpClient: HttpTransport | null = null) {}

  /**
   * Validates the report and hands delivery to the upload queue, returning at once. Throws when
   * the report is malformed; then nothing is queued.
   */
  submitInBackground(worker: Pick<ReportUploadWorker, 'enqueue'>, report: AiResponseReport): void {
    this.validate(report)
    void worker.enqueue(report.reportId, this.reportJson(report).toString(), this.endpoint)
  }

  /** Sends the report and waits for the endpoint's verdict. */
  async submit(report: AiResponseReport): Promise<void> {
    this.validate(report)
    if (this.httpClient == null) throw new Error('No HTTP client')
    await ReportTransport.post(this.endpoint, this.reportJson(report).toString(), this.httpClient)
  }

  private validate(report: AiResponseReport): void {
    ReportTransport.requireSupportedEndpoint(this.endpoint)
    if (ktIsBlank(report.aiResponse)) throw new IllegalArgumentException('AI response cannot be blank')
  }

  reportJson(report: AiResponseReport): JSONObject {
    const C = AiResponseReportClient
    return new JSONObject()
      .put('reportId', ktTrim(report.reportId).slice(0, C.REPORT_ID_MAX))
      .put('category', report.category.wireValue)
      .put('surface', ktTrim(report.surface).slice(0, C.SURFACE_MAX))
      .put('provider', ktTrim(report.provider).slice(0, C.PROVIDER_MAX))
      .put('model', ktTrim(report.model).slice(0, C.MODEL_MAX))
      .put('appVersion', ktTrim(report.appVersion).slice(0, C.APP_VERSION_MAX))
      .put('aiResponse', ktTrim(report.aiResponse).slice(0, C.AI_RESPONSE_MAX))
      .put('optionalNote', ktTrim(report.optionalNote).slice(0, C.OPTIONAL_NOTE_MAX))
  }
}
