# Bedside English: Talk & Train — Web App

Speak before the room is waiting. AI speaking practice for clinical English, everyday conversations, and Korean medical licensing CPX practice, in an installable web app.

[Open the web app](https://bedsideenglish.github.io/app/) · [Website](https://bedsideenglish.github.io/) · [Android](https://github.com/boyskier/BedsideEnglish-Android) · [Windows](https://github.com/boyskier/BedsideEnglish-Desktop)

## Use the app

Open the web app in your browser. On iPhone/iPad, use Safari's Share menu and **Add to Home Screen**. Offline Mock mode lets you explore without an API key. Live AI features require your own provider API key, entered in the app's settings, and an internet connection. Keys are kept in page memory; learner records are stored locally in IndexedDB. Export a backup before clearing site data.

## Build from source

Use Node.js 22.12 or newer with npm.

```sh
git clone https://github.com/boyskier/BedsideEnglish-PWA.git
cd BedsideEnglish-PWA
npm ci
npm run dev
```

For a production build:

```sh
npm run build
npm run preview
```

The output is in `dist/`. Serve it over HTTPS for microphone access and PWA installation (localhost is supported for development). For a subdirectory deployment, set `VITE_BASE` before building, for example `/app/`. Runtime content and icons are already included; no Android checkout or content generation step is needed.

## Optional build settings

Source builds have no reporting backend or analytics measurement ID by default. The reporting clients, dialogs and upload queue remain included. To enable reporting with your own compatible HTTPS backend, set `VITE_AI_REPORT_ENDPOINT` locally before building. `VITE_GA_MEASUREMENT_ID` enables optional GA4 usage measurement. `VITE_SOURCEMAP=0` disables build sourcemaps. Never commit credentials or private endpoint values. Vite build settings are visible to browser users; provider API keys belong in the app, not in build settings.

## Source layout

- `src/`: React screens, domain logic, voice adapters, IndexedDB storage and PWA integration
- `public/content/`: cases, rubrics, phrases, translations and in-app guides
- `public/icons/`, `public/sw.js`, `public/manifest.webmanifest`: installable app assets
- `scripts/`: the two plugins required to build the case catalog and service worker

This is a generated public source snapshot. Development history, internal porting documents, test/golden evidence and maintainer tools are excluded. The hosted app's build output lives in a separate deployment repository. Public source releases preserve their own history.

Local builds are typechecked and bundled before publication. This does not certify real-device Safari audio or every live AI provider. Korean CPX rubrics are practice material, not an official licensing-exam scoring sheet.

## License

MIT — see `LICENSE`.
