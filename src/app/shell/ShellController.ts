// MainActivity.kt MainAppScaffold's local state and logic (L217-702), framework-free so the
// precedence chain, side effects E1-E6, `startGated` and Back are testable in node. The React
// `MainAppScaffold` renders `resolveScreen(...)` and forwards control events here.
//
// Web adaptations (SHELL_NAVIGATION.md §8, ANDROID_ODDITIES.md):
//  - SHELL-1 (PWA-ONLY): `currentTab` is restored from the URL on reload instead of resetting.
//  - SHELL-4 (ANDROID-FIX, already in Android HEAD): shared text opens Import only when no
//    session is live and no English feedback is pending.
//  - SHELL-6 (PWA-ONLY): the start-gate dialog flags live here and survive an overlay.
//  - Microphone permission: iOS Safari cannot pre-check, so `SessionStartPlatform` reports a
//    cached permission and asks inside the same user gesture.
import { MutableStateFlow, type StateFlow, type Unsubscribe } from '@/state/flow'
import { PracticeExperience } from '@/domain/ui/PracticeExperience'
import { hasVoiceBackendAccess } from '@/domain/ui/MainViewModelModels'
import { SessionCompletionOwnership } from '@/domain/ui/SessionCompletionOwnership'
import { Coach } from '@/domain/analysis/Coach'
import { Telemetry } from '@/domain/analysis/Telemetry'
import { DemoTour } from '@/domain/analysis/DemoTour'
import { SnackbarHostState } from '@/ui/components/Snackbar'
import type { EverydayPhrase } from '@/domain/analysis/EverydayPhrasebook'
import type { MainViewModel } from '@/state/MainViewModel'

/** Android `currentTab` screen indices. */
export type TabIndex = 0 | 1 | 2 | 3 | 4

export interface ShellState {
  currentTab: TabIndex
  requestedEverydayPracticeMode: string | null
  requestedPhraseDrill: readonly EverydayPhrase[]
  showPreferences: boolean
  preferencesFocusProvider: string | null
  showImportScreen: boolean
  showGuide: boolean
  showDebrief: boolean
  showStandaloneCoach: boolean
  experiencePromptDismissed: boolean
  showAudioPreflight: boolean
  showMicPermissionDenied: boolean
  /** True while `typedFallbackStart` holds the start the mic-denied dialog can still run. */
  hasTypedFallback: boolean
  showHomeTour: boolean
}

export function initialShellState(currentTab: TabIndex = 0): ShellState {
  return {
    currentTab,
    requestedEverydayPracticeMode: null,
    requestedPhraseDrill: [],
    showPreferences: false,
    preferencesFocusProvider: null,
    showImportScreen: false,
    showGuide: false,
    showDebrief: false,
    showStandaloneCoach: false,
    experiencePromptDismissed: false,
    showAudioPreflight: false,
    showMicPermissionDenied: false,
    hasTypedFallback: false,
    showHomeTour: false,
  }
}

/** What the router renders (SHELL_NAVIGATION.md §2.0 rules 1-12, first match wins). */
export type ShellScreen =
  | { kind: 'PracticeExperience' }
  | { kind: 'KmleOnboarding' }
  | { kind: 'Onboarding' }
  | { kind: 'ConnectRepair' }
  | { kind: 'ApiSetup' }
  | { kind: 'Preferences' }
  | { kind: 'Import' }
  | { kind: 'Guide' }
  | { kind: 'StandaloneCoach' }
  | { kind: 'KmlePeer' }
  | { kind: 'KmleResult' }
  | { kind: 'Debrief'; everyday: boolean }
  | { kind: 'Feedback'; demoNext: boolean }
  | { kind: 'Main' }

/** The ViewModel values the precedence chain reads (a snapshot, so it stays a pure function). */
export interface ShellInputs {
  onboardingCompleted: boolean
  practiceExperience: PracticeExperience | null
  voiceBackend: string
  geminiApiKey: string
  openAiApiKey: string
  apiSetupInProgress: boolean
  kmlePeerLaunch: unknown | null
  lastKmleResult: unknown | null
  lastEvaluation: { analysisDomain: string } | null
  demoTourStatus: unknown | null
  activeSessionIsActive: boolean
}

