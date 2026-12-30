// CPX area (docs/ux/KOREAN_CPX.md) plugged into the shell router (SHELL_NAVIGATION.md §2.0):
// rule 2 `KmleOnboarding` (MainActivity.kt:316-327), rule 9 `KmlePeer` (L431-447), rule 10
// `KmleResult` (L449-457), tab 0 `KmleMockExam` / `KmleCpxHome` (L859-889) and tab 3
// `KmleCpxHistory` (L955) — plus the in-station "문제지" sheet the live session opens
// (ActiveSessionView `panels.KmleStationSheet`, MainActivity.kt:1543-1552).
import { useCallback, useEffect, useState } from 'react'
import type { ShellScreenProps, ShellScreenRegistry } from '@/app/shell/MainAppScaffold'
import { useFlow } from '@/state/useFlow'
import { KmleCpx } from '@/domain/analysis/KmleCpx'
import type { KmleCpxLaunch } from '@/state/MainViewModel'
import { livePanelSlots } from '@/app/screens/live'
import { KmleCpxHistoryScreen } from './KmleCpxHistoryScreen'
import { KmleCpxHomeScreen } from './KmleCpxHomeScreen'
import { KmleCpxResultScreen } from './KmleCpxResultScreen'
import { ktIsBlank } from '@/lib/kt'
import { clearKeyReturn, isKeyReturnPending } from '@/pwa/keyReturn'
import { useCpxPlatform } from './CpxPlatform'
import { KmleKeyConnect } from './KmleKeyConnect'
import { KmleMockExamScreen } from './KmleMockExamScreen'
import { KmleOnboardingScreen } from './KmleOnboardingScreen'
import { KmlePeerScreen } from './KmlePeerScreen'
import { KmleStationSheetPanel } from './KmleProblemSheet'

/** `startGated { viewModel.startSession("kmle_cpx", launch.caseId, launch.title, launch.caseJson) }`. */
function startStation(p: ShellScreenProps, launch: KmleCpxLaunch): void {
  p.startMode(KmleCpx.SESSION_MODE, launch.caseId, launch.title, launch.caseJson)
}

function HomeSlot(p: ShellScreenProps) {
  const shell = p.shell
  const setBackHandler = useCallback((handler: (() => void) | null) => shell.setChildBackHandler(handler), [shell])
  // PWA-ONLY (CPX-KEY-1): the tab was reloaded while the learner was making a key from a result.
  const platform = useCpxPlatform()
  const geminiKey = useFlow(p.viewModel.geminiApiKey)
  const [connecting, setConnecting] = useState(() => ktIsBlank(geminiKey) && isKeyReturnPending(platform.now()))
  const closeConnect = useCallback(() => { clearKeyReturn(); setConnecting(false) }, [])
  useEffect(() => {
    if (!connecting) return
    setBackHandler(closeConnect)
    return () => setBackHandler(null)
  }, [connecting, closeConnect, setBackHandler])
  if (connecting) {
    return <KmleKeyConnect viewModel={p.viewModel} entry="kmle_home" nativeLanguage={p.viewModel.nativeLanguage.value} onBack={closeConnect} onConnected={closeConnect} />
  }
  return (
    <KmleCpxHomeScreen
      viewModel={p.viewModel}
      onStart={(launch) => startStation(p, launch)}
      onOpenHistory={() => p.onNavigateToTab(3)}
      onOpenSettings={() => shell.openPreferences()}
      setBackHandler={setBackHandler}
    />
  )
}

function MockSlot(p: ShellScreenProps) {
  const mock = useFlow(p.viewModel.kmleMock)
  if (mock == null) return null
  return <KmleMockExamScreen viewModel={p.viewModel} mock={mock} onEnter={(launch) => startStation(p, launch)} />
}

