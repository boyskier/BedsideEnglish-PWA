// Port of ui/screens/PostSessionMomentDialogs.kt — the post-session retention moments over
// Feedback: the milestone celebration (with a shareable square card) and the self-dismissing
// "see you tomorrow" toast. Decisions live in the ViewModel (evaluatePostSessionMoments).
import { useEffect, useMemo, useState } from 'react'
import { AlertDialog, Button, IconButton, TextButton } from '@/ui/components'
import { useReducedMotion } from '@/ui/theme/Motion'
import { useT } from '@/i18n'
import { useFlow } from '@/state/useFlow'
import type { MainViewModel } from '@/state/MainViewModel'
import type { Milestone } from '@/domain/analysis/Milestones'
import { TomorrowToast, type ToastContent } from '@/domain/analysis/TomorrowToast'
import './live.css'

/** Web Share API Level 2 with a PNG file; falls back to a download (LIVE_SESSION.md §8). */
export type ShareImage = (png: Blob, fileName: string, chooserTitle: string) => Promise<void>

export const browserShareImage: ShareImage = async (png, fileName, chooserTitle) => {
  const file = typeof File === 'function' ? new File([png], fileName, { type: 'image/png' }) : null
  const nav = globalThis.navigator as Navigator & { canShare?(d: ShareData): boolean }
  if (file != null && nav?.share && nav.canShare?.({ files: [file] })) {
    await nav.share({ files: [file], title: chooserTitle })
    return
  }
  const url = URL.createObjectURL(png)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1_000)
}

function wrapText(text: string, width: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line.length !== 0 && line.length + 1 + word.length > width) { lines.push(line); line = word } else line = line.length === 0 ? word : `${line} ${word}`
  }
  if (line.length !== 0) lines.push(line)
  return lines
}

/** ShareCardImage.renderMilestoneCard as SVG markup (square 1080 card, token colours inlined at render). */
export function milestoneCardSvg(headline: string, sessions: number, minutes: number, streak: number, mastered: number, colors: { bg: string; primary: string; accent: string; onAccent: string; muted: string }, today: string): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const tiles: Array<[number, string, boolean]> = [[sessions, 'total sessions', false], [minutes, 'minutes spoken', false], [streak, 'day streak', true], [mastered, 'mistakes mastered', false]]
  const label = wrapText(headline, 26).map((l, i) => `<text x="108" y="${432 + i * 65}" font-size="46" font-weight="700" fill="${colors.primary}">${esc(l)}</text>`).join('')
  const tileSvg = tiles.map(([value, tl, accent], i) => {
    const x = 108 + i * (200 + 22)
    return `<rect x="${x}" y="680" width="200" height="140" rx="16" fill="${accent ? colors.accent : colors.bg}" stroke="${colors.muted}"/>` +
      `<text x="${x + 100}" y="750" font-size="48" font-weight="700" text-anchor="middle" fill="${accent ? colors.onAccent : colors.primary}">${value}</text>` +
      `<text x="${x + 100}" y="795" font-size="20" text-anchor="middle" fill="${accent ? colors.onAccent : colors.muted}">${esc(tl)}</text>`
  }).join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1080" viewBox="0 0 1080 1080">` +
    `<rect width="1080" height="1080" fill="${colors.bg}"/>` +
    `<text x="108" y="160" font-size="40" font-weight="700" fill="${colors.primary}">Milestone unlocked</text>` +
    `<text x="108" y="210" font-size="24" fill="${colors.muted}">${today}</text>` +
    `<rect x="108" y="300" width="281" height="49" rx="13" fill="${colors.accent}"/>` +
    `<text x="248" y="333" font-size="18" font-weight="700" text-anchor="middle" fill="${colors.onAccent}">MILESTONE</text>` +
    label + tileSvg +
    `<text x="108" y="1000" font-size="22" fill="${colors.muted}">Bedside English</text></svg>`
}

function cssVar(name: string): string {
  try { return getComputedStyle(document.documentElement).getPropertyValue(name).trim() } catch { return '' }
}