export function shellInputs(vm: MainViewModel): ShellInputs {
  return {
    onboardingCompleted: vm.onboardingCompleted.value,
    practiceExperience: vm.practiceExperience.value,
    voiceBackend: vm.voiceBackend.value,
    geminiApiKey: vm.geminiApiKey.value,
    openAiApiKey: vm.openAiApiKey.value,
    apiSetupInProgress: vm.apiSetupInProgress.value,
    kmlePeerLaunch: vm.kmlePeerLaunch.value,
    lastKmleResult: vm.lastKmleResult.value,
    lastEvaluation: vm.lastEvaluation.value,
    demoTourStatus: vm.demoTourStatus.value,
    activeSessionIsActive: vm.activeSession.value.isActive,
  }
}

// @android MainAppScaffold
/** MainActivity.kt:317-554 — the ordered gate chain. */
export function resolveScreen(i: ShellInputs, s: ShellState): ShellScreen {
  if (!i.onboardingCompleted && i.practiceExperience == null) return { kind: 'PracticeExperience' }
  if (!i.onboardingCompleted) return i.practiceExperience === 'KOREAN_CPX' ? { kind: 'KmleOnboarding' } : { kind: 'Onboarding' }
  if (!hasVoiceBackendAccess(i.voiceBackend, i.geminiApiKey, i.openAiApiKey)) return { kind: 'ConnectRepair' }
  if (i.apiSetupInProgress) return { kind: 'ApiSetup' }
  if (s.showPreferences) return { kind: 'Preferences' }
  if (s.showImportScreen) return { kind: 'Import' }
  if (s.showGuide) return { kind: 'Guide' }
  if (s.showStandaloneCoach) return { kind: 'StandaloneCoach' }
  if (i.kmlePeerLaunch != null && !i.activeSessionIsActive && i.lastKmleResult == null) return { kind: 'KmlePeer' }
  if (i.lastKmleResult != null && !i.activeSessionIsActive) return { kind: 'KmleResult' }
  if (SessionCompletionOwnership.shouldPresentFeedback(i.lastEvaluation != null, i.activeSessionIsActive)) {
    if (s.showDebrief) return { kind: 'Debrief', everyday: i.lastEvaluation!.analysisDomain.toLowerCase() === 'everyday' }
    return { kind: 'Feedback', demoNext: i.demoTourStatus != null }
  }
  return { kind: 'Main' }
}

export type TabContent =
  | 'KmleMockExam' | 'KmleCpxHome' | 'EverydayDashboard' | 'Dashboard'
  | 'Practice' | 'Srs' | 'KmleCpxHistory' | 'History' | 'PronunciationLab'

/** MainActivity.kt:858-967 — which screen a tab shows. */
export function resolveTabContent(tab: TabIndex, experience: PracticeExperience | null, hasKmleMock: boolean): TabContent {
  const effective = experience ?? 'ALL_FEATURES'
  const koreanCpx = effective === 'KOREAN_CPX'
  switch (tab) {
    case 0:
      if (koreanCpx) return hasKmleMock ? 'KmleMockExam' : 'KmleCpxHome'
      return effective === 'EVERYDAY_ENGLISH' ? 'EverydayDashboard' : 'Dashboard'
    case 1: return 'Practice'
    case 2: return 'Srs'
    case 3: return koreanCpx ? 'KmleCpxHistory' : 'History'
    case 4: return 'PronunciationLab'
  }
}

/** Microphone / notification capabilities behind `startGated` (§3.1, §8 Permissions). */
export interface SessionStartPlatform {
  /** Cached microphone permission (iOS Safari: unknown → false until a grant is observed). */
  hasMicrophonePermission(): boolean
  /** Ask for the microphone. Must start synchronously inside the user gesture. */
  requestMicrophone(): Promise<boolean>
  /** Display-only; never awaited and never blocks a start. */
  requestNotificationPermissionIfNeeded(): void
  /** "Open settings" on the mic-denied dialog (iOS cannot deep-link: an in-app help surface). */
  openMicrophoneSettings(): void
}

