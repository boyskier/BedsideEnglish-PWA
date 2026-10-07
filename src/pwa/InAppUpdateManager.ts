// Port of update/InAppUpdateController.kt + InAppUpdateManager.kt onto the service-worker update
// flow (SHELL_NAVIGATION.md §8 "Update banner → Service Worker update flow").
//
//   Play InstallStatus          → PWA
//   PENDING / DOWNLOADING        → registration.installing present (fraction unknown → 0)
//   DOWNLOADED                   → registration.waiting present
//   INSTALLING                   → "Restart now" posted SKIP_WAITING, waiting for controllerchange
//   INSTALLED                    → the page boots on a build ≥ the dismissed one → store.clear()
//   AppUpdateInfo.priority       → /version.json `priority`; availableVersionCode → `versionCode`
//
// Never reloads, skips waiting or auto-applies while a live session is active (F29, UX-SHELL-075):
// the shell reports `setSessionActive`, and an IMMEDIATE (priority ≥ 4) build is applied at the
// first moment no session is active.
import { MutableStateFlow, type StateFlow } from '@/state/flow'
import {
  UpdatePolicy, UpdatePromptStore, updateAvailabilityInfo, type UpdateAction,
} from '@/domain/update/UpdatePolicy'

export type InAppUpdateState =
  | { kind: 'Idle' }
  | { kind: 'Downloading'; fraction: number }
  | { kind: 'ReadyToInstall' }
  | { kind: 'Installing' }

export const IDLE: InAppUpdateState = { kind: 'Idle' }

export type ManualCheckResult = 'STARTED' | 'ALREADY_DOWNLOADED' | 'UP_TO_DATE' | 'UNAVAILABLE'

/** InAppUpdateController.kt:40 — what the banner and Preferences' "Check for updates" use. */
export interface InAppUpdateController {
  readonly state: StateFlow<InAppUpdateState>
  checkForUpdates(userInitiated?: boolean, onResult?: (r: ManualCheckResult) => void): Promise<void>
  completeUpdate(): void
  snoozeUpdate(): void
}

/** The published build descriptor (`/version.json`). */
export interface BuildVersion {
  versionCode: number
  priority?: number
}

/** The ServiceWorkerRegistration surface the manager touches (fakeable in tests). */
export interface UpdateRegistration {
  readonly installing: UpdateWorker | null
  readonly waiting: UpdateWorker | null
  update(): Promise<unknown>
  addEventListener(type: 'updatefound', listener: () => void): void
}

export interface UpdateWorker {
  readonly state: string
  postMessage(message: unknown): void
  addEventListener(type: 'statechange', listener: () => void): void
}

export interface UpdatePlatform {
  /** null when service workers are unsupported or none is registered. */
  getRegistration(): Promise<UpdateRegistration | null>
  /** Latest published build (network, no cache); null when offline/unavailable. */
  fetchLatestVersion(): Promise<BuildVersion | null>
  /** The build this page is running. */
  readonly currentVersionCode: number
  /** Resolves once the new worker controls the page (`controllerchange`); then reload. */
  onControllerChange(listener: () => void): void
  reload(): void
  now(): number
}

export class InAppUpdateManager implements InAppUpdateController {
  private readonly _state = new MutableStateFlow<InAppUpdateState>(IDLE, (a, b) => JSON.stringify(a) === JSON.stringify(b))
  readonly state: StateFlow<InAppUpdateState> = this._state.asStateFlow()

  /** The version last offered, so a "Later" is recorded against the right build. */
  private offeredVersionCode = 0
  private registration: UpdateRegistration | null = null
  private sessionActive = false
  private immediatePending = false
  private reloading = false

  constructor(private readonly platform: UpdatePlatform, private readonly store: UpdatePromptStore) {
    // INSTALLED: the page booted on the declined build (or a newer one) → start clean.
    const memory = store.readMemory()
    if (memory.dismissedVersionCode > 0 && platform.currentVersionCode >= memory.dismissedVersionCode) store.clear()
    platform.onControllerChange(() => {
      if (this._state.value.kind === 'Installing' && !this.reloading) {
        this.reloading = true
        platform.reload()
      }
    })
  }

  /** The shell reports live-session state; nothing reloads while a session is active. */
  setSessionActive(active: boolean): void {
    this.sessionActive = active
    if (!active && this.immediatePending) this.completeUpdate()
  }

