// Vite plugin: the PWA's `generateCaseCatalog` (app/build.gradle.kts). Serves
// /content/case_catalog.json in dev and emits content/case_catalog.json into the build, generated
// from the byte-identical public/content/cases copy by src/domain/content/CaseCatalog.ts.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { Plugin } from 'vite'
import { CASE_CATALOG_ASSET, buildCaseCatalogJson, type CaseSourceFile } from '../src/domain/content/CaseCatalog'

function* walk(dir: string): Generator<string> {
  let names: string[]
  try { names = readdirSync(dir) } catch { return }
  for (const name of names) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) yield* walk(path)
    else yield path
  }
}

/** Case files under `<contentRoot>/cases`, relative to that directory. */
export function readCaseSources(contentRoot: string): CaseSourceFile[] {
  const casesDir = join(contentRoot, 'cases')
  return [...walk(casesDir)]
    .filter((p) => p.toLowerCase().endsWith('.json'))
    .map((p) => ({ relative: relative(casesDir, p).split('\\').join('/'), text: readFileSync(p, 'utf8') }))
}

export function caseCatalogPlugin(contentRoot: string): Plugin {
  let cached: string | null = null
  const catalog = () => (cached ??= buildCaseCatalogJson(readCaseSources(contentRoot)))
  return {
    name: 'bedside-case-catalog',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.split('?')[0].endsWith(`/content/${CASE_CATALOG_ASSET}`)) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.end(catalog())
          return
        }
        next()
      })
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: `content/${CASE_CATALOG_ASSET}`, source: catalog() })
    },
  }
}
