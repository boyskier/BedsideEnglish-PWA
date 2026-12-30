// Port of db/AppDao.kt (Room DAO) onto IndexedDB (src/data/db.ts).
//
// Translation rule for every query: visit rows in the order SQLite scans them (rowid order, or
// the index order the SQLite planner picks — see per-method notes), filter with the SQL predicate
// (BINARY text comparison, ASCII-only LOWER/LIKE, NULL semantics), stable-sort by ORDER BY, then
// apply LIMIT (negative = unbounded). Writes follow Room's conflict strategy:
//  - @Insert (ABORT) -> IDB add(): a duplicate key rejects with a ConstraintError.
//  - @Insert(onConflict = REPLACE) -> put(); a TEXT-keyed row gets a new hidden rowid (moves last).
//  - @Update -> replace the row only if its primary key exists (no-op otherwise).
//  - `UPDATE ... WHERE id = :id` -> read-modify-write of that row inside one transaction.
// Room autoGenerate primary keys treat 0 as "unset": such records are inserted without an id and
// IndexedDB's key generator assigns one (never reused, like SQLite AUTOINCREMENT).
//
// Flow-returning Room queries return a Flow<T> (below): it runs the query when subscribed and
// again after any committed transaction that changed one of its tables (Room InvalidationTracker).
import {
  ALL_STORES, InvalidationTracker, openTransaction, ROWID_FIELD, ROWID_INDEX, Tables, promisifyRequest, transactionDone,
  type Unsubscribe,
} from './db'
import {
  compareSqlValues, sqliteAvg, sqliteLikePrefix, sqliteLimit, sqliteLower, sqliteMax2, sqliteOrderBy, sqliteSum,
  textGe, textLe, textLt,
} from './sqlite'
import type {
  ApiUsageEventEntity, AppLogEntity, DebriefCommitmentEntity, ErrorItemEntity, ListeningAttemptEntity,
  ListeningValidationSummary, SessionCostSample, SessionEntity, SettingEntity,
} from '@/domain/db/Entities'

/** Mirrors queries.py's get_commitment_stats() row shape (AppDao.kt:398). */
export interface CommitmentStatusCount {
  status: string
  cnt: number
}

/** Cold, re-running query stream — the Room `Flow<T>` replacement. */
export interface Flow<T> {
  /**
   * Runs the query now and again after every committed write to one of its tables; emits the
   * newest result (a result made stale by a later write is dropped, like a conflated collector).
   * Returns the cancel function.
   */
  subscribe(collector: (value: T) => void, onError?: (error: unknown) => void): Unsubscribe
  /** One-shot read (Kotlin `flow.first()`). */
  first(): Promise<T>
}

export class QueryFlow<T> implements Flow<T> {
  constructor(
    private readonly tracker: InvalidationTracker,
    private readonly tables: readonly string[],
    private readonly query: () => Promise<T>,
  ) {}

  first(): Promise<T> { return this.query() }

  subscribe(collector: (value: T) => void, onError: (error: unknown) => void = (e) => console.error(e)): Unsubscribe {
    let active = true
    let running = false
    let dirty = false
    const run = async (): Promise<void> => {
      if (running) { dirty = true; return }
      running = true
      try {
        do {
          dirty = false
          const value = await this.query()
          if (!active) return
          if (!dirty) collector(value)
        } while (dirty && active)
      } catch (e) {
        if (active) onError(e)
      } finally {
        running = false
      }
    }
    const off = this.tracker.addObserver(this.tables, () => { void run() })
    void run()
    return () => { active = false; off() }
  }
}

type Row = Record<string, unknown>

/** One IndexedDB transaction plus the set of tables it actually changed (for invalidation). */
class TxContext {
  constructor(readonly tx: IDBTransaction, readonly written: Set<string>) {}

  private store(name: string): IDBObjectStore { return this.tx.objectStore(name) }

  async get<T>(store: string, key: IDBValidKey): Promise<T | null> {
    const v = await promisifyRequest(this.store(store).get(key))
    return v === undefined ? null : stripRowid(v as T)
  }

  /** All rows in SQLite scan order: primary key for INTEGER keys, hidden rowid for TEXT keys. */
  async scan<T>(store: string): Promise<T[]> {
    const s = this.store(store)
    const rows = s.indexNames.contains(ROWID_INDEX)
      ? await promisifyRequest(s.index(ROWID_INDEX).getAll())
      : await promisifyRequest(s.getAll())
    return (rows as T[]).map(stripRowid)
  }

  async count(store: string): Promise<number> {
    return promisifyRequest(this.store(store).count())
  }

  /** Room autoGenerate insert/replace; returns the row id (Room's returned rowid). */
  async putAuto(store: string, row: Row, onConflict: 'REPLACE' | 'ABORT'): Promise<number> {
    const record: Row = { ...row }
    if (record.id === 0) delete record.id
    const s = this.store(store)
    const key = await promisifyRequest(onConflict === 'REPLACE' ? s.put(record) : s.add(record))
    this.written.add(store)
    return key as number
  }

