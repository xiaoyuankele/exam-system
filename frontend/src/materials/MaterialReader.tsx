import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft, BookmarkPlus, ChevronLeft, ChevronRight, Download, ExternalLink, FilePenLine, Headphones,
  Maximize2, Minimize2, Minus, Plus, ScanText, Search, TextQuote,
} from 'lucide-react'
import {
  getMaterial, getMaterials, transcribe,
  type MaterialInfo, type MaterialBookmark, type MaterialDetail, type MaterialSegment,
} from '../api'
import { RecordDialog } from '../learning/RecordDialog'
import { useCapture } from '../capture/CaptureProvider'
import { courseUrl } from '../course/Contact'
import { TrashButton } from '../trash/Controls'
import { binUrl, useTrashChanges } from '../trash/lifecycle'
import { conceptUrl, localDay } from '../learning/summary'
import { errorMessage, useRead } from '../useRead'
import { BookmarkDialog, Bookmarks } from './Bookmarks'
import { activeSegment, clock, exportNotes, formats, isMedia, limitPosition, locationText, materialUrl, sources, untimed } from './format'
import { TranscriptDialog } from './TranscriptDialog'
import { usePosition, useQuickLink } from './useReaderState'
import { extraInfo, useMaterialChanges, withMetadata } from './metadata'

const PdfPage = lazy(() => import('./PdfPage'))
const MetadataDialog = lazy(() => import('./MetadataDialog'))
const QuestionDesk = lazy(() => import('./questions/QuestionDesk'))
const LessonNotes = lazy(() => import('./notes/LessonNotes'))

export function MaterialReader({ id }: { id: string }) {
  const note = new URLSearchParams(location.search).get('note')
  if (note) return <Suspense fallback={<p role="status">正在打开课程笔记…</p>}>
    <LessonNotes materialId={id} noteId={note}/>
  </Suspense>
  return <OpenMaterial id={id}/>
}

function OpenMaterial({ id }: { id: string }) {
  const load = useCallback((signal: AbortSignal) => getMaterial(id, signal), [id])
  const { state, retry } = useRead(load)
  useTrashChanges(({items},external)=>{if(external && items.some(t=>t.kind==='material' && t.id===id)) retry()})
  if (state.status === 'loading') return <p role="status">正在打开资料…</p>
  if (state.status === 'error') return <section className="panel library-state">
    <a href="/materials">返回资料库</a> · <a href={binUrl}>回收站</a>
    <p role="alert">{errorMessage(state.error)}</p><button className="secondary" onClick={retry}>重试</button>
    <a href="/materials">返回资料库</a>
  </section>
  return <Reader key={id} initial={state.data} />
}

