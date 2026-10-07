// WikiScreen.kt:68-842. Native DOM guide view over the bundled Markdown; text is never inserted
// as HTML. Search, TOC, language override and internal links share the pure MarkdownGuideParser.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { CircularProgressIndicator, IconButton, OutlinedTextField, TextButton } from '@/ui/components'
import { HowItWorksInfoButton } from '@/app/screens/onboarding/CoachDialogs'
import { useFlow } from '@/state/useFlow'
import type { MainViewModel } from '@/state/MainViewModel'
import { findSearchMatches, parseMarkdownGuide, resolveAnchorBlockIndex, slugify, type InlineSpan, type MdBlock, type SearchMatch, type TableAlign, type TableCell } from '@/domain/ui/MarkdownGuideParser'

const NAMES: Record<string, string> = {
  en: 'English (en)', ko: '한국어 (ko)', es: 'Español (es)', zh: '中文 (zh)', ar: 'العربية (ar)', hi: 'हिन्दी (hi)',
  pt: 'Português (pt)', tl: 'Tagalog (tl)', fr: 'Français (fr)', ja: '日本語 (ja)', de: 'Deutsch (de)',
  id: 'Bahasa Indonesia (id)', vi: 'Tiếng Việt (vi)', ru: 'Русский (ru)', bn: 'বাংলা (bn)',
  it: 'Italiano (it)', th: 'ไทย (th)', tr: 'Türkçe (tr)',
}

export interface WikiScreenProps {
  viewModel: MainViewModel
  onNavigateBack?: () => void
  loadGuide?: (lang: string) => Promise<string>
  listLanguages?: () => Promise<string[]>
  openExternal?: (url: string) => void
}

// @android GuideLanguageMenu
export function GuideLanguageMenu({ available, selected, onSelect }: { available: readonly string[]; selected: string; onSelect: (code: string) => void }) {
  const [open, setOpen] = useState(false)
  return <div className="set-guide-lang"><TextButton aria-label="Language" onClick={() => setOpen((v) => !v)}>{NAMES[selected] ?? selected.toUpperCase()}</TextButton>
    {open && <div className="set-guide-lang-menu" role="listbox" aria-label="Guide languages">
      {available.map((code) => <button type="button" role="option" aria-selected={selected === code} key={code} onClick={() => { onSelect(code); setOpen(false) }}>{NAMES[code] ?? code.toUpperCase()}</button>)}
    </div>}
  </div>
}

// @android rememberGuidePalette
// The reading palette (link / inline code / search highlight / flash) follows the app theme, which
// follows the system setting; guide.css holds the two colour sets keyed by this value.
export function useGuidePalette(): 'light' | 'dark' {
  const query = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null
  const [dark, setDark] = useState(query?.matches ?? false)
  useEffect(() => {
    if (!query?.addEventListener) return
    const listener = (event: MediaQueryListEvent) => setDark(event.matches)
    query.addEventListener('change', listener)
    return () => query.removeEventListener('change', listener)
  }, [query])
  return dark ? 'dark' : 'light'
}

type Highlight = (text: string, blockIndex: number, offset: number) => ReactNode

// @android MarkdownInlineText
function MarkdownInlineText({ spans, blockIndex, highlight, onLink }: { spans: InlineSpan[]; blockIndex: number; highlight: Highlight; onLink: (url: string) => void }) {
  let offset = 0
  return <>{spans.map((span, i) => {
    const start = offset; offset += span.text.length
    const text = highlight(span.text, blockIndex, start)
    if (span.kind === 'LINK') return <button type="button" className="set-guide-link" key={i} onClick={() => onLink(span.url ?? '')}>{text}</button>
    if (span.kind === 'CODE') return <code key={i}>{text}</code>
    if (span.kind === 'BOLD') return <strong key={i}>{text}</strong>
    if (span.kind === 'ITALIC') return <em key={i}>{text}</em>
    if (span.kind === 'BOLD_ITALIC') return <strong key={i}><em>{text}</em></strong>
    return <span key={i}>{text}</span>
  })}</>
}

// @android TableRowView
function TableRowView({ cells, alignments, header, onLink }: { cells: TableCell[]; alignments: TableAlign[]; header: boolean; onLink: (url: string) => void }) {
  return <div className={header ? 'set-guide-table-row set-guide-table-header' : 'set-guide-table-row'} role="row">
    {cells.map((value, i) => <span key={i} role={header ? 'columnheader' : 'cell'} className="set-guide-cell" style={{ textAlign: (alignments[i] ?? 'LEFT').toLowerCase() as 'left' | 'center' | 'right' }}>
      {value.linkUrl ? <button type="button" className="set-guide-link" onClick={() => onLink(value.linkUrl!)}>{value.text}</button>
        : value.bold ? <strong>{value.text}</strong> : value.text}
    </span>)}
  </div>
}

