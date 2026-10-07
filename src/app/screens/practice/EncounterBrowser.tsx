// PracticeScreen.kt:256-558 — the Encounter browser card (PRACTICE.md §2.4.2): search, count,
// Reset, the Filters toggle and the collapsible patient-voice + catalogue filters.
import { useId, useRef, useState, type ReactNode } from 'react'
import { Collapse, DropdownMenu, DropdownMenuItem, FilterChip, HorizontalDivider, IconButton, LinearProgressIndicator, OutlinedTextField, TextButton } from '@/ui/components'
import { Icon, type MaterialIconName } from '@/ui/icons/Icon'
import { useT } from '@/i18n'
import {
  ENCOUNTER_SYSTEM_LABELS, VOICE_ACCENTS, VOICE_SPEECH_STYLES, activeEncounterFilterCount,
  type EncounterCaseFilterName, type EncounterDifficultyName,
} from './practiceModel'

export interface FilterOption<T> { value: T; label: string }

/**
 * ExposedDropdownMenuBox + read-only OutlinedTextField + ExposedDropdownMenu: the field shows
 * `selectedLabel` (which may be text no option carries, e.g. "Choose a department first").
 */
export function ExposedDropdown<T>({ label, selectedLabel, options, enabled = true, onSelect, renderItem, menuClassName, testId }: {
  label: string
  selectedLabel: string
  options: readonly FilterOption<T>[]
  enabled?: boolean
  onSelect: (value: T) => void
  renderItem?: (option: FilterOption<T>) => ReactNode
  menuClassName?: string
  testId?: string
}) {
  const [expanded, setExpanded] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const id = useId()
  const open = expanded && enabled
  return (
    <div className={['prac-dropdown', enabled ? '' : 'prac-dropdown--disabled'].filter(Boolean).join(' ')} data-testid={testId}>
      <span id={`${id}-label`} className="prac-dropdown__label type-body-small">{label}</span>
      <button
        ref={anchor}
        type="button"
        className="prac-dropdown__field type-body-large"
        aria-labelledby={`${id}-label ${id}-value`}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={!enabled}
        onClick={() => { if (enabled) setExpanded(!expanded) }}
      >
        <span id={`${id}-value`} className="prac-dropdown__value">{selectedLabel}</span>
        <Icon name={open ? 'ExpandLess' : 'ExpandMore'} contentDescription={null} />
      </button>
      <DropdownMenu expanded={open} onDismissRequest={() => setExpanded(false)} anchorRef={anchor} ariaLabel={label} className={menuClassName}>
        {options.map((option, i) => (
          <DropdownMenuItem
            key={i}
            text={renderItem ? renderItem(option) : <span className="prac-ellipsis">{option.label}</span>}
            onClick={() => { onSelect(option.value); setExpanded(false) }}
          />
        ))}
      </DropdownMenu>
    </div>
  )
}

// @android EncounterFilterDropdown
/** PracticeScreen.kt:258 — every encounter filter / patient-voice picker (null = "all"). */
export function EncounterFilterDropdown(props: {
  label: string; selectedLabel: string; options: readonly FilterOption<string | null>[]; enabled?: boolean; onSelect: (value: string | null) => void
}) {
  return <ExposedDropdown {...props} testId={`filter-${props.label}`} />
}

const DIFFICULTIES: ReadonlyArray<[EncounterDifficultyName, string]> = [
  ['ALL', 'All levels'], ['BEGINNER', 'Beginner'], ['INTERMEDIATE', 'Intermediate'], ['ADVANCED', 'Advanced'],
]
const SAVED_FILTERS: ReadonlyArray<[EncounterCaseFilterName, string, MaterialIconName]> = [
  ['FAVORITES', 'Favorites', 'Star'], ['TODO', 'Do later', 'Schedule'], ['DIFFICULT', 'Marked difficult', 'Warning'],
]

export interface EncounterCatalogFiltersProps {
  categories: ReadonlyArray<readonly [string, readonly string[]]>
  availableSystems: ReadonlySet<string>
  selectedCategory: string | null
  selectedSystem: string | null
  selectedDifficulty: EncounterDifficultyName
  selectedSavedFilter: EncounterCaseFilterName
  onCategorySelected: (category: string | null) => void
  onSystemSelected: (system: string | null) => void
  onDifficultySelected: (d: EncounterDifficultyName) => void
  onSavedFilterSelected: (f: EncounterCaseFilterName) => void
}

