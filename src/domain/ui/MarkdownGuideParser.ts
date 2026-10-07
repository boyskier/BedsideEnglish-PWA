// Pure port of ui/screens/MarkdownGuideParser.kt. This deliberately accepts the Android guide
// subset, not general CommonMark. Rendering stays in WikiScreen; no HTML is interpreted here.
export type SpanKind = 'NORMAL' | 'BOLD' | 'ITALIC' | 'BOLD_ITALIC' | 'CODE' | 'LINK'
export interface InlineSpan { text: string; kind: SpanKind; url?: string }
export type TableAlign = 'LEFT' | 'CENTER' | 'RIGHT'
export interface TableCell { text: string; bold: boolean; linkUrl?: string }
export type MdBlock =
  | { kind: 'Heading'; level: 1 | 2 | 3; text: string; slug: string }
  | { kind: 'Paragraph' | 'BulletItem' | 'NumberedItem' | 'Quote'; spans: InlineSpan[]; indent?: number; number?: string }
  | { kind: 'CodeBlock'; code: string }
  | { kind: 'HorizontalRule' | 'Blank' }
  | { kind: 'Table'; headers: TableCell[]; alignments: TableAlign[]; rows: TableCell[][] }
export interface SearchMatch { blockIndex: number; start: number; length: number }

const INLINE = /`[^`]+`|\*\*\*[^*]+\*\*\*|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\)/g
const LINK = /^\[([^\]]+)\]\(([^)]+)\)$/
const TABLE_SEPARATOR = /^\|?\s*(:?-+:?\s*\|?\s*)+$/

// @android MarkdownGuideParser.parseInline
export function parseInline(text: string): InlineSpan[] {
  if (!text) return []
  const spans: InlineSpan[] = []
  let last = 0
  for (const match of text.matchAll(INLINE)) {
    const at = match.index
    if (at > last) spans.push({ text: text.slice(last, at), kind: 'NORMAL' })
    const raw = match[0]
    if (raw.startsWith('`')) spans.push({ text: raw.slice(1, -1), kind: 'CODE' })
    else if (raw.startsWith('***')) spans.push({ text: raw.slice(3, -3), kind: 'BOLD_ITALIC' })
    else if (raw.startsWith('**')) spans.push({ text: raw.slice(2, -2), kind: 'BOLD' })
    else if (raw.startsWith('*')) spans.push({ text: raw.slice(1, -1), kind: 'ITALIC' })
    else {
      const link = LINK.exec(raw)
      spans.push(link ? { text: link[1], kind: 'LINK', url: link[2] } : { text: raw, kind: 'NORMAL' })
    }
    last = at + raw.length
  }
  if (last < text.length) spans.push({ text: text.slice(last), kind: 'NORMAL' })
  return spans
}

// @android MarkdownGuideParser.slugify
export function slugify(text: string): string {
  return [...text.toLowerCase()].map((ch) => /[\p{L}\p{N} _-]/u.test(ch) ? ch : ch === '—' ? '-' : '')
    .join('').replace(/ /g, '-').replace(/--+/g, '-').replace(/^-+|-+$/g, '')
}

function splitTableRow(line: string): string[] {
  let text = line.trim()
  if (text.startsWith('|')) text = text.slice(1)
  if (text.endsWith('|')) text = text.slice(0, -1)
  return text.split('|').map((cell) => cell.trim())
}

function parseTableCell(raw: string): TableCell {
  let text = raw.trim(), bold = false
  if (text.length >= 4 && text.startsWith('**') && text.endsWith('**')) { text = text.slice(2, -2).trim(); bold = true }
  const link = LINK.exec(text)
  return link ? { text: link[1], bold: false, linkUrl: link[2] } : { text, bold }
}

function parseTable(lines: string[]): Extract<MdBlock, { kind: 'Table' }> {
  const header = splitTableRow(lines[0])
  const alignments: TableAlign[] = splitTableRow(lines[1]).map((cell) => cell.startsWith(':') && cell.endsWith(':') ? 'CENTER' : cell.endsWith(':') ? 'RIGHT' : 'LEFT')
  return {
    kind: 'Table', headers: header.map(parseTableCell), alignments,
    rows: lines.slice(2).map((line) => {
      const cells = splitTableRow(line)
      while (cells.length < header.length) cells.push('')
      return cells.slice(0, header.length).map(parseTableCell)
    }),
  }
}

