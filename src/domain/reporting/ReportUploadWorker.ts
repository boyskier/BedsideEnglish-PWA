// Port of reporting/PendingReportQueue.kt + ReportUploadWorker.kt.
//
// Android: the payload is a file under filesDir/pending_reports/ and a unique WorkManager job
// "report-upload-<reportId>" (policy KEEP, network CONNECTED, exponential backoff from 30 s, at
// most 5 attempts) delivers it. Web: there is no background worker, so the same record lives in a
// durable store and `runPending` is driven by the page (app start, `online`, `visibilitychange`;
// SETTINGS_GUIDE_REPORTS.md §8). The decisions — KEEP by report id, retry vs drop — are the same.
import type { HttpTransport } from '@/domain/api/HttpTransport'
import { IllegalArgumentException, ReportRejectedException, ReportTransport } from './ReportTransport'

/** One queued report: the WorkManager input data plus the payload file's content. */
export interface PendingReportRecord {
  /** KEY_PAYLOAD_FILE — the queue file name. */
  payload_file: string
  /** KEY_ENDPOINT */
  endpoint: string
  payload: string
  /** runAttemptCount */
  attempts: number
  /** Earliest time (epoch ms) of the next attempt (WorkManager backoff). */
  notBefore: number
}

/** Durable storage for queued reports (IndexedDB in the app, a Map in tests). */
export interface PendingReportStore {
  get(fileName: string): Promise<PendingReportRecord | null>
  put(record: PendingReportRecord): Promise<void>
  delete(fileName: string): Promise<void>
  all(): Promise<PendingReportRecord[]>
}

export const PendingReportQueue = {
  DIRECTORY: 'pending_reports',
  /** Report ids are UUIDs, but this is what turns one into a file name, so keep it defensive. */
  fileNameFor(reportId: string): string {
    return reportId.replace(/[^A-Za-z0-9-]/g, '_').slice(0, 100) + '.json'
  },
}

export function memoryPendingReportStore(): PendingReportStore & { records: Map<string, PendingReportRecord> } {
  const records = new Map<string, PendingReportRecord>()
  return {
    records,
    get: async (fileName) => records.get(fileName) ?? null,
    put: async (record) => { records.set(record.payload_file, { ...record }) },
    delete: async (fileName) => { records.delete(fileName) },
    all: async () => [...records.values()].map((r) => ({ ...r })),
  }
}

export class ReportUploadWorker {
  static readonly KEY_PAYLOAD_FILE = 'payload_file'
  static readonly KEY_ENDPOINT = 'endpoint'
  static readonly MAX_ATTEMPTS = 5
  static readonly BACKOFF_SECONDS = 30

  /** File names with an upload in flight, so overlapping triggers never send one report twice. */
  private readonly running = new Set<string>()
  private storing: Promise<void> = Promise.resolve()

  constructor(
    private readonly store: PendingReportStore,
    private readonly http: HttpTransport,
    private readonly now: () => number = () => Date.now(),
    /** NetworkType.CONNECTED */
    private readonly isOnline: () => boolean = () => true,
  ) {}

  /**
   * ReportUploadWorker.enqueue: store the payload, keyed by report id with policy KEEP (a double
   * tap cannot produce two rows in the sheet), then try to deliver it.
   */
  async enqueue(reportId: string, payload: string, endpoint: string): Promise<void> {
    const fileName = PendingReportQueue.fileNameFor(reportId)
    // One check-and-store at a time, so two taps racing on the same id still resolve to KEEP.
    const stored = this.storing.then(async () => {
      if (await this.store.get(fileName) == null) {
        await this.store.put({ payload_file: fileName, endpoint, payload, attempts: 0, notBefore: 0 })
      }
    })
    this.storing = stored.catch(() => {})
    try { await stored } catch {
      return // PendingReportQueue.write returned null: nothing queued.
    }
    await this.runPending()
  }

  /** Attempt every queued report whose backoff has elapsed. Never rejects. */
  async runPending(): Promise<void> {
    if (!this.isOnline()) return
    let records: PendingReportRecord[]
    try { records = await this.store.all() } catch { return }
    for (const record of records) {
      if (record.notBefore > this.now() || this.running.has(record.payload_file)) continue
      this.running.add(record.payload_file)
      try { await this.doWork(record) } catch { /* storage failure: the record stays for the next trigger */ } finally {
        this.running.delete(record.payload_file)
      }
    }
  }

  /** ReportUploadWorker.doWork for one record. */
  private async doWork(record: PendingReportRecord): Promise<void> {
    let error: unknown = null
    try {
      await ReportTransport.post(record.endpoint, record.payload, this.http)
    } catch (e) {
      error = e ?? new Error('upload failed')
    }
    if (error == null) { await this.store.delete(record.payload_file); return }
    // The endpoint refused this payload, or it was never sendable. Retrying cannot change either
    // answer, so drop it.
    if (error instanceof ReportRejectedException || error instanceof IllegalArgumentException) {
      await this.store.delete(record.payload_file)
      return
    }
    if (record.attempts + 1 >= ReportUploadWorker.MAX_ATTEMPTS) { await this.store.delete(record.payload_file); return }
    await this.store.put({
      ...record,
      attempts: record.attempts + 1,
      // BackoffPolicy.EXPONENTIAL: 30 s, 60 s, 120 s, 240 s.
      notBefore: this.now() + ReportUploadWorker.BACKOFF_SECONDS * 1000 * 2 ** record.attempts,
    })
  }
}