export type StartSession = () => void

const TAB_INDICES: readonly TabIndex[] = [0, 1, 2, 3, 4]

export class ShellController {
  private readonly _state: MutableStateFlow<ShellState>
  readonly state: StateFlow<ShellState>
  readonly snackbarHostState = new SnackbarHostState()
  private pendingSessionStart: StartSession | null = null
  private typedFallbackStart: StartSession | null = null
  private unsubs: Unsubscribe[] = []
  private readonly _inputsVersion = new MutableStateFlow(0)
  /** Bumps whenever any ViewModel flow the router reads changes. */
  readonly inputsVersion: StateFlow<number> = this._inputsVersion.asStateFlow()

  constructor(private readonly vm: MainViewModel, private readonly platform: SessionStartPlatform, initialTab: TabIndex = 0) {
    const state = initialShellState(initialTab)
    state.showHomeTour = !vm.isCoachPrimerSeen(Coach.KEY_HOME_TOUR)
    this._state = new MutableStateFlow(state)
    this.state = this._state.asStateFlow()
  }

  get value(): ShellState { return this._state.value }

  private set(patch: Partial<ShellState>): void {
    this._state.value = { ...this._state.value, ...patch }
  }

  /** Start the LaunchedEffects (E1-E6). Returns a disposer. */
  attach(): Unsubscribe {
    const vm = this.vm
    const bump = () => { this._inputsVersion.value = this._inputsVersion.value + 1 }
    const watched = [
      vm.onboardingCompleted, vm.practiceExperience, vm.voiceBackend, vm.geminiApiKey, vm.openAiApiKey,
      vm.apiSetupInProgress, vm.kmlePeerLaunch, vm.lastKmleResult, vm.lastEvaluation, vm.demoTourStatus,
      vm.activeSession, vm.kmleMock, vm.backupState, vm.uiError, vm.lastCompletedPresentationLaunch,
    ] as StateFlow<unknown>[]
    this.unsubs = watched.map((f) => f.subscribe(bump))

    // E1: a running/finished backup keeps Preferences up.
    const e1 = () => { if (vm.backupState.value.running || vm.backupState.value.summary != null || vm.backupState.value.failure != null) this.set({ showPreferences: true }) }
    // E2: the Korean track has only tabs 0 and 3.
    const e2 = () => { if (vm.practiceExperience.value === 'KOREAN_CPX' && this.value.currentTab !== 0 && this.value.currentTab !== 3) this.set({ currentTab: 0 }) }
    // E3: a feedback notification asked for History.
    const e3 = () => { if (vm.historyNavigationRequests.value > 0) this.set({ currentTab: 3 }) }
    // E4 (SHELL-4): shared text opens Import only over neither a live session nor pending feedback.
    const e4 = () => {
      const text = vm.pendingImportText.value
      if (text != null && text.trim() !== '' && !vm.activeSession.value.isActive && vm.lastEvaluation.value == null) this.set({ showImportScreen: true })
    }
    // E5: an analyzed import hands over to the ordinary FeedbackScreen.
    const e5 = () => { if (vm.lastEvaluation.value != null) this.set({ showImportScreen: false }) }
    // E6: detached analysis finished → indefinite snackbar.
    let shownEvent: unknown = null
    const e6 = () => {
      const event = vm.feedbackReadyEvent.value
      if (event == null || event === shownEvent) return
      shownEvent = event
      const name = event.caseName.trim() === '' ? 'Your session' : event.caseName
      void this.snackbarHostState.showSnackbar({
        message: `${name} feedback is ready. Review it and study your corrections.`,
        actionLabel: 'History',
        withDismissAction: true,
        duration: 'Indefinite',
      }).then((result) => {
        if (result === 'ActionPerformed') this.set({ currentTab: 3 })
        vm.consumeFeedbackReadyEvent()
      })
    }
    const effects: Array<[StateFlow<unknown>[], () => void]> = [
      [[vm.backupState], e1],
      [[vm.practiceExperience], e2],
      [[vm.historyNavigationRequests], e3],
      [[vm.pendingImportText, vm.activeSession, vm.lastEvaluation], e4],
      [[vm.lastEvaluation], e5],
      [[vm.feedbackReadyEvent], e6],
    ]
    for (const [flows, run] of effects) {
      run()
      for (const f of flows) this.unsubs.push(f.subscribe(run))
    }
    return () => { this.unsubs.forEach((u) => u()); this.unsubs = [] }
  }

