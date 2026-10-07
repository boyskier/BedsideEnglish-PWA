// Browser capabilities of the History / Import / Cost screens (HISTORY_IMPORT_COST.md §8 "Web/iOS
// adaptation"), injectable so tests can observe shares, downloads and external links. Nothing here
// decides History behaviour; it only carries it out.
import { createContext, useContext } from 'react'
import { SHARE_CARD_SIZE_PX, type ShareCardCanvas } from '@/domain/export/ShareCardImage'
import { browserShareCardPlatform } from '@/pwa/shareCard'

/** One share hand-off (Android ACTION_SEND + chooser → navigator.share / download fallback). */
export interface HistoryShare {
  /** The chooser title ("Share Practice Session", "Export DOCX"). */
  title: string
  text?: string
  files?: File[]
}

export interface HistoryPlatform {
  /** BuildConfig.NURSING_TRACK_ENABLED (release default false): gates the "Nursing" chip. */
  nursingTrackEnabled: boolean
  /** Draw a 1080×1080 card and encode it as a PNG file; throws when rendering fails. */
  renderPng(draw: (canvas: ShareCardCanvas) => void, fileName: string): Promise<File>
  /** navigator.share({files, text}) when the browser can share them, else text, else download/copy. */
  share(data: HistoryShare): Promise<void>
  /** Open a URL in a new browsing context (`target=_blank`, `rel=noopener`). */
  openExternal(url: string): void
  /** Read a user-picked text file for Import (UX-PLAT-018: paste + file upload on iOS). */
  readTextFile(file: File): Promise<string>
}

function isAbort(e: unknown): boolean {
  return e instanceof DOMException && e.name === 'AbortError'
}

export const browserHistoryPlatform: HistoryPlatform = {
  nursingTrackEnabled: String(import.meta.env?.VITE_NURSING_TRACK_ENABLED ?? '') === 'true',
  async renderPng(draw, fileName) {
    const { context, toPngBlob } = browserShareCardPlatform.createCanvas(SHARE_CARD_SIZE_PX)
    draw(context)
    return new File([await toPngBlob()], fileName, { type: 'image/png' })
  },
  async share({ title, text, files }) {
    const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean }
    try {
      if (files && files.length > 0 && nav.share && nav.canShare?.({ files })) {
        await nav.share({ title, text, files })
        return
      }
      if (text != null && nav.share) {
        await nav.share({ title, text })
        if (!files || files.length === 0) return
      }
    } catch (e) {
      if (isAbort(e)) return
    }
    if (files && files.length > 0) {
      for (const file of files) browserShareCardPlatform.download(file)
    } else if (text != null) {
      await navigator.clipboard?.writeText(text)
    }
  },
  openExternal(url) { window.open(url, '_blank', 'noopener') },
  readTextFile: (file) => file.text(),
}

const Ctx = createContext<HistoryPlatform>(browserHistoryPlatform)
export const HistoryPlatformProvider = Ctx.Provider
export function useHistoryPlatform(): HistoryPlatform { return useContext(Ctx) }
