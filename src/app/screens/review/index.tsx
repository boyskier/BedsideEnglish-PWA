// SRS area (docs/ux/REVIEW_SAYIT.md): tab-2 content plus the Say It drill and the scene-phrases
// card the Practice tab embeds. The tab callbacks are the MainActivity.kt:940-947 lambdas
// (SHELL_NAVIGATION.md §2.0): `onNavigateToTab = { currentTab = it }` and
// `onStartCase = { id, name, json -> startGated { startSession(modeForGenericPracticeCase(id, json), …) } }`.
import type { ShellScreenRegistry } from '@/app/shell/MainAppScaffold'
import type { TabIndex } from '@/app/shell/ShellController'
import { providePracticeEmbeds } from '@/app/screens/practice/embeds'
import { useEnglishTtsHandle } from '@/app/screens/shared/speechPractice'
import type { EverydayPhrase } from '@/domain/analysis/EverydayPhrasebook'
import { SrsScreen } from './SrsScreen'
import { ListenAndRepeatScreen } from './ListenAndRepeatScreen'
import { ScenePhrasesCard } from './EverydayPhrasebookUi'

/** The start screens' `ScenePhrasesCard(phrases, ttsReady = tts.ready, onListen = tts::speak, onOpened)`. */
function ScenePhrasesCardEmbed({ phrases, onOpened }: { phrases: readonly EverydayPhrase[]; onOpened: () => void }) {
  const tts = useEnglishTtsHandle()
  return <ScenePhrasesCard phrases={phrases} ttsReady={tts.ready} onListen={(en) => tts.speak(en)} onOpened={onOpened} />
}

providePracticeEmbeds({
  ListenAndRepeatScreen: (p) => <ListenAndRepeatScreen {...p} />,
  ScenePhrasesCard: (p) => <ScenePhrasesCardEmbed {...p} />,
})

export const reviewScreens: ShellScreenRegistry = {
  Srs: (p) => (
    <SrsScreen
      viewModel={p.viewModel}
      onNavigateToTab={(tab) => p.onNavigateToTab(tab as TabIndex)}
      onStartCase={p.startGenericCase}
    />
  ),
}

export { SrsScreen } from './SrsScreen'
export { ListenAndRepeatScreen } from './ListenAndRepeatScreen'
export {
  KeepExpressionButton, PhrasebookChip, PhrasebookRecapCard, PhrasebookSheet, RegisterBadge, ScenePhrasesCard,
} from './EverydayPhrasebookUi'