  screen(): ShellScreen { return resolveScreen(shellInputs(this.vm), this.value) }

  // ---- tabs & overlays -----------------------------------------------------------------------

  selectTab(tab: TabIndex): void {
    if (!TAB_INDICES.includes(tab)) return
    this.set({ currentTab: tab })
  }

  openGuide(): void { this.set({ showGuide: true }) }
  closeGuide(): void { this.set({ showGuide: false }) }
  openPreferences(focusProvider: string | null = null): void {
    this.set({ showPreferences: true, ...(focusProvider !== null ? { preferencesFocusProvider: focusProvider } : {}) })
  }
  openImport(): void { this.set({ showImportScreen: true }) }
  closeImport(): void { this.set({ showImportScreen: false }) }
  openStandaloneCoach(): void { this.set({ showStandaloneCoach: true }) }
  closeStandaloneCoach(): void { this.set({ showStandaloneCoach: false }) }

  private preferencesBlocked(): boolean {
    const b = this.vm.backupState.value
    const blocksAppInteraction = b.operation === 'RESTORE' && (b.running || b.summary != null)
    return blocksAppInteraction || b.running
  }

  /** Preferences back / onSaved: refused while a backup blocks the app. */
  closePreferences(): void {
    if (this.preferencesBlocked()) return
    this.set({ showPreferences: false, preferencesFocusProvider: null })
  }

  preferencesOpenImport(): void {
    if (this.preferencesBlocked()) return
    this.set({ showPreferences: false, preferencesFocusProvider: null, showImportScreen: true })
  }

  /** Error dialog "Open Preferences" (ErrorDialogHost onOpenPreferences). */
  openPreferencesFromError(provider: string | null): void {
    this.vm.dismissUiError()
    this.set({ preferencesFocusProvider: provider, showPreferences: true })
  }

  /** Rule 3 connect screen dismissed: the safest backend the saved keys allow. */
  dismissConnectRepair(): void {
    const vm = this.vm
    vm.updateVoiceBackend(vm.geminiApiKey.value.trim() !== '' ? 'gemini' : vm.openAiApiKey.value.trim() !== '' ? 'openai' : 'demo')
  }

  // ---- post-session ------------------------------------------------------------------------------

  openDebrief(): void { this.set({ showDebrief: true }) }
  closeDebrief(): void {
    this.set({ showDebrief: false })
    this.vm.dismissFeedback()
  }

  presentToAttending(): void {
    const launch = this.vm.lastCompletedPresentationLaunch.value
    if (!launch) return
    this.vm.dismissFeedback()
    // Only reachable after a completed voice encounter: the mic gate already passed this run.
    this.vm.startSession('presentation', launch.id, launch.title, launch.caseJson)
  }

  openPhraseDrill(phrases: readonly EverydayPhrase[], fromFeedback: boolean): void {
    if (fromFeedback) this.vm.dismissFeedback()
    this.set({ requestedPhraseDrill: phrases, requestedEverydayPracticeMode: 'sayit_session', currentTab: 1 })
  }

  openEverydayPracticeMode(mode: string): void {
    this.set({ requestedEverydayPracticeMode: mode, currentTab: 1 })
  }

  requestedModeConsumed(): void {
    this.set({ requestedEverydayPracticeMode: null, requestedPhraseDrill: [] })
  }

  demoUnlockNow(): void {
    const vm = this.vm
    vm.recordDemoDecision('A')
    vm.dismissDemoTourStatus()
    vm.dismissFeedback()
    vm.openApiSetup()
  }

