// MainActivity.kt MainAppScaffold (L217-1024): the root router. Routing decisions live in
// ShellController (resolveScreen / resolveTabContent / startGated / back); this file draws the
// gate screens, the top bar, the tab bar, the Home-only coach FAB, the live overlay, the update
// banner, the error dialog, the mic-denied dialog and the outside-scaffold overlays.
//
// Screens owned by other UX docs (ONB, HOME, PRAC, LIVE, FB, SRS, LAB, HIST, SET, CPX) plug in
// through `ShellScreenRegistry`; until a screen is ported its slot renders `NotPortedScreen`.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { PeAtlasDialog } from '@/app/screens/atlas/PeAtlasScreen'
import {
  AlertDialog, Button, FloatingActionButton, IconButton, NavigationBar, Scaffold, SnackbarHost,
  TextButton, TopAppBar, buildMainTabs,
} from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { useT } from '@/i18n'
import { useFlow } from '@/state/useFlow'
import type { MainViewModel } from '@/state/MainViewModel'
import { modeForGenericPracticeCase } from '@/domain/MainActivityModels'
import type { EverydayPhrase } from '@/domain/analysis/EverydayPhrasebook'
import type { InAppUpdateController } from '@/pwa/InAppUpdateManager'
import { ErrorDialogHost, type ErrorDialogPlatform } from './ErrorDialogHost'
import { InAppUpdateBanner } from './InAppUpdateBanner'
import { PracticeReminderBanner } from './PracticeReminderBanner'
import {
  pathSegment, resolveTabContent, type ShellController, type ShellScreen, type StartSession,
  type TabContent, type TabIndex,
} from './ShellController'
import './shell.css'

/** What every plugged-in screen receives; the callbacks are the MainActivity.kt lambdas. */
export interface ShellScreenProps {
  viewModel: MainViewModel
  shell: ShellController
  /** `startGated { … }` */
  startGated: (start: StartSession) => void
  /** `{ id, name, json -> startGated { startSession(modeForGenericPracticeCase(id, json), …) } }` */
  startGenericCase: (id: string, name: string, json: string) => void
  /** `{ id, name, json -> startGated { startSession(mode, …) } }` */
  startMode: (mode: string, id: string, name: string, json: string) => void
  onNavigateToTab: (tab: TabIndex) => void
  openPhraseDrill: (phrases: readonly EverydayPhrase[]) => void
  /** Tutorial spotlight anchors (TutorialTarget → element). */
  anchors: ReadonlyMap<string, HTMLElement>
  /** FirstRunTutorialOverlay `coachFabPresent`: mirrors the FAB's own gate (Gemini key, Home tab). */
  coachFabPresent: boolean
  /** `LocalInAppUpdate.current` — null when this build has no update flow. */
  updateController?: InAppUpdateController | null
}

export type ScreenSlot =
  | Exclude<ShellScreen['kind'], 'Main'>
  | TabContent
  | 'PostSessionMomentHost' | 'DemoNextDialog' | 'ListeningLabScreen' | 'ActiveSessionView'
  | 'FirstRunTutorialOverlay' | 'PracticeExperiencePromptDialog' | 'AudioPreflightDialog'

export type ShellScreenRegistry = Partial<Record<ScreenSlot, (props: ShellScreenProps) => ReactNode>>

/** A slot whose screen has not been ported yet: says so plainly instead of pretending. */
export function NotPortedScreen({ slot }: { slot: ScreenSlot }) {
  return (
    <section className="not-ported" data-slot={slot} aria-label={slot}>
      <h2 className="type-title-medium">{slot}</h2>
      <p className="type-body-medium">This screen is not available in the PWA preview yet.</p>
    </section>
  )
}

function renderSlot(registry: ShellScreenRegistry, slot: ScreenSlot, props: ShellScreenProps, fallback = true): ReactNode {
  const render = registry[slot]
  if (render) return render(props)
  return fallback ? <NotPortedScreen slot={slot} /> : null
}

export interface MainAppScaffoldProps {
  viewModel: MainViewModel
  shell: ShellController
  screens?: ShellScreenRegistry
  updateController?: (InAppUpdateController & { setSessionActive?(active: boolean): void }) | null
  errorDialogPlatform?: ErrorDialogPlatform
  /** Override text-scale detection for the tab bar (tests). */
  tabLabelsHidden?: boolean
  /** Wall clock for the in-app practice reminder (tests). */
  reminderClock?: () => Date
}