  /** INSERT OR REPLACE into a TEXT-keyed table: the row gets rowid = max(rowid) + 1. */
  async putReplacingRowid(store: string, keyField: string, row: Row): Promise<void> {
    const s = this.store(store)
    const cursor = await promisifyRequest(s.index(ROWID_INDEX).openCursor(null, 'prev'))
    const nextRowid = cursor ? ((cursor.value as Row)[ROWID_FIELD] as number) + 1 : 1
    await promisifyRequest(s.delete(row[keyField] as IDBValidKey))
    await promisifyRequest(s.put({ ...row, [ROWID_FIELD]: nextRowid }))
    this.written.add(store)
  }

  /** @Update / UPDATE ... WHERE pk = :key: modify the existing row, keep its rowid; no-op if absent. */
  async update<T extends Row>(store: string, key: IDBValidKey, change: (row: T) => T): Promise<boolean> {
    const s = this.store(store)
    const existing = await promisifyRequest(s.get(key)) as T | undefined
    if (existing === undefined) return false
    const next = change(existing)
    await promisifyRequest(s.put(next))
    this.written.add(store)
    return true
  }

  async delete(store: string, key: IDBValidKey): Promise<void> {
    const s = this.store(store)
    const exists = (await promisifyRequest(s.count(key))) > 0
    if (!exists) return
    await promisifyRequest(s.delete(key))
    this.written.add(store)
  }

  /** DELETE FROM table (triggers fire only when rows existed). */
  async clear(store: string): Promise<void> {
    const s = this.store(store)
    if ((await promisifyRequest(s.count())) === 0) return
    await promisifyRequest(s.clear())
    this.written.add(store)
  }
}

function stripRowid<T>(row: T): T {
  if (row !== null && typeof row === 'object' && ROWID_FIELD in (row as Row)) {
    const { [ROWID_FIELD]: _, ...rest } = row as Row
    return rest as T
  }
  return row
}

const S = Tables.SESSIONS
const U = Tables.API_USAGE_EVENTS
const E = Tables.ERROR_ITEMS
const L = Tables.LISTENING_ATTEMPTS
const C = Tables.DEBRIEF_COMMITMENTS
const G = Tables.APP_LOGS
const T = Tables.SETTINGS

/** `state NOT IN ('mastered','observed') AND (domain IN ('clinical','everyday') OR LOWER(category) LIKE 'pronunciation%')` */
function isActiveReviewItem(e: ErrorItemEntity): boolean {
  return e.state !== 'mastered' && e.state !== 'observed' &&
    (e.domain === 'clinical' || e.domain === 'everyday' || sqliteLikePrefix(sqliteLower(e.category), 'pronunciation'))
}

/** `(domain IN ('clinical','everyday') OR LOWER(category) LIKE 'pronunciation%')` */
function isReviewDomain(e: ErrorItemEntity): boolean {
  return e.domain === 'clinical' || e.domain === 'everyday' || sqliteLikePrefix(sqliteLower(e.category), 'pronunciation')
}

const byCreatedAtDesc = { get: (r: { createdAt: string }) => r.createdAt, desc: true }

export class AppDao {
  constructor(
    readonly db: IDBDatabase,
    readonly tracker: InvalidationTracker = new InvalidationTracker(),
    private readonly scope: TxContext | null = null,
  ) {}

  /**
   * Room `withTransaction`: runs [block] against a DAO bound to one IndexedDB transaction over
   * [stores]. Throwing aborts (rolls back) everything; observers are notified only on commit.
   * Inside [block], await only DAO calls — any other await lets IndexedDB auto-commit.
   */
  async withTransaction<R>(block: (dao: AppDao) => Promise<R>, stores: readonly string[] = ALL_STORES, mode: IDBTransactionMode = 'readwrite'): Promise<R> {
    if (this.scope) return block(this)
    const tx = await openTransaction(this.db, stores, mode)
    const ctx = new TxContext(tx, new Set())
    const done = transactionDone(tx)
    let result: R
    try {
      result = await block(new AppDao(this.db, this.tracker, ctx))
    } catch (e) {
      try { tx.abort() } catch { /* already finished */ }
      done.catch(() => {})
      throw e
    }
    await done
    this.tracker.notify(ctx.written)
    return result
  }

  /** The transaction this DAO is bound to, if any (for co-transactional web stores). */
  get transaction(): IDBTransaction | null { return this.scope?.tx ?? null }

  private async run<R>(stores: readonly string[], mode: IDBTransactionMode, body: (ctx: TxContext) => Promise<R>): Promise<R> {
    if (this.scope) return body(this.scope)
    const tx = await openTransaction(this.db, stores, mode)
    const ctx = new TxContext(tx, new Set())
    const done = transactionDone(tx)
    let result: R
    try {
      result = await body(ctx)
    } catch (e) {
      try { tx.abort() } catch { /* already finished */ }
      done.catch(() => {})
      throw e
    }
    await done
    this.tracker.notify(ctx.written)
    return result
  }

  private read<R>(stores: readonly string[], body: (ctx: TxContext) => Promise<R>): Promise<R> {
    return this.run(stores, 'readonly', body)
  }

  private write<R>(stores: readonly string[], body: (ctx: TxContext) => Promise<R>): Promise<R> {
    return this.run(stores, 'readwrite', body)
  }

  private flow<R>(tables: readonly string[], query: () => Promise<R>): Flow<R> {
    return new QueryFlow(this.tracker, tables, query)
  }

  // --- api_usage_events -----------------------------------------------------------------------

