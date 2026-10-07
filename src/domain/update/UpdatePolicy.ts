// Port of update/UpdatePolicy.kt — the pure "should we interrupt?" decision behind the update
// check. Android asks Google Play; the PWA asks its service worker registration plus the build's
// /version.json (SHELL_NAVIGATION.md §8). The numbers (priority ≥ 4, 3-day per-version snooze,
// clock-backwards = not snoozed) must not change.

export type UpdateAction = 'NONE' | 'FLEXIBLE' | 'IMMEDIATE'

/** The subset of `AppUpdateInfo` the policy reads (UpdatePolicy.kt:33). */
export interface UpdateAvailabilityInfo {
  updateAvailable: boolean
  availableVersionCode: number
  /** 0 (default) … 5 (critical). PWA: `version.json.priority`. */
  updatePriority: number
  /** Retained for diagnostics; never escalates an update by itself. */
  clientStalenessDays: number | null
  flexibleAllowed: boolean
  immediateAllowed: boolean
}

export function updateAvailabilityInfo(init: Partial<UpdateAvailabilityInfo> & Pick<UpdateAvailabilityInfo, 'updateAvailable'>): UpdateAvailabilityInfo {
  return { availableVersionCode: 0, updatePriority: 0, clientStalenessDays: null, flexibleAllowed: true, immediateAllowed: true, ...init }
}

/** What survives between launches so a declined update does not nag (UpdatePolicy.kt:45). */
export interface UpdatePromptMemory {
  dismissedVersionCode: number
  lastPromptEpochDay: number
}

export const EMPTY_UPDATE_MEMORY: UpdatePromptMemory = { dismissedVersionCode: 0, lastPromptEpochDay: 0 }

const MILLIS_PER_DAY = 86_400_000

export const UpdatePolicy = {
  IMMEDIATE_PRIORITY_THRESHOLD: 4,
  FLEXIBLE_REPROMPT_DAYS: 3,

  /** `Math.floorDiv(nowMillis, 86_400_000)` */
  epochDay(nowMillis: number): number {
    return Math.floor(nowMillis / MILLIS_PER_DAY)
  },

  isCritical(info: UpdateAvailabilityInfo): boolean {
    return info.updatePriority >= UpdatePolicy.IMMEDIATE_PRIORITY_THRESHOLD
  },

  /** `userInitiated` (manual "Check for updates") bypasses the snooze. */
  decide(info: UpdateAvailabilityInfo, memory: UpdatePromptMemory, todayEpochDay: number, userInitiated = false): UpdateAction {
    if (!info.updateAvailable) return 'NONE'
    if (UpdatePolicy.isCritical(info)) {
      if (info.immediateAllowed) return 'IMMEDIATE'
      if (info.flexibleAllowed) return 'FLEXIBLE'
      return 'NONE'
    }
    if (!info.flexibleAllowed) return 'NONE'
    if (!userInitiated && UpdatePolicy.isSnoozed(info.availableVersionCode, memory, todayEpochDay)) return 'NONE'
    return 'FLEXIBLE'
  },

  /** Only the declined version is silenced; a negative elapsed day count ends the cooldown. */
  isSnoozed(availableVersionCode: number, memory: UpdatePromptMemory, todayEpochDay: number): boolean {
    if (memory.dismissedVersionCode !== availableVersionCode) return false
    const elapsedDays = todayEpochDay - memory.lastPromptEpochDay
    return elapsedDays >= 0 && elapsedDays < UpdatePolicy.FLEXIBLE_REPROMPT_DAYS
  },
}

/** Download-progress arithmetic for the update banner (UpdatePolicy.kt:120). */
export const UpdateProgress = {
  fraction(bytesDownloaded: number, totalBytesToDownload: number): number {
    if (totalBytesToDownload <= 0 || bytesDownloaded <= 0) return 0
    return Math.min(1, Math.max(0, bytesDownloaded / totalBytesToDownload))
  },
  percent(bytesDownloaded: number, totalBytesToDownload: number): number {
    return Math.round(UpdateProgress.fraction(bytesDownloaded, totalBytesToDownload) * 100)
  },
}

// ---- UpdatePromptStore.kt: its own tiny store, not the Repository settings -----------------------

export interface KeyValueStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

const PREFS_PREFIX = 'in_app_update:'
const KEY_DISMISSED_VERSION = 'dismissed_version_code'
const KEY_LAST_PROMPT_DAY = 'last_prompt_epoch_day'

/**
 * Remembers which update the learner declined and when. Android keeps this in a separate
 * SharedPreferences file (`in_app_update`) because the check runs before the ViewModel exists;
 * the PWA uses localStorage for the same reason (the SW update check runs at boot).
 */
export class UpdatePromptStore {
  constructor(private readonly storage: KeyValueStorage | null) {}

  private read(key: string): number {
    try {
      const raw = this.storage?.getItem(PREFS_PREFIX + key)
      const n = raw == null ? NaN : Number(raw)
      return Number.isFinite(n) ? Math.trunc(n) : 0
    } catch { return 0 }
  }

  readMemory(): UpdatePromptMemory {
    return { dismissedVersionCode: this.read(KEY_DISMISSED_VERSION), lastPromptEpochDay: this.read(KEY_LAST_PROMPT_DAY) }
  }

  recordDismissal(versionCode: number, todayEpochDay: number): void {
    try {
      this.storage?.setItem(PREFS_PREFIX + KEY_DISMISSED_VERSION, String(versionCode))
      this.storage?.setItem(PREFS_PREFIX + KEY_LAST_PROMPT_DAY, String(todayEpochDay))
    } catch { /* storage unavailable: the prompt simply returns next launch */ }
  }

  /** Cleared once an update actually installs. */
  clear(): void {
    try {
      this.storage?.removeItem(PREFS_PREFIX + KEY_DISMISSED_VERSION)
      this.storage?.removeItem(PREFS_PREFIX + KEY_LAST_PROMPT_DAY)
    } catch { /* ignore */ }
  }
}
