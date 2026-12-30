// Browser side of `startGated` (SHELL_NAVIGATION.md §8 "Permissions"). iOS Safari has no
// microphone pre-check, so the permission is cached from `navigator.permissions` where it exists
// and from the last getUserMedia outcome; the request itself starts synchronously inside the
// user gesture that triggered the session start. Notification permission is asked only for an
// installed (standalone) PWA and never awaited.
import type { SessionStartPlatform } from '@/app/shell/ShellController'
import { buildMicConstraints } from './liveSessionPlatform'

export function browserSessionStartPlatform(openMicrophoneHelp: () => void, win: Window = window): SessionStartPlatform {
  let granted = false
  const nav = win.navigator
  try {
    void nav.permissions?.query({ name: 'microphone' as PermissionName }).then((status) => {
      granted = status.state === 'granted'
      status.onchange = () => { granted = status.state === 'granted' }
    }, () => {})
  } catch { /* unsupported: stays false until a grant is observed */ }

  const standalone = () =>
    win.matchMedia?.('(display-mode: standalone)').matches === true ||
    (nav as Navigator & { standalone?: boolean }).standalone === true

  return {
    hasMicrophonePermission: () => granted,
    requestMicrophone() {
      if (!nav.mediaDevices?.getUserMedia) return Promise.resolve(false)
      return nav.mediaDevices.getUserMedia(buildMicConstraints(false))
        .catch(() => nav.mediaDevices.getUserMedia({ audio: true }))
        .then((stream) => {
          stream.getTracks().forEach((t) => t.stop())
          granted = true
          return true
        }, () => false)
    },
    requestNotificationPermissionIfNeeded() {
      try {
        if (typeof Notification === 'undefined' || !standalone()) return
        if (Notification.permission === 'default') void Notification.requestPermission().catch(() => {})
      } catch { /* display-only permission */ }
    },
    openMicrophoneSettings: openMicrophoneHelp,
  }
}
