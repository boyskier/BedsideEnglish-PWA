// Port of ui/screens/TeamCommunicationBrief.kt (LIVE_PANELS.md §2.21-§2.22): the learner-visible
// source of truth for team communication, OET role-play, interview and nursing tasks. Available
// before and during a session: a handoff assesses structured communication, not memory.
import { useMemo } from 'react'
import { Button, Card, ModalBottomSheet, TextButton } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { useT } from '@/i18n'
import { JSONObject } from '@/lib/orgjson'
import { ktTrim } from '@/lib/kt'
import { NO_LEARNER_BRIEFING, TEAM_BRIEF_SECTIONS } from './livePanelsCopy'
import './livepanels.css'

/** TeamCommunicationBrief.kt:37 TeamBrief. */
export interface TeamBrief {
  caseType: string
  title: string
  task: string
  urgency: string
  patient: string
  location: string
  situation: string
  background: string[]
  currentStatus: string[]
  keyData: string[]
  treatments: string[]
  request: string
  mustInclude: string[]
  /** True for a Nursing-track case, whose brief is a nursing card rather than a team handoff. */
  nursing: boolean
  stationMinutes: number | null
}

function stringList(root: JSONObject, key: string): string[] {
  const values = root.optJSONArray(key)
  if (values == null) return []
  const out: string[] = []
  for (let i = 0; i < values.length(); i++) {
    const value = ktTrim(values.optString(i))
    if (value.length > 0) out.push(value)
  }
  return out
}

/** TeamCommunicationBrief.kt:61 teamBriefFrom: null without `team_brief` or on malformed JSON. */
export function teamBriefFrom(caseJson: string): TeamBrief | null {
  try {
    const root = new JSONObject(caseJson)
    const brief = root.optJSONObject('team_brief')
    if (brief == null) return null
    const stationMinutes = root.optInt('station_minutes', 0)
    return {
      caseType: brief.optString('case_type', 'patient_case'),
      title: ktTrim(brief.optString('title')),
      task: ktTrim(brief.optString('task', root.optString('communication_task'))),
      urgency: ktTrim(brief.optString('urgency', root.optString('urgency'))),
      patient: ktTrim(brief.optString('patient')),
      location: ktTrim(brief.optString('location')),
      situation: ktTrim(brief.optString('situation')),
      background: stringList(brief, 'background'),
      currentStatus: stringList(brief, 'current_status'),
      keyData: stringList(brief, 'key_data'),
      treatments: stringList(brief, 'treatments'),
      request: ktTrim(brief.optString('your_request')),
      mustInclude: stringList(brief, 'must_include'),
      nursing: root.optString('session_mode') === 'nursing',
      stationMinutes: stationMinutes > 0 ? stationMinutes : null,
    }
  } catch {
    return null
  }
}

/** The sheet title key by case type (translated by the sheet). */
export function teamBriefTitle(brief: TeamBrief | null): string {
  if (brief?.caseType === 'skill_drill') return 'Communication skill drill'
  if (brief?.caseType === 'oet_roleplay') return 'OET role-play card'
  if (brief?.caseType === 'interview') return 'Interview brief'
  if (brief?.nursing === true) return 'Nursing scenario brief'
  return 'Team handoff brief'
}

/** The must-include section title by case type (untranslated literals, ODDITY LIVEP-4). */
export function mustIncludeTitle(brief: TeamBrief): string {
  switch (brief.caseType) {
    // OET cards list tasks, and every one is scored — say so in the exam's own terms.
    case 'oet_roleplay': return TEAM_BRIEF_SECTIONS.mustIncludeOet
    case 'interview': return TEAM_BRIEF_SECTIONS.mustIncludeInterview
    default: return brief.nursing ? TEAM_BRIEF_SECTIONS.mustIncludeNursing : TEAM_BRIEF_SECTIONS.mustInclude
  }
}

// @android TeamBriefSection
function TeamBriefSection({ title, values }: { title: string; values: readonly string[] }) {
  if (values.length === 0) return null
  return (
    <Card className="lp-full">
      <section className="lp-card-pad lp-stack--6" data-testid="team-brief-section" aria-label={title}>
        <h3 className="type-title-small lp-bold">{title}</h3>
        {values.map((value, i) => (
          <div key={i} className="lp-row lp-row--top">
            <span className="lp-bullet" aria-hidden="true">•</span>
            <span className="type-body-medium lp-grow">{value}</span>
          </div>
        ))}
      </section>
    </Card>
  )
}

