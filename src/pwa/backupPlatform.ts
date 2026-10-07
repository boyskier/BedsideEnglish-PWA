// Web stand-ins for the Android backup pickers (SETTINGS_GUIDE_REPORTS.md §8).
//
//   CreateDocument picker        → File System Access `showSaveFilePicker` where it exists.
//   MediaStore Downloads / none  → no picker (iOS Safari): the archive is built in memory and the
//                                  "Backup saved" dialog offers it as a download link.
//   Restart the app task         → location.reload()
import type { BackupDestination, BackupWriter } from '@/domain/export/UserBackupManager'

export interface BackupPlatform {
  /**
   * Ask where to save `fileName`. Resolves null when the learner cancels. Absent when the browser
   * has no save picker. Must be called from the tap (user gesture).
   */
  pickSaveLocation?: (fileName: string) => Promise<BackupDestination | null>
  restartApp: () => void
}

interface SaveFileHandle {
  createWritable(options?: { keepExistingData?: boolean }): Promise<{
    write(data: BufferSource | Blob): Promise<void>
    close(): Promise<void>
    abort?(): Promise<void>
  }>
  remove?(): Promise<void>
}

type SavePicker = (options: {
  suggestedName: string
  types: { description: string; accept: Record<string, string[]> }[]
}) => Promise<SaveFileHandle>

/** A picked file handle as a truncating destination (`createWritable` replaces the whole file). */
export function fileHandleDestination(handle: SaveFileHandle): BackupDestination {
  return {
    async openTruncating(): Promise<BackupWriter> {
      const stream = await handle.createWritable({ keepExistingData: false })
      return {
        write: (bytes) => stream.write(new Uint8Array(bytes)),
        close: () => stream.close(),
      }
    },
    // A failed export must not leave a file that looks like a backup.
    async delete() { await handle.remove?.() },
  }
}

export function browserBackupPlatform(win: Window = window): BackupPlatform {
  const picker = (win as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker
  const platform: BackupPlatform = { restartApp: () => win.location.reload() }
  if (typeof picker === 'function') {
    platform.pickSaveLocation = async (fileName) => {
      try {
        const handle = await picker.call(win, {
          suggestedName: fileName,
          types: [{ description: 'Bedside English backup', accept: { 'application/octet-stream': ['.bsebackup'] } }],
        })
        return fileHandleDestination(handle)
      } catch (error) {
        // AbortError = the learner closed the picker.
        if ((error as { name?: string }).name === 'AbortError') return null
        throw error
      }
    }
  }
  return platform
}
