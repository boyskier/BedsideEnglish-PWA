// Build-time glue for the installable app: one build number shared by the page
// (`import.meta.env.VITE_BUILD_VERSION`), `/version.json` (what InAppUpdateManager polls) and the
// service worker (cache name + precache list). Without a changed sw.js byte the browser would
// never see a new build as "waiting".
import type { Plugin } from 'vite'
import { readdirSync } from 'node:fs'

export function pwaBuildPlugin(): Plugin {
  // VITE_BUILD_VERSION pins the number in CI; otherwise seconds since the epoch (monotonic).
  const versionCode = Number(process.env.VITE_BUILD_VERSION ?? 0) || Math.floor(Date.now() / 1000)
  return {
    name: 'bedside-pwa-build',
    config() {
      return { define: { 'import.meta.env.VITE_BUILD_VERSION': JSON.stringify(String(versionCode)) } }
    },
    generateBundle(_options, bundle) {
      const precache = Object.keys(bundle).filter((file) => file.startsWith('assets/') && !file.endsWith('.map'))
      precache.push('manifest.webmanifest', 'icons/app-192.png', 'icons/apple-touch-icon-180.png')
      // The Atlas is authored bundled content, usable offline even before its first opening.
      precache.push('content/pe_atlas/pe_atlas.json', ...readdirSync(new URL('../public/pe-atlas-renderer/', import.meta.url))
        .filter((name) => name.endsWith('.js')).sort().map((name) => `pe-atlas-renderer/${name}`))
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ versionCode, priority: 0 }) + '\n' })
      this.emitFile({ type: 'asset', fileName: 'pwa-precache.json', source: JSON.stringify({ versionCode, precache }) })
    },
    async writeBundle(options) {
      // public/sw.js was copied verbatim; stamp the build into the copy.
      const { readFile, writeFile, rm } = await import('node:fs/promises')
      const { join } = await import('node:path')
      const dir = options.dir ?? 'dist'
      const meta = JSON.parse(await readFile(join(dir, 'pwa-precache.json'), 'utf8')) as { versionCode: number; precache: string[] }
      const sw = await readFile(join(dir, 'sw.js'), 'utf8')
      const stamped = sw.replace("'__BUILD__'", JSON.stringify(String(meta.versionCode))).replace('/* __PRECACHE__ */ []', JSON.stringify(meta.precache))
      if (stamped === sw) throw new Error('sw.js placeholders not found')
      await writeFile(join(dir, 'sw.js'), stamped)
      await rm(join(dir, 'pwa-precache.json'))
    },
  }
}
