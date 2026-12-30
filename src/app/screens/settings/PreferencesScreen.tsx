import { useT } from '@/i18n'
// PreferencesScreen.kt:288-812. Seven single-open cards, save-gated drafts and immediate practice
// preferences and encrypted backup/restore.
import { useEffect, useRef, useState } from 'react'
import { Button, FilterChip, IconButton, OutlinedButton, OutlinedTextField, RadioButton, SettingsSection, Slider, Switch, TextButton } from '@/ui/components'
import { useFlow } from '@/state/useFlow'
import { PracticeExperience, type PracticeExperience as Experience } from '@/domain/ui/PracticeExperience'
import { UnlockSheet } from '@/domain/analysis/UnlockSheet'
import { OpenBookMicPolicy, type OpenBookMicPolicy as MicPolicy } from '@/domain/analysis/OpenBookEngine'
import { ProviderStatus } from '@/domain/api/ModelsFetcher'
import { Telemetry } from '@/domain/analysis/Telemetry'
import { PracticeReminder, browserNotificationPlatform } from '@/pwa/Notifications'
import { ApiCostAnalyticsScreen } from '@/app/screens/history/ApiCostAnalyticsScreen'
import { KEY_GUIDE_URL_EN } from '@/app/screens/cpx/KmleCpxHomeScreen'
import type { MainViewModel } from '@/state/MainViewModel'
import { backupBlocksAppInteraction } from '@/domain/ui/MainViewModelModels'
import { browserBackupPlatform, type BackupPlatform } from '@/pwa/backupPlatform'
import { BackupDialogs } from './BackupDialogs'
import { showToast } from '@/pwa/toast'
import type { InAppUpdateController, ManualCheckResult } from '@/pwa/InAppUpdateManager'
import './settings.css'

type Section = 'connection' | 'experience' | 'practice' | 'privacy' | 'transfer' | 'advanced' | 'about'
type Provider = 'gemini' | 'openai' | 'claude'
type Draft = {
  geminiKey: string; openaiKey: string; claudeKey: string
  geminiModel: string; openaiModel: string; claudeModel: string
  geminiVoiceModel: string; openaiVoiceModel: string
  analysisBackend: string; voiceBackend: string; experience: Experience; nativeLanguage: string
  pronunciation: boolean; strict: boolean; autoSave: boolean; explanations: boolean
  azureKey: string; azureRegion: string; voiceClips: boolean
}

function voiceBaseline(vm: MainViewModel): string {
  const saved = vm.voiceBackend.value
  if (saved === 'openai' || saved === 'gemini') return saved
  if (vm.getApiKeyForBackend('gemini')) return 'gemini'
  if (vm.getApiKeyForBackend('openai')) return 'openai'
  return 'gemini'
}

function initialDraft(vm: MainViewModel): Draft {
  return {
    geminiKey: vm.getApiKeyForBackend('gemini'), openaiKey: vm.getApiKeyForBackend('openai'), claudeKey: vm.getApiKeyForBackend('claude'),
    geminiModel: vm.getModelForBackend('gemini'), openaiModel: vm.getModelForBackend('openai'), claudeModel: vm.getModelForBackend('claude'),
    geminiVoiceModel: vm.getVoiceModelForBackend('gemini'), openaiVoiceModel: vm.getVoiceModelForBackend('openai'),
    analysisBackend: vm.analysisBackend.value, voiceBackend: voiceBaseline(vm), experience: vm.practiceExperience.value ?? PracticeExperience.ALL_FEATURES,
    nativeLanguage: vm.nativeLanguage.value, pronunciation: vm.pronunciationAnalysisEnabled.value,
    strict: vm.strictListenerEnabled.value, autoSave: vm.correctionAutoSaveEnabled.value,
    explanations: vm.nativeExplanationsEnabled.value, azureKey: vm.azureSpeechKey.value, azureRegion: vm.azureSpeechRegion.value,
    voiceClips: vm.learnerAudioSavingEnabled.value,
  }
}

