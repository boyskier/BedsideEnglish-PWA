// Port of ui/StationChime.kt (added in 35e55aa/bdd5005). The short tone a timed station plays at
// its announcements (Korean CPX: two minutes left, time up). Best effort: a device without a tone
// generator just shows the on-screen banner.
//
// Android's ToneGenerator(STREAM_NOTIFICATION, 80) / TONE_PROP_BEEP is an Android-only API, so the
// tone source is injected (`StationChime.install`). The sequencing (beep 250 ms, optional second
// beep after 400 ms, 400 ms tail, always release) and the swallow-every-failure contract are the
// ported logic. Kotlin launches on its own scope and returns immediately; `play` likewise returns
// at once and exposes the running job as a Promise that never rejects.

/** The Android ToneGenerator surface StationChime uses. */
export interface StationTone {
  /** `startTone(ToneGenerator.TONE_PROP_BEEP, durationMs)` */
  startTone(tone: 'TONE_PROP_BEEP', durationMs: number): void
  release(): void
}

export interface StationChimeDeps {
  /** `ToneGenerator(AudioManager.STREAM_NOTIFICATION, volume)`; may throw when no tone source exists. */
  createTone(stream: 'STREAM_NOTIFICATION', volume: number): StationTone
  /** kotlinx.coroutines `delay`. */
  delay(ms: number): Promise<void>
}

let deps: StationChimeDeps | null = null

export const StationChime = {
  /** Wire the platform tone source (a Web Audio implementation in the app shell, a fake in tests). */
  install(d: StationChimeDeps | null): void {
    deps = d
  },

  play(double: boolean): Promise<void> {
    const d = deps
    const job = (async () => {
      // runCatching { ... }: every failure (no tone source, playback error) is swallowed.
      try {
        if (d == null) throw new Error('StationChime: no tone source installed')
        const tone = d.createTone('STREAM_NOTIFICATION', 80)
        try {
          tone.startTone('TONE_PROP_BEEP', 250)
          if (double) {
            await d.delay(400)
            tone.startTone('TONE_PROP_BEEP', 250)
          }
          await d.delay(400)
        } finally {
          tone.release()
        }
      } catch {
        // best effort
      }
    })()
    return job
  },
}