export function MainAppScaffold({ viewModel: vm, shell, screens = {}, updateController = null, errorDialogPlatform, tabLabelsHidden, reminderClock }: MainAppScaffoldProps) {
  const t = useT()
  const state = useFlow(shell.state)
  useFlow(shell.inputsVersion)
  const activeSession = useFlow(vm.activeSession)
  const practiceExperience = useFlow(vm.practiceExperience)
  const geminiApiKey = useFlow(vm.geminiApiKey)
  const kmleMock = useFlow(vm.kmleMock)
  const onboardingCompleted = useFlow(vm.onboardingCompleted)
  const anchorsRef = useRef(new Map<string, HTMLElement>())
  const [showPeAtlas, setShowPeAtlas] = useState(false)

  useEffect(() => shell.attach(), [shell])
  // F29: never reload into a new build mid-session.
  useEffect(() => { updateController?.setSessionActive?.(activeSession.isActive) }, [updateController, activeSession.isActive])

  const effective = practiceExperience ?? 'ALL_FEATURES'
  const koreanCpx = effective === 'KOREAN_CPX'
  const screen = shell.screen()

  const props: ShellScreenProps = useMemo(() => ({
    viewModel: vm,
    shell,
    startGated: (start) => shell.startGated(start),
    startGenericCase: (id, name, json) => shell.startGated(() => vm.startSession(modeForGenericPracticeCase(id, json), id, name, json)),
    startMode: (mode, id, name, json) => shell.startGated(() => vm.startSession(mode, id, name, json)),
    onNavigateToTab: (tab) => shell.selectTab(tab),
    openPhraseDrill: (phrases) => shell.openPhraseDrill(phrases, screen.kind === 'Feedback'),
    anchors: anchorsRef.current,
    coachFabPresent: geminiApiKey.trim() !== '' && state.currentTab === 0,
    updateController,
  }), [vm, shell, screen.kind, geminiApiKey, state.currentTab, updateController])

  const anchor = (key: string) => (el: HTMLElement | null) => {
    if (el) anchorsRef.current.set(key, el)
    else anchorsRef.current.delete(key)
  }

  switch (screen.kind) {
    case 'Main':
      break
    case 'Feedback':
      return (
        <div className="shell-root" data-screen="Feedback">
          {renderSlot(screens, 'Feedback', { ...props, openPhraseDrill: (p) => shell.openPhraseDrill(p, true) })}
          {renderSlot(screens, 'PostSessionMomentHost', props, false)}
          {screen.demoNext && renderSlot(screens, 'DemoNextDialog', props)}
        </div>
      )
    case 'Debrief':
      return (
        <div className="shell-root" data-screen="Debrief" data-everyday={String(screen.everyday)}>
          {renderSlot(screens, 'Debrief', props)}
          {renderSlot(screens, 'PostSessionMomentHost', props, false)}
        </div>
      )
    default:
      return <div className="shell-root" data-screen={screen.kind}>{renderSlot(screens, screen.kind, props)}</div>
  }

  const tabContent = resolveTabContent(state.currentTab, practiceExperience, kmleMock != null)
  const showFab = state.currentTab === 0 && !activeSession.isActive && geminiApiKey.trim() !== '' && !koreanCpx
  const tabs = buildMainTabs(koreanCpx, t)

  const topBar = activeSession.isActive ? null : (
    <TopAppBar
      className="shell-top-bar"
      containerColor="var(--color-background)"
      title={
        <span className="shell-title">
          <span className="shell-logo" aria-hidden={false}>
            <Icon name="Hearing" contentDescription="Logo" size={18} tint="var(--palette-light-surface)" />
          </span>
          <span className="shell-title__text">{koreanCpx ? 'CPX 연습' : t('Bedside English')}</span>
        </span>
      }
      actions={
        <>
          {(koreanCpx || effective !== 'EVERYDAY_ENGLISH') && <IconButton icon="Accessibility" contentDescription={koreanCpx ? '신체진찰 아틀라스' : 'P/E Atlas'} onClick={() => setShowPeAtlas(true)} />}
          {effective === 'ALL_FEATURES' && (
            <IconButton ref={anchor('HELP')} icon="HelpOutline" contentDescription={t('Guide')} tint="var(--color-primary)" onClick={() => shell.openGuide()} />
          )}
          <IconButton icon="Settings" contentDescription={t('Settings')} tint="var(--color-primary)" onClick={() => shell.openPreferences()} />
        </>
      }
    />
  )

  const bottomBar = activeSession.isActive ? null : (
    <NavigationBar
      items={tabs}
      selectedTab={state.currentTab}
      onSelect={(tab) => shell.selectTab(tab as TabIndex)}
      ariaLabel={koreanCpx ? 'CPX 연습' : t('Bedside English')}
      labelsHidden={tabLabelsHidden}
      itemRef={(tab, el) => anchor(({ 0: 'HOME', 1: 'PRACTICE', 4: 'PRON_LAB', 2: 'SRS', 3: 'HISTORY' } as Record<number, string>)[tab])(el)}
    />
  )

  const fab = showFab ? (
    <FloatingActionButton
      ref={anchor('COACH_FAB')}
      className="shell-fab"
      icon="RecordVoiceOver"
      contentDescription={t('Practice English out loud')}
      onClick={() => shell.openStandaloneCoach()}
    />
  ) : null

  return (
    <div className="shell-root" data-screen="Main" data-tab={state.currentTab} data-route={pathSegment(screen, state.currentTab)}>
      {showPeAtlas && <PeAtlasDialog lang={koreanCpx ? 'ko' : 'en'} onDismiss={() => setShowPeAtlas(false)} />}
      {/* PWA-ONLY (ANDROID_ODDITIES CPX-PC-1): on a wide window the CPX tabs move into a side rail. */}
      <Scaffold className={koreanCpx && bottomBar != null ? 'shell-scaffold--cpx' : undefined} topBar={topBar} bottomBar={bottomBar} floatingActionButton={fab} snackbarHost={<SnackbarHost hostState={shell.snackbarHostState} />}>
        <div className="shell-content" data-tab-content={tabContent}>
          {renderSlot(screens, tabContent, props)}
          {activeSession.isActive && (
            <div className="shell-live-overlay" data-overlay={activeSession.mode === 'listening' ? 'ListeningLabScreen' : 'ActiveSessionView'}>
              {renderSlot(screens, activeSession.mode === 'listening' ? 'ListeningLabScreen' : 'ActiveSessionView', props)}
            </div>
          )}
          {!activeSession.isActive && state.currentTab === 0 && <PracticeReminderBanner viewModel={vm} onStart={() => shell.selectTab(1)} now={reminderClock} />}
          {!activeSession.isActive && <InAppUpdateBanner controller={updateController} className="shell-update-banner" />}
          <ErrorDialogHost viewModel={vm} platform={errorDialogPlatform} onOpenPreferences={(provider) => shell.openPreferencesFromError(provider)} />
        </div>
      </Scaffold>

      {state.showAudioPreflight && renderSlot(screens, 'AudioPreflightDialog', props)}
      {state.showMicPermissionDenied && (
        <AlertDialog
          onDismissRequest={() => shell.micDeniedDismiss()}
          title={t('early.mic_denied_title')}
          text={t('early.mic_denied_body')}
          confirmButton={state.hasTypedFallback ? <Button onClick={() => shell.micDeniedStartTyping()}>{t('early.mic_denied_type')}</Button> : null}
          dismissButton={
            <div className="shell-dialog-row">
              <TextButton onClick={() => shell.micDeniedOpenSettings()}>{t('early.mic_denied_settings')}</TextButton>
              <TextButton onClick={() => shell.micDeniedLater()}>{t('early.mic_denied_later')}</TextButton>
            </div>
          }
        />
      )}
      {state.showHomeTour && !activeSession.isActive && effective === 'ALL_FEATURES' && renderSlot(screens, 'FirstRunTutorialOverlay', props)}
      {onboardingCompleted && practiceExperience == null && !state.experiencePromptDismissed && !activeSession.isActive &&
        renderSlot(screens, 'PracticeExperiencePromptDialog', props)}
    </div>
  )
}

