// PreferencesScreen.kt:440-640 — the encrypted backup dialogs (export, restore, blocking progress,
// failure, export complete, restore complete) and BackupProgressBlock (L1515).
import { useEffect, useMemo, useState } from 'react'
import { AlertDialog, Checkbox, LinearProgressIndicator, OutlinedTextField, TextButton } from '@/ui/components'
import { useT } from '@/i18n'
import { useFlow } from '@/state/useFlow'
import type { MainViewModel } from '@/state/MainViewModel'
import { BackupOperation, type BackupUiState } from '@/domain/ui/MainViewModelModels'
import { UserBackupManager } from '@/domain/export/UserBackupManager'
import { UserBackupStage } from '@/domain/export/UserBackupModels'
import type { BackupPlatform } from '@/pwa/backupPlatform'

const STAGE_KEYS: Partial<Record<UserBackupStage, string>> = {
  [UserBackupStage.WRITING_DATA]: 'prefs.backup_stage_writing_data',
  [UserBackupStage.WRITING_AUDIO]: 'prefs.backup_stage_writing_audio',
  [UserBackupStage.READING_DATA]: 'prefs.backup_stage_reading_data',
  [UserBackupStage.READING_AUDIO]: 'prefs.backup_stage_reading_audio',
  [UserBackupStage.APPLYING]: 'prefs.backup_stage_applying',
}

// @android BackupProgressBlock
export function BackupProgressBlock({ state }: { state: BackupUiState }) {
  const t = useT()
  const progress = state.progress
  const stage = t((progress && STAGE_KEYS[progress.stage]) ?? 'prefs.backup_stage_preparing')
  const detail = progress == null ? stage
    : progress.totalFiles > 0 ? stage.replace('{done}', String(progress.completedFiles)).replace('{total}', String(progress.totalFiles))
      : progress.completedFiles > 0 ? stage.replace('{done}', String(progress.completedFiles)).replace('{total}', '…')
        : stage.replace('{done}', '0').replace('{total}', '…')
  return <div className="set-backup-progress">
    <LinearProgressIndicator progress={progress?.fraction ?? undefined} ariaLabel={detail} />
    <span className="type-body-small">{detail}</span>
  </div>
}

export interface BackupDialogsProps {
  viewModel: MainViewModel
  platform: BackupPlatform
  exportOpen: boolean
  onCloseExport: () => void
  /** The file picked through "Restore"; null = no Restore dialog. */
  restoreFile: Blob | null
  onCloseRestore: () => void
}

