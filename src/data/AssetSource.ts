// Web replacement for Android `context.assets` used by Repository.listAssetFiles/loadAssetFile.
// Shipped content lives byte-identical under /content/ (scripts/sync-content.mjs), and
// /content-index.json lists every file, which stands in for AssetManager.list().

export interface AssetSource {
  /** AssetManager.list(path): names of the direct children (files and folders) of [path]. */
  list(path: string): Promise<string[]>
  /** The raw bytes of one asset; rejects when it does not exist. */
  load(path: string): Promise<Uint8Array>
}

type FetchFn = (input: string) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer>; json(): Promise<unknown> }>

export class ContentAssetSource implements AssetSource {
  private index: Promise<string[]> | null = null

  constructor(private readonly fetchFn: FetchFn = (u) => fetch(u), private readonly baseUrl = '/') {}

  private files(): Promise<string[]> {
    if (!this.index) {
      this.index = this.fetchFn(this.baseUrl + 'content-index.json').then(async (r) => {
        if (!r.ok) throw new Error(`content-index.json: HTTP ${r.status}`)
        return (await r.json()) as string[]
      })
      this.index.catch(() => { this.index = null })
    }
    return this.index
  }

  async list(path: string): Promise<string[]> {
    const prefix = path.replace(/^\/+|\/+$/g, '')
    const children = new Set<string>()
    for (const f of await this.files()) {
      if (prefix !== '' && !f.startsWith(prefix + '/')) continue
      const rest = prefix === '' ? f : f.slice(prefix.length + 1)
      children.add(rest.split('/')[0])
    }
    return [...children].sort()
  }

  async load(path: string): Promise<Uint8Array> {
    const r = await this.fetchFn(this.baseUrl + 'content/' + path.replace(/^\/+/, ''))
    if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`)
    return new Uint8Array(await r.arrayBuffer())
  }
}