  private todayEpochDay(): number { return UpdatePolicy.epochDay(this.platform.now()) }

  private watchInstalling(reg: UpdateRegistration): void {
    const worker = reg.installing
    if (!worker) return
    if (this._state.value.kind === 'Idle') this._state.value = { kind: 'Downloading', fraction: 0 }
    worker.addEventListener('statechange', () => {
      if (worker.state === 'installed' && reg.waiting) this.onDownloaded()
      else if (worker.state === 'redundant' && this._state.value.kind === 'Downloading') this._state.value = IDLE
    })
  }

  private onDownloaded(): void {
    if (this.immediatePending) { this.completeUpdate(); return }
    this._state.value = { kind: 'ReadyToInstall' }
  }

  async checkForUpdates(userInitiated = false, onResult: (r: ManualCheckResult) => void = () => {}): Promise<void> {
    let reg: UpdateRegistration | null
    let latest: BuildVersion | null
    try {
      reg = await this.platform.getRegistration()
      latest = reg ? await this.platform.fetchLatestVersion() : null
    } catch {
      // Offline / unsupported: silent at launch, UNAVAILABLE for a manual check (UX-SHELL-076).
      onResult('UNAVAILABLE')
      return
    }
    if (!reg || !latest) { onResult('UNAVAILABLE'); return }
    this.registration = reg
    this.offeredVersionCode = latest.versionCode
    const info = updateAvailabilityInfo({
      updateAvailable: latest.versionCode > this.platform.currentVersionCode || reg.waiting != null,
      availableVersionCode: latest.versionCode,
      updatePriority: latest.priority ?? 0,
    })
    const action: UpdateAction = UpdatePolicy.decide(info, this.store.readMemory(), this.todayEpochDay(), userInitiated)
    if (action === 'NONE') {
      onResult(info.updateAvailable ? 'UNAVAILABLE' : 'UP_TO_DATE')
      return
    }
    this.immediatePending = action === 'IMMEDIATE'
    if (reg.waiting) {
      this.onDownloaded()
      onResult('ALREADY_DOWNLOADED')
      return
    }
    reg.addEventListener('updatefound', () => this.watchInstalling(reg))
    try {
      await reg.update()
    } catch {
      onResult('UNAVAILABLE')
      return
    }
    if (reg.installing) {
      this.watchInstalling(reg)
      onResult('STARTED')
    } else if (reg.waiting) {
      this.onDownloaded()
      onResult('ALREADY_DOWNLOADED')
    } else {
      onResult('UP_TO_DATE')
    }
  }

  completeUpdate(): void {
    if (this.sessionActive) { this.immediatePending = true; return }
    const waiting = this.registration?.waiting
    this._state.value = { kind: 'Installing' }
    try {
      if (!waiting) throw new Error('no waiting worker')
      waiting.postMessage({ type: 'SKIP_WAITING' })
    } catch {
      // Keep the downloaded update actionable when it could not be activated.
      this._state.value = { kind: 'ReadyToInstall' }
    }
  }

  snoozeUpdate(): void {
    if (this.offeredVersionCode > 0) this.store.recordDismissal(this.offeredVersionCode, this.todayEpochDay())
    this.immediatePending = false
    this._state.value = IDLE
  }
}

/** Browser platform: navigator.serviceWorker + `<base>/version.json`. */
export function browserUpdatePlatform(currentVersionCode: number, win: Window = window): UpdatePlatform {
  const sw = win.navigator.serviceWorker as ServiceWorkerContainer | undefined
  const base = (import.meta.env?.BASE_URL ?? '/').replace(/\/?$/, '/')
  return {
    currentVersionCode,
    async getRegistration() {
      if (!sw) return null
      return (await sw.getRegistration()) ?? null
    },
    async fetchLatestVersion() {
      const res = await win.fetch(`${base}version.json`, { cache: 'no-store' })
      if (!res.ok) return null
      const json = (await res.json()) as Partial<BuildVersion>
      return typeof json.versionCode === 'number' ? { versionCode: json.versionCode, priority: json.priority } : null
    },
    onControllerChange(listener) { sw?.addEventListener('controllerchange', listener) },
    reload() { win.location.reload() },
    now: () => Date.now(),
  }
}
