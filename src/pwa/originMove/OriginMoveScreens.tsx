// PWA-ONLY origin move screens (DRIFT_LOG 2026-12-05). Rendered by main.tsx instead of the normal
// app when the URL carries ?bse-move=send|receive|give|arrive, and (after the switch) on the old
// address instead of the app. See originMoveProtocol.ts for the flow.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button, CircularProgressIndicator, OutlinedButton, TextButton } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { Telemetry } from '@/domain/analysis/Telemetry'
import { BackupDialogs } from '@/app/screens/settings/BackupDialogs'
import { browserBackupPlatform, type BackupPlatform } from '@/pwa/backupPlatform'
import type { MainViewModel } from '@/state/MainViewModel'
import { MOVE_COPY, fillCounts, type MoveCopy } from './originMoveCopy'
import {
  defaultMoveOrigins, moveUrl, originRole, randomToken,
  type MoveLanguage, type MoveOrigins, type MoveRequest,
} from './originMoveProtocol'
import {
  MoveReceiver, MoveSender, browserMoveHost,
  type MoveDataPort, type MoveHost, type MessageTarget, type PopupWindow, type ReceiverState, type SenderState,
} from './originMoveTransfer'
import { markOriginMoveDone } from './originMoveState'
import './originMove.css'

export interface OriginMoveAppProps {
  request: MoveRequest
  viewModel: MainViewModel
  port: MoveDataPort
  /** App path, e.g. "/app/". */
  base: string
  origins?: MoveOrigins
  win?: Window
  host?: MoveHost
  /** Old address after the switch: the move screen replaces the app, so "back" goes to the new address. */
  cutover?: boolean
}

export function OriginMoveApp({ request, viewModel, port, base, origins = defaultMoveOrigins(), win = window, host, cutover = false }: OriginMoveAppProps) {
  const role = originRole(win.location.origin, origins)
  const copy = MOVE_COPY[request.lang]
  const moveHost = useMemo(() => host ?? browserMoveHost(win), [host, win])
  const backupPlatform: BackupPlatform = useMemo(() => ({
    ...browserBackupPlatform(win),
    // After a file restore, open the normal app (a plain reload would land on this screen again).
    restartApp: () => win.location.replace(base),
  }), [win, base])
  const common = { copy, lang: request.lang, viewModel, port, base, origins, win, host: moveHost, backupPlatform }

  if (request.mode === 'give' && role === 'old') {
    const opener = (win.opener as PopupWindow | null) ?? null
    // Opened by hand (no new-origin window behind it): offer the normal push flow instead.
    if (opener != null && request.sid != null) return <GiveScreen {...common} opener={opener} sid={request.sid} />
    return <SendScreen {...common} cutover={cutover} />
  }
  if (request.mode === 'send' && role === 'old') return <SendScreen {...common} cutover={cutover} />
  if (request.mode === 'receive' && role === 'new') {
    return <ReceiveScreen {...common} sid={request.sid} opener={(win.opener as MessageTarget | null) ?? null} />
  }
  return <ArriveScreen {...common} canOpenOld={role === 'new'} />
}

interface ScreenProps {
  copy: MoveCopy
  lang: MoveLanguage
  viewModel: MainViewModel
  port: MoveDataPort
  base: string
  origins: MoveOrigins
  win: Window
  host: MoveHost
  backupPlatform: BackupPlatform
}

function Page({ title, lang, testId, children }: { title: string; lang: MoveLanguage; testId: string; children: ReactNode }) {
  return (
    <main className="origin-move" lang={lang} data-testid={testId}>
      <div className="origin-move__card">
        <div className="origin-move__logo" aria-hidden="true"><Icon name="MedicalServices" contentDescription={null} tint="var(--color-on-primary)" /></div>
        <h1 className="type-headline-small origin-move__title">{title}</h1>
        {children}
      </div>
    </main>
  )
}

function Status({ children, busy = false, tone = 'info', testId }: { children: ReactNode; busy?: boolean; tone?: 'info' | 'success' | 'error'; testId?: string }) {
  return (
    <div className={`origin-move__status origin-move__status--${tone}`} role="status" data-testid={testId}>
      {busy && <CircularProgressIndicator size={20} strokeWidth={3} ariaLabel="" />}
      {!busy && tone === 'success' && <Icon name="CheckCircle" contentDescription={null} size={20} tint="var(--color-primary)" />}
      {!busy && tone === 'error' && <Icon name="Error" contentDescription={null} size={20} tint="var(--color-error)" />}
      <span className="type-body-medium">{children}</span>
    </div>
  )
}

