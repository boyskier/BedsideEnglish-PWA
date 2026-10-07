// Port of the Open Book / in-session phrasebook slice of ui/MainViewModel.kt (LIVE_PANELS.md §6,
// VM_OPERATIONS_A.md): the Open Book card and its ladders (L751-L788), the reveal / closing /
// briefing ops (L1719-L1801, L1959-L1965), the per-session setup of both answer sheets
// (L2231-L2327), the pre-visit briefing gate (L2401-L2416, L2787-L2796, L3372-L3374), the advisory
// "must ask" / phrasebook-usage evaluation (L3764-L3811) and the reset at session end
// (L3428-L3436).
//
// State lives here; MainViewModel's LIVEP section exposes it and LiveSessionRuntime calls the
// lifecycle hooks at the points the Kotlin session lifecycle does.
import { JSONObject } from '@/lib/orgjson'
import { ktIsBlank, toIntOrNull } from '@/lib/kt'
import { MutableStateFlow } from '@/state/flow'
import { CoverageEngine, type ObjectiveRule } from '@/domain/analysis/CoverageEngine'
import { coverageEvidence } from '@/domain/analysis/CoverageSignals'
import { EverydayPhrasebook, PhrasebookLevel, type EverydayPhraseCategory, type PhrasebookCard } from '@/domain/analysis/EverydayPhrasebook'
import { ClosingLevel, OpenBookEngine, OpenBookLevel, type OpenBookCard } from '@/domain/analysis/OpenBookEngine'
import type { TranscriptPair } from '@/domain/analysis/SessionMapper'
import { normalizeLanguageCode } from '@/domain/ui/I18n'
import { checklistItem, checklistItemIsMet, type ActiveSessionState, type ChecklistItem } from '@/domain/ui/MainViewModelModels'

type CoverageTrackerArg = Parameters<typeof CoverageEngine.evaluate>[1]

/** Kotlin `CompletableDeferred<Boolean>`: completes once; later `complete` calls return false. */
export class BriefingDecision {
  private settled = false
  private resolve!: (briefed: boolean) => void
  readonly promise: Promise<boolean> = new Promise((resolve) => { this.resolve = resolve })

  complete(briefed: boolean): boolean {
    if (this.settled) return false
    this.settled = true
    this.resolve(briefed)
    return true
  }
}

/** What the controller needs from its owning ViewModel. */
export interface SessionAidsHost {
  readonly _activeSession: MutableStateFlow<ActiveSessionState>
  readonly _phrasebookCard: MutableStateFlow<PhrasebookCard | null>
  readonly _phrasebookLevel: MutableStateFlow<PhrasebookLevel>
  readonly phrasebookEnabled: { readonly value: boolean }
  readonly nativeLanguage: { readonly value: string }
  everydayPhraseBank(): Promise<EverydayPhraseCategory[]>
  recordLearningEvent(eventType: string, details?: Record<string, unknown>): void
}

export interface SessionAidsDeps {
  getSetting(key: string, defaultValue: string): string
  setSetting(key: string, value: string): void
  /** MainViewModel.writePracticeAids: mutate `practice_aids` in the active case snapshot and persist it. */
  writePracticeAids(mutate: (aids: JSONObject) => void): void
  /** Persist the active case snapshot to the draft session row (no-op before the row exists). */
  persistCaseSnapshot(caseJson: string): void
}

/** `practice_aids.<key>` from a saved case snapshot; 0 when absent or unreadable (MainViewModel.kt:1007). */
function practiceAidInt(caseJson: string, key: string): number {
  try {
    return new JSONObject(ktIsBlank(caseJson) ? '{}' : caseJson).optJSONObject('practice_aids')?.optInt(key, 0) ?? 0
  } catch {
    return 0
  }
}

/** MainViewModel.kt:1723 — per-specialty memory key: `open_book_level::<system slug>`. */
export function openBookLevelKey(system: string): string {
  return 'open_book_level::' + system.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
}