// @android PreferencesScreen.isDirty
function isDirty(draft: Draft, saved: Draft): boolean {
  return (Object.keys(saved) as (keyof Draft)[]).some((key) => draft[key] !== saved[key])
}

// @android PreferencesScreen.Save changes
function saveDraft(vm: MainViewModel, draft: Draft, saved: Draft): void {
  vm.updateGeminiApiKey(draft.geminiKey)
  vm.updateGeminiModel(draft.geminiModel)
  vm.updateOpenAiModel(draft.openaiModel)
  vm.updateClaudeModel(draft.claudeModel)
  vm.updateVoiceModel('gemini', draft.geminiVoiceModel)
  vm.updateVoiceModel('openai', draft.openaiVoiceModel)
  vm.setApiKeyForBackend('openai', draft.openaiKey)
  vm.setApiKeyForBackend('claude', draft.claudeKey)
  vm.updateAnalysisBackend(draft.analysisBackend)
  // ODDITY SET-1: saving an untouched chip must not undo the demo -> real switch from a new key.
  if (draft.voiceBackend !== saved.voiceBackend) vm.updateVoiceBackend(draft.voiceBackend)
  vm.updatePracticeExperience(draft.experience)
  vm.updateNativeLanguage(draft.nativeLanguage)
  vm.updatePronunciationAnalysisEnabled(draft.pronunciation)
  vm.updateStrictListenerEnabled(draft.strict)
  vm.updateCorrectionAutoSaveEnabled(draft.autoSave)
  vm.updateNativeExplanationsEnabled(draft.explanations)
  vm.updateAzureSpeechCredentials(draft.azureKey, draft.azureRegion)
  vm.updateLearnerAudioSavingEnabled(draft.voiceClips)
}

const LANGUAGES = [
  ['ko', 'Korean'], ['es', 'Spanish'], ['zh', 'Chinese'], ['ar', 'Arabic'], ['hi', 'Hindi'],
  ['pt', 'Portuguese'], ['tl', 'Tagalog'], ['ja', 'Japanese'], ['id', 'Indonesian'], ['vi', 'Vietnamese'],
] as const
const PROVIDERS: readonly Provider[] = ['gemini', 'openai', 'claude']
const AZURE_REGION = /^[A-Za-z0-9][A-Za-z0-9-]{1,38}[A-Za-z0-9]$/

// @android PrefsGroupLabel
function PrefsGroupLabel({ text }: { text: string }) {
  return <strong className="set-group-label">{text.toUpperCase()}</strong>
}

// @android PrefsSwitchRow
function PrefsSwitchRow({ title, detail, checked, onChange }: { title: string; detail: string; checked: boolean; onChange: (v: boolean) => void }) {
  return <div className="set-switch-row"><div><strong>{title}</strong>{detail.trim() !== '' && <p>{detail}</p>}</div><Switch ariaLabel={title} checked={checked} onCheckedChange={onChange} /></div>
}

// @android PrefsRadioRow
function PrefsRadioRow({ group, title, detail, selected, onSelect }: { group: string; title: string; detail: string; selected: boolean; onSelect: () => void }) {
  return <div className="set-radio"><RadioButton name={group} label={<span>{title}<small>{detail}</small></span>} selected={selected} onSelect={onSelect} /></div>
}

// @android PracticeExperienceOption
function PracticeExperienceOption({ selected, title, detail, supporting, onClick }: { selected: boolean; title: string; detail: string; supporting: string; onClick: () => void }) {
  return <label className="set-experience" data-selected={selected}>
    <input type="radio" name="practice-experience" checked={selected} onChange={onClick} />
    <span><strong>{title}</strong><span>{detail}</span><small>{supporting}</small></span>
  </label>
}