// ── Old address: hand the data over ─────────────────────────────────────────

const RETRYABLE: ReadonlySet<SenderState['kind']> = new Set(['popup_blocked', 'failed', 'closed'])
const SHOW_FALLBACK: ReadonlySet<SenderState['kind']> = new Set(['popup_blocked', 'no_connection', 'failed', 'closed'])

function SendScreen({ copy, lang, viewModel, port, base, origins, win, host, backupPlatform, cutover = false }: ScreenProps & { cutover?: boolean }) {
  const [state, setState] = useState<SenderState>({ kind: 'idle' })
  const [exportOpen, setExportOpen] = useState(false)
  const sender = useRef<MoveSender | null>(null)
  useEffect(() => () => sender.current?.dispose(), [])

  const start = () => {
    sender.current?.dispose()
    const s = new MoveSender({
      host, origins, base, lang, port,
      onState: (next) => {
        setState(next)
        if (next.kind === 'done') {
          markOriginMoveDone(win, next.counts.sessions)
          Telemetry.track('origin_move_done', { sessions: next.counts.sessions, audio: next.counts.audioFiles })
        } else if (next.kind === 'failed' || next.kind === 'popup_blocked' || next.kind === 'no_connection' || next.kind === 'closed') {
          Telemetry.track('origin_move_problem', { kind: next.kind, reason: next.kind === 'failed' ? next.reason : '' })
        }
      },
    })
    sender.current = s
    Telemetry.track('origin_move_started', { lang })
    s.start()
  }

  const newAppUrl = `${origins.to}${base}`
  const declined = state.kind === 'failed' && state.reason === 'declined'
  return (
    <Page title={copy.sendTitle} lang={lang} testId="origin-move-send">
      <p className="type-body-large origin-move__body">{copy.sendBody}</p>

      {state.kind === 'connecting' && <Status busy testId="origin-move-status">{copy.sendConnecting}</Status>}
      {state.kind === 'delivered' && <Status busy testId="origin-move-status">{copy.sendDelivered}</Status>}
      {state.kind === 'no_connection' && <Status tone="error" testId="origin-move-status">{copy.sendNoConnection}</Status>}
      {state.kind === 'popup_blocked' && <Status tone="error" testId="origin-move-status">{copy.sendPopupBlocked}</Status>}
      {state.kind === 'closed' && <Status tone="error" testId="origin-move-status">{copy.sendClosed}</Status>}
      {state.kind === 'failed' && <Status tone={declined ? 'info' : 'error'} testId="origin-move-status">{declined ? copy.sendDeclined : copy.sendFailed}</Status>}
      {state.kind === 'done' && <>
        <Status tone="success" testId="origin-move-status">
          {fillCounts(copy.sendDone, { sessions: state.counts.sessions, audio: state.counts.audioFiles })}
        </Status>
        <div className="origin-move__actions">
          <Button onClick={() => win.location.assign(newAppUrl)} data-testid="origin-move-open-new">{copy.sendOpenNew}</Button>
        </div>
        <p className="type-body-small origin-move__muted">{copy.sendInstalledHint}</p>
      </>}

      {(state.kind === 'idle' || RETRYABLE.has(state.kind)) && (
        <div className="origin-move__actions">
          <Button onClick={start} data-testid="origin-move-start">{state.kind === 'idle' ? copy.sendAction : copy.sendRetry}</Button>
        </div>
      )}

      {SHOW_FALLBACK.has(state.kind) && (
        <section className="origin-move__section" data-testid="origin-move-fallback">
          <h2 className="type-title-medium">{copy.fallbackTitle}</h2>
          <ol className="type-body-medium origin-move__steps">{copy.fallbackSteps.map((s) => <li key={s}>{s}</li>)}</ol>
          <OutlinedButton onClick={() => { Telemetry.track('origin_move_fallback_backup'); setExportOpen(true) }}>{copy.fallbackAction}</OutlinedButton>
        </section>
      )}

      <div className="origin-move__footer">
        {cutover
          ? <TextButton onClick={() => win.location.assign(newAppUrl)} data-testid="origin-move-skip-to-new">{copy.cutoverSkip}</TextButton>
          : <TextButton onClick={() => win.location.replace(base)}>{copy.backToApp}</TextButton>}
      </div>
      <BackupDialogs viewModel={viewModel} platform={backupPlatform} exportOpen={exportOpen} onCloseExport={() => setExportOpen(false)}
        restoreFile={null} onCloseRestore={() => {}} />
    </Page>
  )
}

