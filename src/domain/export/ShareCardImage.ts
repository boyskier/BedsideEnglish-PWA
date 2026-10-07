// Port of export/ShareCardImage.kt (app/export/share_card_image.py): de-identified progress cards
// drawn as 1080x1080 PNGs. Android draws on android.graphics.Canvas; the port draws on any
// CanvasRenderingContext2D-shaped surface (an HTMLCanvasElement's 2d context in the browser, a
// recording fake in node tests). Same privacy contract as ShareReport: counters and scores only.
//
// Coordinates mirror the Python 0..1 axes fractions (origin bottom-left, y up); `px`/`pxY` convert
// to pixels, flipping Y for the top-left canvas. Ported: the weekly card (Home's Confidence card,
// HOME.md §9 ProgressCards) and the per-session card (History "Share Card", HISTORY_IMPORT_COST.md
// §3); the milestone card belongs to the LIVE port.

import { jFormat } from '@/lib/kt'
import { JSONObject } from '@/lib/orgjson'
import { ScoreDomains } from '@/domain/analysis/ScoreDomains'
import { type AnyMap, mapGet } from '@/domain/analysis/SessionMapper'
import { formatOffsetDate, localDateString, parseOffsetDateTime } from './JavaTime'

export const SHARE_CARD_SIZE_PX = 1080

/** The subset of CanvasRenderingContext2D the cards use. */
export interface ShareCardCanvas {
  fillStyle: string | CanvasGradient | CanvasPattern
  font: string
  textAlign: CanvasTextAlign
  textBaseline: CanvasTextBaseline
  fillRect(x: number, y: number, w: number, h: number): void
  beginPath(): void
  roundRect(x: number, y: number, w: number, h: number, radii?: number): void
  fill(): void
  fillText(text: string, x: number, y: number): void
}

/**
 * app/brand.py PALETTE, as the PNG artifact draws it. These are export colors, not UI roles:
 * each hex is the matching design/tokens.css palette value; brand.py's `success` green has no
 * token and is written as its rgb() equivalent.
 */
const P = {
  primary: '#1E40AF',
  primaryDark: '#1E3A8A',
  primaryBright: '#2563EB',
  accent: '#F59E0B',
  success: 'rgb(4, 120, 87)',
  bg: '#F9FAFB',
  surface: '#FFFFFF',
  text: '#111827',
  textMuted: '#6B7280',
  textSubtle: '#9CA3AF',
} as const

const px = (frac: number): number => frac * SHARE_CARD_SIZE_PX
const pxY = (frac: number): number => (1 - frac) * SHARE_CARD_SIZE_PX

function setText(c: ShareCardCanvas, size: number, color: string, bold = false, align: CanvasTextAlign = 'left'): void {
  c.fillStyle = color
  c.font = `${bold ? 'bold ' : ''}${size}px sans-serif`
  c.textAlign = align
  c.textBaseline = 'alphabetic'
}

/** Text vertically centered on cy (matplotlib va="center"). */
function drawVCentered(c: ShareCardCanvas, text: string, cx: number, cy: number): void {
  c.textBaseline = 'middle'
  c.fillText(text, cx, cy)
  c.textBaseline = 'alphabetic'
}

function rounded(c: ShareCardCanvas, x: number, y: number, w: number, h: number, color: string, radiusFrac = 0.02): void {
  c.fillStyle = color
  c.beginPath()
  c.roundRect(px(x), pxY(y + h), px(w), px(h), px(radiusFrac))
  c.fill()
}

function background(c: ShareCardCanvas, title: string, subtitle: string): void {
  c.fillStyle = P.primaryDark
  c.fillRect(0, 0, SHARE_CARD_SIZE_PX, SHARE_CARD_SIZE_PX)
  rounded(c, 0.05, 0.05, 0.90, 0.90, P.surface, 0.025)
  setText(c, 24, P.primary, true)
  c.fillText('Bedside English', px(0.10), pxY(0.885))
  setText(c, 46, P.text, true)
  c.fillText(title, px(0.10), pxY(0.83))
  setText(c, 20, P.textMuted)
  c.fillText(subtitle, px(0.10), pxY(0.785))
}