  /** SELECT * FROM api_usage_events ORDER BY createdAt DESC */
  getApiUsageEvents(): Flow<ApiUsageEventEntity[]> {
    return this.flow([U], () => this.read([U], async (c) =>
      sqliteOrderBy(await c.scan<ApiUsageEventEntity>(U), byCreatedAtDesc)))
  }

  /** SELECT * FROM api_usage_events ORDER BY id */
  getApiUsageEventsForBackup(): Promise<ApiUsageEventEntity[]> {
    return this.read([U], (c) => c.scan<ApiUsageEventEntity>(U))
  }

  /** @Insert (ABORT on conflict). */
  async insertApiUsageEvent(event: ApiUsageEventEntity): Promise<void> {
    await this.write([U], (c) => c.putAuto(U, { ...event }, 'ABORT'))
  }

  /** @Insert(onConflict = REPLACE) */
  insertApiUsageEvents(events: readonly ApiUsageEventEntity[]): Promise<void> {
    return this.write([U], async (c) => { for (const e of events) await c.putAuto(U, { ...e }, 'REPLACE') })
  }

  /** DELETE FROM api_usage_events */
  deleteAllApiUsageEvents(): Promise<void> {
    return this.write([U], (c) => c.clear(U))
  }

  // --- sessions -------------------------------------------------------------------------------

  /** SELECT * FROM sessions WHERE deletedAt IS NULL ORDER BY createdAt DESC */
  getAllSessions(): Flow<SessionEntity[]> {
    return this.flow([S], () => this.getAllSessionsList())
  }

  /**
   * SELECT createdAt, voiceBackend, totalCostUsd, CASE WHEN rawEvalJson IS NOT NULL THEN 1 ELSE 0
   * END AS analyzed FROM sessions WHERE deletedAt IS NULL ORDER BY createdAt DESC LIMIT 50
   */
  getRecentSessionCostSamples(): Flow<SessionCostSample[]> {
    return this.flow([S], () => this.read([S], async (c) => {
      const rows = (await c.scan<SessionEntity>(S)).filter((s) => s.deletedAt == null)
      return sqliteLimit(sqliteOrderBy(rows, byCreatedAtDesc), 50).map((s) => ({
        createdAt: s.createdAt, voiceBackend: s.voiceBackend, totalCostUsd: s.totalCostUsd, analyzed: s.rawEvalJson != null,
      }))
    }))
  }

  /** SELECT * FROM sessions WHERE deletedAt IS NULL ORDER BY createdAt DESC (table scan: ties by id ASC). */
  getAllSessionsList(): Promise<SessionEntity[]> {
    return this.read([S], async (c) =>
      sqliteOrderBy((await c.scan<SessionEntity>(S)).filter((s) => s.deletedAt == null), byCreatedAtDesc))
  }

  /** SELECT * FROM sessions ORDER BY id */
  getAllSessionsForBackup(): Promise<SessionEntity[]> {
    return this.read([S], (c) => c.scan<SessionEntity>(S))
  }

  /** SELECT * FROM sessions WHERE id = :id */
  getSessionById(id: number): Promise<SessionEntity | null> {
    return this.read([S], (c) => c.get<SessionEntity>(S, id))
  }

  /** @Insert(onConflict = REPLACE) -> the row id. */
  insertSession(session: SessionEntity): Promise<number> {
    return this.write([S], (c) => c.putAuto(S, { ...session }, 'REPLACE'))
  }

  /** @Insert(onConflict = REPLACE) */
  insertSessions(sessions: readonly SessionEntity[]): Promise<void> {
    return this.write([S], async (c) => { for (const s of sessions) await c.putAuto(S, { ...s }, 'REPLACE') })
  }

  /** DELETE FROM sessions */
  deleteAllSessions(): Promise<void> {
    return this.write([S], (c) => c.clear(S))
  }

  /** @Update */
  async updateSession(session: SessionEntity): Promise<void> {
    await this.write([S], (c) => c.update<Row>(S, session.id, () => ({ ...session })))
  }

  /** UPDATE sessions SET rawTranscript = :transcriptJson, learnerTurnCount = :learnerTurnCount WHERE id = :id */
  async updateSessionTranscript(id: number, transcriptJson: string, learnerTurnCount: number): Promise<void> {
    await this.updateSessionFields(id, { rawTranscript: transcriptJson, learnerTurnCount })
  }

  /** UPDATE sessions SET deletedAt = :deletedAt WHERE id = :id */
  async softDeleteSession(id: number, deletedAt: string): Promise<void> {
    await this.updateSessionFields(id, { deletedAt })
  }

  /** UPDATE sessions SET debriefChat = :chatJson WHERE id = :id */
  async saveDebriefChat(id: number, chatJson: string): Promise<void> {
    await this.updateSessionFields(id, { debriefChat: chatJson })
  }

  /** UPDATE sessions SET debriefInsights = :insightsJson WHERE id = :id */
  async saveDebriefInsights(id: number, insightsJson: string): Promise<void> {
    await this.updateSessionFields(id, { debriefInsights: insightsJson })
  }

  /** UPDATE sessions SET corrections = :correctionsJson WHERE id = :id */
  async updateSessionCorrections(id: number, correctionsJson: string): Promise<void> {
    await this.updateSessionFields(id, { corrections: correctionsJson })
  }

  /** DELETE FROM sessions WHERE id = :id */
  hardDeleteSessionById(id: number): Promise<void> {
    return this.write([S], (c) => c.delete(S, id))
  }