// ── Old address, opened by the new address: answer it and close (pull) ─────

function GiveScreen({ copy, lang, viewModel, port, base, origins, win, host, backupPlatform, opener, sid }: ScreenProps & { opener: PopupWindow; sid: string }) {
  const [state, setState] = useState<SenderState>({ kind: 'idle' })
  const [exportOpen, setExportOpen] = useState(false)
  useEffect(() => {
    const s = new MoveSender({
      host, origins, base, lang, port, peer: { window: opener, sid },
      onState: (next) => {
        setState(next)
        if (next.kind === 'done') {
          markOriginMoveDone(win, next.counts.sessions)
          Telemetry.track('origin_move_done', { sessions: next.counts.sessions, audio: next.counts.audioFiles, via: 'pull' })
        } else if (next.kind === 'failed' || next.kind === 'no_connection' || next.kind === 'closed') {
          Telemetry.track('origin_move_problem', { kind: next.kind, reason: next.kind === 'failed' ? next.reason : '', via: 'pull' })
        }
        // A script-opened window may close itself; the learner is back on the new tab.
        if (next.kind === 'done' || next.kind === 'empty') win.setTimeout(() => { try { win.close() } catch { /* stays open */ } }, 1500)
      },
    })
    s.start()
    return () => s.dispose()
  }, [host, origins, base, lang, port, opener, sid, win])

  const busy = state.kind === 'idle' || state.kind === 'connecting' || state.kind === 'delivered'
  const declined = state.kind === 'failed' && state.reason === 'declined'
  return (
    <Page title={copy.giveTitle} lang={lang} testId="origin-move-give">
      {busy && <Status busy testId="origin-move-status">{copy.giveConnecting}</Status>}
      {state.kind === 'done' && <Status tone="success" testId="origin-move-status">{fillCounts(copy.giveDone, { sessions: state.counts.sessions, audio: state.counts.audioFiles })}</Status>}
      {state.kind === 'empty' && <Status testId="origin-move-status">{copy.giveEmpty}</Status>}
      {state.kind === 'failed' && <Status tone={declined ? 'info' : 'error'} testId="origin-move-status">{declined ? copy.sendDeclined : copy.sendFailed}</Status>}
      {(state.kind === 'no_connection' || state.kind === 'closed') && <Status tone="error" testId="origin-move-status">{state.kind === 'closed' ? copy.sendClosed : copy.sendNoConnection}</Status>}
      {((state.kind === 'failed' && !declined) || state.kind === 'no_connection' || state.kind === 'closed') && (
        <section className="origin-move__section" data-testid="origin-move-fallback">
          <h2 className="type-title-medium">{copy.fallbackTitle}</h2>
          <ol className="type-body-medium origin-move__steps">{copy.fallbackSteps.map((step) => <li key={step}>{step}</li>)}</ol>
          <OutlinedButton onClick={() => { Telemetry.track('origin_move_fallback_backup'); setExportOpen(true) }}>{copy.fallbackAction}</OutlinedButton>
        </section>
      )}
      <BackupDialogs viewModel={viewModel} platform={backupPlatform} exportOpen={exportOpen} onCloseExport={() => setExportOpen(false)}
        restoreFile={null} onCloseRestore={() => {}} />
    </Page>
  )
}

// ── New address: receive the data ───────────────────────────────────────────

