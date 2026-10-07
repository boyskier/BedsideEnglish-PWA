// Port of ui/screens/ImportTranscriptScreen.kt (HISTORY_IMPORT_COST.md §2.10): paste (or share /
// upload) a conversation held elsewhere, choose how to score it, and run it through the same
// analysis → feedback → SRS pipeline as a live session (MainViewModel.importTranscript).
//
// Web adaptation (§8, PLATFORM_MAPPING.md UX-PLAT-018): iOS home-screen PWAs cannot be share
// targets, so beside paste the form offers a text-file upload that fills the same field.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, FilterChip, IconButton, OutlinedButton, OutlinedTextField, RadioButton, CircularProgressIndicator, TopAppBar } from '@/ui/components'
import { Icon } from '@/ui/icons/Icon'
import { useT } from '@/i18n'
import { useFlow } from '@/state/useFlow'
import type { MainViewModel } from '@/state/MainViewModel'
import { ImportSpeakerOrder, TranscriptImportParser } from '@/domain/analysis/TranscriptImportParser'
import { ImportDomain, MAX_SHARED_IMPORT_CHARS } from '@/domain/ui/MainViewModelModels'
import { ktIsBlank } from '@/lib/kt'
import { useHistoryPlatform } from './HistoryPlatform'
import './history.css'

export interface ImportTranscriptScreenProps {
  viewModel: MainViewModel
  prefillText?: string | null
  onConsumedPrefill?: () => void
  onNavigateBack: () => void
}

const DOMAIN_OPTIONS: readonly [ImportDomain, string][] = [
  [ImportDomain.CLINICAL, 'import.domain_clinical'],
  [ImportDomain.SURVIVAL, 'import.domain_survival'],
  [ImportDomain.INTERVIEW, 'import.domain_interview'],
]

const SPEAKER_OPTIONS: readonly [ImportSpeakerOrder, string][] = [
  [ImportSpeakerOrder.LEARNER_FIRST, 'import.speaker_order_me'],
  [ImportSpeakerOrder.OTHER_FIRST, 'import.speaker_order_them'],
]

