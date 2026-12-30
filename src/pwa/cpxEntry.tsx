// PWA-only website entry. Keep the destination across onboarding, API setup and reload.
import { createContext, useContext, useState, type ReactNode } from 'react'
import type { MainViewModel } from '@/state/MainViewModel'
import { TextButton } from '@/ui/components'

const STORAGE_KEY = 'cpx:website-entry:v1'
export interface CpxEntry { id: string; title: string; error?: boolean }
interface EntryLocation { search: string; pathname: string; hash: string }

export async function resolveCpxEntry(vm: MainViewModel, location: EntryLocation, storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null): Promise<CpxEntry | null> {
  const params = new URLSearchParams(location.search)
  let id: string | null = null
  try { id = params.has('cpx') ? params.get('cpx') : storage?.getItem(STORAGE_KEY) ?? null } catch { /* URL still works without storage. */ }
  if (id == null) return null
  // Never use a URL parameter as a content path or as HTML.
  const safe = /^[a-z][a-z0-9_]{0,63}$/.test(id)
  vm.updatePracticeExperience('KOREAN_CPX')
  if (vm.onboardingCompleted.value && !vm.geminiApiKey.value.trim() && !vm.openAiApiKey.value.trim()) vm.updateVoiceBackend('demo')
  let entry: CpxEntry = { id: '', title: '연결된 임상표현을 찾지 못했습니다.', error: true }
  try {
    const list = safe ? await vm.loadKmlePresentations() : null
    if (safe && list?.length === 0) throw new Error('Station content unavailable')
    const p = list?.find((p) => p.id === id)
    if (p) entry = { id: p.id, title: p.title }
  } catch { entry = { id: safe ? id : '', title: '임상표현을 불러오지 못했습니다. 연결을 확인하고 새로고침해 주세요.', error: true } }
  try {
    if (!entry.error) storage?.setItem(STORAGE_KEY, entry.id)
    else storage?.removeItem(STORAGE_KEY)
  } catch { /* Storage is optional; the URL retains the request. */ }
  return entry
}

const Context = createContext<{ entry: CpxEntry | null; clear: () => void }>({ entry: null, clear: () => {} })
export function CpxEntryProvider({ initial, children }: { initial: CpxEntry | null; children: ReactNode }) {
  const [entry, setEntry] = useState(initial)
  const clear = () => {
    setEntry(null)
    try { window.sessionStorage.removeItem(STORAGE_KEY) } catch { /* optional */ }
    const url = new URL(window.location.href)
    url.searchParams.delete('cpx')
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
  }
  return <Context.Provider value={{ entry, clear }}>{children}</Context.Provider>
}
export const useCpxEntry = () => useContext(Context)

export function CpxEntryNotice() {
  const { entry, clear } = useCpxEntry()
  if (!entry) return null
  return <aside className="cpx-entry-notice" aria-label="웹페이지에서 연결한 임상표현">
    <p className="type-title-medium">{entry.error ? entry.title : `${entry.title} 연습으로 이어집니다`}</p>
    {!entry.error && <p className="type-body-medium">설정을 마치거나 키 없이 둘러보기를 선택해도 이 임상표현으로 돌아옵니다.</p>}
    <TextButton onClick={clear}>바로가기 해제</TextButton>
  </aside>
}