function PeerSlot({ viewModel, shell }: ShellScreenProps) {
  const launch = useFlow(viewModel.kmlePeerLaunch)
  const setBackHandler = useCallback((handler: (() => void) | null) => shell.setChildBackHandler(handler), [shell])
  if (launch == null) return null
  return <KmlePeerScreen viewModel={viewModel} launch={launch} onClose={() => viewModel.closeKmlePeer()} setBackHandler={setBackHandler} />
}

function OnboardingSlot({ viewModel, shell }: ShellScreenProps) {
  const setBackHandler = useCallback((handler: (() => void) | null) => shell.setChildBackHandler(handler), [shell])
  return <KmleOnboardingScreen viewModel={viewModel} setBackHandler={setBackHandler} />
}

function ResultSlot({ viewModel, shell }: ShellScreenProps) {
  const result = useFlow(viewModel.lastKmleResult)
  const geminiKey = useFlow(viewModel.geminiApiKey)
  const openAiKey = useFlow(viewModel.openAiApiKey)
  // PWA-ONLY (CPX-KEY-1): the key page over the result; Back returns to the result.
  const [connecting, setConnecting] = useState(false)
  const closeConnect = useCallback(() => { clearKeyReturn(); setConnecting(false) }, [])
  useEffect(() => {
    if (!connecting) return
    shell.setChildBackHandler(closeConnect)
    return () => shell.setChildBackHandler(null)
  }, [connecting, closeConnect, shell])
  if (result == null) return null
  if (connecting) {
    return (
      <KmleKeyConnect viewModel={viewModel} entry="kmle_result" nativeLanguage={viewModel.nativeLanguage.value}
        onBack={closeConnect} onConnected={() => { setConnecting(false); viewModel.dismissKmleResult() }} />
    )
  }
  return (
    <KmleCpxResultScreen
      result={result}
      onClose={() => viewModel.dismissKmleResult()}
      onConnectKey={ktIsBlank(geminiKey) && ktIsBlank(openAiKey) ? () => setConnecting(true) : null}
      onOverride={(key, status) => viewModel.overrideKmleItem(result.sessionId, key, status)}
    />
  )
}

export const cpxScreens: ShellScreenRegistry = {
  KmleOnboarding: (p) => <OnboardingSlot {...p} />,
  KmlePeer: (p) => <PeerSlot {...p} />,
  KmleResult: (p) => <ResultSlot {...p} />,
  KmleMockExam: (p) => <MockSlot {...p} />,
  KmleCpxHome: (p) => <HomeSlot {...p} />,
  KmleCpxHistory: ({ viewModel }) => <KmleCpxHistoryScreen viewModel={viewModel} />,
}

// The live session opens the in-station sheet through its panel slots (LIVE_SESSION.md §2.3).
livePanelSlots.KmleStationSheet = (p) => <KmleStationSheetPanel {...p} />

export { KmleCpxHomeScreen, DoorNoteDialog, PresentationCard, CaseRowCard, StatBlock, PrefSwitch, AI_STUDIO_KEY_URL, KEY_GUIDE_URL_KO, KEY_GUIDE_URL_EN } from './KmleCpxHomeScreen'
export { KmleCpxHistoryScreen } from './KmleCpxHistoryScreen'
export { KmleCpxResultScreen } from './KmleCpxResultScreen'
export { KmleMockExamScreen } from './KmleMockExamScreen'
export { KmleOnboardingScreen } from './KmleOnboardingScreen'
export { KmlePeerScreen, RoleCardView } from './KmlePeerScreen'
export { KmleStudyScreen, StationStudySheet } from './KmleStudyScreen'
export { KmleOsceScreen, OsceSkillSheet } from './KmleOsceScreen'
export { KmleProblemSheet, KmleStationSheet, KmleStationSheetPanel } from './KmleProblemSheet'
export { CpxPlatformProvider, browserCpxPlatform, type CpxPlatform } from './CpxPlatform'
export { PeerRecorder } from './PeerRecorder'