export class SessionAidsController {
  // @android MainViewModel.openBookCard
  /** The Open Book card for the running session, or null when this case has no diagnosis to reveal. */
  readonly _openBookCard = new MutableStateFlow<OpenBookCard | null>(null)
  // @android MainViewModel.openBookLevel
  /** How much of the answer sheet the learner has opened in this session. Only ever increases. */
  readonly _openBookLevel = new MutableStateFlow<OpenBookLevel>(OpenBookLevel.HIDDEN)
  // @android MainViewModel.openBookClosingLevel
  /** How much of the closing script is open; independent of the diagnosis ladder. */
  readonly _openBookClosingLevel = new MutableStateFlow<ClosingLevel>(ClosingLevel.HIDDEN)
  // @android MainViewModel.openBookBriefed
  /** True once this session started from a pre-visit briefing rather than cold. */
  readonly _openBookBriefed = new MutableStateFlow(false)
  // @android MainViewModel.openBookBriefingPending
  /** True while session setup waits for the learner's pre-visit choice (voice transport not started). */
  readonly _openBookBriefingPending = new MutableStateFlow(false)
  // @android MainViewModel.openBookPreviousLevel
  /** The level revealed the last time this specialty was practised, or null on the first case in it. */
  readonly _openBookPreviousLevel = new MutableStateFlow<number | null>(null)

  private openBookRules: ObjectiveRule[] = []
  private phrasebookRules: ObjectiveRule[] = []
  private openBookBriefingDecision: BriefingDecision | null = null
  /** Guards the asynchronous phrase-bank load against a session that was replaced or ended meanwhile. */
  private sessionToken = 0

  constructor(private readonly vm: SessionAidsHost, private readonly deps: SessionAidsDeps) {}

  // ── session start (MainViewModel.kt startSessionInternal) ───────────────────────────────────────

  /**
   * L2231-L2327: release a superseded pre-visit gate, then build this session's answer sheets.
   * Open Book (encounter only) is pure JSON parsing; a resumed snapshot restores its levels from
   * `practice_aids`. The everyday phrasebook needs the shared function bank, which is an
   * asynchronous asset read in the PWA, so its card, level, rules and the durable session snapshot
   * land as soon as the bank is available (still owned by the same session).
   */
  beginSession(mode: string, caseName: string, caseJson: string): void {
    this.releaseBriefingGate()
    const token = ++this.sessionToken

    const openBook = OpenBookEngine.isSupportedMode(mode) ? OpenBookEngine.cardFor(caseJson) : null
    this._openBookCard.value = openBook
    this._openBookLevel.value = OpenBookLevel.of(openBook != null ? practiceAidInt(caseJson, 'sections_revealed') : 0)
    this._openBookClosingLevel.value = ClosingLevel.of(openBook != null ? practiceAidInt(caseJson, 'closing_revealed') : 0)
    this._openBookBriefed.value = openBook != null && (() => {
      try {
        return new JSONObject(ktIsBlank(caseJson) ? '{}' : caseJson).optJSONObject('practice_aids')?.optBoolean('briefed', false) === true
      } catch { return false }
    })()
    this.openBookRules = openBook != null ? OpenBookEngine.rulesFor(openBook) : []
    let previous: number | null = null
    if (openBook != null) {
      let system = ''
      try { system = new JSONObject(caseJson).optString('system', '') } catch { system = '' }
      if (!ktIsBlank(system)) {
        const stored = toIntOrNull(this.deps.getSetting(openBookLevelKey(system), '0'))
        if (stored != null && stored > 0) previous = stored
      }
    }
    this._openBookPreviousLevel.value = previous

    // Mutually exclusive with Open Book by mode, so a session never carries two answer sheets.
    this.vm._phrasebookCard.value = null
    this.vm._phrasebookLevel.value = PhrasebookLevel.HIDDEN
    this.phrasebookRules = []
    if (!this.vm.phrasebookEnabled.value || !EverydayPhrasebook.isSupportedMode(mode)) return
    const language = normalizeLanguageCode(this.vm.nativeLanguage.value)
    void this.vm.everydayPhraseBank().then((bank) => {
      const current = this.vm._activeSession.value
      if (this.sessionToken !== token || !current.isActive || !this.vm.phrasebookEnabled.value) return
      const phrasebook = EverydayPhrasebook.cardFor(current.caseJson, bank, language, caseName)
      this.vm._phrasebookCard.value = phrasebook
      this.vm._phrasebookLevel.value = PhrasebookLevel.of(phrasebook != null ? practiceAidInt(current.caseJson, 'phrasebook_revealed') : 0)
      this.phrasebookRules = phrasebook != null ? EverydayPhrasebook.rulesFor(phrasebook) : []
      // The concrete, language-resolved offer is session data: persist it inside the case snapshot.
      const withSnapshot = EverydayPhrasebook.withSessionSnapshot(current.caseJson, phrasebook)
      if (withSnapshot !== current.caseJson) {
        this.vm._activeSession.value = { ...current, caseJson: withSnapshot }
        this.deps.persistCaseSnapshot(withSnapshot)
      }
    }).catch(() => { /* the scaffold must never take the session down with it */ })
  }