  /** null when DemoNextDialog must not offer "next demo patient" (tour complete, clinical). */
  demoNextPatientAction(): (() => void) | null {
    const status = this.vm.demoTourStatus.value
    if (!status || !(status.everyday || !status.tourComplete)) return null
    return () => {
      const vm = this.vm
      vm.recordDemoDecision('B')
      vm.dismissDemoTourStatus()
      vm.dismissFeedback()
      if (status.everyday) vm.startEverydayDemoSession()
      else vm.startDemoSession(DemoTour.getFirstUnseenDemoCaseId(vm.getCompletedDemoCaseIds()))
    }
  }

  demoDecideLater(): void {
    this.vm.recordDemoDecision('C')
    this.vm.dismissDemoTourStatus()
  }

  // ---- home entry points -----------------------------------------------------------------------

  /** Everyday Home "start conversation". */
  everydayStartConversation(): void {
    if (this.vm.voiceBackend.value === 'demo') this.vm.startEverydayDemoSession()
    else this.startGated(() => this.vm.startSession('survival', 'survival_quick_start', 'Survival English', '{}'))
  }

  /** Dashboard settings: keyless demo users get the connect journey, not raw Preferences. */
  dashboardOpenSettings(): void {
    if (this.vm.voiceBackend.value === 'demo') this.vm.openApiSetup()
    else this.openPreferences()
  }

  // ---- startGated (MainActivity.kt:607) ----------------------------------------------------------

  private startNow(start: StartSession): void {
    this.platform.requestNotificationPermissionIfNeeded()
    start()
  }

  startGated(start: StartSession): void {
    this.pendingSessionStart = start
    const backend = this.vm.voiceBackend.value
    if (backend === 'demo' || backend === 'mock') {
      start()
      this.pendingSessionStart = null
      return
    }
    if (!this.platform.hasMicrophonePermission()) {
      void this.platform.requestMicrophone().then((granted) => this.onMicrophoneResult(granted), () => this.onMicrophoneResult(false))
      return
    }
    if (this.vm.isCoachPrimerSeen(Coach.KEY_AUDIO_PREFLIGHT)) {
      const pending = this.pendingSessionStart
      this.pendingSessionStart = null
      this.startNow(pending)
    } else {
      this.set({ showAudioPreflight: true })
    }
  }

  private onMicrophoneResult(granted: boolean): void {
    if (!granted) {
      // PWA-ONLY (DRIFT_LOG 2026-11-14): the start closure does not expose its mode here.
      Telemetry.track('session_start_failed', { reason: 'mic_permission', voice_backend: this.vm.voiceBackend.value.slice(0, 24) })
      this.typedFallbackStart = this.pendingSessionStart
      this.pendingSessionStart = null
      this.set({ showMicPermissionDenied: true, hasTypedFallback: this.typedFallbackStart != null })
    } else if (this.vm.isCoachPrimerSeen(Coach.KEY_AUDIO_PREFLIGHT)) {
      const pending = this.pendingSessionStart
      this.pendingSessionStart = null
      this.platform.requestNotificationPermissionIfNeeded()
      pending?.()
    } else {
      this.set({ showAudioPreflight: true })
    }
  }

  audioPreflightProceed(): void {
    this.vm.markCoachPrimerSeen(Coach.KEY_AUDIO_PREFLIGHT)
    this.set({ showAudioPreflight: false })
    const pending = this.pendingSessionStart
    this.pendingSessionStart = null
    this.platform.requestNotificationPermissionIfNeeded()
    pending?.()
  }

  audioPreflightCancel(): void {
    this.set({ showAudioPreflight: false })
    this.pendingSessionStart = null
  }

  micDeniedStartTyping(): void {
    const fallback = this.typedFallbackStart
    this.typedFallbackStart = null
    this.set({ showMicPermissionDenied: false, hasTypedFallback: false })
    fallback?.()
  }

  micDeniedOpenSettings(): void {
    this.typedFallbackStart = null
    this.set({ showMicPermissionDenied: false, hasTypedFallback: false })
    this.platform.openMicrophoneSettings()
  }

  micDeniedLater(): void {
    this.typedFallbackStart = null
    this.set({ showMicPermissionDenied: false, hasTypedFallback: false })
  }

  /** Outside tap: the fallback is kept (unused), as on Android. */
  micDeniedDismiss(): void {
    this.set({ showMicPermissionDenied: false })
  }

