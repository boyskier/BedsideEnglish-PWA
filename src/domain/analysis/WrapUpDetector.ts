// Port of analysis/WrapUpDetector.kt (Android HEAD fbb2da4e; unchanged since a39adacf).
// Deterministic "good time to wrap up" detector for standard patient encounters.

export interface WrapUpSignals {
  /** Learner (doctor) turns taken so far this session. */
  readonly doctorTurns: number
  /** Wall-clock seconds since the session started (Kotlin Long). */
  readonly elapsedSeconds: number
  /** Interview phases the deterministic tracker considers complete (0..[phasesTotal]). */
  readonly phasesComplete: number
  /** Total interview phases the tracker knows about (5 for the standard history). */
  readonly phasesTotal: number
  /** Consecutive learner turns that surfaced no new checklist coverage (running-dry signal). */
  readonly turnsSinceNewCoverage: number
}

export const WrapUpPolicy = {
  /** Below this many learner turns the encounter is too young to ever suggest closing. */
  MIN_DOCTOR_TURNS: 6,
  /** Fraction of interview phases that must be complete before closure is on the table. */
  CORE_PHASES_FRACTION: 0.6,
  /** Learner turns with no new coverage that read as "they've run out of ground to cover". */
  STAGNATION_TURNS: 3,
  /** An encounter this long is a reasonable full visit even if the learner keeps finding ground. */
  LONG_ENCOUNTER_SECONDS: 240,

  /** True once the core interview is substantially covered AND the learner is winding down or the visit ran long. */
  shouldSuggestWrapUp(s: WrapUpSignals): boolean {
    if (s.doctorTurns < WrapUpPolicy.MIN_DOCTOR_TURNS) return false
    // Kotlin: phasesComplete.toDouble() / phasesTotal — a Double division.
    const coreCovered = s.phasesTotal > 0 &&
      s.phasesComplete / s.phasesTotal >= WrapUpPolicy.CORE_PHASES_FRACTION
    if (!coreCovered) return false
    return s.turnsSinceNewCoverage >= WrapUpPolicy.STAGNATION_TURNS ||
      s.elapsedSeconds >= WrapUpPolicy.LONG_ENCOUNTER_SECONDS
  },
}

/** One-shot latch around [WrapUpPolicy]: [observe] returns true exactly once. */
export class WrapUpDetector {
  private _hasFired = false
  get hasFired(): boolean { return this._hasFired }

  observe(signals: WrapUpSignals): boolean {
    if (this._hasFired) return false
    if (WrapUpPolicy.shouldSuggestWrapUp(signals)) {
      this._hasFired = true
      return true
    }
    return false
  }
}