  /**
   * L2401-L2416: the pre-visit dialog is part of session setup. Returns the decision the setup
   * coroutine must await before it starts the voice transport, or null when no gate applies
   * (no card, already briefed, or a demo/mock backend that never opens a real microphone).
   */
  gateBriefing(normalizedVoiceBackend: string, hasSeedTranscript = false): BriefingDecision | null {
    const gated = OpenBookEngine.shouldGateBriefing(
      this._openBookCard.value != null,
      this._openBookBriefed.value,
      hasSeedTranscript,
      normalizedVoiceBackend !== 'demo' && normalizedVoiceBackend !== 'mock',
    )
    if (!gated) return null
    const decision = new BriefingDecision()
    this.openBookBriefingDecision = decision
    this._openBookBriefingPending.value = true
    return decision
  }

  /** L2793-L2796 / L2812-L2815: the setup coroutine is past (or failed at) its own gate. */
  settleBriefing(decision: BriefingDecision | null): void {
    if (decision != null && this.openBookBriefingDecision === decision) {
      this.openBookBriefingDecision = null
      this._openBookBriefingPending.value = false
    }
  }

  /** L2233-L2235 / L3372-L3374: release a session start still waiting at its pre-visit gate. */
  releaseBriefingGate(): void {
    this.openBookBriefingDecision?.complete(false)
    this.openBookBriefingDecision = null
    this._openBookBriefingPending.value = false
  }

  /** L3428-L3436 (cancelSession): no answer sheet outlives its session. */
  endSession(): void {
    this.sessionToken++
    this.releaseBriefingGate()
    this.openBookRules = []
    this._openBookCard.value = null
    this._openBookLevel.value = OpenBookLevel.HIDDEN
    this._openBookClosingLevel.value = ClosingLevel.HIDDEN
    this._openBookBriefed.value = false
    this._openBookPreviousLevel.value = null
    this.phrasebookRules = []
    this.vm._phrasebookCard.value = null
    this.vm._phrasebookLevel.value = PhrasebookLevel.HIDDEN
  }

  // ── advisory coverage (MainViewModel.kt:3764-3811, 3819-3825) ───────────────────────────────────

  /** True when either answer sheet has rows to tick (updateChecklistCoverage's early-return guard). */
  hasRules(): boolean {
    return this.openBookRules.length > 0 || this.activePhrasebookRules().length > 0
  }

  /** `updatePhrasebookEnabled(false)` drops the card mid-session; its rules go with it. */
  private activePhrasebookRules(): ObjectiveRule[] {
    return this.vm._phrasebookCard.value == null ? [] : this.phrasebookRules
  }

