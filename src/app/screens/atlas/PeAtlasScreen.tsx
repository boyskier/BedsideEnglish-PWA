import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Dialog, IconButton } from '@/ui/components'
import { PeAtlas, pick, atlasPosition, atlasCameraDrag, type AtlasCard, type AtlasFigure, type AtlasLang } from '@/domain/analysis/PeAtlas'
import { diagramNotice } from './diagramNotice'
import './atlas.css'

type Renderer = { drawAtlas(canvas: HTMLCanvasElement, text: string, p: number, lang: string, elevation: number, azimuth: number, diagram: boolean, zoom: number, stable?: boolean): number }
let renderer: Promise<Renderer> | undefined
function loadRenderer(): Promise<Renderer> {
  return renderer ??= import(/* @vite-ignore */ `${import.meta.env.BASE_URL}pe-atlas-renderer/pe-atlas-browser.js`).catch((e) => { renderer = undefined; throw e })
}
let cached: Promise<AtlasCard[]> | undefined
// @android rememberPeAtlas
export function loadPeAtlas(): Promise<AtlasCard[]> {
  return cached ??= fetch(`${import.meta.env.BASE_URL}content/pe_atlas/pe_atlas.json`).then(async (r) => {
    if (!r.ok) throw new Error(`Atlas: ${r.status}`)
    return PeAtlas.parse(await r.text())
  }).catch((e) => { cached = undefined; throw e })
}
function useAtlas(provided?: AtlasCard[]) {
  const [cards, setCards] = useState<AtlasCard[]>(provided ?? []), [error, setError] = useState(false)
  useEffect(() => { if (provided) { setCards(provided); return }; let alive = true
    void loadPeAtlas().then((v) => { if (alive) setCards(v) }).catch(() => { if (alive) setError(true) })
    return () => { alive = false }
  }, [provided])
  return { cards, error }
}