// @android ProviderStatusPill
function ProviderStatusPill({ active, status, onTest }: { active: boolean; status: ProviderStatus | undefined; onTest: () => void }) {
  const [label, tone] = status === ProviderStatus.VERIFYING ? ['Verifying…', 'VERIFYING']
    : status === ProviderStatus.VERIFIED ? ['✓ Verified', 'VERIFIED']
      : status === ProviderStatus.INVALID_KEY ? ['⚠ Invalid key', 'INVALID_KEY']
        : status === ProviderStatus.ERROR ? ['⚠ Error', 'ERROR']
          : active ? ['✓ Active', 'ACTIVE'] : ['Not set', 'NOT_SET']
  return <><span className="set-status" data-status={tone}>{label}</span>
    {active && <OutlinedButton className="set-test-key" onClick={onTest}>Test key</OutlinedButton>}</>
}

// @android ModelCombobox
function ModelCombobox({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: readonly string[] }) {
  const [open, setOpen] = useState(false)
  const candidates = [...options]
  if (value.trim() !== '' && !candidates.includes(value)) candidates.push(value)
  return <div className="set-model-combo">
    <OutlinedTextField label={label} value={value} onValueChange={onChange} trailing={<IconButton icon="ExpandMore" contentDescription={`Show ${label} options`} onClick={() => setOpen((v) => !v)} />} />
    {open && <div className="set-model-menu" role="listbox" aria-label={`${label} options`}>
      {candidates.map((option) => <button type="button" role="option" aria-selected={option === value} key={option} onClick={() => { onChange(option); setOpen(false) }}>{option}</button>)}
    </div>}
  </div>
}

const UPDATE_RESULT_COPY: Record<ManualCheckResult, string> = {
  STARTED: 'Update started — it downloads in the background.',
  ALREADY_DOWNLOADED: 'Update downloaded',
  UP_TO_DATE: "You're on the latest version.",
  // PWA-ONLY copy (WAIVERS.json update.play_fallback): no Google Play and no store page on the web.
  UNAVAILABLE: "Couldn't check for updates right now. Try again later.",
}

// @android UpdateCheckRow
// The manual route past the "not now" cooldown. The web has no store listing to fall back to, so
// an unavailable check only reports itself.
function UpdateCheckRow({ controller, toast }: { controller: InAppUpdateController | null; toast: (message: string) => void }) {
  const [checking, setChecking] = useState(false)
  return <OutlinedButton fullWidth disabled={checking} onClick={() => {
    if (controller == null) return
    setChecking(true)
    void controller.checkForUpdates(true, (result) => { setChecking(false); toast(UPDATE_RESULT_COPY[result]) })
  }}>{checking ? 'Checking for updates…' :'Check for updates'}</OutlinedButton>
}
export interface PreferencesScreenProps {
  viewModel: MainViewModel
  focusProvider?: string | null
  onNavigateBack: () => void
  onOpenImport: () => void
  onSaved: () => void
  openExternal?: (url: string) => void
  /** BuildConfig.VERSION_NAME / VERSION_CODE of this web build. */
  versionName?: string
  versionCode?: number
  /** LocalInAppUpdate.current */
  updateController?: InAppUpdateController | null
  toast?: (message: string) => void
  reminderScheduler?: Pick<PracticeReminder, 'schedule' | 'cancel'>
  setBackHandler?: (handler: (() => void) | null) => void
  backupPlatform?: BackupPlatform
}

