// Port of ui/screens/CoachDialogs.kt (ONBOARDING.md §2.19-§2.21): the dismissible InfoBanner,
// the re-openable "How Bedside English works" dialog and the one-time audio preflight with a
// ≤6 s microphone level check. English-fixed (main-app `t`).
import { useEffect, useRef, useState } from 'react'
import { AlertDialog, Button, HorizontalDivider, IconButton, LinearProgressIndicator, OutlinedButton, TextButton } from '@/ui/components'
import { useT } from '@/i18n'
import { Coach } from '@/domain/analysis/Coach'
import { useOnboardingPlatform, type MicMeter } from './OnboardingPlatform'
import './onboarding.css'

// @android InfoBanner
/** A dismissible tip banner; the caller owns the text and what dismissing means. */
export function InfoBanner({ text, onDismiss, className }: { text: string; onDismiss: () => void; className?: string }) {
  const t = useT()
  return (
    <div className={['onb-info-banner', className ?? ''].join(' ')} role="note">
      <p className="onb-info-banner__text type-body-small">{text}</p>
      <IconButton icon="Close" contentDescription={t('checkin.dismiss')} tint="var(--color-on-primary-container)" iconSize={24} onClick={onDismiss} />
    </div>
  )
}

// @android HowItWorksDialog
export function HowItWorksDialog({ onDismiss }: { onDismiss: () => void }) {
  const t = useT()
  return (
    <AlertDialog
      onDismissRequest={onDismiss}
      confirmButton={<Button onClick={onDismiss}>{t('tour.close')}</Button>}
      title={<span className="onb-dialog-title">{t('tour.title')}</span>}
      text={
        <div className="onb-dialog-scroll onb-dialog-scroll--howto">
          <p className="onb-dialog-section type-title-small">{t('tour.loop_title')}</p>
          <ol className="onb-howto__steps" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {Coach.practiceLoopSteps().map((step) => <li key={step} className="onb-howto__step type-body-small">{t(step)}</li>)}
          </ol>
          <HorizontalDivider />
          <p className="onb-dialog-section type-title-small">{t('tour.modes_title')}</p>
          <p className="onb-howto__hint type-label-small">{t('tour.modes_hint')}</p>
          <ul className="onb-howto__modes">
            {Coach.practiceModes().map((mode) => (
              <li key={mode.title} className="onb-howto__mode">
                <span className="type-title-medium" aria-hidden="true">{mode.emoji}</span>
                <span>
                  <span className="onb-howto__mode-title type-body-medium" style={{ display: 'block' }}>{t(mode.title)}</span>
                  <span className="onb-howto__mode-desc type-label-small" style={{ display: 'block' }}>{t(mode.description)}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      }
    />
  )
}

/**
 * WikiScreen.kt:288-293 — the Guide top bar's Info icon button that re-opens HowItWorksDialog
 * (accessible name `tour.title`). Exported for the Guide (SET) port.
 */
export function HowItWorksInfoButton() {
  const t = useT()
  const [open, setOpen] = useState(false)
  return (
    <>
      <IconButton icon="Info" contentDescription={t('tour.title')} onClick={() => setOpen(true)} />
      {open && <HowItWorksDialog onDismiss={() => setOpen(false)} />}
    </>
  )
}

// @android AudioPreflightDialog
export function AudioPreflightDialog({ onProceed, onCancel, meter: meterProp }: { onProceed: () => void; onCancel: () => void; meter?: MicMeter }) {
  const t = useT()
  const platform = useOnboardingPlatform()
  const [meter] = useState<MicMeter>(() => meterProp ?? platform.micMeter())
  const [hasRecordPermission, setHasRecordPermission] = useState(() => meter.hasPermission())
  const [isMetering, setIsMetering] = useState(false)
  const [level, setLevel] = useState(0)
  const [micStatus, setMicStatus] = useState('')
  const peak = useRef(0)
  const metering = useRef(false)

  function stopMeter() {
    metering.current = false
    setIsMetering(false)
    meter.stop()
    if (peak.current >= Coach.MIC_OK_PEAK) setMicStatus(t('preflight.mic_ok'))
    else if (peak.current > 0) setMicStatus(t('preflight.mic_quiet'))
  }

  // DisposableEffect: never leave the microphone open after the dialog goes away.
  useEffect(() => () => { if (metering.current) meter.stop() }, [meter])

  // Poll every 100 ms up to MIC_METER_SECONDS, then stop automatically.
  useEffect(() => {
    if (!isMetering) return
    let waited = 0
    const timer = setInterval(() => {
      waited += 100
      if (!metering.current) { clearInterval(timer); return }
      if (waited >= Coach.MIC_METER_SECONDS * 1000) {
        clearInterval(timer)
        stopMeter()
      }
    }, 100)
    return () => clearInterval(timer)
    // stopMeter reads refs only; the effect restarts per metering run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMetering])

  function micError(message: string) {
    metering.current = false
    setIsMetering(false)
    setMicStatus(t('preflight.mic_error').replace('{err}', message))
  }

  function onTest() {
    if (!hasRecordPermission) {
      void meter.requestPermission().then(setHasRecordPermission, () => setHasRecordPermission(false))
      return
    }
    if (metering.current) {
      stopMeter()
      return
    }
    peak.current = 0
    setLevel(0)
    setMicStatus(t('preflight.listening'))
    metering.current = true
    setIsMetering(true)
    meter.start(
      (rms) => {
        if (!metering.current) return
        setLevel(rms)
        if (rms > peak.current) peak.current = rms
      },
      (message) => micError(message),
    ).catch((error: unknown) => {
      const message = error instanceof Error ? (error.message || error.name) : String(error)
      micError(message)
    })
  }

  return (
    <AlertDialog
      onDismissRequest={onCancel}
      confirmButton={<Button onClick={() => { if (metering.current) stopMeter(); onProceed() }}>{t('preflight.start')}</Button>}
      dismissButton={<TextButton onClick={() => { if (metering.current) stopMeter(); onCancel() }}>{t('preflight.cancel')}</TextButton>}
      title={<span className="onb-dialog-title">{t('preflight.title')}</span>}
      text={
        <div className="onb-dialog-scroll onb-dialog-scroll--preflight">
          <p className="onb-dialog-section type-title-small">{t(Coach.HEADPHONES_TITLE_KEY)}</p>
          <p className="type-body-small onb-preflight__gap">{t(Coach.HEADPHONES_BODY_KEY)}</p>
          <p className="onb-dialog-section type-title-small">{t(Coach.MIC_CHECK_TITLE_KEY)}</p>
          <p className="type-body-small onb-preflight__gap-small">{t(Coach.MIC_CHECK_BODY_KEY)}</p>
          <div className="onb-preflight__meter">
            <OutlinedButton onClick={onTest}>{isMetering ? t('preflight.stop_btn') : t('preflight.test_btn')}</OutlinedButton>
            <LinearProgressIndicator progress={Math.min(1, Math.max(0, level / 3000))} ariaLabel={t('preflight.mic_title')} />
          </div>
          {micStatus !== '' && <p className="onb-preflight__status type-label-small" role="status">{micStatus}</p>}
          <p className="onb-dialog-section type-title-small">{t(Coach.FLOW_TITLE_KEY)}</p>
          <p className="type-body-small">{t(Coach.FLOW_BODY_KEY)}</p>
        </div>
      }
    />
  )
}
