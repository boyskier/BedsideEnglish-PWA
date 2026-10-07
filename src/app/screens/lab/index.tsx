import { useCallback } from 'react'
import type { ShellScreenProps, ShellScreenRegistry } from '@/app/shell/MainAppScaffold'
import type { TabIndex } from '@/app/shell/ShellController'
import { PronunciationLabScreen } from './PronunciationLabScreen'
import { ListeningLabScreen } from './ListeningLabScreen'
import { DebriefScreen } from './DebriefScreen'
import { useFlow } from '@/state/useFlow'
import { providePracticeEmbeds } from '@/app/screens/practice/embeds'

providePracticeEmbeds({ ListeningLabScreen: (p) => <ListeningLabScreen {...p} /> })

function PronunciationLabSlot(p: ShellScreenProps) {
  const setBackHandler = useCallback((handler: (() => void) | null) => p.shell.setChildBackHandler(handler), [p.shell])
  return <PronunciationLabScreen viewModel={p.viewModel} onNavigateToTab={(tab) => p.onNavigateToTab(tab as TabIndex)} setBackHandler={setBackHandler} />
}

function DebriefSlot({ viewModel, shell, standalone }: ShellScreenProps & { standalone: boolean }) {
  const evaluation = useFlow(viewModel.lastEvaluation)
  const everyday = !standalone && evaluation?.analysisDomain.toLowerCase() === 'everyday'
  const onBack = useCallback(() => standalone ? shell.closeStandaloneCoach() : shell.closeDebrief(), [shell, standalone])
  const setBack = useCallback((handler: (() => void) | null) => shell.setChildBackHandler(handler), [shell])
  return <DebriefScreen viewModel={viewModel} standalone={standalone} everyday={everyday} onNavigateBack={onBack} setBackHandler={setBack} />
}

export const labScreens: ShellScreenRegistry = {
  PronunciationLab: (p) => <PronunciationLabSlot {...p} />,
  Debrief: (p) => <DebriefSlot {...p} standalone={false} />,
  StandaloneCoach: (p) => <DebriefSlot {...p} standalone />,
}

export { PronunciationLabScreen } from './PronunciationLabScreen'
export { ListeningLabScreen } from './ListeningLabScreen'
export { DebriefScreen } from './DebriefScreen'