// @android PreferencesScreen
export function PreferencesScreen({ viewModel: vm, focusProvider = null, onNavigateBack, onOpenImport, onSaved,
  openExternal = (url) => { window.open(url, '_blank', 'noopener,noreferrer') }, versionName = '0.1.0-pwa', versionCode = 0, updateController = null, toast = showToast, reminderScheduler, setBackHandler, backupPlatform,
}: PreferencesScreenProps) {
  const t = useT()
  const versionLine = `v${versionName} (${versionCode})`
  const savedRef = useRef<Draft>(initialDraft(vm))
  const saved = savedRef.current
  const [draft, setDraft] = useState<Draft>(saved)
  const patch = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }))
  const [expanded, setExpanded] = useState<Section | null>(focusProvider != null ? 'connection' : 'experience')
  const [showCost, setShowCost] = useState(false)
  const [showExportDialog, setShowExportDialog] = useState(false)
  const [restoreFile, setRestoreFile] = useState<File | null>(null)
  const platformRef = useRef<BackupPlatform | null>(null)
  if (platformRef.current == null) platformRef.current = backupPlatform ?? browserBackupPlatform()
  const restorePicker = useRef<HTMLInputElement | null>(null)
  const backup = useFlow(vm.backupState)
  const backupBusy = backup.running || backupBlocksAppInteraction(backup)
  const [reminder, setReminder] = useState(vm.isPracticeReminderEnabled())
  const [usageAnalytics, setUsageAnalytics] = useState(vm.isUsageAnalyticsEnabled())
  const [announcement, setAnnouncement] = useState('')
  const reminderRef = useRef<Pick<PracticeReminder, 'schedule' | 'cancel'> | null>(null)
  if (reminderRef.current == null) reminderRef.current = reminderScheduler ?? new PracticeReminder(vm.feedbackSettings(), browserNotificationPlatform(), {
    now: () => Date.now(), setTimeout: (fn, ms) => window.setTimeout(fn, ms), clearTimeout: (handle) => window.clearTimeout(handle as number),
  })
  const keyRefs = useRef<Record<Provider, HTMLInputElement | null>>({ gemini: null, openai: null, claude: null })
  const statuses = useFlow(vm.providerStatusMap)
  // PWA-ONLY setup funnel (DRIFT_LOG 2026-11-14): the outcome of a Settings Gemini key test, enum
  // values only (as Android: OpenAI/Claude are not counted). One event per tap of the status pill.
  const pendingGeminiCheck = useRef(false)
  useEffect(() => {
    if (!pendingGeminiCheck.current) return
    const status = statuses.get('gemini')?.status
    if (status === ProviderStatus.NOT_SET) pendingGeminiCheck.current = false
    const result = status === ProviderStatus.VERIFIED ? 'verified'
      : status === ProviderStatus.INVALID_KEY ? 'invalid_key'
        : status === ProviderStatus.ERROR ? 'error' : null
    if (result === null) return
    pendingGeminiCheck.current = false
    Telemetry.track('setup_key_check', { result, via: 'type', entry: 'settings' })
  }, [statuses])
  const analysisModels = useFlow(vm.analysisModelsMap)
  const voiceModels = useFlow(vm.voiceModelsMap)
  const speed = useFlow(vm.defaultPlaybackSpeed)
  const guided = useFlow(vm.guidedModeEnabled)
  const openBook = useFlow(vm.openBookEnabled)
  const micPolicy = useFlow(vm.openBookMicPolicy)
  const phrasebook = useFlow(vm.phrasebookEnabled)
  const sessions = useFlow(vm.sessions)
  const apiUsageEvents = useFlow(vm.apiUsageEvents)

  useEffect(() => {
    if (focusProvider !== 'gemini' && focusProvider !== 'openai' && focusProvider !== 'claude') return
    const id = window.setTimeout(() => { keyRefs.current[focusProvider]?.scrollIntoView?.({ block: 'center' }); keyRefs.current[focusProvider]?.focus() }, 250)
    return () => window.clearTimeout(id)
  }, [focusProvider])
  useEffect(() => {
    if (!setBackHandler) return
    setBackHandler(backupBusy ? () => {} : showCost ? () => setShowCost(false) : null)
    return () => setBackHandler(null)
  }, [setBackHandler, showCost, backupBusy])

  const section = (id: Section, title: string, summary: string, icon: Parameters<typeof SettingsSection>[0]['icon'], body: React.ReactNode) =>
    <SettingsSection key={id} icon={icon} title={title} summary={summary} expanded={expanded === id}
      onToggle={() => setExpanded((value) => value === id ? null : id)} expandLabel="Expand" collapseLabel="Collapse">{body}</SettingsSection>
  const connectionSummary = PROVIDERS.filter((p) => draft[`${p}Key`].trim()).map((p) => ({ gemini: 'Gemini', openai: 'OpenAI', claude: 'Claude' })[p])
  const language = LANGUAGES.find(([code]) => code === draft.nativeLanguage)?.[1] ?? 'Not set'
  const privacyItems = [draft.voiceClips && 'Voice clips', draft.pronunciation && 'Pronunciation', reminder && 'Reminder'].filter(Boolean)
  const providerLabel = (provider: string) => ({ gemini: 'Gemini', openai: 'OpenAI', claude: 'Claude' })[provider as Provider] ?? provider
  const voiceLabel = draft.voiceBackend === 'openai' ? 'OpenAI Realtime' : 'Gemini Live'
  // Kotlin Float.toString(): 1.0, 1.25, 2.5
  const speedText = Number.isInteger(speed) ? speed.toFixed(1) : String(speed)

  const keyField = (provider: Provider, label: string, errorCopy: string, valid: (v: string) => boolean) => {
    const key = `${provider}Key` as const
    const value = draft[key]
    const status = statuses.get(provider)?.status
    const showFocus = focusProvider === provider && value === saved[key]
    return <div className="set-provider" key={provider}>
      <div className="set-provider-heading"><strong>{providerLabel(provider)}</strong>
        <ProviderStatusPill active={value.trim() !== ''} status={status} onTest={() => { if (provider === 'gemini') pendingGeminiCheck.current = true; vm.verifyProviderKey(provider, value) }} /></div>
      <OutlinedTextField ref={(el) => { keyRefs.current[provider] = el as HTMLInputElement | null }} label={label} type="password" value={value}
        onValueChange={(v) => { patch(key, v); if (provider === 'gemini') pendingGeminiCheck.current = false; vm.clearProviderVerification(provider) }}
        isError={Boolean(value && !valid(value))} supportingText={value && !valid(value) ? errorCopy : undefined}
        className={showFocus ? 'set-focus-provider' : undefined} />
      {provider === 'gemini' && <div className="set-links"><TextButton onClick={() => { Telemetry.track('setup_key_link_opened', { entry: 'settings' }); openExternal('https://aistudio.google.com/apikey') }}>Get a free key</TextButton><TextButton data-testid="settings-key-guide" onClick={() => openExternal(KEY_GUIDE_URL_EN)}>Step-by-step key guide</TextButton><TextButton onClick={() => openExternal('https://aistudio.google.com/usage')}>Usage & quota (AI Studio)</TextButton></div>}
    </div>
  }

  const save = () => { if (backupBusy) return; saveDraft(vm, draft, saved); setAnnouncement('Settings saved.'); toast('Settings saved.'); onSaved() }
  if (showCost) return <ApiCostAnalyticsScreen sessions={sessions} apiUsageEvents={apiUsageEvents} onClose={() => setShowCost(false)} />

  return <div className="set-screen" data-testid="preferences-screen">
    <header className="set-header"><IconButton icon="ArrowBack" contentDescription="Back" onClick={() => { if (!backupBusy) onNavigateBack() }} /><h1>Preferences</h1></header>
    <main className="set-body">
      {section('connection', 'Providers & API keys', connectionSummary.length ? `Connected: ${connectionSummary.join(' · ')}` : 'No key connected yet', 'Key', <>
        <p className="set-info">We never collect, see, or receive your key on our servers — it goes straight from this device to the provider's official API only.</p>
        {keyField('gemini', 'Gemini API Key', "That doesn't look like a valid key — it should be a long token, often starting with 'AIza'.", UnlockSheet.looksLikeGeminiKey)}
        {keyField('openai', 'OpenAI API Key', "That doesn't look like a valid key — it should be a long token, often starting with 'sk-'.", UnlockSheet.looksLikeOpenAiKey)}
        {keyField('claude', 'Anthropic (Claude) API Key', "That doesn't look like a valid key — it should be a long token, often starting with 'sk-ant-'.", UnlockSheet.looksLikeClaudeKey)}
      </>)}
      {section('experience', 'Practice experience', draft.experience === 'EVERYDAY_ENGLISH' ? 'Everyday English only' : draft.experience === 'KOREAN_CPX' ? '한국 의사국시 CPX (한국어)' : 'All features', 'Tune', <>
        <p>Choose which practice modes appear. This never deletes or filters your history or saved reviews.</p>
        <PracticeExperienceOption selected={draft.experience === 'ALL_FEATURES'} title="All features" detail="Patient conversations + everyday English"
          supporting="Includes every practice mode and feature." onClick={() => patch('experience', 'ALL_FEATURES')} />
        <PracticeExperienceOption selected={draft.experience === 'EVERYDAY_ENGLISH'} title="Everyday English only" detail="Everyday speaking and listening"
          supporting="Patient-communication tools are hidden; history and reviews stay visible." onClick={() => patch('experience', 'EVERYDAY_ENGLISH')} />
        <PracticeExperienceOption selected={draft.experience === 'KOREAN_CPX'} title="한국 의사국시 CPX (한국어)" detail="한국어 표준화 환자와 CPX 스테이션 연습"
          supporting="병력청취·신체진찰·환자교육·PPI와 진단·계획을 한국어로 채점합니다. 영어 기록과 복습은 그대로 남습니다." onClick={() => patch('experience', 'KOREAN_CPX')} />
      </>)}
      {section('practice', 'Practice & feedback', `${language} · patient speed ${speedText}×`, 'School', <>
        <div><strong>Native language</strong><p>Used for L1-aware feedback and language-specific drills. It does not change the app UI language.</p>
          <div className="set-chips">{LANGUAGES.map(([code, name]) => <FilterChip key={code} label={name} selected={draft.nativeLanguage === code} onClick={() => patch('nativeLanguage', code)} />)}</div></div>
        <div><div className="set-speed-label"><strong>Default patient speed</strong><strong>{speedText}x</strong></div><p>0.5–2.5× · WSOLA above native speed</p>
          <Slider ariaLabel="Default patient speed" value={speed} valueRange={[0.5, 2.5]} steps={7} valueText={`${speed}x`} onValueChange={(v) => vm.updateDefaultPlaybackSpeed(Math.round(v * 100) / 100)} /></div>
        <PrefsSwitchRow title="Guided cues in Foundations" detail="Show a 'try saying ___' prompt for the next step in beginner (coaching) encounters. It fades as each skill sticks." checked={guided} onChange={(v) => vm.updateGuidedModeEnabled(v)} />
        <PrefsSwitchRow title="Open Book in clinical encounters" detail="Reveal the patient's diagnosis and what to ask about it, one level at a time. For learners whose clinical knowledge, not their English, is what stalls a case. Never affects your score." checked={openBook} onChange={(v) => vm.updateOpenBookEnabled(v)} />
        {openBook && <div><strong>Microphone while Open Book is open</strong><p>The answer sheet has levels you read and levels you say out loud. Choose what the microphone does.</p>
          {([
            [OpenBookMicPolicy.READING, "Mute only while I'm reading", 'Recommended. Muted for the candidate list and the diagnosis; live again for the checklist, the model questions and the closing script — the parts you read aloud to the patient.'],
            [OpenBookMicPolicy.ALWAYS, "Mute the whole time it's open", 'Exam-style: read, close the sheet, then speak.'],
            [OpenBookMicPolicy.NEVER, 'Never touch the microphone', 'The conversation keeps running while you read.'],
          ] as [MicPolicy, string, string][]).map(([policy, title, detail]) => <PrefsRadioRow key={policy.key} group="open-book-mic" title={title} detail={detail} selected={micPolicy.key === policy.key} onSelect={() => vm.updateOpenBookMicPolicy(policy)} />)}</div>}
        <PrefsSwitchRow title="Everyday phrasebook" detail="Offers model expressions in Survival, Lounge and Listening — the function first, the sentence last. Never opens on its own." checked={phrasebook} onChange={(v) => vm.updatePhrasebookEnabled(v)} />
        <PrefsSwitchRow title="Strict listener mode (exam gear)" detail="Speaking checks use a telephone-band signal and a tougher 'understood' bar, closer to a real phone order or noisy ward. Default off." checked={draft.strict} onChange={(v) => patch('strict', v)} />
        <PrefsSwitchRow title="Explanations in my language" detail="Correction and coaching explanations are written in your native language; the English fixes stay in English. Default off." checked={draft.explanations} onChange={(v) => patch('explanations', v)} />
        <PrefsSwitchRow title="Auto-save high-confidence errors" detail="High-confidence errors, including pronunciation observations, are saved to your tracker automatically. Turn this off if you prefer to review each one first." checked={draft.autoSave} onChange={(v) => patch('autoSave', v)} />
      </>)}
      {section('privacy', 'Data & privacy', privacyItems.length ? `On: ${privacyItems.join(' · ')}` : 'Nothing extra is stored or shared', 'PrivacyTip', <>
        <PrefsSwitchRow title="Save my voice clips" detail="Save only your spoken turns on this device as compact M4A files so they can be replayed from transcripts. AI audio is not saved. Say It practice recordings are kept the same way." checked={draft.voiceClips} onChange={(v) => patch('voiceClips', v)} />
        <PrefsSwitchRow title="Pronunciation Analysis" detail="On by default because pronunciation clarity is a core feature. Learner-turn audio is sent to Gemini twice in small batches: first for blind listening, then for diagnosis. You can turn it off here. Headphones are recommended and cost scales with speaking time." checked={draft.pronunciation} onChange={(v) => patch('pronunciation', v)} />
        <p>First checks what Gemini hears without showing the expected words, then diagnoses likely sound, stress, rhythm, or intonation causes. Confirmed findings can enter spaced repetition. This is still Gemini audio judgment, not a clinical-grade phoneme scorer.</p>
        <PrefsSwitchRow title="Daily practice reminder" detail="Send a gentle reminder about a day after your last session." checked={reminder} onChange={(v) => {
          setReminder(v); vm.setPracticeReminderEnabled(v)
          if (v) reminderRef.current?.schedule(72_000_000, "Ready for today's practice?", 'A few minutes of speaking keeps your English sharp. Tap to start a session.')
          else reminderRef.current?.cancel()
        }} />
        <PrefsSwitchRow title="Anonymous usage statistics" detail={t('prefs.telemetry_detail')} checked={usageAnalytics} onChange={(v) => {
          setUsageAnalytics(v); vm.setUsageAnalyticsEnabled(v)
        }} />
      </>)}
      {section('transfer', 'Backup & restore', 'Import a conversation · back up and restore your data', 'ImportExport', <>
        <div><strong>Import a Conversation</strong><p>Already practiced on ChatGPT or Gemini? Paste that conversation here to get it scored and tracked.</p><OutlinedButton onClick={() => { if (!backupBusy) onOpenImport() }}>Import</OutlinedButton></div>
        <hr /><div><strong>Encrypted app backup</strong><p>Move your practice history, feedback, review progress, settings, and optional saved voice clips to another device. API keys are never included.</p>
          <div className="set-links"><OutlinedButton disabled={backup.running} onClick={() => setShowExportDialog(true)}>Back up</OutlinedButton><Button disabled={backup.running} onClick={() => restorePicker.current?.click()}>Restore</Button></div>
          <input ref={restorePicker} className="set-sr-only" type="file" accept=".bsebackup,application/octet-stream,application/zip" aria-label="Choose backup file" onChange={(event) => { const file = event.target.files?.[0]; if (file) setRestoreFile(file); event.target.value = '' }} /></div>
      </>)}
      {section('advanced', 'Advanced', `Feedback ${providerLabel(draft.analysisBackend)} · voice ${voiceLabel}`, 'Tune', <>
        <p>These already ship with sensible defaults. Change them only if you have a reason to.</p>
        <PrefsGroupLabel text="FEEDBACK AI (POST-SESSION ANALYSIS)" /><div className="set-chips">{PROVIDERS.map((p) => <FilterChip key={p} label={providerLabel(p)} selected={draft.analysisBackend === p} onClick={() => patch('analysisBackend', p)} />)}</div>
        <PrefsGroupLabel text="VOICE BACKEND" /><div className="set-chips"><FilterChip label="Gemini Live" selected={draft.voiceBackend === 'gemini'} onClick={() => patch('voiceBackend', 'gemini')} /><FilterChip label="OpenAI Realtime" selected={draft.voiceBackend === 'openai'} onClick={() => patch('voiceBackend', 'openai')} /></div>
        <PrefsGroupLabel text="ANALYSIS MODELS" />
        <ModelCombobox label="Gemini analysis model" value={draft.geminiModel} onChange={(v) => patch('geminiModel', v)} options={analysisModels.get('gemini') ?? []} />
        <ModelCombobox label="OpenAI analysis model" value={draft.openaiModel} onChange={(v) => patch('openaiModel', v)} options={analysisModels.get('openai') ?? []} />
        <ModelCombobox label="Claude analysis model" value={draft.claudeModel} onChange={(v) => patch('claudeModel', v)} options={analysisModels.get('claude') ?? []} />
        <PrefsGroupLabel text="LIVE VOICE MODELS" />
        <ModelCombobox label="Gemini Live voice model" value={draft.geminiVoiceModel} onChange={(v) => patch('geminiVoiceModel', v)} options={voiceModels.get('gemini') ?? []} />
        <ModelCombobox label="OpenAI Realtime voice model" value={draft.openaiVoiceModel} onChange={(v) => patch('openaiVoiceModel', v)} options={voiceModels.get('openai') ?? []} />
        <PrefsGroupLabel text="SPECIALIST PRONUNCIATION ENGINE" />
        <p>{draft.azureKey.trim() && draft.azureRegion.trim() ? 'Azure Speech listens blind first and diagnoses only failed turns. Gemini receives text evidence only and remains the automatic fallback.' : 'Optional: add Azure Speech credentials for specialist diagnosis. Without them, the current Gemini path continues unchanged.'}</p>
        <OutlinedTextField label="Azure Speech key" type="password" value={draft.azureKey} onValueChange={(v) => patch('azureKey', v)} />
        <OutlinedTextField label="Azure region (for example: koreacentral)" value={draft.azureRegion} onValueChange={(v) => patch('azureRegion', v.trim())}
          isError={Boolean(draft.azureRegion && !AZURE_REGION.test(draft.azureRegion))}
          supportingText={Boolean(draft.azureKey.trim()) !== Boolean(draft.azureRegion.trim()) ? 'Both the Azure key and region are required.' : draft.azureRegion && !AZURE_REGION.test(draft.azureRegion) ? 'Enter the resource region name, not a URL.' : undefined} />
        <p className="set-principle">Pass/fail is based on what blind speech recognition heard, not Azure's accent, fluency, prosody, or overall pronunciation score.</p>
      </>)}
      {section('about', 'About & usage', versionLine, 'Info', <>
        <OutlinedButton fullWidth onClick={() => setShowCost(true)}>2026 AI Provider Pricing & Cumulative API Cost</OutlinedButton>
        <p>Bedside English: Talk & Train — {versionLine}</p>
        <UpdateCheckRow controller={updateController} toast={toast} />
        <div className="set-links"><OutlinedButton onClick={() => openExternal('https://bedsideenglish.com/')}>Landing page</OutlinedButton><OutlinedButton onClick={() => openExternal('https://github.com/boyskier/BedsideEnglish-Android')}>GitHub</OutlinedButton><OutlinedButton onClick={() => openExternal('https://bedsideenglish.com/privacy')}>Privacy policy</OutlinedButton></div>
      </>)}
    </main>
    <footer className="set-footer">{isDirty(draft, saved) && <span className="set-unsaved">You have unsaved changes</span>}
      <Button fullWidth onClick={save}>Save changes</Button><span className="set-sr-only" role="status">{announcement}</span></footer>
    <BackupDialogs viewModel={vm} platform={platformRef.current} exportOpen={showExportDialog} onCloseExport={() => setShowExportDialog(false)}
      restoreFile={restoreFile} onCloseRestore={() => setRestoreFile(null)} />
  </div>
}
