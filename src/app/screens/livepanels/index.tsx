// LIVEP area (docs/ux/LIVE_PANELS.md): the reference panels a learner can pull up over a live
// session, plus the three surfaces the Practice tab embeds before a session starts.
//
//  - `liveSessionPanels` fills the live screen's panel slots (src/app/screens/live/index.tsx).
//  - Importing this module registers the Practice embeds (pre-encounter results screen, follow-up
//    chart cards / English plan card, team & nursing brief sheet).
//  - Open Book and the in-session phrasebook are wired by ActiveSessionView itself through
//    `useOpenBookAids` / `usePhrasebookAids` (they own per-case UI state and the microphone hold).
import type { LivePanelSlots } from '@/app/screens/live/ActiveSessionView'
import { providePracticeEmbeds } from '@/app/screens/practice/embeds'
import { FollowUpChartCards, FollowUpChartSheet, FollowUpEnglishPlanCard } from './FollowUpChart'
import { InvestigationResultPrompt, InvestigationResultsSheet, PreEncounterResultsScreen } from './InvestigationResultsUi'
import { PresentationSoapSheetForCase } from './PresentationSoapSheet'
import { TeamCommunicationBriefSheet } from './TeamCommunicationBrief'

/** The live-session sheets and banner owned by LIVE_PANELS.md. */
export const liveSessionPanels: Pick<LivePanelSlots,
  'FollowUpChartSheet' | 'InvestigationResultsSheet' | 'InvestigationResultPrompt' | 'TeamCommunicationBriefSheet' | 'PresentationSoapSheet'> = {
  FollowUpChartSheet: (p) => <FollowUpChartSheet {...p} />,
  InvestigationResultsSheet: (p) => <InvestigationResultsSheet {...p} />,
  InvestigationResultPrompt: (p) => <InvestigationResultPrompt {...p} />,
  // Live use: no Start / Back buttons (`onStart == null`).
  TeamCommunicationBriefSheet: (p) => <TeamCommunicationBriefSheet caseJson={p.caseJson} onDismiss={p.onDismiss} />,
  PresentationSoapSheet: (p) => <PresentationSoapSheetForCase {...p} />,
}

providePracticeEmbeds({
  PreEncounterResultsScreen: (p) => <PreEncounterResultsScreen {...p} />,
  FollowUpChartCards: (p) => <FollowUpChartCards {...p} />,
  FollowUpEnglishPlanCard: (p) => <FollowUpEnglishPlanCard {...p} />,
  TeamCommunicationBriefSheet: (p) => <TeamCommunicationBriefSheet {...p} />,
})

export { ClinicalResultsTable, InvestigationResultPrompt, InvestigationResultsSheet, PreEncounterResultsScreen, flagColor } from './InvestigationResultsUi'
export { FollowUpChartCards, FollowUpChartSheet, FollowUpEnglishPlanCard } from './FollowUpChart'
export { OpenBookBriefingDialog, OpenBookChip, OpenBookHudStrip, OpenBookPhrasesChip, OpenBookSheet } from './OpenBookSheet'
export { PresentationSoapNotes, PresentationSoapSheet, soapSections } from './PresentationSoapSheet'
export { TeamCommunicationBriefSheet, teamBriefFrom } from './TeamCommunicationBrief'
export { useOpenBookAids, usePhrasebookAids } from './SessionAidsHost'