  /**
   * SELECT * FROM sessions WHERE deletedAt IS NULL AND LOWER(mode) = LOWER(:mode)
   * ORDER BY createdAt DESC LIMIT :limit  (table scan; LOWER is ASCII-only)
   */
  listSessionsByMode(mode: string, limit: number): Promise<SessionEntity[]> {
    const wanted = sqliteLower(mode)
    return this.read([S], async (c) => {
      const rows = (await c.scan<SessionEntity>(S)).filter((s) => s.deletedAt == null && sqliteLower(s.mode) === wanted)
      return sqliteLimit(sqliteOrderBy(rows, byCreatedAtDesc), limit)
    })
  }

  /**
   * SELECT * FROM sessions WHERE deletedAt IS NULL AND analysisDomain = 'clinical'
   * ORDER BY createdAt DESC LIMIT :limit
   * SQLite answers this by walking idx_sessions_domain_history (analysisDomain, deletedAt,
   * createdAt) backwards, so createdAt ties come out by id DESC.
   */
  listClinicalSessions(limit: number): Promise<SessionEntity[]> {
    return this.read([S], async (c) => {
      const rows = (await c.scan<SessionEntity>(S)).filter((s) => s.deletedAt == null && s.analysisDomain === 'clinical')
      return sqliteLimit(sqliteOrderBy(rows, byCreatedAtDesc, { get: (s) => s.id, desc: true }), limit)
    })
  }

  /**
   * SELECT rawCaseJson FROM sessions WHERE mode = 'survival' AND deletedAt IS NULL AND
   * learnerTurnCount > 0 ORDER BY createdAt DESC LIMIT :limit
   * Planner: range search on idx_sessions_survival_history (mode, deletedAt, learnerTurnCount,
   * createdAt) then a stable sort, so createdAt ties keep (learnerTurnCount, id) ascending.
   */
  listSurvivalPracticeCaseJson(limit: number): Promise<string[]> {
    return this.read([S], async (c) => {
      const rows = (await c.scan<SessionEntity>(S)).filter((s) => s.mode === 'survival' && s.deletedAt == null && s.learnerTurnCount > 0)
      const indexOrder = sqliteOrderBy(rows, { get: (s) => s.learnerTurnCount }, { get: (s) => s.createdAt }, { get: (s) => s.id })
      return sqliteLimit(sqliteOrderBy(indexOrder, byCreatedAtDesc), limit).map((s) => s.rawCaseJson)
    })
  }

  /** SELECT * FROM sessions WHERE deletedAt IS NOT NULL ORDER BY deletedAt DESC LIMIT :limit */
  listTrashSessions(limit: number): Promise<SessionEntity[]> {
    return this.read([S], async (c) => {
      const rows = (await c.scan<SessionEntity>(S)).filter((s) => s.deletedAt != null)
      return sqliteLimit(sqliteOrderBy(rows, { get: (s) => s.deletedAt, desc: true }), limit)
    })
  }

  /** UPDATE sessions SET deletedAt = NULL WHERE id = :id */
  async restoreSession(id: number): Promise<void> {
    await this.updateSessionFields(id, { deletedAt: null })
  }

  /** DELETE FROM sessions WHERE deletedAt IS NOT NULL AND deletedAt < :cutoff -> rows deleted. */
  purgeOldTrash(cutoff: string): Promise<number> {
    return this.write([S], async (c) => {
      const doomed = (await c.scan<SessionEntity>(S)).filter((s) => s.deletedAt != null && textLt(s.deletedAt, cutoff))
      for (const s of doomed) await c.delete(S, s.id)
      return doomed.length
    })
  }

  /** SELECT rawTranscript FROM sessions WHERE rawTranscript IS NOT NULL AND deletedAt IS NULL */
  getAllTranscripts(): Promise<string[]> {
    return this.read([S], async (c) =>
      (await c.scan<SessionEntity>(S)).filter((s) => s.rawTranscript != null && s.deletedAt == null).map((s) => s.rawTranscript))
  }

  /** ... AND analysisDomain = 'clinical' */
  getAllClinicalTranscripts(): Promise<string[]> {
    return this.read([S], async (c) =>
      (await c.scan<SessionEntity>(S))
        .filter((s) => s.rawTranscript != null && s.deletedAt == null && s.analysisDomain === 'clinical')
        .map((s) => s.rawTranscript))
  }

  /** SELECT * FROM sessions WHERE caseId = :caseId ORDER BY createdAt DESC (NULL caseId never matches). */
  getSessionsForCase(caseId: string): Promise<SessionEntity[]> {
    return this.read([S], async (c) =>
      sqliteOrderBy((await c.scan<SessionEntity>(S)).filter((s) => s.caseId != null && s.caseId === caseId), byCreatedAtDesc))
  }

  /** UPDATE sessions SET durationSeconds = :durationSeconds WHERE id = :id */
  async finalizeEmptySession(id: number, durationSeconds: number): Promise<void> {
    await this.updateSessionFields(id, { durationSeconds })
  }

