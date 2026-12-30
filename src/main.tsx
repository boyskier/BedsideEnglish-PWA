import { createRoot } from 'react-dom/client'
import { Repository } from '@/data/Repository'
import { ContentAssetSource } from '@/data/AssetSource'
import { MainViewModel } from '@/state/MainViewModel'
import { ShellController, tabFromPath } from '@/app/shell/ShellController'
import { MainAppScaffold, NotPortedScreen, useBrowserShellHistory, type ShellScreenRegistry } from '@/app/shell/MainAppScaffold'
import { InAppUpdateManager, browserUpdatePlatform } from '@/pwa/InAppUpdateManager'
import { UpdatePromptStore } from '@/domain/update/UpdatePolicy'
import { browserSessionStartPlatform } from '@/pwa/sessionStartPlatform'
import { installCrashTelemetry } from '@/pwa/crashTelemetry'
import { installUsageAnalytics } from '@/pwa/usageAnalytics'
import { recordHomeScreenTipVisit } from '@/pwa/homeScreenTipEligibility'
import { MedVoiceTrainerTheme } from '@/ui/theme/Theme'
import { TranslateProvider, initI18n } from '@/i18n'
import { Button } from '@/ui/components/Button'
import { portedScreens } from '@/app/screens/registry'
import { browserLivePlatform, installLivePageLifecycle, webAudioStationChime } from '@/pwa/liveSessionPlatform'
import { StationChime } from '@/domain/ui/StationChime'
import { startReportQueue } from '@/pwa/reportQueue'
import { installHttpTransport } from '@/domain/api/HttpTransport'
import { fetchHttpTransport } from '@/pwa/fetchHttpTransport'
import { LearnerClipUrls, installLearnerClipUrls } from '@/pwa/learnerClipUrls'
import { CpxEntryProvider, resolveCpxEntry, type CpxEntry } from '@/pwa/cpxEntry'
import { OriginMoveApp } from '@/pwa/originMove/OriginMoveScreens'
import { OriginMoveBanner } from '@/pwa/originMove/OriginMoveBanner'
import { defaultMoveOrigins, moveLanguageForExperience, originRole, parseMoveRequest } from '@/pwa/originMove/originMoveProtocol'
import { hasNothingToMove, repositoryMoveDataPort } from '@/pwa/originMove/originMoveTransfer'
import { originMoveCutoverEnabled } from '@/pwa/originMove/originMoveState'
import { PracticeExperience } from '@/domain/ui/PracticeExperience'
import '@/ui/components/components.css'

installCrashTelemetry()
installUsageAnalytics()
recordHomeScreenTipVisit()

const BASE = import.meta.env.BASE_URL ?? '/'
const BUILD_VERSION = Number(import.meta.env.VITE_BUILD_VERSION ?? 0) || 0

const root = createRoot(document.getElementById('root')!)
root.render(new URLSearchParams(location.search).has('cpx')
  ? <p className="boot-status" role="status" lang="ko">임상표현과 연습 화면을 준비하고 있어요…</p>
  : <p className="boot-status" role="status">Opening local sessions…</p>)

function safeLocalStorage(): Storage | null {
  try { return window.localStorage } catch { return null }
}

/**
 * Development-only way past the onboarding gates while ONBOARDING.md is not ported: selects the
 * offline mock backend (an Android backend, no keys, no microphone) and marks onboarding done.
 */
function DevGate({ repo, vm, slot }: { repo: Repository; vm: MainViewModel; slot: 'PracticeExperience' | 'Onboarding' | 'ConnectRepair' }) {
  return (
    <>
      <NotPortedScreen slot={slot} />
      {import.meta.env.DEV && (
        <div style={{ padding: '0 16px' }}>
          <Button onClick={() => {
            repo.setSetting('onboarding_completed', 'true')
            if (vm.practiceExperience.value == null) vm.updatePracticeExperience('ALL_FEATURES')
            vm.updateVoiceBackend('mock')
            location.reload()
          }}>Continue with the offline mock backend (dev)</Button>
        </div>
      )}
    </>
  )
}

function App({ repo, vm, shell, update, entry }: {
  repo: Repository; vm: MainViewModel; shell: ShellController; update: InAppUpdateManager; entry: CpxEntry | null
}) {
  useBrowserShellHistory(shell, BASE)
  const screens: ShellScreenRegistry = {
    ...devFallbacks(repo, vm),
    ...portedScreens,
  }
  return <CpxEntryProvider initial={entry}>
    {/* PWA-ONLY: old-address announcement (renders nothing on other origins or when not enabled). */}
    <OriginMoveBanner language={moveLanguageForExperience(repo.getSetting(PracticeExperience.SETTING_KEY, ''))} base={BASE} />
    <MainAppScaffold viewModel={vm} shell={shell} screens={screens} updateController={update} />
  </CpxEntryProvider>
}