function TextReader({ paragraphs, position, onSelect, zoom, match }: {
  paragraphs: MaterialSegment[], position: number, onSelect: (position: number) => void, zoom: number, match?: { term: string }
}) {
  const box = useRef<HTMLDivElement>(null)
  const scrolledTo = useRef(0)
  useEffect(() => {
    if (scrolledTo.current === position) {
      scrolledTo.current = 0
      return
    }
    const pane = box.current
    const current = pane?.querySelector<HTMLElement>('[aria-current]')
    if (!pane || !current) return
    const mark = current.querySelector('mark')
    if (mark) {
      mark.scrollIntoView({ block: 'center' })
      return
    }
    const top = current.offsetTop
    if (top < pane.scrollTop || top + current.offsetHeight > pane.scrollTop + pane.clientHeight) {
      pane.scrollTop = Math.max(0, top - 16)
    }
  }, [position, match])
  useEffect(() => {
    const pane = box.current!
    let timer: number
    function followReading() {
      const current = pane.querySelector<HTMLElement>('[aria-current]')
      // A jump or click already selects a visible paragraph. Only change the
      // bookmark once scrolling has taken it out of view.
      const top = pane.scrollTop
      const bottom = top + pane.clientHeight
      if (current && current.offsetTop < bottom && current.offsetTop + current.offsetHeight > top) return
      const index = bottom >= pane.scrollHeight - 1 ? paragraphs.length - 1
        : paragraphs.findIndex((_, i) => {
          const child = pane.children[i] as HTMLElement
          return child.offsetTop + child.offsetHeight > top + 16
        })
      if (index < 0) return
      scrolledTo.current = paragraphs[index].position
      onSelect(scrolledTo.current)
    }
    function scroll() {
      clearTimeout(timer)
      timer = window.setTimeout(followReading, 180)
    }
    pane.addEventListener('scroll', scroll)
    return () => { clearTimeout(timer); pane.removeEventListener('scroll', scroll) }
  }, [onSelect, paragraphs])
  return <div className="prose-reader" ref={box} style={{ fontSize: 18 * zoom + 'px' }}>
    {paragraphs.map(segment => <button key={segment.position} type="button" aria-current={position === segment.position ? 'location' : undefined}
      className={/^#{1,6}\s/.test(segment.text) ? 'section-heading' : ''} onClick={() => onSelect(segment.position)}>
      <small>{segment.position}</small>
      <span>{match && position === segment.position ? snippet(segment.text, match.term, true)
        : segment.text.replace(/^#{1,6}\s+/, '')}</span>
    </button>)}
  </div>
}

function snippet(text: string, term: string, full = false) {
  if (!term) return text || '本页无可检索文字'
  const at = text.toLowerCase().indexOf(term)
  const end = at + term.length
  const start = full ? 0 : Math.max(0, at - 14)
  return <>{start > 0 && '…'}{text.slice(start, at)}<mark>{text.slice(at, end)}</mark>{text.slice(end)}</>
}

function SegmentList({ detail, active, select }: {
  detail: MaterialDetail, active: number, select: (index: number, term: string) => void
}) {
  const [query, setQuery] = useState('')
  const { material, segments } = detail
  const list = useRef<HTMLOListElement>(null)
  useEffect(() => {
    if (query) return
    const pane = list.current
    const target = pane?.querySelector<HTMLElement>('[aria-current]')
    if (!pane || !target) return
    if (target.offsetTop < pane.scrollTop || target.offsetTop + target.offsetHeight > pane.scrollTop + pane.clientHeight) {
      pane.scrollTop = Math.max(0, target.offsetTop - 14)
    }
  }, [active, query])
  if (!segments.length) return <p className="reader-message">还没有字幕。可以导入字幕文件、自己整理内容，或在本机转写。</p>
  const term = query.trim().toLowerCase()
  const plain = untimed(detail)
  const results = segments.map((segment, index) => ({ ...segment, index }))
    .filter(segment => !term || segment.text.toLowerCase().includes(term))
  return <>
    <label className="catalog-search"><Search size={17} />
      <input type="search" aria-label="搜索正文或字幕" placeholder={isMedia(material) ? '搜索字幕' : '搜索正文'}
        value={query} onChange={e => setQuery(e.target.value)} />
    </label>
    {plain && <p className="reader-message">字幕没有时间戳，按段查看不会改变播放进度。</p>}
    {!results.length && <p className="reader-message">没有找到匹配内容。</p>}
    <ol ref={list} className="course-segments">
      {results.map(segment => <li key={segment.index}>
        <button aria-current={segment.index === active ? 'location' : undefined} onClick={() => select(segment.index, term)}>
          <small>{plain ? locationText('text', segment.index + 1) : locationText(material.kind, segment.position)}</small>
          <span>{snippet(segment.text, term)}</span>
        </button>
      </li>)}
    </ol>
  </>
}

function Reader({ initial }: { initial: MaterialDetail }) {
  const [detail, setDetail] = useState(initial)
  const { material, segments, bookmarks } = detail
  const media = isMedia(material)
  const { position, move, error: progressError, persist } = usePosition(material)
  const [zoom, setZoom] = useState(1)
  const [focused, setFocused] = useState(false)
  const [tab, setTab] = useState<'segments' | 'marks'>('segments')
  const [bookmark, setBookmark] = useState<MaterialBookmark>()
  const [quick, setQuick] = useState<number>()
  const { pending, linking, savedConcept, attach, clear } = useQuickLink(detail, addMark)
  const [exporting, setExporting] = useState(false)
  const [exportNotice, setExportNotice] = useState('')
  const [correcting, setCorrecting] = useState(false)
  const [editing,setEditing] = useState<MaterialInfo>()
  const [extracting,setExtracting] = useState(()=>material.kind==='pdf' && !!new URLSearchParams(location.search).get('example'))
  const [editNotice,setEditNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [mediaError, setMediaError] = useState(false)
  const [playerDuration, setPlayerDuration] = useState<number>()
  const player = useRef<HTMLMediaElement | null>(null)
  const [selected, setSelected] = useState(-1)
  const [match, setMatch] = useState<{ term: string }>()
  const plain = untimed(detail)
  const active = plain ? selected : activeSegment(segments, position)
  const running = material.transcript_status === 'running'
  const timestamp = locationText(material.kind, media ? Math.floor(position) : position)

  function syncInfo(info: MaterialInfo) {
    setDetail(current=>{
      const updated = withMetadata(current.material,info)
      return updated === current.material ? current : {...current,material:updated}
    })
  }
  useMaterialChanges(()=>{
    void getMaterials().then(({materials})=>{
      const item=materials.find(m=>m.id===material.id)
      if (item) syncInfo(item)
    }).catch(()=>{ /* An open document stays usable while offline. Writes still check the revision. */ })
  })

  useEffect(() => {
    if (!focused) return
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) setFocused(false)
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [focused])

  const readTranscript = useCallback(async (signal?: AbortSignal) => {
    const next = await getMaterial(material.id, signal)
    if (!signal?.aborted) {
      setSelected(-1)
      setDetail(previous => ({ ...previous, material: withMetadata(next.material,previous.material), segments: next.segments }))
      setError('')
    }
  }, [material.id])
  useEffect(() => {
    if (!running) return
    const controller = new AbortController()
    const timeout = window.setTimeout(() => {
      void readTranscript(controller.signal).catch(cause => {
        if (!controller.signal.aborted) setError(errorMessage(cause))
      })
    }, 2000)
    return () => { clearTimeout(timeout); controller.abort() }
  }, [running, material, readTranscript])

  async function requestTranscript() {
    setBusy(true)
    setError('')
    try {
      const result = await transcribe(material.id)
      setDetail(previous => ({ ...previous, material: withMetadata(result,previous.material) }))
      if (result.transcript_status === 'ready') await readTranscript()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  function jump(value: number, term?: string) {
    setSelected(-1)
    setMatch(term && material.kind === 'text' ? { term } : undefined)
    const target = limitPosition(material, Math.min(value, playerDuration ?? Infinity))
    if (player.current && player.current.readyState >= 1) player.current.currentTime = target
    move(target)
  }

  function capture() {
    const element = player.current
    if (!element || element.readyState < 1) return position
    element.pause()
    return limitPosition(material, element.currentTime)
  }

  const openCapture = useCapture(() => {
    const position = capture()
    return {
      context: { kind: 'material', material_id: material.id, title: material.title, module: material.module, position },
      label: material.title + ' · ' + locationText(material.kind, position),
      detail: pending || busy ? undefined : point => setQuick(point ?? position),
    }
  })

  function addMark(mark: MaterialBookmark) {
    setDetail(previous => ({
      ...previous, bookmarks: [...previous.bookmarks.filter(item => item.id !== mark.id), mark].sort((a,b) => a.position - b.position),
    }))
    setBookmark(undefined)
    setTab('marks')
    setFocused(false)
  }

  async function download() {
    setExporting(true)
    setExportNotice('')
    try {
      setExportNotice(await exportNotes({ ...detail, material: { ...material, position } }))
    } catch {
      setExportNotice('笔记导出失败，请重试。')
    } finally {
      setExporting(false)
    }
  }

  const Player = material.kind === 'video' ? 'video' : 'audio'
  return <div className={'course-reader' + (focused ? ' focus' : '')}>
    <header className="reader-header">
      <a href="/materials"><ArrowLeft size={16} />课程与讲义</a>
      <div className="reader-actions">
        <a className="reader-notes" href={materialUrl(material.id)+'?note=list&at='+position}
          onClick={e=>{e.currentTarget.href=materialUrl(material.id)+'?note=list&at='+capture()}}>课程笔记</a>
        {material.kind==='pdf' && <button onClick={()=>setExtracting(true)}><ScanText/>提取例题</button>}
        {material.kind==='pdf' && <a href={courseUrl(material.id)}>讲义专项</a>}
        <button onClick={()=>{setEditNotice('');setEditing(material)}}><FilePenLine/>编辑资料</button>
        {!extracting && <TrashButton compact target={{kind:'material',id:material.id}} disabled={busy || exporting || running || linking || !!pending}
          after={()=>location.replace('/materials')}/>}
        <a href={material.url} target="_blank" rel="noreferrer"><ExternalLink size={15} />原件</a>
        <button title="导出课段书签与速记" disabled={exporting || linking} onClick={download}><Download size={16} />{exporting ? '导出中…' : '导出笔记'}</button>
        <button aria-pressed={focused} onClick={() => setFocused(!focused)}>
          {focused ? <Minimize2 size={16} /> : <Maximize2 size={16} />}{focused ? '退出专注' : '专注模式'}</button>
      </div>
    </header>
    <h1>{material.title}</h1>
    {extracting && <Suspense fallback={<p role="status">正在打开例题核对…</p>}>
      <QuestionDesk material={material} current={position} close={()=>{
        const url=new URL(location.href)
        url.searchParams.delete('example')
        history.replaceState(history.state,'',url)
        setExtracting(false)
      }}/>
    </Suspense>}
    <p className="reader-meta">{[material.module,formats[material.kind],extraInfo(material),material.filename].filter(Boolean).join(' · ')}</p>
    {editNotice && <p role="status" className="reader-message">{editNotice}</p>}
    {editing && <Suspense fallback={<p role="status">正在打开资料信息…</p>}>
      <MetadataDialog items={[editing]} modules={[material.module]} close={([current])=>{
        syncInfo(current)
        setEditing(undefined)
      }} saved={([updated])=>{
        syncInfo(updated)
        setEditing(undefined)
        setEditNotice('资料信息已更新。')
      }}/>
    </Suspense>}
    {exportNotice && <p className="reader-message" role="status">{exportNotice}</p>}
    {progressError && <p role="alert" className="reader-warning">进度保存失败。{progressError}
      <button className="learn-link" onClick={persist}>重试保存进度</button></p>}
    {error && <p role="alert" className="reader-warning">{error}
      <button onClick={() => readTranscript().catch(cause => setError(errorMessage(cause)))}>重新读取字幕</button></p>}
    {linking && <p role="status">速记已入库，正在关联课段…</p>}
    {pending && !linking && <p role="alert" className="reader-warning">
      速记已入库，{locationText(material.kind, pending.position)} 的课段回链暂未保存。
      <button className="learn-link" onClick={() => attach(pending)}>重试关联课段</button>
      <button className="learn-link" onClick={clear}>仅保留速记</button></p>}
    {savedConcept && <p className="notice" role="status">已保存速记与课段书签。<a href={conceptUrl(savedConcept)}>在学习中心查看</a></p>}
    <div className="reader-grid">
      <section className="panel course-stage" aria-label="课程阅读器">
        {media ? <div className={'media-stage ' + material.kind}>
          {material.kind === 'audio' && <Headphones size={48} strokeWidth={1.35} />}
          <Player key={material.url} ref={node => { player.current = node }} controls playsInline preload="metadata" src={material.url}
            onError={() => setMediaError(true)}
            onLoadedMetadata={event => {
              const target = event.currentTarget
              const length = Number.isFinite(target.duration) ? target.duration : Infinity
              setPlayerDuration(length)
              target.currentTime = Math.min(length, position)
              setMediaError(false)
            }}
            onTimeUpdate={e => { if (e.currentTarget.readyState >= 1) move(e.currentTarget.currentTime, false) }}
            onSeeked={e => move(e.currentTarget.currentTime)}
            onPause={e => { if (e.currentTarget.readyState >= 1) move(e.currentTarget.currentTime) }}
            onEnded={e => move(e.currentTarget.currentTime)} />
          {mediaError && <p>无法播放此原件，可尝试重新导入或打开原件。</p>}
          {segments[active] && <p className="current-subtitle">{segments[active].text}</p>}
        </div> : <>
          <div className="reading-toolbar">
            <div className="reader-actions">
              <button disabled={position <= 1} onClick={() => jump(position - 1)} aria-label={material.kind === 'pdf' ? '上一页' : '上一段'}><ChevronLeft /></button>
              <input type="number" key={position} min={1} max={material.segment_count} defaultValue={position}
                aria-label={material.kind === 'pdf' ? '页码' : '段号'}
                onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }}
                onBlur={event => {
                  const input = event.currentTarget
                  if (input.value && input.validity.valid) jump(Number(input.value))
                  else input.value = String(position)
                }} />
              <span>/ {material.segment_count}</span>
              <button disabled={position >= material.segment_count} onClick={() => jump(position + 1)} aria-label={material.kind === 'pdf' ? '下一页' : '下一段'}><ChevronRight /></button>
            </div>
            <div className="reader-actions">
              <button aria-label="缩小" disabled={zoom <= .8} onClick={() => setZoom(value => value - .2)}><Minus /></button>
              <button aria-label="还原缩放" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
              <button aria-label="放大" disabled={zoom >= 2} onClick={() => setZoom(value => value + .2)}><Plus /></button>
            </div>
          </div>
          {material.kind === 'pdf'
            ? <Suspense fallback={<p role="status">正在加载本地阅读器…</p>}><PdfPage material={material} url={material.url} page={position} zoom={zoom} /></Suspense>
            : <TextReader paragraphs={segments} position={position} zoom={zoom} onSelect={jump} match={match} />}
          {material.kind === 'pdf' && !segments[active]?.text && <p className="reader-message">本页无可检索文字，可直接查看原页或记书签。</p>}
        </>}
        <footer className="reader-footer">
          <strong>{media ? clock(position) : timestamp}</strong>
          <div className="reader-actions">
            <button disabled={busy} onClick={() => setBookmark({ id: crypto.randomUUID(), position: capture(), note: '', concept_id: null })}>
              <BookmarkPlus size={17} />记书签</button>
            <button className="primary" data-capture disabled={busy || Boolean(pending)} onClick={() => openCapture()}>
              <FilePenLine size={16} />课段速记</button>
          </div>
        </footer>
      </section>
      <aside className="panel course-side" hidden={focused}>
        <div className="reader-tabs">
          <button aria-pressed={tab === 'segments'} onClick={() => setTab('segments')}><TextQuote size={17} />{media ? '随课字幕' : '正文检索'}</button>
          <button aria-pressed={tab === 'marks'} onClick={() => setTab('marks')}>书签与疑问（{bookmarks.length}）</button>
        </div>
        {tab === 'marks' ? <Bookmarks detail={detail} jump={jump} edit={mark => { capture(); setBookmark(mark) }}
          onDeleted={id => setDetail(current => ({ ...current, bookmarks: current.bookmarks.filter(mark => mark.id !== id) }))} />
          : <>
            {media && <div className="subtitle-status">
              {material.transcript_source && <small>{sources[material.transcript_source]} · 第 {material.transcript_revision} 版</small>}
              {running && <p role="status">本地转写中…</p>}
              {material.transcript_status === 'failed' && <p role="alert">{material.error || '转写失败，请重试。'}</p>}
              <div className="reader-actions">
                {material.transcript_status !== 'ready' && !running && <button disabled={busy} onClick={requestTranscript}>
                  {material.transcript_status === 'failed' ? '重试转写' : '本地转写'}</button>}
                <button disabled={busy} onClick={() => { capture(); setCorrecting(true) }}>{segments.length ? '校正字幕' : '导入或录入字幕'}</button>
              </div>
            </div>}
            <SegmentList detail={detail} active={active} select={(index, term) => plain ? setSelected(index) : jump(segments[index].position, term)} />
          </>}
      </aside>
    </div>
    {bookmark && <BookmarkDialog detail={detail} initial={bookmark} onSaved={addMark} onClose={() => setBookmark(undefined)} />}
    {quick !== undefined && <RecordDialog quick day={localDay(new Date().toISOString())} onClose={() => setQuick(undefined)}
      origin={{ title: material.title, materialId: material.id, module: material.module, location: locationText(material.kind, quick) }}
      onSaved={(day, _message, archive, ids) => {
        setQuick(undefined)
        const entry = archive.entries[0]
        const concept_id = ids?.[entry.id]
        const note = entry.unresolved || entry.self_explanation || entry.question || entry.concept
        void attach({ id: entry.id, day, position: quick }, concept_id ? { concept_id, note } : undefined)
      }} />}
    {correcting && <TranscriptDialog detail={detail} onClose={() => setCorrecting(false)} onSaved={() => {
      setCorrecting(false)
      void readTranscript().catch(cause => setError(errorMessage(cause)))
    }} />}
  </div>
}