function statTile(c: ShareCardCanvas, x: number, y: number, w: number, h: number, value: string, label: string, accent = false): void {
  rounded(c, x, y, w, h, P.bg, 0.015)
  c.fillStyle = accent ? P.accent : P.primaryBright
  c.fillRect(px(x + 0.015), pxY(y + h - 0.006), px(0.05), px(0.006))
  setText(c, 46, P.text, true, 'center')
  drawVCentered(c, value, px(x + w / 2), pxY(y + h * 0.56))
  setText(c, 18, P.textMuted, false, 'center')
  drawVCentered(c, label, px(x + w / 2), pxY(y + h * 0.22))
}

function footer(c: ShareCardCanvas, note = '', context = 'general'): void {
  if (note.length > 0) {
    setText(c, 18, P.success, true)
    c.fillText(note, px(0.10), pxY(0.155))
  }
  const privacy = context === 'clinical' ? 'No patient-identifying details or transcript included.'
    : context === 'everyday' ? 'No personal conversation details or transcript included.'
      : 'No transcript or identifying details included.'
  const product = context === 'clinical' ? 'Free · private · AI clinical English practice'
    : context === 'everyday' ? 'Free · private · AI real-life English practice'
      : 'Free · private · AI speaking practice'
  setText(c, 15, P.textSubtle)
  c.fillText(privacy, px(0.10), pxY(0.115))
  setText(c, 17, P.textMuted)
  c.fillText(product, px(0.10), pxY(0.085))
}

/** ShareCardImage.kt fmt: "—" for null, an integer when whole, else one decimal (US locale). */
export function shareCardFmt(value: number | null, suffix = ''): string {
  if (value == null) return '—'
  return value === Math.floor(value) ? `${Math.trunc(value)}${suffix}` : `${jFormat('%.1f', value)}${suffix}`
}

/** Java Math.round(double). */
const javaRound = (x: number): number => Math.floor(x + 0.5)

/** ShareCardImage.kt analysisOf — the stored analysis JSON of a session map. */
function analysisOf(session: AnyMap): JSONObject {
  const raw = mapGet(session, 'raw_claude_response')
  if (raw instanceof JSONObject) return raw
  if (typeof raw === 'string') {
    try { return new JSONObject(raw) } catch { return new JSONObject() }
  }
  return new JSONObject()
}

/** ShareCardImage.kt avgScore — mean of the numeric overall_scores, rounded to one decimal. */
function avgScore(scores: JSONObject): number | null {
  const vals: number[] = []
  for (const key of scores.keys()) {
    const v = scores.opt(key)
    const d = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null
    if (d != null) vals.push(d)
  }
  return vals.length > 0 ? javaRound(vals.reduce((a, b) => a + b, 0) / vals.length * 10) / 10.0 : null
}

/** `replace("_", " ").split(" ").joinToString(" ") { it.replaceFirstChar(uppercase) }` */
function titleCaseMode(mode: string): string {
  return mode.replaceAll('_', ' ').split(' ').map((w) => (w.length > 0 ? w[0].toUpperCase() + w.slice(1) : w)).join(' ')
}

export interface WeeklyCardInput {
  sessionCount: number
  totalSpeakingMinutes: number
  avgWpm: number | null
  streak: number
  avgFillerRate: number | null
  mastered: number
  active: number
}