  /** The finalizeVoiceOnlySession UPDATE (totalCostUsd is set to the voice cost). */
  async finalizeVoiceOnlySession(
    id: number,
    durationSeconds: number,
    voiceModel: string | null,
    voiceCostUsd: number,
    inputText: number,
    inputAudio: number,
    outputText: number,
    outputAudio: number,
    cachedText: number,
    cachedAudio: number,
    thinking: number,
    usageExact: boolean,
    estimated: boolean,
    endReason: string,
  ): Promise<void> {
    await this.updateSessionFields(id, {
      durationSeconds,
      voiceModel, voiceCostUsd,
      totalCostUsd: voiceCostUsd,
      voiceInputTextTokens: inputText, voiceInputAudioTokens: inputAudio,
      voiceOutputTextTokens: outputText, voiceOutputAudioTokens: outputAudio,
      voiceCachedInputTextTokens: cachedText,
      voiceCachedInputAudioTokens: cachedAudio,
      voiceThinkingTokens: thinking, voiceUsageExact: usageExact,
      costEstimated: estimated, endReason,
    })
  }

  /** UPDATE sessions SET endReason = :endReason WHERE id = :id */
  async updateSessionEndReason(id: number, endReason: string): Promise<void> {
    await this.updateSessionFields(id, { endReason })
  }

  /** UPDATE sessions SET rawCaseJson = :caseJson WHERE id = :id */
  async updateSessionCaseSnapshot(id: number, caseJson: string): Promise<void> {
    await this.updateSessionFields(id, { rawCaseJson: caseJson })
  }

  /** UPDATE sessions SET rawEvalJson = :rawEvalJson WHERE id = :id */
  async updateSessionRawEvaluation(id: number, rawEvalJson: string): Promise<void> {
    await this.updateSessionFields(id, { rawEvalJson })
  }

  /** UPDATE sessions SET docxPath = :path WHERE id = :id */
  async saveDocxPath(id: number, path: string): Promise<void> {
    await this.updateSessionFields(id, { docxPath: path })
  }

  /** UPDATE sessions SET studentSoapNote = :soapText WHERE id = :id */
  async saveStudentSoap(id: number, soapText: string): Promise<void> {
    await this.updateSessionFields(id, { studentSoapNote: soapText })
  }

  /** The saveSelfScores UPDATE. */
  async saveSelfScores(
    id: number,
    selfGrammar: number,
    selfMedicalAccuracy: number,
    selfClinicalReasoning: number,
    selfProfessionalism: number,
    selfFluency: number,
    selfScoresJson: string,
  ): Promise<void> {
    await this.updateSessionFields(id, {
      selfGrammar, selfMedicalAccuracy, selfClinicalReasoning, selfProfessionalism, selfFluency, selfScoresJson,
    })
  }

  /** SELECT COUNT(*) FROM sessions WHERE rawClaudeResponse IS NOT NULL (includes trashed rows). */
  getTotalSessionsAnalyzed(): Promise<number> {
    return this.read([S], async (c) => (await c.scan<SessionEntity>(S)).filter((s) => s.rawClaudeResponse != null).length)
  }

  /** SELECT COALESCE(SUM(totalCostUsd), 0.0) FROM sessions WHERE createdAt >= :cutoff AND deletedAt IS NULL */
  getWeeklyCost(cutoff: string): Promise<number> {
    return this.read([S], async (c) => {
      const rows = (await c.scan<SessionEntity>(S)).filter((s) => textGe(s.createdAt, cutoff) && s.deletedAt == null)
      return sqliteSum(rows.map((s) => s.totalCostUsd)) ?? 0.0
    })
  }

  /** SELECT totalCostUsd FROM sessions WHERE id = :id */
  getSessionCost(id: number): Promise<number | null> {
    return this.read([S], async (c) => (await c.get<SessionEntity>(S, id))?.totalCostUsd ?? null)
  }

  /** SELECT createdAt FROM sessions WHERE rawClaudeResponse IS NOT NULL ORDER BY createdAt DESC LIMIT 1 */
  getLastAnalyzedSessionCreatedAt(): Promise<string | null> {
    return this.read([S], async (c) => {
      const rows = (await c.scan<SessionEntity>(S)).filter((s) => s.rawClaudeResponse != null)
      return sqliteLimit(sqliteOrderBy(rows, byCreatedAtDesc), 1)[0]?.createdAt ?? null
    })
  }

  /**
   * SELECT * FROM sessions WHERE deletedAt IS NULL AND createdAt >= :fromIso AND createdAt < :toIso
   * AND userWordCount > 0  (no ORDER BY: table scan order, id ASC)
   */
  getSessionsInWindowWithWordCount(fromIso: string, toIso: string): Promise<SessionEntity[]> {
    return this.read([S], async (c) =>
      (await c.scan<SessionEntity>(S)).filter((s) =>
        s.deletedAt == null && textGe(s.createdAt, fromIso) && textLt(s.createdAt, toIso) && s.userWordCount > 0))
  }

  /**
   * SELECT rawClaudeResponse FROM sessions WHERE deletedAt IS NULL AND mode = 'survival' AND
   * rawClaudeResponse IS NOT NULL ORDER BY createdAt DESC LIMIT :limit
   * Planner: equality search on idx_sessions_survival_history (mode, deletedAt) then a stable
   * sort, so createdAt ties keep (learnerTurnCount, id) ascending.
   */
  getSurvivalRawResponses(limit: number): Promise<string[]> {
    return this.read([S], async (c) => {
      const rows = (await c.scan<SessionEntity>(S)).filter((s) => s.deletedAt == null && s.mode === 'survival' && s.rawClaudeResponse != null)
      const indexOrder = sqliteOrderBy(rows, { get: (s) => s.learnerTurnCount }, { get: (s) => s.createdAt }, { get: (s) => s.id })
      return sqliteLimit(sqliteOrderBy(indexOrder, byCreatedAtDesc), limit).map((s) => s.rawClaudeResponse as string)
    })
  }