  private evaluateRules(rules: readonly ObjectiveRule[], tracker: CoverageTrackerArg, transcript: readonly TranscriptPair[]): ChecklistItem[] {
    if (rules.length === 0) return []
    const evidence = CoverageEngine.evaluate(rules, tracker, transcript)
    return rules.map((rule) => checklistItem({ objective: rule.objective, evidence: evidence.get(rule.objective) ?? coverageEvidence() }))
  }

  /**
   * The Open Book "must ask" rows (sharing the encounter's coverage tracker, never hand-correctable)
   * and the phrasebook's "you actually said that one" ticks (no tracker), plus the case snapshot
   * with the used expressions recorded.
   */
  evaluate(transcript: readonly TranscriptPair[], tracker: CoverageTrackerArg, caseJson: string): {
    openBookChecklist: ChecklistItem[]; phrasebookUsage: ChecklistItem[]; caseJson: string
  } {
    const openBookChecklist = this.evaluateRules(this.openBookRules, tracker, transcript)
    const phrasebookUsage = this.evaluateRules(this.activePhrasebookRules(), null, transcript)
    return {
      openBookChecklist,
      phrasebookUsage,
      caseJson: EverydayPhrasebook.withSessionUsage(caseJson, phrasebookUsage.filter((it) => checklistItemIsMet(it)).map((it) => it.objective)),
    }
  }

  // ── Open Book ops ───────────────────────────────────────────────────────────────────────────────

  // @android MainViewModel.revealOpenBook
  /**
   * Open one more level of the answer sheet. Levels only ever go up; ignored without an active
   * session. Written into the case snapshot as `practice_aids` and remembered per specialty as the
   * level this session used (not a lifetime high-water mark).
   */
  revealOpenBook(level: OpenBookLevel): void {
    const state = this.vm._activeSession.value
    if (!state.isActive) return
    if (level.step <= this._openBookLevel.value.step) return
    this._openBookLevel.value = level

    this.vm.recordLearningEvent('open_book_reveal', { level: level.step, name: level.name })
    this.deps.writePracticeAids((aids) => {
      aids.put('open_book', true)
      aids.put('sections_revealed', level.step)
    })

    let system = ''
    try { system = new JSONObject(state.caseJson).optString('system', '') } catch { system = '' }
    if (!ktIsBlank(system)) {
      const key = openBookLevelKey(system)
      const previous = toIntOrNull(this.deps.getSetting(key, '0')) ?? 0
      this.deps.setSetting(key, String(OpenBookEngine.rememberedLevelAfterReveal(previous, level.step)))
    }
  }

  // @android MainViewModel.revealOpenBookClosing
  /** Open one more step of the closing script; never touches the diagnosis ladder or the specialty memory. */
  revealOpenBookClosing(level: ClosingLevel): void {
    if (!this.vm._activeSession.value.isActive) return
    if (level.step <= this._openBookClosingLevel.value.step) return
    this._openBookClosingLevel.value = level

    this.vm.recordLearningEvent('open_book_closing_reveal', { level: level.step, name: level.name })
    this.deps.writePracticeAids((aids) => {
      aids.put('open_book', true)
      aids.put('closing_revealed', level.step)
    })
  }

  // @android MainViewModel.applyOpenBookBriefing
  /** Start this encounter briefed. Independent of `openBookLevel` and of the specialty memory. */
  applyOpenBookBriefing(): void {
    if (!this.vm._activeSession.value.isActive) return
    if (this._openBookCard.value == null) return
    this._openBookBriefed.value = true
    this.vm.recordLearningEvent('open_book_briefing', { mode: 'pre_visit' })
    this.deps.writePracticeAids((aids) => { aids.put('briefed', true) })
  }

  // @android MainViewModel.resolveOpenBookBriefing
  /** Resolve the pre-visit gate. The waiting session setup applies the aid before voice starts. */
  resolveOpenBookBriefing(briefed: boolean): void {
    const decision = this.openBookBriefingDecision
    if (decision == null) return
    if (decision.complete(briefed)) this._openBookBriefingPending.value = false
  }
}