export const ShareCardImage = {
  /** ShareCardImage.kt renderSessionCard — one session's de-identified result card (`nowMs`: date fallback). */
  renderSessionCard(c: ShareCardCanvas, session: AnyMap, nowMs: number = Date.now()): void {
    const analysis = analysisOf(session)
    const scores = analysis.optJSONObject('overall_scores') ?? new JSONObject()
    const avg = avgScore(scores)
    const fluency = analysis.optJSONObject('fluency_metrics') ?? new JSONObject()
    const intel = analysis.optJSONObject('intelligibility') ?? new JSONObject()
    const correctionsCount = analysis.optJSONArray('corrections')?.length() ?? 0

    const createdRaw = mapGet(session, 'created_at')
    const createdAtRaw = createdRaw == null ? '' : String(createdRaw)
    let created: string
    try {
      created = formatOffsetDate(parseOffsetDateTime(createdAtRaw))
    } catch {
      created = createdAtRaw.slice(0, 10) || localDateString(nowMs)
    }
    const modeRaw = mapGet(session, 'mode')
    const mode = titleCaseMode(modeRaw == null ? 'practice' : String(modeRaw))

    background(c, `${mode} session`, created)

    if (avg != null) {
      setText(c, 118, P.primary, true)
      c.fillText(jFormat('%.1f', avg), px(0.10), pxY(0.63))
      setText(c, 35, P.textSubtle)
      c.fillText('/ 10', px(0.335), pxY(0.605))
      setText(c, 18, P.textMuted)
      c.fillText('average practice score (AI-estimated feedback)', px(0.10), pxY(0.545))
    } else {
      setText(c, 54, P.primary, true)
      c.fillText('Practice complete', px(0.10), pxY(0.61))
    }

    const wpm = fluency.has('wpm') && !fluency.isNull('wpm') ? fluency.optDouble('wpm') : null
    const fillerDensity = fluency.has('filler_density') && !fluency.isNull('filler_density') ? fluency.optDouble('filler_density') : null
    const gradeRaw = intel.optString('grade', '—')
    const grade = gradeRaw.length === 0 ? '—' : gradeRaw
    const tiles: Array<[string, string, boolean]> = [
      [shareCardFmt(wpm), 'words / min', false],
      [shareCardFmt(fillerDensity, '%'), 'filler rate', false],
      [grade, 'communication clarity', false],
      [shareCardFmt(correctionsCount), 'corrections saved', true],
    ]
    const gx = 0.10, gy = 0.345, gw = 0.185, gh = 0.13, gap = 0.02
    tiles.forEach(([value, label, accent], i) => statTile(c, gx + i * (gw + gap), gy, gw, gh, value, label, accent))

    footer(c, '', ScoreDomains.isEverydaySession(session) ? 'everyday' : 'clinical')
  },

  /** ShareCardImage.kt renderWeeklyCard; `today` = LocalDate.now() ("yyyy-MM-dd"). */
  renderWeeklyCard(c: ShareCardCanvas, input: WeeklyCardInput, today: string): void {
    background(c, 'My week of clinical English', `Week ending ${today}`)
    const tiles: Array<[string, string, boolean]> = [
      [shareCardFmt(input.sessionCount), 'practice sessions', false],
      [shareCardFmt(javaRound(input.totalSpeakingMinutes)), 'minutes speaking', false],
      [shareCardFmt(input.avgWpm), 'avg words / min', false],
      [shareCardFmt(input.streak > 0 ? input.streak : null), 'day streak', true],
    ]
    const gx = 0.10, gy = 0.545, gw = 0.385, gh = 0.145, gap = 0.03
    tiles.forEach(([value, label, accent], i) => {
      const col = i % 2, row = Math.trunc(i / 2)
      statTile(c, gx + col * (gw + gap), gy - row * (gh + gap), gw, gh, value, label, accent)
    })
    const extra: string[] = []
    if (input.avgFillerRate != null) extra.push(`Hesitation (filler) rate: ${shareCardFmt(input.avgFillerRate, '%')}`)
    if (input.mastered !== 0) extra.push(`Errors graduated: ${shareCardFmt(input.mastered)}`)
    if (input.active !== 0) extra.push(`Errors still training: ${shareCardFmt(input.active)}`)
    if (extra.length > 0) {
      setText(c, 18, P.textMuted)
      c.fillText(extra.join('   ·   '), px(0.10), pxY(0.295))
    }
    const note = input.mastered !== 0 ? `${input.mastered} mistake${input.mastered !== 1 ? 's' : ''} mastered this week!` : ''
    footer(c, note)
  },
}