  // --- error_items (SRS) ------------------------------------------------------------------------

  /** SELECT * FROM error_items ORDER BY lastSeen DESC */
  getAllErrorItems(): Flow<ErrorItemEntity[]> {
    return this.flow([E], () => this.getAllErrorItemsList())
  }

  /** SELECT * FROM error_items ORDER BY lastSeen DESC (ties: rowid/insertion order). */
  getAllErrorItemsList(): Promise<ErrorItemEntity[]> {
    return this.read([E], async (c) =>
      sqliteOrderBy(await c.scan<ErrorItemEntity>(E), { get: (e) => e.lastSeen, desc: true }))
  }

  /** @Insert(onConflict = REPLACE) */
  insertErrorItems(errorItems: readonly ErrorItemEntity[]): Promise<void> {
    return this.write([E], async (c) => { for (const e of errorItems) await c.putReplacingRowid(E, 'key', { ...e }) })
  }

  /** DELETE FROM error_items */
  deleteAllErrorItems(): Promise<void> {
    return this.write([E], (c) => c.clear(E))
  }

  /** SELECT * FROM error_items WHERE `key` = :key (BINARY: exact match) */
  getErrorItemByKey(key: string): Promise<ErrorItemEntity | null> {
    return this.read([E], (c) => c.get<ErrorItemEntity>(E, key))
  }

  /**
   * SELECT * FROM error_items WHERE state NOT IN ('mastered', 'observed') AND (domain IN
   * ('clinical', 'everyday') OR LOWER(category) LIKE 'pronunciation%') AND dueAt <= :nowTime
   * ORDER BY dueAt ASC, seenCount DESC LIMIT :maxItems
   */
  getDueErrorItems(nowTime: string, maxItems: number): Promise<ErrorItemEntity[]> {
    return this.read([E], async (c) => {
      const rows = (await c.scan<ErrorItemEntity>(E)).filter((e) => isActiveReviewItem(e) && textLe(e.dueAt, nowTime))
      return sqliteLimit(sqliteOrderBy(rows, { get: (e) => e.dueAt }, { get: (e) => e.seenCount, desc: true }), maxItems)
    })
  }

  /** Same filter without the due bound, ORDER BY seenCount DESC, dueAt ASC LIMIT :maxItems */
  getAllActiveErrorItems(maxItems: number): Promise<ErrorItemEntity[]> {
    return this.read([E], async (c) => {
      const rows = (await c.scan<ErrorItemEntity>(E)).filter(isActiveReviewItem)
      return sqliteLimit(sqliteOrderBy(rows, { get: (e) => e.seenCount, desc: true }, { get: (e) => e.dueAt }), maxItems)
    })
  }

  /** @Insert(onConflict = REPLACE) */
  insertErrorItem(errorItem: ErrorItemEntity): Promise<void> {
    return this.write([E], (c) => c.putReplacingRowid(E, 'key', { ...errorItem }))
  }

  /** @Update (keeps the row's position; no-op when the key does not exist). */
  async updateErrorItem(errorItem: ErrorItemEntity): Promise<void> {
    await this.write([E], (c) => c.update<Row>(E, errorItem.key, (old) => ({ ...errorItem, [ROWID_FIELD]: old[ROWID_FIELD] })))
  }

  /** DELETE FROM error_items WHERE `key` = :key */
  deleteErrorItemByKey(key: string): Promise<void> {
    return this.write([E], (c) => c.delete(E, key))
  }

  /** SELECT COUNT(*) ... active review filter ... AND dueAt <= :deadline */
  getDueCountBy(deadline: string): Promise<number> {
    return this.read([E], async (c) =>
      (await c.scan<ErrorItemEntity>(E)).filter((e) => isActiveReviewItem(e) && textLe(e.dueAt, deadline)).length)
  }

  /** SELECT COUNT(*) FROM error_items WHERE state = 'mastered' AND (review domain) AND lastSeen >= :cutoff */
  getMasteredSince(cutoff: string): Promise<number> {
    return this.read([E], async (c) =>
      (await c.scan<ErrorItemEntity>(E)).filter((e) => e.state === 'mastered' && isReviewDomain(e) && textGe(e.lastSeen, cutoff)).length)
  }

  // --- listening_attempts -----------------------------------------------------------------------

  /** SELECT * FROM listening_attempts ORDER BY createdAt DESC */
  getAllListeningAttempts(): Flow<ListeningAttemptEntity[]> {
    return this.flow([L], () => this.read([L], async (c) =>
      sqliteOrderBy(await c.scan<ListeningAttemptEntity>(L), byCreatedAtDesc)))
  }

  /** SELECT * FROM listening_attempts ORDER BY id */
  getAllListeningAttemptsForBackup(): Promise<ListeningAttemptEntity[]> {
    return this.read([L], (c) => c.scan<ListeningAttemptEntity>(L))
  }