// @android EncounterCatalogFilters
export function EncounterCatalogFilters(p: EncounterCatalogFiltersProps) {
  const t = useT()
  const subspecialties = (p.categories.find(([c]) => c === p.selectedCategory)?.[1] ?? []).filter((it) => p.availableSystems.has(it))
  return (
    <div className="prac-stack prac-stack--12">
      <div className="prac-row prac-row--gap8 prac-row--fill">
        <EncounterFilterDropdown
          label={t('Department')}
          selectedLabel={p.selectedCategory != null ? t(p.selectedCategory) : t('All departments')}
          options={[{ value: null, label: t('All departments') }, ...p.categories.map(([c]) => ({ value: c, label: t(c) }))]}
          onSelect={p.onCategorySelected}
        />
        <EncounterFilterDropdown
          label={t('Specialty')}
          selectedLabel={p.selectedCategory == null ? t('Choose a department first')
            : p.selectedSystem == null ? t('All specialties in department')
              : ENCOUNTER_SYSTEM_LABELS.get(p.selectedSystem) ?? p.selectedSystem}
          options={[{ value: null, label: t('All specialties in department') }, ...subspecialties.map((s) => ({ value: s, label: ENCOUNTER_SYSTEM_LABELS.get(s) ?? s }))]}
          enabled={p.selectedCategory != null}
          onSelect={p.onSystemSelected}
        />
      </div>
      <div className="prac-stack prac-stack--4">
        <span className="type-label-medium prac-muted">{t('Difficulty')}</span>
        <div className="prac-flow prac-flow--8" role="group" aria-label={t('Difficulty')}>
          {DIFFICULTIES.map(([d, label]) => (
            <FilterChip key={d} selected={p.selectedDifficulty === d} onClick={() => p.onDifficultySelected(d)} label={t(label)} />
          ))}
        </div>
      </div>
      <div className="prac-stack prac-stack--4">
        <span className="type-label-medium prac-muted">{t('My saved cases')}</span>
        <div className="prac-flow prac-flow--8" role="group" aria-label={t('My saved cases')}>
          {SAVED_FILTERS.map(([f, label, icon]) => (
            <FilterChip
              key={f}
              selected={p.selectedSavedFilter === f}
              leadingIcon={icon}
              onClick={() => p.onSavedFilterSelected(p.selectedSavedFilter === f ? 'ALL' : f)}
              label={t(label)}
            />
          ))}
        </div>
      </div>
    </div>
  )
}

export interface EncounterBrowserControlsProps extends EncounterCatalogFiltersProps {
  query: string
  onQueryChange: (q: string) => void
  searchBusy: boolean
  selectedAccentKey: string
  selectedStyleKey: string
  visibleCount: number
  totalCount: number
  onAccentSelected: (key: string) => void
  onStyleSelected: (key: string) => void
  onReset: () => void
}

// @android EncounterBrowserControls
export function EncounterBrowserControls(p: EncounterBrowserControlsProps) {
  const t = useT()
  const [filtersExpanded, setFiltersExpanded] = useState(false)
  const filtersId = useId()
  const activeFilterCount = activeEncounterFilterCount(
    { encounterCategory: p.selectedCategory, encounterSystem: p.selectedSystem, encounterDifficulty: p.selectedDifficulty, encounterCaseFilter: p.selectedSavedFilter },
    p.selectedAccentKey, p.selectedStyleKey)
  const accentLabel = VOICE_ACCENTS.find((it) => it.key === p.selectedAccentKey)?.label ?? p.selectedAccentKey
  const styleLabel = VOICE_SPEECH_STYLES.find((it) => it.key === p.selectedStyleKey)?.label ?? p.selectedStyleKey
  return (
    <div className="prac-browser" data-testid="encounter-browser">
      <OutlinedTextField
        value={p.query}
        onValueChange={p.onQueryChange}
        singleLine
        leadingIcon="Search"
        placeholder={t('Search diagnosis, symptom, or case')}
        aria-label={t('Search diagnosis, symptom, or case')}
        trailing={p.query.length > 0 ? <IconButton icon="Close" contentDescription={t('Clear search')} onClick={() => p.onQueryChange('')} /> : null}
      />
      {p.searchBusy && <LinearProgressIndicator ariaLabel={t('Search diagnosis, symptom, or case')} />}
      <div className="prac-row prac-row--center">
        <span className="type-label-medium prac-muted prac-grow" data-testid="encounter-count">
          {t('{visible} of {total} cases').replace('{visible}', String(p.visibleCount)).replace('{total}', String(p.totalCount))}
        </span>
        {activeFilterCount > 0 && <TextButton onClick={p.onReset}>{t('Reset')}</TextButton>}
        <TextButton onClick={() => setFiltersExpanded(!filtersExpanded)} aria-expanded={filtersExpanded} aria-controls={filtersId}>
          <Icon name="Tune" contentDescription={null} size={18} />
          <span>{activeFilterCount > 0 ? t('Filters') + ` (${activeFilterCount})` : t('Filters')}</span>
          <Icon name={filtersExpanded ? 'ExpandLess' : 'ExpandMore'} contentDescription={null} size={18} />
        </TextButton>
      </div>
      <Collapse open={filtersExpanded} id={filtersId}>
        <div className="prac-stack prac-stack--12" data-testid="encounter-filters">
          <HorizontalDivider />
          <span className="type-label-medium prac-muted">{t('Patient voice')}</span>
          <div className="prac-row prac-row--gap8 prac-row--fill">
            <EncounterFilterDropdown
              label={t('Patient accent')}
              selectedLabel={t(accentLabel)}
              options={VOICE_ACCENTS.map((it) => ({ value: it.key, label: t(it.label) }))}
              onSelect={(v) => { if (v != null) p.onAccentSelected(v) }}
            />
            <EncounterFilterDropdown
              label={t('Delivery style')}
              selectedLabel={t(styleLabel)}
              options={VOICE_SPEECH_STYLES.map((it) => ({ value: it.key, label: t(it.label) }))}
              onSelect={(v) => { if (v != null) p.onStyleSelected(v) }}
            />
          </div>
          <EncounterCatalogFilters {...p} />
        </div>
      </Collapse>
    </div>
  )
}