function ReceiveScreen(props: ScreenProps & { sid: string | null; opener: MessageTarget | null }) {
  const { copy, lang, port, base, origins, win, host, sid, opener } = props
  const [state, setState] = useState<ReceiverState>({ kind: 'waiting' })
  const receiver = useRef<MoveReceiver | null>(null)
  useEffect(() => {
    const r = new MoveReceiver({
      host, opener, origins, sid, port,
      onState: (next) => {
        setState(next)
        if (next.kind === 'done') Telemetry.track('origin_move_received', { sessions: next.counts.sessions, audio: next.counts.audioFiles })
      },
    })
    receiver.current = r
    r.start()
    return () => r.dispose()
  }, [host, opener, origins, sid, port])

  if (state.kind === 'no_opener') return <ArriveScreen {...props} canOpenOld />
  const openApp = () => win.location.replace(base)
  return (
    <Page title={state.kind === 'done' ? copy.receiveDoneTitle : copy.sendTitle} lang={lang} testId="origin-move-receive">
      {state.kind === 'waiting' && <Status busy testId="origin-move-status">{copy.receiveWaiting}</Status>}
      {state.kind === 'applying' && <Status busy testId="origin-move-status">{copy.receiveApplying}</Status>}
      {state.kind === 'confirm_replace' && (
        <section className="origin-move__section" data-testid="origin-move-confirm">
          <h2 className="type-title-medium">{copy.receiveConfirmTitle}</h2>
          <p className="type-body-medium">{fillCounts(copy.receiveConfirmBody, { existing: state.existingSessions, incoming: state.incoming.sessions })}</p>
          <div className="origin-move__actions">
            <Button onClick={() => receiver.current?.confirmReplace()} data-testid="origin-move-replace">{copy.receiveReplace}</Button>
            <OutlinedButton onClick={() => receiver.current?.declineReplace()} data-testid="origin-move-keep">{copy.receiveKeep}</OutlinedButton>
          </div>
        </section>
      )}
      {state.kind === 'done' && <>
        <Status tone="success" testId="origin-move-status">{fillCounts(copy.receiveDone, { sessions: state.counts.sessions, audio: state.counts.audioFiles })}</Status>
        <p className="type-body-small origin-move__muted">{copy.receiveInstallHint}</p>
      </>}
      {state.kind === 'declined' && <Status testId="origin-move-status">{copy.receiveDeclined}</Status>}
      {state.kind === 'failed' && <Status tone="error" testId="origin-move-status">{copy.receiveFailed}</Status>}
      {state.kind === 'timeout' && <Status tone="error" testId="origin-move-status">{copy.receiveTimeout}</Status>}
      {(state.kind === 'done' || state.kind === 'declined' || state.kind === 'failed' || state.kind === 'timeout') && (
        <div className="origin-move__actions">
          <Button onClick={openApp} data-testid="origin-move-open-app">{copy.receiveOpenApp}</Button>
        </div>
      )}
    </Page>
  )
}

// ── New address: help for learners who arrive on their own ──────────────────

type PullState = ReceiverState | { kind: 'idle' } | { kind: 'popup_blocked' } | { kind: 'closed' }
const PULL_BUSY: ReadonlySet<PullState['kind']> = new Set(['waiting', 'applying'])