// @android ImportTranscriptScreen
export function ImportTranscriptScreen({ viewModel: vm, prefillText = null, onConsumedPrefill = () => {}, onNavigateBack }: ImportTranscriptScreenProps) {
  const t = useT()
  const platform = useHistoryPlatform()
  const uiState = useFlow(vm.importUiState)
  const [domain, setDomain] = useState<ImportDomain>(ImportDomain.CLINICAL)
  const [transcriptText, setTranscriptText] = useState('')
  const [showWhyThisHelps, setShowWhyThisHelps] = useState(false)
  const [speakerOrder, setSpeakerOrder] = useState<ImportSpeakerOrder>(ImportSpeakerOrder.LEARNER_FIRST)
  // The banner keys off its own flag: pendingImportText is consumed at once (ODDITY HIST-1).
  const [receivedFromShare, setReceivedFromShare] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)

  // Speaker-less text is split by alternating roles, so who opens decides which half is scored.
  const needsSpeakerOrder = useMemo(
    () => !ktIsBlank(transcriptText) && !TranscriptImportParser.hasSpeakerLabels(transcriptText), [transcriptText])
  const previewTurns = useMemo(
    () => (needsSpeakerOrder ? TranscriptImportParser.parse(transcriptText, speakerOrder).slice(0, 2) : []),
    [transcriptText, speakerOrder, needsSpeakerOrder])

  // A share hand-off lands here once, then is cleared so returning later never re-pastes it.
  useEffect(() => {
    if (prefillText != null && !ktIsBlank(prefillText)) {
      setTranscriptText(prefillText)
      setReceivedFromShare(true)
      onConsumedPrefill()
    }
  }, [prefillText]) // eslint-disable-line react-hooks/exhaustive-deps

  const onTextChange = (text: string) => {
    setTranscriptText(text)
    if (uiState.error != null) vm.clearImportError()
  }

  const onFilePicked = async (file: File | undefined) => {
    if (file == null) return
    try {
      // The same cap as a share hand-off (MAX_SHARED_IMPORT_CHARS): a whole chat export must not stall the parser.
      onTextChange((await platform.readTextFile(file)).slice(0, MAX_SHARED_IMPORT_CHARS))
    } catch (e) {
      vm.handleUiException('reading the conversation file', e)
    }
  }

  if (uiState.isAnalyzing) {
    return (
      <div className="hist-import-analyzing" data-testid="import-analyzing">
        <CircularProgressIndicator ariaLabel={null} />
        <p className="type-body-medium">{t('import.analyzing')}</p>
      </div>
    )
  }

  return (
    <div className="hist-import" data-testid="import-screen">
      <TopAppBar
        title={t('import.title')}
        // The Android arrow has no contentDescription; the web control still needs a name (UX-DS-014).
        navigationIcon={<IconButton icon="ArrowBack" contentDescription={t('Back')} autoMirrored onClick={onNavigateBack} />}
      />
      <main className="hist-import-body">
        <p className="type-body-medium hist-muted">{t('import.subtitle')}</p>

        {receivedFromShare && (
          <div className="hist-share-banner type-body-small" role="status" data-testid="shared-banner">{t('import.shared_banner')}</div>
        )}

        <button type="button" className="hist-why" aria-expanded={showWhyThisHelps} data-testid="why-card" onClick={() => setShowWhyThisHelps(!showWhyThisHelps)}>
          <span className="hist-row hist-gap-8">
            <Icon name="Info" contentDescription={null} tint="var(--color-primary)" />
            <span className="type-label-large hist-bold hist-grow">{t('import.why_this_helps_title')}</span>
            <Icon name={showWhyThisHelps ? 'ExpandLess' : 'ExpandMore'} contentDescription={null} />
          </span>
          {showWhyThisHelps && <span className="type-body-small hist-muted hist-why-body" data-testid="why-body">{t('import.why_this_helps_body')}</span>}
        </button>

        <h2 className="type-title-small hist-bold">{t('import.domain_label')}</h2>
        <div className="hist-col hist-gap-8" role="radiogroup" aria-label={t('import.domain_label')}>
          {DOMAIN_OPTIONS.map(([option, labelKey]) => (
            <div key={option} className={`hist-radio-card${domain === option ? ' hist-radio-card--selected' : ''}`} data-testid="domain-card" data-selected={domain === option}>
              <RadioButton name="import-domain" selected={domain === option} onSelect={() => setDomain(option)} label={t(labelKey)} />
            </div>
          ))}
        </div>

        <h2 className="type-title-small hist-bold">{t('import.paste_label')}</h2>
        <p className="type-body-small hist-muted">{t('import.paste_hint')}</p>
        <OutlinedTextField
          value={transcriptText}
          onValueChange={onTextChange}
          singleLine={false}
          minLines={9}
          className="hist-paste"
          placeholder={t('import.paste_placeholder')}
          aria-label={t('import.paste_label')}
          isError={uiState.error != null}
        />
        <div className="hist-row">
          <OutlinedButton icon="FileUpload" onClick={() => fileInput.current?.click()}>{t('prefs.import')}</OutlinedButton>
          <input ref={fileInput} type="file" accept=".txt,.md,.text,text/plain,text/markdown" className="hist-file-input"
            data-testid="import-file" aria-label={t('prefs.import')}
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; void onFilePicked(f) }} />
        </div>

        {needsSpeakerOrder && (
          <section className="hist-speaker-card" data-testid="speaker-card">
            <span className="type-label-large hist-bold">{t('import.speaker_order_title')}</span>
            <span className="type-body-small hist-muted">{t('import.speaker_order_note')}</span>
            <div className="hist-row hist-gap-8">
              {SPEAKER_OPTIONS.map(([option, labelKey]) => (
                <FilterChip key={option} selected={speakerOrder === option} label={t(labelKey)} onClick={() => setSpeakerOrder(option)} />
              ))}
            </div>
            {previewTurns.map(([role, text], index) => (
              <span key={index} className={`type-body-small hist-lines-1 ${role === 'doctor' ? 'hist-bold' : 'hist-normal'}`} data-testid="preview-turn">
                {`${role === 'doctor' ? t('import.speaker_you') : t('import.speaker_them')}: ` + text.slice(0, 60)}
              </span>
            ))}
          </section>
        )}

        {uiState.error != null && <p className="type-body-small hist-error" role="alert" data-testid="import-error">{uiState.error}</p>}

        <Button fullWidth icon="FactCheck" disabled={ktIsBlank(transcriptText)}
          onClick={() => { void vm.importTranscript(domain, transcriptText, speakerOrder) }}>
          {t('import.analyze_button')}
        </Button>
        <div className="hist-spacer-24" />
      </main>
    </div>
  )
}
