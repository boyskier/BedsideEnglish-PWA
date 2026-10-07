// Web replacement for PostSessionMomentDialogs.kt `shareBitmapCard` (FileProvider + ACTION_SEND
// chooser). HOME.md §8 Share: `navigator.share({ files: [png], title })` when the browser can share
// files, otherwise a download of the same PNG.
import { SHARE_CARD_SIZE_PX, type ShareCardCanvas } from '@/domain/export/ShareCardImage'

export interface ShareCardPlatform {
  /** A fresh 1080x1080 drawing surface and a way to encode it as PNG bytes. */
  createCanvas(size: number): { context: ShareCardCanvas; toPngBlob(): Promise<Blob> }
  canShareFiles(files: File[]): boolean
  share(data: { files: File[]; title: string }): Promise<void>
  download(file: File): void
}

export const browserShareCardPlatform: ShareCardPlatform = {
  createCanvas(size) {
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas 2D is unavailable')
    return {
      context,
      toPngBlob: () => new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encoding failed'))), 'image/png')
      }),
    }
  },
  canShareFiles(files) {
    try { return typeof navigator.canShare === 'function' && navigator.canShare({ files }) } catch { return false }
  },
  share(data) { return navigator.share(data) },
  download(file) {
    const url = URL.createObjectURL(file)
    const a = document.createElement('a')
    a.href = url
    a.download = file.name
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 0)
  },
}

/** Returns how the card left the app: the share sheet, or a download fallback. */
export async function shareBitmapCard(
  draw: (canvas: ShareCardCanvas) => void,
  fileName: string,
  chooserTitle: string,
  platform: ShareCardPlatform = browserShareCardPlatform,
): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const { context, toPngBlob } = platform.createCanvas(SHARE_CARD_SIZE_PX)
  draw(context)
  const file = new File([await toPngBlob()], fileName, { type: 'image/png' })
  if (platform.canShareFiles([file])) {
    try {
      await platform.share({ files: [file], title: chooserTitle })
      return 'shared'
    } catch (e) {
      // The learner closing the share sheet is not an error (AbortError).
      if (e instanceof DOMException && e.name === 'AbortError') return 'cancelled'
      throw e
    }
  }
  platform.download(file)
  return 'downloaded'
}
