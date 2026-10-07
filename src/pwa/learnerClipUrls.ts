// Playable URLs for saved learner clips. Android hands MediaPlayer the File under filesDir; a clip
// here is a blob in IndexedDB, so it is read once and exposed as an object URL. Lookup is
// synchronous for the transcript/feedback rows: a miss starts the read and listeners are told when
// the URL exists. A clip whose audio is gone never resolves (the row keeps "No voice clip").
export type ClipLoader = (relativePath: string) => Promise<{ bytes: Uint8Array; mimeType: string } | null>

export class LearnerClipUrls {
  private readonly urls = new Map<string, string>()
  private readonly loading = new Set<string>()
  private readonly missing = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private version = 0

  constructor(
    private readonly load: ClipLoader,
    private readonly createUrl: (blob: Blob) => string = (blob) => URL.createObjectURL(blob),
    private readonly revokeUrl: (url: string) => void = (url) => URL.revokeObjectURL(url),
  ) {}

  /** The clip's URL if it is ready; otherwise null (and the clip starts loading). */
  resolve(relativePath: string): string | null {
    const ready = this.urls.get(relativePath)
    if (ready != null) return ready
    if (!this.loading.has(relativePath) && !this.missing.has(relativePath)) {
      this.loading.add(relativePath)
      void this.load(relativePath).then((clip) => {
        if (clip == null) this.missing.add(relativePath)
        else this.urls.set(relativePath, this.createUrl(new Blob([new Uint8Array(clip.bytes)], { type: clip.mimeType })))
      }, () => { this.missing.add(relativePath) }).finally(() => {
        this.loading.delete(relativePath)
        this.version++
        for (const listener of [...this.listeners]) listener()
      })
    }
    return null
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Changes whenever a lookup settles (for useSyncExternalStore). */
  snapshot(): number { return this.version }

  /** Forget everything (a restore replaced the clip store; a deleted session freed its clips). */
  clear(): void {
    for (const url of this.urls.values()) this.revokeUrl(url)
    this.urls.clear()
    this.missing.clear()
    this.version++
    for (const listener of [...this.listeners]) listener()
  }
}

let installed: LearnerClipUrls | null = null
export function installLearnerClipUrls(urls: LearnerClipUrls | null): void { installed = urls }
export function learnerClipUrls(): LearnerClipUrls | null { return installed }