// @android GuideTableView
function GuideTableView({ block, onLink }: { block: Extract<MdBlock, { kind: 'Table' }>; onLink: (url: string) => void }) {
  return <div className="set-guide-table" role="table">
    <TableRowView cells={block.headers} alignments={block.alignments} header onLink={onLink} />
    {block.rows.map((row, r) => <TableRowView key={r} cells={row} alignments={block.alignments} header={false} onLink={onLink} />)}
  </div>
}

// @android TocRow
function TocRow({ level, text, onClick }: { level: number; text: string; onClick: () => void }) {
  return <button type="button" className={`set-guide-toc-row set-guide-toc-row--${level}`} style={{ paddingLeft: 16 + (level - 1) * 16 }} onClick={onClick}>{text}</button>
}

// @android WikiScreen
export function WikiScreen({ viewModel: vm, onNavigateBack, loadGuide, listLanguages,
  openExternal = (url) => { window.open(url, '_blank', 'noopener,noreferrer') },
}: WikiScreenProps) {
  const uiLanguage = useFlow(vm.uiLanguage)
  const [available, setAvailable] = useState<string[]>(['en'])
  const [override, setOverride] = useState<string | null>(null)
  const language = override ?? (available.includes(uiLanguage) ? uiLanguage : 'en')
  const [blocks, setBlocks] = useState<MdBlock[] | null>(null)
  const [query, setQuery] = useState('')
  const [pending, setPending] = useState(false)
  const [matches, setMatches] = useState<SearchMatch[]>([])
  const [matchIndex, setMatchIndex] = useState(-1)
  const [toc, setToc] = useState(false)
  const [flash, setFlash] = useState(-1)
  const blockRefs = useRef<(HTMLElement | null)[]>([])
  const reducedMotion = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const palette = useGuidePalette()

  const readGuide = useCallback(async (code: string) => {
    if (loadGuide) return loadGuide(code)
    return vm.loadAsset(`guides/USER_GUIDE_${code.toUpperCase()}.md`)
  }, [loadGuide, vm])
  useEffect(() => {
    let active = true
    void (async () => {
      const names = listLanguages ? await listLanguages() : await vm.listAssets('guides')
      const codes = names.map((name) => /^USER_GUIDE_([A-Za-z]+)\.md$/i.exec(name)?.[1]?.toLowerCase() ?? name.toLowerCase())
        .filter((code) => /^[a-z]+$/.test(code))
      if (active) setAvailable([...new Set(codes.length ? codes : ['en'])].sort())
    })()
    return () => { active = false }
  }, [listLanguages, vm])
  useEffect(() => {
    let active = true
    setBlocks(null)
    void (async () => {
      const text = await readGuide(language) || (language === 'en' ? '' : await readGuide('en')) || '# Error\n\nUser guide file not found.'
      if (active) setBlocks(parseMarkdownGuide(text))
    })()
    return () => { active = false }
  }, [language, readGuide])
  useEffect(() => {
    if (!query.trim()) { setPending(false); setMatches([]); setMatchIndex(-1); return }
    setPending(true)
    const timer = window.setTimeout(() => {
      const next = findSearchMatches(blocks ?? [], query)
      setMatches(next); setMatchIndex(next.length ? 0 : -1); setPending(false)
    }, 180)
    return () => window.clearTimeout(timer)
  }, [blocks, query])

  const jump = useCallback((index: number) => {
    if (index < 0) return
    blockRefs.current[index]?.scrollIntoView?.({ block: 'start', behavior: reducedMotion ? 'instant' : 'smooth' })
    setFlash(index)
    window.setTimeout(() => setFlash((current) => current === index ? -1 : current), 500)
  }, [reducedMotion])
  useEffect(() => { if (matches.length) jump(matches[0].blockIndex) }, [matches, jump])
  const moveMatch = (step: number) => {
    if (!matches.length) return
    const next = (matchIndex + step + matches.length) % matches.length
    setMatchIndex(next); jump(matches[next].blockIndex)
  }
  const follow = (url: string) => {
    if (url.startsWith('#')) jump(resolveAnchorBlockIndex(blocks ?? [], slugify(url.slice(1))) ?? -1)
    else if (/^https?:\/\//.test(url)) openExternal(url)
  }

  // Highlight ranges are indexed over the parser's flattened block text, so style spans can be
  // split without changing the user's visible text or parsing markup as HTML.
  const highlighted = (text: string, blockIndex: number, offset: number): ReactNode => {
    const ranges = matches.map((m, i) => ({ ...m, i })).filter((m) => m.blockIndex === blockIndex && m.start < offset + text.length && m.start + m.length > offset)
    if (!ranges.length) return text
    const parts: ReactNode[] = [], cuts = new Set<number>([0, text.length])
    for (const m of ranges) { cuts.add(Math.max(0, m.start - offset)); cuts.add(Math.min(text.length, m.start + m.length - offset)) }
    const points = [...cuts].sort((a, b) => a - b)
    for (let i = 0; i < points.length - 1; i++) {
      const start = points[i], end = points[i + 1], current = ranges.find((m) => m.start - offset <= start && m.start + m.length - offset >= end)
      parts.push(current ? <mark key={i} className={current.i === matchIndex ? 'set-guide-match set-guide-match--current' : 'set-guide-match'}>{text.slice(start, end)}</mark> : text.slice(start, end))
    }
    return parts
  }
  const inline = (spans: InlineSpan[], index: number): ReactNode =>
    <MarkdownInlineText spans={spans} blockIndex={index} highlight={highlighted} onLink={follow} />
  // @android GuideBlockView
  const blockView = (block: MdBlock, index: number) => {
    let body: ReactNode
    switch (block.kind) {
      case 'Heading': {
        const content = highlighted(block.text, index, 0)
        body = block.level === 1 ? <><h1>{content}</h1><hr /></> : block.level === 2 ? <h2>{content}</h2> : <h3>{content}</h3>
        break
      }
      case 'Paragraph': body = <p>{inline(block.spans, index)}</p>; break
      case 'BulletItem': body = <div className="set-guide-list" style={{ paddingLeft: 16 + (block.indent ?? 0) }}><strong>•  </strong>{inline(block.spans, index)}</div>; break
      case 'NumberedItem': body = <div className="set-guide-list" style={{ paddingLeft: 16 + (block.indent ?? 0) }}><strong>{block.number}.  </strong>{inline(block.spans, index)}</div>; break
      case 'Quote': body = <blockquote>{inline(block.spans, index)}</blockquote>; break
      case 'CodeBlock': body = <pre><code>{highlighted(block.code, index, 0)}</code></pre>; break
      case 'HorizontalRule': body = <hr />; break
      case 'Blank': body = <div className="set-guide-blank" />; break
      case 'Table': body = <GuideTableView block={block} onLink={follow} />; break
    }
    return <div key={index} ref={(el) => { blockRefs.current[index] = el }} className={`set-guide-block set-guide-block--${block.kind.toLowerCase()}${flash === index ? ' set-guide-flash' : ''}`} data-block-index={index}>{body}</div>
  }

  return <div className="set-guide" data-testid="wiki-screen" data-guide-palette={palette} data-reduced-motion={reducedMotion ? 'true' : undefined}>
    <header className="set-guide-toolbar"><div className="set-guide-top">
      {onNavigateBack && <IconButton icon="ArrowBack" contentDescription="Back" onClick={onNavigateBack} />}
      <strong>Bedside English Help Wiki</strong>
      <IconButton icon="MenuBook" contentDescription="Table of Contents" onClick={() => setToc((v) => !v)} />
      <HowItWorksInfoButton />
      <GuideLanguageMenu available={available} selected={language} onSelect={setOverride} />
    </div><div className="set-guide-search">
      <OutlinedTextField value={query} onValueChange={setQuery} placeholder="Search this guide..." aria-label="Search this guide..." leadingIcon="Search"
        trailing={query ? <IconButton icon="Close" contentDescription="Close" onClick={() => setQuery('')} /> : undefined} />
      <IconButton icon="ArrowBack" contentDescription="Previous" disabled={!matches.length} onClick={() => moveMatch(-1)} />
      <IconButton icon="ArrowForward" contentDescription="Next" disabled={!matches.length} onClick={() => moveMatch(1)} />
    </div>{query.trim() && !pending && <div className={`set-guide-status${matches.length ? '' : ' set-guide-status--empty'}`}>{matches.length ? `${matchIndex + 1} of ${matches.length}` : '0 results'}</div>}</header>
    {/* UX-DS-023 / UX-JRN-044: the guide body (not the English toolbar) takes its language's direction. */}
    <main className="set-guide-content" lang={language} dir={language === 'ar' ? 'rtl' : 'ltr'} aria-busy={blocks === null}>{blocks === null ? <div className="set-guide-loading"><CircularProgressIndicator /><span>Loading guide...</span></div> : blocks.map(blockView)}</main>
    {toc && <div className="set-guide-overlay"><button className="set-guide-scrim" type="button" aria-label="Close Table of Contents" onClick={() => setToc(false)} />
      <aside className="set-guide-toc"><header><strong>Table of Contents</strong><IconButton icon="Close" contentDescription="Close" onClick={() => setToc(false)} /></header>
        <div>{(blocks ?? []).map((b, index) => b.kind === 'Heading' ? <TocRow key={index} level={b.level} text={b.text} onClick={() => { setToc(false); jump(index) }} /> : null)}</div>
      </aside></div>}
  </div>
}
