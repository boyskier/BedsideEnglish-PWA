// Plain data of the HIST ViewModel ops (MainViewModel.kt:1171-1200 ImportedCaseSpec per domain,
// :3518 exportSessionDocx result). Kept out of MainViewModel.ts so the HIST section stays small.
import { JSONArray, JSONObject as HistJSONObject } from '@/lib/orgjson'
import { ImportDomain, type ImportedCaseSpec } from '@/domain/ui/MainViewModelModels'

/** A DOCX report ready to share (Android returns a java.io.File in cacheDir/shared_cards). */
export interface ExportedDocx {
  name: string
  /** The path recorded on the row (sessions.docxPath). */
  path: string
  mimeType: typeof DOCX_MIME_TYPE
  bytes: Uint8Array
}

export const DOCX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

/** MainViewModel.kt:1171-1200 — the synthetic case each import domain is scored against. */
export function importedCaseSpec(domain: ImportDomain): ImportedCaseSpec {
  switch (domain) {
    case ImportDomain.SURVIVAL:
      return { mode: 'survival', caseId: 'imported_survival', caseName: 'Imported Conversation (Survival English)', caseJson: '{}' }
    case ImportDomain.INTERVIEW:
      // Explicit: the non-everyday fallback template would be the wrong rubric for an interview.
      return {
        mode: 'interview', caseId: 'imported_interview', caseName: 'Imported Conversation (Residency Interview)',
        caseJson: new HistJSONObject().put('eval_template', 'residency_interview').toString(),
      }
    default:
      return {
        mode: 'encounter', caseId: 'imported_clinical', caseName: 'Imported Conversation (Patient Encounter)',
        caseJson: new HistJSONObject().put('learning_objectives', new JSONArray()
          .put('Establish rapport and elicit CC')
          .put('Screen for red flags')
          .put('Address ICE (Ideas, Concerns, Expectations)')).toString(),
      }
  }
}