/**
 * Browser Back / URL mirror (SHELL_NAVIGATION.md §8 Routing, ODDITY SHELL-1). Keeps one guard
 * history entry while the shell can consume Back, so edge-swipe/Back performs exactly the §7
 * step and never leaves the app from a non-Home tab; the path mirrors the tab/overlay.
 */
export function useBrowserShellHistory(shell: ShellController, basePath: string, win: Window = window): void {
  useEffect(() => {
    let guarded = false
    const sync = () => {
      const seg = pathSegment(shell.screen(), shell.value.currentTab)
      const pathname = `${basePath.replace(/\/?$/, '/')}${seg}`
      const path = pathname + win.location.search + win.location.hash
      const want = shell.canHandleBack() || win.document.querySelector('.md-scrim [aria-modal="true"]') != null
      if (want && !guarded) {
        win.history.pushState({ shellGuard: true }, '', path)
        guarded = true
      } else if (win.location.pathname !== pathname) {
        win.history.replaceState(win.history.state, '', path)
      }
    }
    const onPop = () => {
      guarded = false
      // An open dialog / sheet owns Back first, as on Android (Compose Dialog and ModalBottomSheet
      // `dismissOnBackPress`; ui/components/Dialog.tsx maps it to Escape). Without this, Back over
      // the live End sheet re-ran the screen's handler and the sheet could not be dismissed (UX-JRN-056).
      const modals = win.document.querySelectorAll<HTMLElement>('.md-scrim [aria-modal="true"]')
      const topModal = modals[modals.length - 1]
      if (topModal) {
        topModal.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        sync()
        return
      }
      if (shell.canHandleBack()) {
        shell.back()
        sync()
      } else {
        // A guard left over from an earlier overlay/tab: keep going so Home's Back leaves (§7).
        win.history.back()
      }
    }
    sync()
    const offState = shell.state.subscribe(sync)
    const offInputs = shell.inputsVersion.subscribe(sync)
    win.addEventListener('popstate', onPop)
    // Dialogs such as the Atlas can open over Home without changing a shell route.
    const observer = new MutationObserver(sync)
    observer.observe(win.document.body, { childList: true, subtree: true })
    return () => { observer.disconnect(); offState(); offInputs(); win.removeEventListener('popstate', onPop) }
  }, [shell, basePath, win])
}
