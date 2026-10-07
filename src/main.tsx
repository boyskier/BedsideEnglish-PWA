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
import '@/ui/components/components.css'

installCrashTelemetry()
installUsageAnalytics()

const BASE = import.meta.env.BASE_URL ?? '/'
const BUILD_VERSION = Number(import.meta.env.VITE_BUILD_VERSION ?? 0) || 0

const root = createRoot(document.getElementById('root')!)
root.render(<p className="boot-status" role="status">Opening local sessions…</p>)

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

function App({ repo, vm, shell, update }: {
  repo: Repository; vm: MainViewModel; shell: ShellController; update: InAppUpdateManager
}) {
  useBrowserShellHistory(shell, BASE)
  const screens: ShellScreenRegistry = {
    ...devFallbacks(repo, vm),
    ...portedScreens,
  }
  return <MainAppScaffold viewModel={vm} shell={shell} screens={screens} updateController={update} />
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
  vm.configureLiveSession({ platform: browserLivePlatform() })
  startReportQueue(repo.database)
  installLearnerClipUrls(new LearnerClipUrls((path) => vm.loadLearnerAudio(path)))
  StationChime.install(webAudioStationChime)
  installLivePageLifecycle(vm)
  void vm.live.preloadAssets()
  const shell = new ShellController(
    vm,
    browserSessionStartPlatform(() => window.alert('Allow the microphone in Settings › Safari › Microphone (or this app’s site settings), then try again.')),
    tabFromPath(location.pathname),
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
        <App repo={repo} vm={vm} shell={shell} update={update} />
      </TranslateProvider>
    </MedVoiceTrainerTheme>,
  )
}).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  root.render(<main className="boot-error" role="alert"><h1>Local storage unavailable</h1><p>{message}</p></main>)
})
