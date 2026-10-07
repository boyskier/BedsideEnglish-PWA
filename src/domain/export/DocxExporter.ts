// Port of export/DocxExporter.kt — a minimal valid .docx (OOXML ZIP) session report.
//
// The OOXML parts ([Content_Types].xml, _rels/.rels, word/document.xml) and their XML text are
// produced exactly as the Kotlin builds them; the archive is assembled by ZipWriter.ts in
// ZipOutputStream's entry order and layout. Android-only pieces are injected via `DocxEnv`:
//  - File(outputPath) + FileOutputStream  -> `writeFile(path, bytes)` (PWA: OPFS / download blob)
//  - ZoneId.systemDefault()               -> `zone` (default: the JS runtime's local zone)
//  - ZipEntry time (currentTimeMillis)    -> `nowMs`
//  - Deflater                             -> `deflateRaw` (STORED entries when absent)
import { ScoreDomains } from '@/domain/analysis/ScoreDomains'
import { type AnyMap, ktAnyToString, mapGet } from '@/domain/analysis/SessionMapper'
import { formatSoapSubjective, notElicitedRanges } from '@/domain/ui/SoapNoteFormatter'
import { JSONArray, JSONObject } from '@/lib/orgjson'
import { capitalizeFirst, jFormat, toDoubleOrNull as ktToDoubleOrNull } from '@/lib/kt'
import { JS_LOCAL_ZONE, type SystemZone, formatInZone, parseOffsetDateTime } from './JavaTime'
import { type RawDeflate, writeZip } from './ZipWriter'

export interface DocxEnv {
  /** Persists the archive at `path` (Kotlin: parent dirs are created first). */
  writeFile(path: string, bytes: Uint8Array): void
  zone?: SystemZone
  nowMs?: number
  deflateRaw?: RawDeflate | null
}

/** DocxExporter.kt:28 — drop XML-illegal control chars (keep \n, \t), escape & < >. */
function esc(s: string): string {
  let filtered = ''
  for (const ch of s) {
    // Kotlin filters UTF-16 chars; a surrogate pair (>= ' ') is kept either way.
    if (ch >= ' ' || ch === '\n' || ch === '\t') filtered += ch
  }
  return filtered.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

/** DocxExporter.kt:34 */
function run(text: string, bold = false, sizeHalfPoints: number | null = null, colorHex: string | null = null): string {
  let props = ''
  if (bold) props += '<w:b/>'
  if (sizeHalfPoints !== null) props += `<w:sz w:val="${sizeHalfPoints}"/>`
  if (colorHex !== null) props += `<w:color w:val="${colorHex}"/>`
  const rPr = props.length > 0 ? `<w:rPr>${props}</w:rPr>` : ''
  return `<w:r>${rPr}<w:t xml:space="preserve">${esc(text)}</w:t></w:r>`
}

/** DocxExporter.kt:43 */
function paragraph(runsXml: string, center = false): string {
  const pPr = center ? '<w:pPr><w:jc w:val="center"/></w:pPr>' : ''
  return `<w:p>${pPr}${runsXml}</w:p>`
}

/** DocxExporter.kt:48 */
function paragraphText(text: string, bold = false, sizeHalfPoints: number | null = null, center = false): string {
  return paragraph(run(text, bold, sizeHalfPoints), center)
}

/** DocxExporter.kt:52 */
function heading(text: string, level: number): string {
  const size = level === 0 ? 44 : level === 2 ? 30 : 26
  return paragraphText(text, true, size, level === 0)
}

/** DocxExporter.kt:61 */
const TBL_BORDERS =
  '<w:tblBorders>' +
  '<w:top w:val="single" w:sz="4" w:space="0" w:color="auto"/>' +
  '<w:left w:val="single" w:sz="4" w:space="0" w:color="auto"/>' +
  '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="auto"/>' +
  '<w:right w:val="single" w:sz="4" w:space="0" w:color="auto"/>' +
  '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="auto"/>' +
  '<w:insideV w:val="single" w:sz="4" w:space="0" w:color="auto"/>' +
  '</w:tblBorders>'

/** DocxExporter.kt:72 — rows[0] is the (bold) header row. */
function table(rows: readonly (readonly string[])[]): string {
  if (rows.length === 0) return ''
  const cols = rows[0].length
  let grid = '<w:tblGrid>'
  for (let i = 0; i < cols; i++) grid += '<w:gridCol/>'
  grid += '</w:tblGrid>'

  let body = ''
  rows.forEach((row, rowIndex) => {
    body += '<w:tr>'
    for (const cell of row) {
      body += '<w:tc><w:tcPr/>'
      body += paragraph(run(cell, rowIndex === 0))
      body += '</w:tc>'
    }
    body += '</w:tr>'
  })

  return `<w:tbl><w:tblPr>${TBL_BORDERS}</w:tblPr>${grid}${body}</w:tbl>`
}

/** DocxExporter.kt:93 */
const coloredRun = (text: string, colorHex: string): string => run(text, false, null, colorHex)

/** DocxExporter.kt:96 — runs for `text` with every "Not elicited" marker in red. */
function notElicitedAwareRuns(text: string): string {
  let runs = ''
  let cursor = 0
  for (const range of notElicitedRanges(text)) {
    if (range.first < cursor) continue
    if (range.first > cursor) runs += run(text.substring(cursor, range.first))
    runs += coloredRun(text.substring(range.first, range.last + 1), 'CC0000')
    cursor = range.last + 1
  }
  if (cursor < text.length) runs += run(text.substring(cursor))
  return runs
}

/** DocxExporter.kt:109 */
function fmtScore(value: number | null, plusSign = false): string {
  if (value === null) return 'N/A'
  return plusSign ? jFormat('%+.1f', value) : jFormat('%.1f', value)
}

/** DocxExporter.kt:114 — Number -> toDouble, String -> toDoubleOrNull, else null. */
function toDoubleOrNull(v: unknown): number | null {
  if (v === null || v === undefined) return null
  if (typeof v === 'number') return v
  if (typeof v === 'string') return ktToDoubleOrNull(v)
  return null
}

/** Java Math.round(double) as a Long (JS Math.round agrees, except it can yield -0). */
const javaRound = (x: number): number => Math.round(x) + 0

/** `x?.toString()` */
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : ktAnyToString(v))