  /** @Insert(onConflict = REPLACE) -> the row id. */
  insertListeningAttempt(attempt: ListeningAttemptEntity): Promise<number> {
    return this.write([L], (c) => c.putAuto(L, { ...attempt }, 'REPLACE'))
  }

  /** @Insert(onConflict = REPLACE) */
  insertListeningAttempts(attempts: readonly ListeningAttemptEntity[]): Promise<void> {
    return this.write([L], async (c) => { for (const a of attempts) await c.putAuto(L, { ...a }, 'REPLACE') })
  }

  /** DELETE FROM listening_attempts */
  deleteAllListeningAttempts(): Promise<void> {
    return this.write([L], (c) => c.clear(L))
  }

  /**
   * SELECT intervalDays FROM listening_attempts WHERE drillId = :drillId AND unaidedAccuracy IS NOT
   * NULL ORDER BY createdAt DESC LIMIT 1
   * Planner: equality search on idx_listening_attempts_due (drillId, nextDueAt) then a stable
   * sort, so createdAt ties keep (nextDueAt, id) ascending.
   */
  getLastUnaidedIntervalDays(drillId: string): Promise<number | null> {
    return this.read([L], async (c) => {
      const rows = (await c.scan<ListeningAttemptEntity>(L)).filter((a) => a.drillId === drillId && a.unaidedAccuracy != null)
      const indexOrder = sqliteOrderBy(rows, { get: (a) => a.nextDueAt }, { get: (a) => a.id })
      return sqliteLimit(sqliteOrderBy(indexOrder, byCreatedAtDesc), 1)[0]?.intervalDays ?? null
    })
  }

  /** SELECT repairStrategies FROM listening_attempts WHERE id = :id */
  getRepairStrategies(id: number): Promise<string | null> {
    return this.read([L], async (c) => (await c.get<ListeningAttemptEntity>(L, id))?.repairStrategies ?? null)
  }

  /**
   * UPDATE listening_attempts SET replayCount = MAX(replayCount, :replayCount), cleanReplayCount =
   * MAX(cleanReplayCount, :cleanReplayCount), revealCount = MAX(revealCount, :revealCount),
   * repairCount = :repairCount, repairStrategies = :repairStrategies WHERE id = :id
   */
  async applyListeningAssistanceUpdate(
    id: number, replayCount: number, cleanReplayCount: number, revealCount: number, repairCount: number, repairStrategies: string,
  ): Promise<void> {
    await this.write([L], (c) => c.update<ListeningAttemptEntity & Row>(L, id, (a) => ({
      ...a,
      replayCount: sqliteMax2(a.replayCount, replayCount),
      cleanReplayCount: sqliteMax2(a.cleanReplayCount, cleanReplayCount),
      revealCount: sqliteMax2(a.revealCount, revealCount),
      repairCount,
      repairStrategies,
    })))
  }

  /** UPDATE listening_attempts SET authenticityRating/accentMatchRating/naturalnessRating WHERE id = :id */
  async updateListeningRatings(id: number, authenticity: number | null, accentMatch: number | null, naturalness: number | null): Promise<void> {
    await this.write([L], (c) => c.update<ListeningAttemptEntity & Row>(L, id, (a) => ({
      ...a, authenticityRating: authenticity, accentMatchRating: accentMatch, naturalnessRating: naturalness,
    })))
  }

  /**
   * SELECT COUNT(*) as rated, AVG(authenticityRating), AVG(accentMatchRating), AVG(naturalnessRating)
   * FROM listening_attempts WHERE any of the three ratings IS NOT NULL
   */
  getListeningValidationSummary(): Promise<ListeningValidationSummary> {
    return this.read([L], async (c) => {
      const rows = (await c.scan<ListeningAttemptEntity>(L)).filter((a) =>
        a.authenticityRating != null || a.accentMatchRating != null || a.naturalnessRating != null)
      return {
        rated: rows.length,
        authenticity: sqliteAvg(rows.map((a) => a.authenticityRating)),
        accentMatch: sqliteAvg(rows.map((a) => a.accentMatchRating)),
        naturalness: sqliteAvg(rows.map((a) => a.naturalnessRating)),
      }
    })
  }

  // --- debrief_commitments ----------------------------------------------------------------------

  /** SELECT * FROM debrief_commitments ORDER BY createdAt DESC */
  getAllCommitments(): Flow<DebriefCommitmentEntity[]> {
    return this.flow([C], () => this.read([C], async (c) =>
      sqliteOrderBy(await c.scan<DebriefCommitmentEntity>(C), byCreatedAtDesc)))
  }

  /** SELECT * FROM debrief_commitments ORDER BY id */
  getAllCommitmentsForBackup(): Promise<DebriefCommitmentEntity[]> {
    return this.read([C], (c) => c.scan<DebriefCommitmentEntity>(C))
  }

  /** @Insert(onConflict = REPLACE) -> the row id. */
  insertCommitment(commitment: DebriefCommitmentEntity): Promise<number> {
    return this.write([C], (c) => c.putAuto(C, { ...commitment }, 'REPLACE'))
  }

  /** @Insert(onConflict = REPLACE) */
  insertCommitments(commitments: readonly DebriefCommitmentEntity[]): Promise<void> {
    return this.write([C], async (c) => { for (const x of commitments) await c.putAuto(C, { ...x }, 'REPLACE') })
  }