/** Development stand-ins, overridden by any ported screen in `portedScreens`. */
function devFallbacks(repo: Repository, vm: MainViewModel): ShellScreenRegistry {
  return {
    PracticeExperience: () => <DevGate repo={repo} vm={vm} slot="PracticeExperience" />,
    Onboarding: () => <DevGate repo={repo} vm={vm} slot="Onboarding" />,
    ConnectRepair: () => <DevGate repo={repo} vm={vm} slot="ConnectRepair" />,
  }
}

Promise.all([Repository.open({ assets: new ContentAssetSource((u) => fetch(u), BASE) }), initI18n().catch(() => {})]).then(async ([repo]) => {
  // BYOK, direct to the provider's official API (as on Android and as Preferences states).
  installHttpTransport(fetchHttpTransport())
  const vm = new MainViewModel(repo)
  // PWA-ONLY origin move (?bse-move=…): its own screens instead of the app. No service worker,
  // update check or live session here; the screen hands control back with location.replace(BASE).
  const moveRequest = parseMoveRequest(location.search)
  const moveOrigins = defaultMoveOrigins()
  // After the switch (-CutoverOriginMove) the old address no longer runs the app: learners with
  // data get the move screen, everyone else goes straight to the same page on the new address.
  const cutover = originMoveCutoverEnabled() && originRole(location.origin, moveOrigins) === 'old'
  const movePort = repositoryMoveDataPort(repo, { storageEstimate: vm.backupStorageEstimate })
  if (cutover && !moveRequest) {
    // Keep the service worker so installed copies still receive later builds.
    if (import.meta.env.PROD && 'serviceWorker' in navigator) {
      try { await navigator.serviceWorker.register(`${BASE}sw.js`, { scope: BASE }) } catch { /* online-only fallback */ }
    }
    if (await hasNothingToMove(movePort).catch(() => false)) {
      location.replace(`${moveOrigins.to}${location.pathname}${location.search}${location.hash}`)
      return
    }
  }
  if (moveRequest || cutover) {
    const request = moveRequest ?? { mode: 'send' as const, sid: null, lang: moveLanguageForExperience(repo.getSetting(PracticeExperience.SETTING_KEY, '')) }
    root.render(
      <MedVoiceTrainerTheme>
        <TranslateProvider lang="en">
          <OriginMoveApp request={request} viewModel={vm} port={movePort} base={BASE} cutover={cutover} />
        </TranslateProvider>
      </MedVoiceTrainerTheme>,
    )
    return
  }
  let entryStorage: Storage | null = null
  try { entryStorage = window.sessionStorage } catch { /* private storage may be unavailable */ }
  const entry = await resolveCpxEntry(vm, location, entryStorage)
  vm.configureLiveSession({ platform: browserLivePlatform() })
  startReportQueue(repo.database)
  installLearnerClipUrls(new LearnerClipUrls((path) => vm.loadLearnerAudio(path)))
  StationChime.install(webAudioStationChime)
  installLivePageLifecycle(vm)
  void vm.live.preloadAssets()
  const shell = new ShellController(
    vm,
    browserSessionStartPlatform(() => window.alert('Allow the microphone in Settings › Safari › Microphone (or this app’s site settings), then try again.')),
    entry ? 0 : tabFromPath(location.pathname),
  )
  const update = new InAppUpdateManager(browserUpdatePlatform(BUILD_VERSION), new UpdatePromptStore(safeLocalStorage()))
  // The service worker exists only in a build (scripts/pwaBuildPlugin.ts stamps it).
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    try { await navigator.serviceWorker.register(`${BASE}sw.js`, { scope: BASE }) } catch { /* online-only fallback */ }
  }
  void update.checkForUpdates()
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void update.checkForUpdates() })
  navigator.serviceWorker?.addEventListener('message', (e: MessageEvent) => { if (e.data === 'open-history') vm.requestHistoryNavigation() })
  root.render(
    <MedVoiceTrainerTheme>
      <TranslateProvider lang="en">
        <App repo={repo} vm={vm} shell={shell} update={update} entry={entry} />
      </TranslateProvider>
    </MedVoiceTrainerTheme>,
  )
}).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  root.render(<main className="boot-error" role="alert"><h1>Local storage unavailable</h1><p>{message}</p></main>)
})
