// Port of ui/SoapNoteText.kt — the "Not elicited" emphasis of a formatted SOAP note.
//
// Kotlin builds a Compose AnnotatedString (SpanStyle(color = markerColor, bold)). The domain port
// returns the same partition of the text as plain segments; the screen layer (later wave) renders
// `marked` segments bold in the theme's error colour. The `SoapNoteText` @Composable itself is UI.
import { notElicitedRanges } from './SoapNoteFormatter'

export interface SoapNoteSegment {
  text: string
  /** True for a "Not elicited" marker (rendered bold in the error colour). */
  marked: boolean
}

/**
 * SoapNoteText.kt:21 annotateSoapNote — the colour is decided here, never by the model, so a
 * provider cannot invent (or forget) the signal that separates "never asked" from "answered no".
 */
export function annotateSoapNote(note: string): SoapNoteSegment[] {
  const out: SoapNoteSegment[] = []
  let cursor = 0
  for (const range of notElicitedRanges(note)) {
    // Overlapping matches are impossible for this pattern, but a defensive skip keeps the
    // substring arithmetic total rather than throwing on an unexpected range.
    if (range.first < cursor) continue
    out.push({ text: note.substring(cursor, range.first), marked: false })
    out.push({ text: note.substring(range.first, range.last + 1), marked: true })
    cursor = range.last + 1
  }
  out.push({ text: note.substring(cursor), marked: false })
  return out
}