export function BackupDialogs({ viewModel: vm, platform, exportOpen, onCloseExport, restoreFile, onCloseRestore }: BackupDialogsProps) {
  const t = useT()
  const backup = useFlow(vm.backupState)
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [includeAudio, setIncludeAudio] = useState(true)
  const [understood, setUnderstood] = useState(false)
  // A fresh dialog each time it opens / per picked file (remember(importUri) on Android).
  useEffect(() => { setPassword(''); setConfirmation(''); setIncludeAudio(true); setUnderstood(false) }, [exportOpen, restoreFile])

  const exportValid = password.length >= UserBackupManager.MIN_PASSWORD_LENGTH && confirmation === password && understood
  // Web has no MediaStore Downloads, so both buttons take the "choose a location" branch. Without
  // a save picker the archive is built in memory and offered from the "Backup saved" dialog.
  const exportTo = async () => {
    const pwd = password, audio = includeAudio
    onCloseExport()
    if (!platform.pickSaveLocation) { void vm.startUserBackupExportToDownloads(pwd, audio); return }
    const destination = await platform.pickSaveLocation(vm.userBackupFileName())
    if (destination != null) void vm.startUserBackupExport(destination, pwd, audio)
  }

  const archive = backup.summary != null && backup.operation === BackupOperation.EXPORT ? vm.backupArchive : null
  const archiveUrl = useMemo(
    () => (archive ? URL.createObjectURL(new Blob([new Uint8Array(archive.bytes)], { type: UserBackupManager.MIME_TYPE })) : null),
    [archive],
  )
  useEffect(() => () => { if (archiveUrl) URL.revokeObjectURL(archiveUrl) }, [archiveUrl])

  const passwordField = <OutlinedTextField label={t('prefs.backup_password')} type="password" autoComplete="new-password"
    value={password} onValueChange={setPassword} disabled={backup.running} />

  return <>
    {exportOpen && <AlertDialog onDismissRequest={onCloseExport} title={t('prefs.backup_export_title')}
      text={<div className="set-dialog-body">
        <span className="type-body-small">{t('prefs.backup_export_notice')}</span>
        {passwordField}
        <OutlinedTextField label={t('prefs.backup_password_confirm')} type="password" autoComplete="new-password" value={confirmation}
          onValueChange={setConfirmation} isError={confirmation !== '' && confirmation !== password} />
        <Checkbox checked={includeAudio} onCheckedChange={setIncludeAudio} label={t('prefs.backup_include_audio')} />
        <Checkbox checked={understood} onCheckedChange={setUnderstood} label={t('prefs.backup_password_warning')} />
      </div>}
      confirmButton={<TextButton disabled={!exportValid} onClick={() => { void exportTo() }}>{t('prefs.backup_choose_location')}</TextButton>}
      dismissButton={<TextButton disabled={!exportValid} onClick={() => { void exportTo() }}>{t('prefs.backup_choose_other_location')}</TextButton>} />}

    {restoreFile != null && <AlertDialog onDismissRequest={() => { if (!backup.running) onCloseRestore() }} title={t('prefs.backup_restore_title')}
      text={<div className="set-dialog-body">
        <span>{t('prefs.backup_restore_notice')}</span>
        {passwordField}
        <Checkbox checked={understood} onCheckedChange={setUnderstood} disabled={backup.running} label={t('prefs.backup_replace_warning')} />
      </div>}
      confirmButton={<TextButton disabled={backup.running || !understood || password.length < UserBackupManager.MIN_PASSWORD_LENGTH}
        onClick={() => { void vm.startUserBackupRestore(restoreFile, password); onCloseRestore() }}>{t('prefs.backup_restore_action')}</TextButton>}
      dismissButton={<TextButton disabled={backup.running} onClick={onCloseRestore}>{t('Cancel')}</TextButton>} />}

    {backup.running && <AlertDialog onDismissRequest={() => {}} dismissOnBackPress={false} dismissOnClickOutside={false}
      title={t(backup.operation === BackupOperation.RESTORE ? 'prefs.backup_restore_title' : 'prefs.backup_export_title')}
      text={<div className="set-dialog-body">
        <span>{t(backup.operation === BackupOperation.RESTORE ? 'prefs.backup_restoring' : 'prefs.backup_working')}</span>
        <BackupProgressBlock state={backup} />
        <span className="type-body-small set-muted">{t('prefs.backup_keep_open')}</span>
      </div>}
      confirmButton={null} />}

    {backup.failure != null && <AlertDialog onDismissRequest={() => vm.clearBackupResult()} title={t('prefs.backup_error_title')}
      text={t(backup.failure.messageKey)}
      confirmButton={<TextButton onClick={() => vm.clearBackupResult()}>{t('OK')}</TextButton>} />}

    {backup.summary != null && backup.operation === BackupOperation.EXPORT && <AlertDialog onDismissRequest={() => vm.clearBackupResult()}
      title={t('prefs.backup_export_complete_title')}
      text={<div className="set-dialog-body">
        <span>{t('prefs.backup_export_success').replace('{sessions}', String(backup.summary.sessionCount)).replace('{audio}', String(backup.summary.audioFileCount))}</span>
        {archive && archiveUrl && <a className="set-download" download={archive.fileName} href={archiveUrl}>{archive.fileName}</a>}
      </div>}
      confirmButton={<TextButton onClick={() => vm.clearBackupResult()}>{t('OK')}</TextButton>} />}

    {backup.summary != null && backup.operation === BackupOperation.RESTORE && <AlertDialog onDismissRequest={() => {}}
      dismissOnBackPress={false} dismissOnClickOutside={false} title={t('prefs.backup_restore_complete_title')}
      text={t('prefs.backup_restore_complete').replace('{sessions}', String(backup.summary.sessionCount)).replace('{audio}', String(backup.summary.audioFileCount))}
      confirmButton={<TextButton onClick={() => platform.restartApp()}>{t('prefs.backup_restart')}</TextButton>} />}
  </>
}
