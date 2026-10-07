// Port of ui/screens/PresentationSoapSheet.kt (LIVE_PANELS.md §2.20): a read-only, swipe-to-close
// SOAP reference over the live presentation. Opening it never changes the microphone state
// (ODDITY LIVEP-5: the sheet is read-only — no text field).
import { useEffect, useState } from 'react'
import { FilterChip, ModalBottomSheet } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { useT } from '@/i18n'
import { JSONObject } from '@/lib/orgjson'
import { ktIsBlank, ktTrim } from '@/lib/kt'
import { PresentationBuilder } from '@/domain/analysis/PresentationBuilder'
import { SOAP_LABELS, SOAP_WHOLE_NOTE_TITLE } from './livePanelsCopy'
import './livepanels.css'

/** PresentationSoapSheet.kt:35 PresentationSoapNotes. */
export interface PresentationSoapNotes {
  aiGenerated: string
  studentWritten: string | null
}

export const PresentationSoapNotes = {
  /** Null when the AI note is blank and the student note is blank/absent, or the JSON is malformed. */
  fromCaseJson(caseJson: string): PresentationSoapNotes | null {
    try {
      const root = new JSONObject(caseJson)
      const ai = ktTrim(root.optString(PresentationBuilder.AI_SOAP_FIELD))
      const studentRaw = ktTrim(root.optString(PresentationBuilder.STUDENT_SOAP_FIELD))
      const student = ktIsBlank(studentRaw) ? null : studentRaw
      return ktIsBlank(ai) && student == null ? null : { aiGenerated: ai, studentWritten: student }
    } catch {
      return null
    }
  },
}

export interface SoapSection { shortLabel: string; title: string; body: string }

/**
 * PresentationSoapSheet.kt:52 soapSections, in priority order: a four-field JSON object (learner
 * notes) → S:/O:/A:/P: (or spelled-out) line markers → the whole trimmed note as one "SOAP note".
 */
export function soapSections(note: string): SoapSection[] {
  // Learner-authored notes are stored as a four-field JSON object.
  let root: JSONObject | null = null
  try { root = new JSONObject(note) } catch { root = null }
  if (root != null) {
    const sections: SoapSection[] = []
    for (const [short, title, key] of SOAP_LABELS) {
      const body = ktTrim(root.optString(key))
      if (!ktIsBlank(body)) sections.push({ shortLabel: short, title, body })
    }
    if (sections.length > 0) return sections
  }

  // AI notes use the familiar S:/O:/A:/P: text form. `(?im)^(S|O|A|P|Subjective|…)\s*:\s*`
  const marker = /^(S|O|A|P|Subjective|Objective|Assessment|Plan)\s*:\s*/gim
  const matches = [...note.matchAll(marker)]
  if (matches.length > 0) {
    const sections: SoapSection[] = []
    matches.forEach((match, index) => {
      const short = match[1][0].toUpperCase()
      const title = SOAP_LABELS.find((it) => it[0] === short)![1]
      const start = match.index + match[0].length
      const end = index + 1 < matches.length ? matches[index + 1].index : note.length
      const body = ktTrim(note.substring(start, end))
      if (!ktIsBlank(body)) sections.push({ shortLabel: short, title, body })
    })
    return sections
  }

  // Keep any unusual response readable as one block instead of dropping clinical content.
  const whole = ktTrim(note)
  return ktIsBlank(whole) ? [] : [{ shortLabel: '', title: SOAP_WHOLE_NOTE_TITLE, body: whole }]
}

// @android PresentationSoapSheet
export function PresentationSoapSheet({ notes, onDismiss }: { notes: PresentationSoapNotes; onDismiss: () => void }) {
  const t = useT()
  const [selectedState, setSelected] = useState(0)
  // `remember(notes) { mutableIntStateOf(0) }`
  useEffect(() => { setSelected(0) }, [notes])
  const choices: Array<[label: string, note: string]> = []
  if (!ktIsBlank(notes.aiGenerated)) choices.push([t('AI SOAP'), notes.aiGenerated])
  if (notes.studentWritten != null) choices.push([t('My SOAP'), notes.studentWritten])
  const selected = selectedState >= 0 && selectedState < choices.length ? selectedState : 0
  const sections = soapSections(choices[selected]?.[1] ?? '')
  return (
    <ModalBottomSheet onDismissRequest={onDismiss} ariaLabel={t('SOAP reference')} dismissLabel={t('Close')} className="lp-sheet">
      <div className="lp-soap-sheet" data-testid="soap-sheet">
        <div className="lp-row lp-row--top">
          <Icon name="Description" contentDescription={null} />
          <div className="lp-stack">
            <h2 className="type-title-large lp-bold">{t('SOAP reference')}</h2>
            <p className="type-body-small lp-muted">{t('Use it as a prompt, not a script. Your microphone stays live.')}</p>
          </div>
        </div>
        {choices.length > 1 && (
          <div className="lp-soap-chips" data-testid="soap-chips">
            {choices.map(([label], index) => (
              <FilterChip key={label} selected={selected === index} label={label} onClick={() => setSelected(index)} />
            ))}
          </div>
        )}
        <div className="lp-soap-list" data-testid="soap-sections">
          {sections.map((section, index) => (
            <article key={index} className="lp-soap-card" data-testid="soap-section">
              <h3 className="type-label-large lp-bold lp-primary">{ktIsBlank(section.shortLabel) ? section.title : `${section.shortLabel}  ${section.title}`}</h3>
              <p className="type-body-medium lp-prewrap">{section.body}</p>
            </article>
          ))}
        </div>
      </div>
    </ModalBottomSheet>
  )
}

/** The live screen's slot form: parses the session's case JSON (hidden when there are no notes). */
export function PresentationSoapSheetForCase({ caseJson, onDismiss }: { caseJson: string; onDismiss: () => void }) {
  const notes = PresentationSoapNotes.fromCaseJson(caseJson)
  return notes == null ? null : <PresentationSoapSheet notes={notes} onDismiss={onDismiss} />
}