function ArriveScreen({ copy, lang, viewModel, port, base, origins, win, host, backupPlatform, canOpenOld }: ScreenProps & { canOpenOld: boolean }) {
  const [restoreFile, setRestoreFile] = useState<Blob | null>(null)
  const [pull, setPull] = useState<PullState>({ kind: 'idle' })
  const fileInput = useRef<HTMLInputElement | null>(null)
  const receiver = useRef<MoveReceiver | null>(null)
  const pullCleanup = useRef<(() => void) | null>(null)
  useEffect(() => { Telemetry.track('origin_move_arrive_viewed', { lang }) }, [lang])
  useEffect(() => () => { pullCleanup.current?.() }, [])

  /** Pull: open the old address (inside this tap), then receive from that window. */
  const startPull = () => {
    pullCleanup.current?.()
    const sid = randomToken(18)
    const popup = host.open(moveUrl(origins.from, base, 'give', lang, sid))
    Telemetry.track('origin_move_pull_started', { lang, blocked: popup == null })
    if (popup == null) { setPull({ kind: 'popup_blocked' }); return }
    let current: PullState['kind'] = 'waiting'
    const r = new MoveReceiver({
      host, opener: popup, origins, sid, port,
      onState: (next) => {
        current = next.kind
        setPull(next)
        if (next.kind === 'done') Telemetry.track('origin_move_received', { sessions: next.counts.sessions, audio: next.counts.audioFiles, via: 'pull' })
        if (next.kind === 'empty') Telemetry.track('origin_move_pull_empty')
      },
    })
    receiver.current = r
    r.start()
    // The old window closing before it sent anything (wrong browser, the learner closed it).
    const poll = host.setInterval(() => {
      if (popup.closed && current === 'waiting') { r.dispose(); current = 'closed'; setPull({ kind: 'closed' }) }
    }, 1000)
    pullCleanup.current = () => { host.clearInterval(poll); r.dispose() }
  }
  const openApp = () => win.location.replace(base)
  return (
    <Page title={copy.arriveTitle} lang={lang} testId="origin-move-arrive">
      <p className="type-body-large origin-move__body">{copy.arriveBody}</p>
      {canOpenOld && (
        <section className="origin-move__section">
          <h2 className="type-title-medium">{copy.arriveAutoTitle}</h2>
          <p className="type-body-medium">{copy.arriveAutoBody}</p>
          {pull.kind === 'waiting' && <Status busy testId="origin-move-pull-status">{copy.receiveWaiting}</Status>}
          {pull.kind === 'applying' && <Status busy testId="origin-move-pull-status">{copy.receiveApplying}</Status>}
          {pull.kind === 'popup_blocked' && <Status tone="error" testId="origin-move-pull-status">{copy.pullPopupBlocked}</Status>}
          {pull.kind === 'closed' && <Status tone="error" testId="origin-move-pull-status">{copy.pullClosed}</Status>}
          {pull.kind === 'failed' && <Status tone="error" testId="origin-move-pull-status">{copy.pullFailed}</Status>}
          {pull.kind === 'timeout' && <Status tone="error" testId="origin-move-pull-status">{copy.pullTimeout}</Status>}
          {pull.kind === 'empty' && <Status testId="origin-move-pull-status">{copy.receiveEmpty}</Status>}
          {pull.kind === 'declined' && <Status testId="origin-move-pull-status">{copy.receiveDeclined}</Status>}
          {pull.kind === 'confirm_replace' && (
            <div data-testid="origin-move-confirm">
              <h3 className="type-title-small">{copy.receiveConfirmTitle}</h3>
              <p className="type-body-medium">{fillCounts(copy.receiveConfirmBody, { existing: pull.existingSessions, incoming: pull.incoming.sessions })}</p>
              <div className="origin-move__actions">
                <Button onClick={() => receiver.current?.confirmReplace()} data-testid="origin-move-replace">{copy.receiveReplace}</Button>
                <OutlinedButton onClick={() => receiver.current?.declineReplace()} data-testid="origin-move-keep">{copy.receiveKeep}</OutlinedButton>
              </div>
            </div>
          )}
          {pull.kind === 'done' ? <>
            <Status tone="success" testId="origin-move-pull-status">{fillCounts(copy.receiveDone, { sessions: pull.counts.sessions, audio: pull.counts.audioFiles })}</Status>
            <div className="origin-move__actions">
              <Button onClick={openApp} data-testid="origin-move-open-app">{copy.receiveOpenApp}</Button>
            </div>
          </> : !PULL_BUSY.has(pull.kind) && pull.kind !== 'confirm_replace' && (
            <Button onClick={startPull} data-testid="origin-move-open-old">{pull.kind === 'idle' ? copy.arriveAutoAction : copy.sendRetry}</Button>
          )}
        </section>
      )}
      <section className="origin-move__section">
        <h2 className="type-title-medium">{copy.arriveFileTitle}</h2>
        <p className="type-body-medium">{copy.arriveFileBody}</p>
        <OutlinedButton onClick={() => fileInput.current?.click()} data-testid="origin-move-choose-file">{copy.arriveFileAction}</OutlinedButton>
        <input ref={fileInput} type="file" accept=".bsebackup,application/octet-stream" hidden data-testid="origin-move-file"
          onChange={(e) => {
            const file = e.currentTarget.files?.[0] ?? null
            e.currentTarget.value = ''
            if (file) { Telemetry.track('origin_move_file_restore_opened'); setRestoreFile(file) }
          }} />
      </section>
      <div className="origin-move__footer">
        <TextButton onClick={() => win.location.replace(base)} data-testid="origin-move-skip">{copy.arriveSkip}</TextButton>
      </div>
      <BackupDialogs viewModel={viewModel} platform={backupPlatform} exportOpen={false} onCloseExport={() => {}}
        restoreFile={restoreFile} onCloseRestore={() => setRestoreFile(null)} />
    </Page>
  )
}
