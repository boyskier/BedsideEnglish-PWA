// Web host for the report upload queue (SETTINGS_GUIDE_REPORTS.md §8 "Background work").
//
//   filesDir/pending_reports/<file>   → the IndexedDB `metadata` store, key "pending_reports/<file>"
//   WorkManager (network CONNECTED)   → runPending on app start, `online` and `visibilitychange`
//   BuildConfig.AI_REPORT_ENDPOINT    → VITE_AI_REPORT_ENDPOINT (blank in public builds)
import { WebStores, openTransaction } from '@/data/db'
import type { HttpTransport } from '@/domain/api/HttpTransport'
import {
  PendingReportQueue, ReportUploadWorker, memoryPendingReportStore, type PendingReportRecord, type PendingReportStore,
} from '@/domain/reporting/ReportUploadWorker'

/** BuildConfig.VERSION_NAME / VERSION_CODE of this web build. */
export const APP_VERSION_NAME = '0.1.0-pwa'
export const APP_VERSION_CODE: number = Number(import.meta.env?.VITE_BUILD_VERSION ?? 0) || 0
/** BuildConfig.AI_REPORT_ENDPOINT — the maintainer's endpoint; never committed. */
export const AI_REPORT_ENDPOINT: string = (import.meta.env?.VITE_AI_REPORT_ENDPOINT as string | undefined) ?? ''

const KEY_PREFIX = PendingReportQueue.DIRECTORY + '/'

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

export function indexedDbPendingReportStore(db: IDBDatabase): PendingReportStore {
  const store = async (mode: IDBTransactionMode) => (await openTransaction(db, [WebStores.METADATA], mode)).objectStore(WebStores.METADATA)
  const range = IDBKeyRange.bound(KEY_PREFIX, KEY_PREFIX + '￿')
  type Row = { key: string; record: PendingReportRecord }
  return {
    async get(fileName) { return ((await request((await store('readonly')).get(KEY_PREFIX + fileName))) as Row | undefined)?.record ?? null },
    async put(record) { await request((await store('readwrite')).put({ key: KEY_PREFIX + record.payload_file, record } satisfies Row)) },
    async delete(fileName) { await request((await store('readwrite')).delete(KEY_PREFIX + fileName)) },
    async all() { return ((await request((await store('readonly')).getAll(range))) as Row[]).map((row) => row.record) },
  }
}

/** OkHttp stand-in: fetch with the read timeout applied to the whole exchange. */
export function fetchReportTransport(fetchImpl: typeof fetch = (...args) => fetch(...args)): HttpTransport {
  return {
    async execute(req) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), req.connectTimeoutMs + req.readTimeoutMs)
      try {
        const response = await fetchImpl(req.url, {
          method: req.method, headers: req.headers.map(([k, v]) => [k, v] as [string, string]),
          body: req.body == null ? undefined : new Uint8Array(req.body), redirect: 'follow', signal: controller.signal,
          credentials: 'omit', referrerPolicy: 'no-referrer',
        })
        const headers = new Map<string, string>()
        response.headers.forEach((value, key) => headers.set(key.toLowerCase(), value))
        return { status: response.status, headers, body: new Uint8Array(await response.arrayBuffer()) }
      } finally {
        clearTimeout(timer)
      }
    },
  }
}

export interface ReportingRuntime {
  endpoint: string
  appVersion: string
  worker: Pick<ReportUploadWorker, 'enqueue' | 'runPending'>
  /** UUID.randomUUID().toString() */
  newReportId: () => string
}

let installed: ReportingRuntime | null = null

/** The process-wide reporting runtime; until `startReportQueue` runs it queues in memory. */
export function reportingRuntime(): ReportingRuntime {
  return installed ??= {
    endpoint: AI_REPORT_ENDPOINT,
    appVersion: APP_VERSION_NAME,
    worker: new ReportUploadWorker(memoryPendingReportStore(), fetchReportTransport()),
    newReportId: () => crypto.randomUUID(),
  }
}

export function installReportingRuntime(runtime: ReportingRuntime | null): void { installed = runtime }

/** App start: durable queue + the triggers that replace WorkManager's network constraint. */
export function startReportQueue(db: IDBDatabase, win: Window = window): ReportingRuntime {
  const worker = new ReportUploadWorker(
    indexedDbPendingReportStore(db), fetchReportTransport(), () => Date.now(), () => win.navigator.onLine !== false,
  )
  const runtime: ReportingRuntime = { endpoint: AI_REPORT_ENDPOINT, appVersion: APP_VERSION_NAME, worker, newReportId: () => crypto.randomUUID() }
  installReportingRuntime(runtime)
  win.addEventListener('online', () => { void worker.runPending() })
  win.document.addEventListener('visibilitychange', () => { if (win.document.visibilityState === 'visible') void worker.runPending() })
  void worker.runPending()
  return runtime
}