  // ---- overlays outside the scaffold ------------------------------------------------------------

  finishHomeTour(): void {
    this.vm.markCoachPrimerSeen(Coach.KEY_HOME_TOUR)
    this.set({ showHomeTour: false })
  }

  experiencePromptNotNow(): void { this.set({ experiencePromptDismissed: true }) }

  // ---- Back (§7) -------------------------------------------------------------------------------

  private childBack: (() => void) | null = null

  /**
   * A gate or tab screen that owns Back while mounted (ONBOARDING.md §3 / §8: the wizard's BackHandler is
   * enabled only for steps 1-2 and the connect-only dismiss). null releases it, so Back on step 0
   * leaves the app as on Android. The router re-syncs its history guard on every change.
   */
  setChildBackHandler(handler: (() => void) | null): void {
    if (this.childBack === handler) return
    this.childBack = handler
    this._inputsVersion.value = this._inputsVersion.value + 1
  }

  /** Whether the shell (not a child screen) consumes a Back press right now. */
  canHandleBack(): boolean {
    const screen = this.screen()
    switch (screen.kind) {
      case 'Preferences': case 'Import': case 'Guide': case 'KmlePeer': case 'KmleResult': case 'Feedback':
        return true
      case 'Main':
        // The live overlay owns Back while a session is active (LIVE_SESSION.md §3: End sheet,
        // or a no-op in a sample scenario / on the Analyzing screen — never a silent exit).
        if (this.vm.activeSession.value.isActive) return this.childBack != null
        // A tab screen that steps back one level first (PracticeScreen's BackHandler, ODDITY PRAC-10).
        if (this.childBack != null) return true
        return this.value.currentTab !== 0
      default:
        // Rules 1-4 are owned by onboarding (setChildBackHandler); the standalone coach and
        // debrief own their Back.
        return this.childBack != null
    }
  }

  /** Perform the shell's Back step; false when the platform should handle it (leave the app). */
  back(): boolean {
    const screen = this.screen()
    switch (screen.kind) {
      case 'Preferences': if (this.childBack != null) this.childBack(); else this.closePreferences(); return true
      case 'Import': this.closeImport(); return true
      case 'Guide': this.closeGuide(); return true
      // The peer screen's own `BackHandler(enabled = recording) {}` wins while it is registered (ODDITY CPX-4).
      case 'KmlePeer': if (this.childBack != null) this.childBack(); else this.vm.closeKmlePeer(); return true
      // PWA-ONLY (CPX-KEY-1): the key page opened over the result closes first.
      case 'KmleResult': if (this.childBack != null) this.childBack(); else this.vm.dismissKmleResult(); return true
      case 'Feedback': this.vm.dismissFeedback(); return true
      case 'Main':
        if (this.vm.activeSession.value.isActive) {
          if (this.childBack == null) return false
          this.childBack()
          return true
        }
        if (this.childBack != null) { this.childBack(); return true }
        if (this.value.currentTab !== 0) { this.set({ currentTab: 0 }); return true }
        return false
      default:
        if (this.childBack == null) return false
        this.childBack()
        return true
    }
  }
}

// ---- URL mirror (SHELL-1) ------------------------------------------------------------------------

const TAB_PATHS: Record<TabIndex, string> = { 0: 'home', 1: 'practice', 4: 'pronunciation', 2: 'reviews', 3: 'history' }

export function tabFromPath(pathname: string): TabIndex {
  const last = pathname.replace(/\/+$/, '').split('/').pop() ?? ''
  const hit = (Object.entries(TAB_PATHS) as Array<[string, string]>).find(([, p]) => p === last)
  return hit ? (Number(hit[0]) as TabIndex) : 0
}

/** Route segment for the current screen: overlays win over tabs; gates keep the tab path. */
export function pathSegment(screen: ShellScreen, tab: TabIndex): string {
  switch (screen.kind) {
    case 'Preferences': return 'settings'
    case 'Import': return 'import'
    case 'Guide': return 'guide'
    default: return TAB_PATHS[tab]
  }
}

export { PracticeExperience }