/** DocxExporter.kt:310 — the three OOXML parts, in ZipOutputStream entry order. */
function docxParts(bodyXml: string): { name: string; content: string }[] {
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>${bodyXml}<w:sectPr/></w:body>
</w:document>`

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`

  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`

  return [
    { name: '[Content_Types].xml', content: contentTypes },
    { name: '_rels/.rels', content: rels },
    { name: 'word/document.xml', content: document },
  ]
}

export const DocxExporter = {
  esc,

  /** DocxExporter.kt:122 lines 123-304 — the `word/document.xml` body for `session`. */
  buildBodyXml(session: AnyMap, zone: SystemZone = JS_LOCAL_ZONE): string {
    const everyday = ScoreDomains.isEverydaySession(session)
    let body = ''

    body += heading('Bedside English Session Report', 0)

    // Session info table
    body += heading('Session Information', 2)
    const createdAtRaw = strOrNull(mapGet(session, 'created_at')) ?? ''
    let dateStr: string
    try {
      dateStr = formatInZone(parseOffsetDateTime(createdAtRaw), zone, 'yyyy-MM-dd HH:mm')
    } catch {
      dateStr = createdAtRaw
    }
    const durationV = mapGet(session, 'duration_seconds')
    const duration = typeof durationV === 'number' ? Math.trunc(durationV) : 0
    const infoRows = [
      ['Field', 'Value'],
      ['Date', dateStr],
      ['Mode', capitalizeFirst(strOrNull(mapGet(session, 'mode')) ?? '')],
      ['Case / Scenario', strOrNull(mapGet(session, 'case_name')) ?? ''],
      ['Duration', `${Math.trunc(duration / 60)}m ${duration % 60}s`],
      ['Voice Backend', capitalizeFirst(strOrNull(mapGet(session, 'voice_backend')) ?? '')],
      ['Eval Template', strOrNull(mapGet(session, 'eval_template')) ?? 'N/A'],
    ]
    body += table(infoRows)
    body += paragraphText('')

    const rawResponse = mapGet(session, 'raw_claude_response')
    let analysis: JSONObject
    if (rawResponse instanceof JSONObject) analysis = rawResponse
    else if (typeof rawResponse === 'string') {
      try { analysis = new JSONObject(rawResponse) } catch { analysis = new JSONObject() }
    } else analysis = new JSONObject()

    const scores = analysis.optJSONObject('overall_scores') ?? new JSONObject()
    const selfScores = new Map<string, number | null>([
      ['grammar', toDoubleOrNull(mapGet(session, 'self_grammar'))],
      ['medical_accuracy', toDoubleOrNull(mapGet(session, 'self_medical_accuracy'))],
      ['clinical_reasoning', toDoubleOrNull(mapGet(session, 'self_clinical_reasoning'))],
      ['professionalism', toDoubleOrNull(mapGet(session, 'self_professionalism'))],
      ['communication_fluency', toDoubleOrNull(mapGet(session, 'self_fluency'))],
      ['fluency', toDoubleOrNull(mapGet(session, 'self_fluency'))],
    ])
    const rawSelfScores = mapGet(session, 'self_scores_json')
    if (typeof rawSelfScores === 'string' && rawSelfScores.length > 0) {
      try {
        const saved = new JSONObject(rawSelfScores)
        for (const key of saved.keys()) {
          const v = toDoubleOrNull(saved.opt(key))
          if (v !== null) selfScores.set(key, v)
        }
      } catch {
        // ignore malformed self scores
      }
    }
    const delta = analysis.optJSONObject('self_assessment_delta') ?? new JSONObject()

    if (scores.length() > 0) {
      body += heading('Score Summary', 2)
      const scoreRows: string[][] = [['Metric', 'AI Score (/10)', 'Self Score (/10)', 'Delta']]
      for (const metric of scores.keys()) {
        const score = toDoubleOrNull(scores.opt(metric))
        const selfScore = selfScores.get(metric) ?? null
        let deltaValue = toDoubleOrNull(delta.opt(metric))
        if (selfScore !== null && score !== null) {
          deltaValue = javaRound((score - selfScore) * 10) / 10.0
        }
        scoreRows.push([
          metric.replaceAll('_', ' ').split(' ').map(capitalizeFirst).join(' '),
          fmtScore(score),
          fmtScore(selfScore),
          fmtScore(deltaValue, true),
        ])
      }
      body += table(scoreRows)
      body += paragraphText('')
    }

    // Checklist
    const checklist: JSONArray | null = everyday ? null : analysis.optJSONArray('checklist_results')
    if (checklist !== null && checklist.length() > 0) {
      body += heading('Checklist', 2)
      const clRows: string[][] = [['Item', 'Required', 'Result', 'Evidence']]
      for (let i = 0; i < checklist.length(); i++) {
        const item = checklist.optJSONObject(i)
        if (item === null) continue
        clRows.push([
          item.optString('item', ''),
          item.optBoolean('required', false) ? 'Yes' : 'No',
          item.optBoolean('passed', false) ? '✓ Pass' : '✗ Fail',
          item.optString('evidence', ''),
        ])
      }
      body += table(clRows)
      body += paragraphText('')
    }

    // SOAP Note
    const soap: JSONObject | null = everyday ? null : analysis.optJSONObject('soap_note')
    if (soap !== null) {
      body += heading('SOAP Note', 2)
      const sections: [string, string][] = [
        ['subjective', 'S — Subjective'], ['objective', 'O — Objective'],
        ['assessment', 'A — Assessment'], ['plan', 'P — Plan'],
      ]
      for (const [key, label] of sections) {
        body += heading(label, 3)
        if (key === 'subjective') {
          // The six history-taking subsections; "Not elicited" is coloured here, not by the model.
          body += paragraph(notElicitedAwareRuns(formatSoapSubjective(soap.opt(key))))
        } else {
          body += paragraphText(soap.optString(key, ''))
        }
      }

      let refSoapStr: string | null = typeof mapGet(session, 'reference_soap') === 'string' ? (mapGet(session, 'reference_soap') as string) : null
      if (refSoapStr === null || refSoapStr.length === 0) {
        const rawCase = mapGet(session, 'raw_case_json')
        if (typeof rawCase === 'string' && rawCase.length > 0) {
          try {
            const caseData = new JSONObject(rawCase)
            refSoapStr = (caseData.optJSONObject('reference_soap') ?? new JSONObject()).toString()
          } catch {
            // ignore
          }
        }
      }
      if (refSoapStr !== null && refSoapStr.length > 0) {
        try {
          const refSoap = new JSONObject(refSoapStr)
          body += heading('Reference SOAP (Model Answer)', 3)
          let runs = ''
          for (const key of ['subjective', 'objective', 'assessment', 'plan']) {
            runs += coloredRun(`${key.toUpperCase()}: ${refSoap.optString(key, '')}\n`, '606060')
          }
          body += paragraph(runs)
        } catch {
          // ignore malformed reference SOAP
        }
      }
      body += paragraphText('')
    }

    // Corrections
    const corrections = analysis.optJSONArray('corrections')
    if (corrections !== null && corrections.length() > 0) {
      body += heading('Language Corrections', 2)
      for (let i = 0; i < corrections.length(); i++) {
        const corr = corrections.optJSONObject(i)
        if (corr === null) continue
        // corr.get("turn_index").toString(): optString renders the stored value the same way.
        const turnIndex = corr.has('turn_index') && !corr.isNull('turn_index') ? corr.optString('turn_index') : '?'
        let runs = ''
        runs += run(`${i + 1}. [Turn ${turnIndex}] `)
        runs += coloredRun(corr.optString('original', ''), 'CC0000')
        runs += run(' → ')
        runs += coloredRun(corr.optString('corrected', ''), '008000')
        body += paragraph(runs)
        body += paragraphText(`   Explanation: ${corr.optString('explanation', '')}`)
      }
      body += paragraphText('')
    }

    // Summary
    const summary = analysis.optString('summary_feedback', '')
    if (summary.length > 0) {
      body += heading('Summary Feedback', 2)
      body += paragraphText(summary)
      body += paragraphText('')
    }

    // Anki cards preview (first 5)
    const ankiCards = analysis.optJSONArray('anki_cards')
    if (ankiCards !== null && ankiCards.length() > 0) {
      body += heading('Anki Cards Preview (first 5)', 2)
      const ankiRows: string[][] = [['Front', 'Back']]
      for (let i = 0; i < Math.min(5, ankiCards.length()); i++) {
        const card = ankiCards.optJSONObject(i)
        if (card === null) continue
        ankiRows.push([card.optString('front', ''), card.optString('back', '')])
      }
      body += table(ankiRows)
    }
    return body
  },

  /** DocxExporter.kt:310 — the .docx bytes for a body (entries in ZipOutputStream order). */
  buildDocx(bodyXml: string, env: Pick<DocxEnv, 'nowMs' | 'deflateRaw' | 'zone'> = {}): Uint8Array {
    const encoder = new TextEncoder()
    const zone = env.zone ?? JS_LOCAL_ZONE
    return writeZip(
      docxParts(bodyXml).map((p) => ({ name: p.name, data: encoder.encode(p.content) })),
      {
        nowMs: env.nowMs ?? Date.now(),
        deflateRaw: env.deflateRaw ?? null,
        localFields: (ms) => zone.localFields(ms),
      },
    )
  },

  /** DocxExporter.kt:122 — generate the report, save it at `outputPath`, return `outputPath`. */
  generateReport(session: AnyMap, outputPath: string, env: DocxEnv): string {
    const bytes = DocxExporter.buildDocx(DocxExporter.buildBodyXml(session, env.zone ?? JS_LOCAL_ZONE), env)
    env.writeFile(outputPath, bytes)
    return outputPath
  },

  /** DocxExporter.kt:342 */
  suggestFilename(session: AnyMap, zone: SystemZone = JS_LOCAL_ZONE): string {
    const createdAtRaw = strOrNull(mapGet(session, 'created_at')) ?? ''
    let dateStr: string
    try {
      dateStr = formatInZone(parseOffsetDateTime(createdAtRaw), zone, 'yyyyMMdd')
    } catch {
      dateStr = 'unknown'
    }
    const mode = strOrNull(mapGet(session, 'mode')) ?? 'session'
    let caseName = (strOrNull(mapGet(session, 'case_name')) ?? 'case').replaceAll(' ', '_')
    caseName = caseName.replace(/[<>:"/\\|?*]/g, '-')
    return `${dateStr}_${mode}_${caseName}.docx`
  },
}
