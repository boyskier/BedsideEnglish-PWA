// Hook points for the surfaces PracticeScreen.kt embeds but other UX docs own (PRACTICE.md §1):
// the Listening Lab drill (LAB), the Say It drill and the scene-phrases card (SRS), the
// pre-encounter results screen, follow-up chart cards and team/nursing brief sheet (LIVEP), and
// the content-issue report dialog (SET). The owning port registers its component with
// `providePracticeEmbeds` (or a test passes them through `PracticeEmbedsContext`). Until then each
// slot renders a plainly labelled "not available yet" placeholder — never a stand-in that pretends
// to be the real surface — and keeps a way back so the learner is not stranded.
import { createContext, useContext, type ReactNode } from 'react'
import type { MainViewModel } from '@/state/MainViewModel'
import type { ActiveSessionState } from '@/domain/ui/MainViewModelModels'
import type { EverydayPhrase } from '@/domain/analysis/EverydayPhrasebook'
import type { ClinicalResult } from '@/domain/analysis/InvestigationResults'
import type { JSONObject } from '@/lib/orgjson'
import { TextButton } from '@/ui/components'

export interface PracticeEmbeds {
  /** LAB: `ListeningLabScreen(viewModel, activeSession, onBack)` for an inline drill (no session). */
  ListeningLabScreen(p: { viewModel: MainViewModel; activeSession: ActiveSessionState; onBack: () => void }): ReactNode
  /** SRS: `ListenAndRepeatScreen(viewModel, initialEveryday, initialSessionPhrases, onTopicOpenChanged)`. */
  ListenAndRepeatScreen(p: {
    viewModel: MainViewModel; initialEveryday: boolean; initialSessionPhrases: readonly EverydayPhrase[]
    onTopicOpenChanged: (open: boolean) => void
  }): ReactNode
  /** SRS: `ScenePhrasesCard(phrases, ttsReady, onListen, onOpened)`; renders nothing when empty. */
  ScenePhrasesCard(p: { phrases: readonly EverydayPhrase[]; onOpened: () => void }): ReactNode
  /** LIVEP: `PreEncounterResultsScreen(caseName, results, onBack, onStart)`. */
  PreEncounterResultsScreen(p: { caseName: string; results: readonly ClinicalResult[]; onBack: () => void; onStart: () => void }): ReactNode
  /** LIVEP: `FollowUpChartCards(root)`. */
  FollowUpChartCards(p: { root: JSONObject }): ReactNode
  /** LIVEP: `FollowUpEnglishPlanCard(root)`. */
  FollowUpEnglishPlanCard(p: { root: JSONObject }): ReactNode
  /** LIVEP: `TeamCommunicationBriefSheet(caseJson, canStart, blockedReason, onDismiss, onStart)`. */
  TeamCommunicationBriefSheet(p: { caseJson: string; canStart: boolean; blockedReason: string | null; onDismiss: () => void; onStart: () => void }): ReactNode
  /** SET: `ContentIssueReportDialog(contentType, contentId, contentTitle, surface, onDismiss)`. */
  ContentIssueReportDialog(p: { contentType: string; contentId: string; contentTitle: string; surface: string; onDismiss: () => void }): ReactNode
}

/** The labelled placeholder a slot shows until its owning area is ported. */
export function NotPortedEmbed({ name, owner, onBack }: { name: string; owner: string; onBack?: () => void }) {
  return (
    <section className="not-ported prac-not-ported" data-embed={name} aria-label={name}>
      <h2 className="type-title-medium">{name}</h2>
      <p className="type-body-medium">This part ({owner}) is not available in the PWA preview yet.</p>
      {onBack && <TextButton onClick={onBack}>Back</TextButton>}
    </section>
  )
}

const DEFAULT_EMBEDS: PracticeEmbeds = {
  ListeningLabScreen: ({ onBack }) => <NotPortedEmbed name="ListeningLabScreen" owner="Listening Lab" onBack={onBack} />,
  ListenAndRepeatScreen: () => <NotPortedEmbed name="ListenAndRepeatScreen" owner="Say It" />,
  ScenePhrasesCard: ({ phrases }) => (phrases.length === 0 ? null : <NotPortedEmbed name="ScenePhrasesCard" owner="Everyday Phrasebook" />),
  PreEncounterResultsScreen: ({ onBack }) => <NotPortedEmbed name="PreEncounterResultsScreen" owner="pre-encounter results" onBack={onBack} />,
  FollowUpChartCards: () => <NotPortedEmbed name="FollowUpChartCards" owner="follow-up chart" />,
  FollowUpEnglishPlanCard: () => <NotPortedEmbed name="FollowUpEnglishPlanCard" owner="follow-up sample questions" />,
  TeamCommunicationBriefSheet: ({ onDismiss }) => <NotPortedEmbed name="TeamCommunicationBriefSheet" owner="team brief" onBack={onDismiss} />,
  ContentIssueReportDialog: ({ onDismiss }) => <NotPortedEmbed name="ContentIssueReportDialog" owner="content reports" onBack={onDismiss} />,
}

const registered: PracticeEmbeds = { ...DEFAULT_EMBEDS }

/** Called by the LAB / SRS / LIVEP / SET ports to plug their component into the Practice tab. */
export function providePracticeEmbeds(embeds: Partial<PracticeEmbeds>): void {
  Object.assign(registered, embeds)
}

/** Tests (and previews) may override any slot for one subtree. */
export const PracticeEmbedsContext = createContext<Partial<PracticeEmbeds>>({})

export function usePracticeEmbeds(): PracticeEmbeds {
  const overrides = useContext(PracticeEmbedsContext)
  return { ...registered, ...overrides }
}