// @android MarkdownGuideParser.parseMarkdownGuide
export function parseMarkdownGuide(markdown: string): MdBlock[] {
  const lines = markdown.split('\n').map((line) => line.endsWith('\r') ? line.slice(0, -1) : line)
  if (lines.at(-1) === '') lines.pop()
  const blocks: MdBlock[] = []
  let inCode = false, code = ''
  for (let i = 0; i < lines.length;) {
    const line = lines[i], trimmed = line.trim()
    if (trimmed.startsWith('```')) {
      if (inCode) { blocks.push({ kind: 'CodeBlock', code }); code = ''; inCode = false }
      else inCode = true
      i++; continue
    }
    if (inCode) { code += line + '\n'; i++; continue }
    if (line.includes('|') && i + 1 < lines.length && lines[i + 1].includes('|') && TABLE_SEPARATOR.test(lines[i + 1].trim())) {
      const tableLines: string[] = []
      while (i < lines.length && lines[i].includes('|')) tableLines.push(lines[i++])
      blocks.push(parseTable(tableLines)); continue
    }
    if (line.startsWith('# ')) { const text = line.slice(2).trim(); blocks.push({ kind: 'Heading', level: 1, text, slug: slugify(text) }) }
    else if (line.startsWith('## ')) { const text = line.slice(3).trim(); blocks.push({ kind: 'Heading', level: 2, text, slug: slugify(text) }) }
    else if (line.startsWith('### ')) { const text = line.slice(4).trim(); blocks.push({ kind: 'Heading', level: 3, text, slug: slugify(text) }) }
    else if (line.startsWith('> ')) blocks.push({ kind: 'Quote', spans: parseInline(line.slice(2).trim()) })
    else if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) blocks.push({ kind: 'BulletItem', spans: parseInline(line.trimStart().slice(2)), indent: line.length - line.trimStart().length })
    else if (trimmed && /^\d/u.test(trimmed) && trimmed.slice(0, 4).includes('. ')) {
      const stripped = line.trimStart(), at = stripped.indexOf('. ')
      blocks.push({ kind: 'NumberedItem', number: stripped.slice(0, at), spans: parseInline(stripped.slice(at + 2)), indent: line.length - stripped.length })
    } else if (trimmed === '---' || trimmed === '***') blocks.push({ kind: 'HorizontalRule' })
    else if (!trimmed) blocks.push({ kind: 'Blank' })
    else blocks.push({ kind: 'Paragraph', spans: parseInline(line) })
    i++
  }
  if (inCode && code) blocks.push({ kind: 'CodeBlock', code })
  return blocks
}

// @android MarkdownGuideParser.blockSearchText
export function blockSearchText(block: MdBlock): string {
  switch (block.kind) {
    case 'Heading': return block.text
    case 'Paragraph': case 'BulletItem': case 'NumberedItem': case 'Quote': return block.spans.map((s) => s.text).join('')
    case 'CodeBlock': return block.code
    default: return ''
  }
}

// @android MarkdownGuideParser.findSearchMatches
export function findSearchMatches(blocks: readonly MdBlock[], query: string): SearchMatch[] {
  if (!query.trim()) return []
  const q = query.toLowerCase(), out: SearchMatch[] = []
  blocks.forEach((block, blockIndex) => {
    const value = blockSearchText(block).toLowerCase()
    let start = 0
    while (start <= value.length - q.length) {
      const at = value.indexOf(q, start)
      if (at < 0) break
      out.push({ blockIndex, start: at, length: q.length })
      start = at + q.length
    }
  })
  return out
}

// @android MarkdownGuideParser.resolveAnchorBlockIndex
export function resolveAnchorBlockIndex(blocks: readonly MdBlock[], targetSlug: string): number | null {
  const slug = targetSlug.trim(), headings = blocks.map((b, index) => ({ b, index })).filter((x) => x.b.kind === 'Heading')
  const exact = headings.filter((x) => (x.b as Extract<MdBlock, { kind: 'Heading' }>).slug === slug).at(-1)
  if (exact) return exact.index
  const fuzzy = headings.find((x) => { const s = (x.b as Extract<MdBlock, { kind: 'Heading' }>).slug; return slug.includes(s) || s.includes(slug) })
  return fuzzy?.index ?? null
}
