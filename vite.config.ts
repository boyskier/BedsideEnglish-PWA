import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { caseCatalogPlugin } from './scripts/caseCatalogPlugin'
import { pwaBuildPlugin } from './scripts/pwaBuildPlugin'

// VITE_BASE is the hosting subpath (the public build uses /app/); VITE_SOURCEMAP=0 keeps the
// private source out of a published build. See tools/public-release/publish-app.ps1.
export default defineConfig({
  base: process.env.VITE_BASE ?? '/',
  plugins: [react(), caseCatalogPlugin(fileURLToPath(new URL('./public/content', import.meta.url))), pwaBuildPlugin()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { port: 5173 },
  build: { target: 'es2022', sourcemap: process.env.VITE_SOURCEMAP !== '0' },
})
