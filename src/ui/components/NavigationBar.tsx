// Material3 NavigationBar / NavigationBarItem, presentational. The shell (another agent) owns the
// tab state; `buildMainTabs` reproduces the item list MainActivity.kt MainAppScaffold renders:
//   English experiences: Home(0) / Practice(1) / Pronunciation Lab(4) / SRS Reviews(2) / History(3)
//   Korean CPX:          스테이션(0) / 기록(3)
// Labels fold to icon-only at extreme text scale (Android: fontScale ≥ 1.8) while the icon
// contentDescription keeps each tab announced. Bottom safe-area padding (UX-DS-021).
import { useEffect, useState, type ReactNode } from 'react'
import { Icon, type MaterialIconName } from '../icons/Icon'
import { rootFontScale } from './a11y'

export interface NavigationBarItemSpec {
  /** Android `currentTab` screen index this item selects. */
  tab: number
  icon: MaterialIconName
  label: string
  /** Icon contentDescription (becomes the accessible name). */
  contentDescription: string
}

/**
 * Tab items in Android order. `t` is the English translation lookup (LocalTranslate); Korean CPX
 * copy is literal Korean in MainActivity.kt and never translated.
 */
export function buildMainTabs(koreanCpx: boolean, t: (key: string) => string): NavigationBarItemSpec[] {
  const items: NavigationBarItemSpec[] = [
    { tab: 0, icon: 'Dashboard', label: koreanCpx ? '스테이션' : t('Home'), contentDescription: koreanCpx ? 'CPX 스테이션' : t('Home') },
  ]
  // The Korean CPX track has no English practice, pronunciation, or SRS tools.
  if (!koreanCpx) {
    items.push(
      { tab: 1, icon: 'PlayCircle', label: t('Practice'), contentDescription: t('Practice') },
      { tab: 4, icon: 'Mic', label: t('nav.pron_lab'), contentDescription: t('nav.pron_lab') },
      { tab: 2, icon: 'Error', label: t('SRS Reviews'), contentDescription: t('SRS Reviews') },
    )
  }
  items.push({ tab: 3, icon: 'History', label: koreanCpx ? '기록' : t('History'), contentDescription: koreanCpx ? '채점 기록' : t('History') })
  return items
}

/** Android threshold: `LocalDensity.current.fontScale >= 1.8f` drops the labels. */
export const EXTREME_FONT_SCALE = 1.8
/** Web addition: page zoom shrinks the CSS viewport instead of raising fontScale; below this
 *  width per item the labels cannot fit and fold the same way. */
export const MIN_LABELLED_ITEM_WIDTH_PX = 56

export function isExtremeTextScale(itemCount: number, win: Window = window): boolean {
  if (rootFontScale(win.document) >= EXTREME_FONT_SCALE) return true
  const width = win.innerWidth
  return width > 0 && itemCount > 0 && width / itemCount < MIN_LABELLED_ITEM_WIDTH_PX
}

export function useExtremeTextScale(itemCount: number): boolean {
  const [extreme, setExtreme] = useState(() => (typeof window === 'undefined' ? false : isExtremeTextScale(itemCount)))
  useEffect(() => {
    const update = () => setExtreme(isExtremeTextScale(itemCount))
    update()
    window.addEventListener('resize', update)
    window.visualViewport?.addEventListener('resize', update)
    return () => {
      window.removeEventListener('resize', update)
      window.visualViewport?.removeEventListener('resize', update)
    }
  }, [itemCount])
  return extreme
}

export interface NavigationBarProps {
  items: NavigationBarItemSpec[]
  selectedTab: number
  onSelect: (tab: number) => void
  /** Accessible name of the landmark. */
  ariaLabel?: string
  /** Override text-scale detection (tests / screenshots). */
  labelsHidden?: boolean
  className?: string
  /** Per-item wrapper hook (tutorial spotlight anchors measure these). */
  itemRef?: (tab: number, el: HTMLButtonElement | null) => void
}

// NavigationBar(containerColor = colorScheme.surface, tonalElevation = 8.dp)
export function NavigationBar({ items, selectedTab, onSelect, ariaLabel, labelsHidden, className, itemRef }: NavigationBarProps) {
  const autoExtreme = useExtremeTextScale(items.length)
  const hideLabels = labelsHidden ?? autoExtreme
  return (
    <nav className={['md-nav-bar', className ?? ''].filter(Boolean).join(' ')} aria-label={ariaLabel}>
      {items.map((it) => (
        <NavigationBarItem
          key={it.tab}
          selected={it.tab === selectedTab}
          onClick={() => onSelect(it.tab)}
          icon={<Icon name={it.icon} contentDescription={null} />}
          label={hideLabels ? null : it.label}
          contentDescription={it.contentDescription}
          buttonRef={itemRef ? (el) => itemRef(it.tab, el) : undefined}
        />
      ))}
    </nav>
  )
}

export interface NavigationBarItemProps {
  selected: boolean
  onClick: () => void
  icon: ReactNode
  /** null → icon-only (alwaysShowLabel = false at extreme font scale). */
  label: string | null
  contentDescription: string
  buttonRef?: (el: HTMLButtonElement | null) => void
}

export function NavigationBarItem({ selected, onClick, icon, label, contentDescription, buttonRef }: NavigationBarItemProps) {
  return (
    <button
      ref={buttonRef}
      type="button"
      className={['md-nav-item', selected ? 'md-nav-item--selected' : ''].filter(Boolean).join(' ')}
      aria-label={contentDescription}
      aria-current={selected ? 'page' : undefined}
      onClick={onClick}
    >
      <span className="md-nav-item__indicator">{icon}</span>
      {label != null && <span className="md-nav-item__label type-label-medium" aria-hidden="true">{label}</span>}
    </button>
  )
}
