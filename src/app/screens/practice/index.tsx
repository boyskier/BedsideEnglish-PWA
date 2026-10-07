// PRAC area (docs/ux/PRACTICE.md): tab-1 content. The callbacks are the MainActivity.kt:919-938
// lambdas, as SHELL_NAVIGATION.md §2.0 "Main scaffold tab content" lists: every start goes through
// `startGated { startSession(mode, …) }`; `onStartListening` is not ported (never invoked, ODDITY
// PRAC-4 — listening drills run inline without a session).
import { useCallback } from 'react'
import type { ShellScreenProps, ShellScreenRegistry } from '@/app/shell/MainAppScaffold'
import { PracticeScreen } from './PracticeScreen'

function PracticeTab(p: ShellScreenProps) {
  const shell = p.shell
  const setBackHandler = useCallback((handler: (() => void) | null) => shell.setChildBackHandler(handler), [shell])
  return (
    <PracticeScreen
      viewModel={p.viewModel}
      onStartCase={p.startGenericCase}
      onStartFollowUp={(id, name, json) => p.startMode('follow_up', id, name, json)}
      onStartSurvival={(id, name, json) => p.startMode('survival', id, name, json)}
      onStartTeachback={(id, name, json) => p.startMode('teachback', id, name, json)}
      onStartInterview={(id, name, json) => p.startMode('interview', id, name, json)}
      onStartExam={(id, name, json) => p.startMode('exam', id, name, json)}
      requestedMode={shell.value.requestedEverydayPracticeMode}
      requestedPhraseDrill={shell.value.requestedPhraseDrill}
      onRequestedModeConsumed={() => shell.requestedModeConsumed()}
      setBackHandler={setBackHandler}
    />
  )
}

export const practiceScreens: ShellScreenRegistry = {
  Practice: (p) => <PracticeTab {...p} />,
}

export { PracticeScreen } from './PracticeScreen'
export { providePracticeEmbeds, type PracticeEmbeds } from './embeds'