async function svgToPng(svg: string): Promise<Blob> {
  const img = new Image()
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  await img.decode()
  const canvas = document.createElement('canvas')
  canvas.width = 1080
  canvas.height = 1080
  canvas.getContext('2d')!.drawImage(img, 0, 0)
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encoding failed'))), 'image/png'))
}

// @android MilestoneDialog
export function MilestoneDialog({ milestones, sessions, minutes, streak, mastered, onDismiss, share = browserShareImage }: {
  milestones: readonly Milestone[]; sessions: number; minutes: number; streak: number; mastered: number; onDismiss: () => void; share?: ShareImage
}) {
  const t = useT()
  const top = milestones.reduce<Milestone | null>((best, m) => (best == null || m.threshold > best.threshold ? m : best), null)
  const headline = top?.label ?? t('milestone.title')
  const svg = useMemo(() => {
    const d = new Date()
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    return milestoneCardSvg(headline, sessions, minutes, streak, mastered, {
      bg: cssVar('--color-surface') || 'white', primary: cssVar('--color-primary') || 'navy', accent: cssVar('--palette-accent-amber') || 'orange',
      onAccent: cssVar('--palette-on-accent-ink') || 'black', muted: cssVar('--color-on-surface-variant') || 'gray',
    }, today)
  }, [headline, sessions, minutes, streak, mastered])
  return (
    <AlertDialog
      onDismissRequest={onDismiss}
      title={<span className="live-extrabold">{'🎉 ' + t('milestone.title')}</span>}
      text={
        <div className="live-milestone">
          <p className="type-title-medium live-bold">{headline}</p>
          {milestones.length > 1 && <p className="type-body-small">{t('milestone.more_this_session').replace('{count}', String(milestones.length - 1))}</p>}
          <img className="live-milestone__card" alt={t('milestone.card_alt')} src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} />
        </div>
      }
      confirmButton={<Button onClick={onDismiss}>{t('common.nice')}</Button>}
      dismissButton={
        <TextButton icon="Share" onClick={() => { void svgToPng(svg).then((png) => share(png, 'milestone_card.png', t('milestone.share_chooser_title')), () => share(new Blob([svg], { type: 'image/png' }), 'milestone_card.png', t('milestone.share_chooser_title'))) }}>
          {t('common.share')}
        </TextButton>
      }
    />
  )
}

// @android TomorrowToastBar
/** Non-modal, self-dismissing (12 s); slides in/out unless reduced motion is on. */
export function TomorrowToastBar({ content, onDismiss }: { content: ToastContent; onDismiss: () => void }) {
  const t = useT()
  const reducedMotion = useReducedMotion()
  const [visible, setVisible] = useState(true)
  useEffect(() => {
    const id = setTimeout(() => { setVisible(false); onDismiss() }, TomorrowToast.AUTO_CLOSE_MS)
    return () => clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content])
  if (!visible) return null
  return (
    <div className="live-toast-host">
      <section className={['live-toast', reducedMotion ? 'live-toast--instant' : 'live-toast--slide'].join(' ')} role="status" data-motion={reducedMotion ? 'instant' : 'slide'}>
        <div className="live-toast__text">
          <p className="type-body-medium live-bold">{content.headline}</p>
          {content.subline != null && <p className="type-body-small live-primary">{content.subline}</p>}
          <p className="type-label-small live-muted">{content.footer}</p>
        </div>
        <IconButton icon="Close" contentDescription={t('checkin.dismiss')} onClick={() => { setVisible(false); onDismiss() }} />
      </section>
    </div>
  )
}

// @android PostSessionMomentHost
export function PostSessionMomentHost({ viewModel, share }: { viewModel: MainViewModel; share?: ShareImage }) {
  const moment = useFlow(viewModel.postSessionMoment)
  if (moment == null) return null
  if (moment.kind === 'MilestoneMoment') {
    return (
      <MilestoneDialog milestones={moment.milestones} sessions={moment.stats.sessions} minutes={moment.stats.minutes}
        streak={moment.stats.streak} mastered={moment.stats.mastered} share={share} onDismiss={() => viewModel.dismissPostSessionMoment()} />
    )
  }
  return <TomorrowToastBar content={moment.content} onDismiss={() => viewModel.dismissPostSessionMoment()} />
}