// @android PeAtlasDialog
export function PeAtlasDialog({ lang: initialLang, onDismiss, initialCardId, cards: provided }: {
  lang: AtlasLang; onDismiss: () => void; initialCardId?: string; cards?: AtlasCard[]
}) {
  const { cards, error } = useAtlas(provided), [lang, setLang] = useState(initialLang), [id, setId] = useState(initialCardId)
  const card = cards.find((c) => c.id === id), ko = lang === 'ko'
  const back = () => { if (card && !initialCardId) setId(undefined); else onDismiss() }
  return <Dialog ariaLabel={ko ? '신체진찰 아틀라스' : 'P/E Atlas'} className="pe-atlas" onDismissRequest={back} dismissOnClickOutside={false}>
    <PeAtlasScreen><header><IconButton icon={card && !initialCardId ? 'ArrowBack' : 'Close'} contentDescription={card && !initialCardId ? (ko ? '목록' : 'Back to list') : (ko ? '닫기' : 'Close')} onClick={back} />
      <h1>{card ? pick(card.name, lang, '') : ko ? '신체진찰 아틀라스' : 'P/E Atlas'}</h1>
      <div>{(['en', 'ko'] as const).map((l) => <button key={l} aria-pressed={lang === l} onClick={() => setLang(l)}>{l === 'ko' ? '한국어' : 'EN'}</button>)}</div></header>
      {error ? <p role="alert">{ko ? '아틀라스를 불러오지 못했습니다. 닫고 다시 시도하세요.' : 'Could not load the atlas. Close and try again.'}</p>
        : !cards.length ? <p role="status">{ko ? '불러오는 중' : 'Loading…'}</p>
          : card ? <CardDetail key={card.id} card={card} lang={lang} /> : <CardList cards={cards} lang={lang} onOpen={setId} />}
    </PeAtlasScreen>
  </Dialog>
}
// @android PeAtlasScreen
function PeAtlasScreen({ children }: { children: ReactNode }) { return <div className="pe-atlas-screen">{children}</div> }
// @android CardList
function CardList({ cards, lang, onOpen }: { cards: AtlasCard[]; lang: AtlasLang; onOpen: (id: string) => void }) {
  return <div className="pe-scroll"><p>{lang === 'ko' ? '검사 이름, 하는 법, 환자 안내 멘트, 양성·음성의 의미를 한 장씩 정리했습니다. 그림은 움직이는 모형으로, 실제 진찰을 대신하지 않습니다.'
    : 'One card per technique: what it is, how to do it, what to say to the patient, and what a positive or negative result means. The figures are simplified animations, not a substitute for supervised practice.'}</p>
    {cards.map((c) => <button className="pe-list-card" key={c.id} onClick={() => onOpen(c.id)}>
      <PrimCanvas card={c} diagram={!!c.diagram} lang={lang} position={c.diagram ? 0 : Math.max(0, (c.figure?.frames.length ?? 1) - 1)} />
      <span><strong>{pick(c.name, lang, '')}</strong><span>{pick(c.purpose, lang, '')}</span></span></button>)}</div>
}
// @android Section
function Section({ title, children }: { title: string; children: ReactNode }) { return <section><h2>{title}</h2>{children}</section> }
// @android Body
function Body({ children }: { children: ReactNode }) { return <p>{children}</p> }
// @android CardDetail
function CardDetail({ card: c, lang }: { card: AtlasCard; lang: AtlasLang }) {
  const ko = lang === 'ko'
  return <article className="pe-scroll">
    {c.review?.status !== 'reviewed' && <p className="pe-draft">{ko ? '검수 전 초안입니다. 임상 내용은 교과서·지도교수 설명과 함께 확인하세요.' : 'Draft, not yet clinician-reviewed. Check the clinical content against your textbook or tutor.'}</p>}
    {c.diagram && <DiagramBlock card={c} lang={lang} />}
    {c.figure && <>{c.diagram && <h2>{ko ? '환자 자세' : 'Patient position'}</h2>}<MannequinBlock card={c} lang={lang} compact={!!c.diagram} /></>}
    <Section title={ko ? '왜 하나요' : 'Why'}><Body>{pick(c.purpose, lang, '')}</Body></Section>
    <Section title={ko ? '하는 법' : 'How to do it'}>{pick(c.steps, lang, []).map((s, i) => <Body key={i}>{i + 1}. {s}</Body>)}</Section>
    <Section title={ko ? '환자 안내 (CPX)' : 'What to say to the patient'}>{pick(c.say, lang, []).map((s, i) => <p className="pe-say" key={i}>“{s}”</p>)}</Section>
    <Section title={ko ? '양성이면' : 'If positive'}><Body>{pick(c.positive, lang, '')}</Body></Section>
    <Section title={ko ? '음성이면' : 'If negative'}><Body>{pick(c.negative, lang, '')}</Body></Section>
    {pick(c.evidence, lang, '') && <Section title={ko ? '근거' : 'Evidence'}><Body>{pick(c.evidence, lang, '')}</Body></Section>}
    {pick(c.pitfalls, lang, []).length > 0 && <Section title={ko ? '주의할 점' : 'Pitfalls'}>{pick(c.pitfalls, lang, []).map((s, i) => <Body key={i}>• {s}</Body>)}</Section>}
    {c.sources.length > 0 && <Section title={ko ? '참고문헌' : 'Sources'}>{c.sources.map((s, i) => <Body key={i}>{s}</Body>)}</Section>}
  </article>
}
// @android DiagramBlock
function DiagramBlock(props: { card: AtlasCard; lang: AtlasLang }) { return <AnimationBlock {...props} diagram /> }
// @android MannequinBlock
function MannequinBlock(props: { card: AtlasCard; lang: AtlasLang; compact: boolean }) { return <AnimationBlock {...props} diagram={false} /> }
function AnimationBlock({ card, lang, diagram, compact = false }: { card: AtlasCard; lang: AtlasLang; diagram: boolean; compact?: boolean }) {
  const figure = (diagram ? card.diagram : card.figure)!, ko = lang === 'ko'
  const [playing, setPlaying] = useState(() => !matchMedia('(prefers-reduced-motion: reduce)').matches), [pinned, setPinned] = useState<number | null>(null)
  const [position, setPosition] = useState(0), elapsed = useRef(0)
  const initialCamera = { elevation: figure.view?.elevation ?? 0, azimuth: figure.view?.azimuth ?? ((figure as AtlasFigure & { mirror?: boolean }).mirror ? 180 : 0) }
  const [camera, setCamera] = useState(initialCamera)
  const [dragged, setDragged] = useState(false)
  useEffect(() => { if (!playing || pinned != null) return; let frame = 0, last = performance.now(), published = last
    const tick = (now: number) => { elapsed.current += now - last; last = now; if (now - published >= 33) { setPosition(atlasPosition(figure, elapsed.current)); published = now }; frame = requestAnimationFrame(tick) }
    frame = requestAnimationFrame(tick); return () => cancelAnimationFrame(frame)
  }, [playing, pinned, figure])
  const p = pinned ?? position, shown = Math.floor(p) % figure.frames.length
  return <div className={compact ? 'pe-animation pe-compact' : 'pe-animation'}>
    {diagram ? <PeDiagramView card={card} lang={lang} position={p} /> : <PeFigureView card={card} lang={lang} position={p} camera={camera} stable={dragged} onRotate={(c) => { setCamera(c); setDragged(true) }} />}
    <p className="pe-caption">{pick(figure.frames[shown]?.caption, lang, '')}</p>
    {!compact && <div className="pe-controls"><IconButton icon={playing && pinned == null ? 'Pause' : 'PlayArrow'} contentDescription={playing ? (ko ? '멈춤' : 'Pause') : (ko ? '재생' : 'Play')} onClick={() => { if (pinned != null) { setPinned(null); setPlaying(true) } else setPlaying(!playing) }} />
      {figure.frames.map((_, i) => <button key={i} aria-pressed={shown === i} onClick={() => setPinned(pinned === i ? null : i)}>{i + 1}</button>)}</div>}
    {diagram ? <p className="pe-notice">{diagramNotice(figure.region ?? '', lang)}</p> : !compact && <>
      <p>{ko ? '그림을 끌어서 돌려 보세요. 좌우: 침대 주위를 돌기, 위아래: 내려다보기' : 'Drag the figure to turn it: sideways walks around the bed, up and down looks from above.'}</p>
      <div className="pe-controls">{[[ko ? '기본' : 'Card', null], [ko ? '옆' : 'Side', 0], ['45°', 45], [ko ? '위' : 'Top', 90]].map(([label, elevation]) =>
        <button key={label} onClick={() => { setDragged(false); setCamera(elevation == null ? initialCamera : { elevation: Number(elevation), azimuth: Math.cos(initialCamera.azimuth * Math.PI / 180) < 0 ? 180 : 0 }) }}>{label}</button>)}</div></>}
  </div>
}
// @android PeDiagramView
function PeDiagramView(props: CanvasProps) { return <PrimCanvas {...props} diagram /> }
// @android PeFigureView
function PeFigureView(props: CanvasProps) { return <PrimCanvas {...props} diagram={false} /> }
type Camera = { elevation: number; azimuth: number }
type CanvasProps = { card: AtlasCard; lang: AtlasLang; position: number; diagram?: boolean; camera?: Camera; onRotate?: (c: Camera) => void; stable?: boolean }
// @android PrimCanvas
function PrimCanvas({ card, lang, position, diagram = false, camera: freeCamera, onRotate, stable = false }: CanvasProps) {
  const camera = freeCamera ?? { elevation: card.figure?.view?.elevation ?? 0, azimuth: card.figure?.view?.azimuth ?? ((card.figure as AtlasFigure & { mirror?: boolean })?.mirror ? 180 : 0) }
  const canvas = useRef<HTMLCanvasElement>(null), drag = useRef<{ x: number; y: number; camera: Camera } | null>(null)
  const [api, setApi] = useState<Renderer | null>(null), [error, setError] = useState(false), [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined')
  useEffect(() => { if (!canvas.current || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(([e]) => setVisible(e.isIntersecting)); observer.observe(canvas.current); return () => observer.disconnect()
  }, [])
  useEffect(() => { if (!visible) return; let alive = true; void loadRenderer().then((v) => { if (alive) setApi(v) }).catch(() => { if (alive) setError(true) }); return () => { alive = false } }, [visible])
  useEffect(() => { if (api && visible && canvas.current) api.drawAtlas(canvas.current, JSON.stringify(card), position, lang, camera.elevation, camera.azimuth, diagram, 1, stable) }, [api, visible, card, position, lang, camera.elevation, camera.azimuth, diagram, stable])
  return <div>{error && <p role="alert">{lang === 'ko' ? '그림을 불러오지 못했습니다.' : 'Could not load the figure.'}</p>}
    <canvas ref={canvas} width={960} height={540} role="img" aria-label={pick(card.name, lang, '')} style={{ touchAction: onRotate ? 'none' : 'auto' }}
      onPointerDown={(e) => { if (!onRotate) return; e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, camera } }}
      onPointerMove={(e) => { const d = drag.current; if (d && onRotate) { const rect = e.currentTarget.getBoundingClientRect()
        const next = atlasCameraDrag(d.camera, e.clientX - d.x, e.clientY - d.y, rect.width, rect.height)
        drag.current = { x: e.clientX, y: e.clientY, camera: next }; onRotate(next)
      } }}
      onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }} />
  </div>
}
// @android PeAtlasLinks
export function PeAtlasLinks({ maneuvers, lang, title, cards: provided }: { maneuvers: readonly string[]; lang: AtlasLang; title?: string; cards?: AtlasCard[] }) {
  const { cards } = useAtlas(provided), [open, setOpen] = useState<string>()
  const matches = PeAtlas.forManeuvers(cards, maneuvers)
  if (!matches.length) return null
  return <div className="pe-links">{title && <h3>{title}</h3>}{matches.map((c) => <button key={c.id} onClick={() => setOpen(c.id)}>{lang === 'ko' ? '검사 보기' : 'View this exam'} · {pick(c.name, lang, '')}</button>)}
    {open && <PeAtlasDialog lang={lang} initialCardId={open} onDismiss={() => setOpen(undefined)} cards={cards} />}</div>
}