  /** DELETE FROM debrief_commitments */
  deleteAllCommitments(): Promise<void> {
    return this.write([C], (c) => c.clear(C))
  }

  /** UPDATE debrief_commitments SET status = :status WHERE id = :id */
  async updateCommitmentStatus(id: number, status: string): Promise<void> {
    await this.write([C], (c) => c.update<Row>(C, id, (x) => ({ ...x, status })))
  }

  /** SELECT * FROM debrief_commitments WHERE status = 'open' ORDER BY createdAt DESC LIMIT :limit */
  getOpenCommitments(limit: number): Promise<DebriefCommitmentEntity[]> {
    return this.read([C], async (c) => {
      const rows = (await c.scan<DebriefCommitmentEntity>(C)).filter((x) => x.status === 'open')
      return sqliteLimit(sqliteOrderBy(rows, byCreatedAtDesc), limit)
    })
  }

  /** SELECT * FROM debrief_commitments WHERE status = 'open' (scan order: id ASC) */
  getAllOpenCommitments(): Promise<DebriefCommitmentEntity[]> {
    return this.read([C], async (c) => (await c.scan<DebriefCommitmentEntity>(C)).filter((x) => x.status === 'open'))
  }

  /** SELECT * FROM debrief_commitments WHERE id = :id */
  getCommitmentById(id: number): Promise<DebriefCommitmentEntity | null> {
    return this.read([C], (c) => c.get<DebriefCommitmentEntity>(C, id))
  }

  /** @Update */
  async updateCommitment(commitment: DebriefCommitmentEntity): Promise<void> {
    await this.write([C], (c) => c.update<Row>(C, commitment.id, () => ({ ...commitment })))
  }

  /**
   * UPDATE debrief_commitments SET status = 'dropped' WHERE id IN (SELECT id FROM
   * debrief_commitments WHERE status = 'open' ORDER BY createdAt ASC LIMIT :count) — one statement,
   * so one transaction.
   */
  dropOldestOpenCommitments(count: number): Promise<void> {
    return this.write([C], async (c) => {
      const open = (await c.scan<DebriefCommitmentEntity>(C)).filter((x) => x.status === 'open')
      const victims = sqliteLimit(sqliteOrderBy(open, { get: (x) => x.createdAt }), count)
      for (const v of victims) await c.update<Row>(C, v.id, (x) => ({ ...x, status: 'dropped' }))
    })
  }

  /** SELECT status, COUNT(*) as cnt FROM debrief_commitments GROUP BY status (groups in BINARY order). */
  getCommitmentStatusCounts(): Promise<CommitmentStatusCount[]> {
    return this.read([C], async (c) => {
      const counts = new Map<string, number>()
      for (const x of await c.scan<DebriefCommitmentEntity>(C)) counts.set(x.status, (counts.get(x.status) ?? 0) + 1)
      return [...counts.entries()]
        .sort((a, b) => compareSqlValues(a[0], b[0]))
        .map(([status, cnt]) => ({ status, cnt }))
    })
  }

  // --- app_logs ---------------------------------------------------------------------------------

  /** SELECT * FROM app_logs ORDER BY timestamp DESC */
  getAllLogs(): Flow<AppLogEntity[]> {
    return this.flow([G], () => this.read([G], async (c) =>
      sqliteOrderBy(await c.scan<AppLogEntity>(G), { get: (l) => l.timestamp, desc: true })))
  }

  /** @Insert(onConflict = REPLACE) */
  async insertLog(log: AppLogEntity): Promise<void> {
    await this.write([G], (c) => c.putAuto(G, { ...log }, 'REPLACE'))
  }

  // --- settings (Room table; the SharedPreferences replacement is src/data/Preferences.ts) --------

  /** SELECT * FROM settings (no ORDER BY: rowid order) */
  getAllSettings(): Flow<SettingEntity[]> {
    return this.flow([T], () => this.read([T], (c) => c.scan<SettingEntity>(T)))
  }

  /** SELECT * FROM settings ORDER BY `key` */
  getAllSettingsForBackup(): Promise<SettingEntity[]> {
    return this.read([T], async (c) => sqliteOrderBy(await c.scan<SettingEntity>(T), { get: (s) => s.key }))
  }

  /** SELECT * FROM settings WHERE `key` = :key */
  getSettingByKey(key: string): Promise<SettingEntity | null> {
    return this.read([T], (c) => c.get<SettingEntity>(T, key))
  }

  /** @Insert(onConflict = REPLACE) */
  insertSetting(setting: SettingEntity): Promise<void> {
    return this.write([T], (c) => c.putReplacingRowid(T, 'key', { ...setting }))
  }

  /** @Insert(onConflict = REPLACE) */
  insertSettings(settings: readonly SettingEntity[]): Promise<void> {
    return this.write([T], async (c) => { for (const s of settings) await c.putReplacingRowid(T, 'key', { ...s }) })
  }

  /** DELETE FROM settings */
  deleteAllSettings(): Promise<void> {
    return this.write([T], (c) => c.clear(T))
  }

  // ---------------------------------------------------------------------------------------------

  private async updateSessionFields(id: number, fields: Partial<SessionEntity>): Promise<void> {
    await this.write([S], (c) => c.update<Row>(S, id, (s) => ({ ...s, ...fields })))
  }
}