// @android TeamBriefCards
function TeamBriefCards({ brief }: { brief: TeamBrief }) {
  const taskLine = [brief.task, brief.urgency.toUpperCase()].filter((it) => it.length > 0).join(' · ')
  return (
    <div className="lp-cards" data-testid="team-brief-cards">
      <Card className="lp-full">
        <div className="lp-card-pad lp-stack--6" data-testid="team-brief-header">
          {brief.title.length > 0 && <p className="type-title-large lp-bold">{brief.title}</p>}
          {taskLine.length > 0 && <p className="type-label-large lp-primary" data-testid="team-brief-task">{taskLine}</p>}
          {brief.patient.length > 0 && <p className="lp-semibold">{brief.patient}</p>}
          {brief.location.length > 0 && <p className="lp-muted">{brief.location}</p>}
        </div>
      </Card>
      {brief.situation.length > 0 && <TeamBriefSection title={TEAM_BRIEF_SECTIONS.situation} values={[brief.situation]} />}
      <TeamBriefSection title={TEAM_BRIEF_SECTIONS.background} values={brief.background} />
      <TeamBriefSection title={TEAM_BRIEF_SECTIONS.currentStatus} values={brief.currentStatus} />
      <TeamBriefSection title={TEAM_BRIEF_SECTIONS.keyData} values={brief.keyData} />
      <TeamBriefSection title={TEAM_BRIEF_SECTIONS.treatments} values={brief.treatments} />
      {brief.request.length > 0 && <TeamBriefSection title={TEAM_BRIEF_SECTIONS.request} values={[brief.request]} />}
      <TeamBriefSection title={mustIncludeTitle(brief)} values={brief.mustInclude} />
    </div>
  )
}

export interface TeamCommunicationBriefSheetProps {
  caseJson: string
  onDismiss: () => void
  /** Pre-session use only: shows "Start" / "Back". Omitted (live session) → no buttons. */
  onStart?: (() => void) | null
  /** False when the current voice backend cannot actually run this scenario (keyless demo). */
  canStart?: boolean
  /** Shown above the disabled Start button when `canStart` is false. */
  blockedReason?: string | null
}

// @android TeamCommunicationBriefSheet
export function TeamCommunicationBriefSheet({ caseJson, onDismiss, onStart = null, canStart = true, blockedReason = null }: TeamCommunicationBriefSheetProps) {
  const t = useT()
  const brief = useMemo(() => teamBriefFrom(caseJson), [caseJson])
  const title = t(teamBriefTitle(brief))
  const subtitle = brief?.caseType === 'oet_roleplay'
    // OET gives 3 minutes to read the card; the role-play itself runs ~5.
    ? t('Exam format: read the card for up to 3 minutes, then a {n}-minute role-play. The card stays open during the conversation.')
      .replace('{n}', String(brief.stationMinutes ?? 5))
    : t('Keep this brief open during the conversation.')
  return (
    <ModalBottomSheet onDismissRequest={onDismiss} ariaLabel={title} dismissLabel={t('Close')} className="lp-sheet">
      <div className="lp-brief-sheet" data-testid="team-brief-sheet">
        <div className="lp-row">
          <Icon name="Groups" contentDescription={null} />
          <div className="lp-stack">
            <h2 className="type-title-large lp-bold" data-testid="team-brief-title">{title}</h2>
            <p className="type-body-small lp-muted" data-testid="team-brief-subtitle">{subtitle}</p>
          </div>
        </div>
        {brief == null ? <p data-testid="team-brief-missing">{NO_LEARNER_BRIEFING}</p> : <TeamBriefCards brief={brief} />}
        {onStart != null && (
          <>
            {!canStart && blockedReason != null && <p className="type-body-small lp-error" data-testid="team-brief-blocked">{t(blockedReason)}</p>}
            <Button fullWidth disabled={!(brief != null && canStart)} onClick={() => onStart()}>{t('Start')}</Button>
            <div className="lp-row lp-row--end"><TextButton onClick={onDismiss}>{t('Back')}</TextButton></div>
          </>
        )}
      </div>
    </ModalBottomSheet>
  )
}
