import { useEffect, useState, type FormEvent } from 'react'
import { ArrowRight, BookOpen, FileText, Headphones, MonitorPlay, Search, Upload } from 'lucide-react'
import { getMaterials, uploadMaterial, type MaterialInfo } from '../api'
import { LearningDialog } from '../learning/RecordDialog'
import { errorMessage, useRead } from '../useRead'
import { clock, formats, isMedia, locationText, materialUrl } from './format'
import { resumePosition } from './useReaderState'
import '../learning/chapter.css'
import './materials.css'

const icons = { pdf: BookOpen, text: FileText, video: MonitorPlay, audio: Headphones }

function ImportDialog({ onClose, onImported }: { onClose: () => void, onImported: (info: MaterialInfo) => void }) {
  const [file, setFile] = useState<File>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!file || busy) return
    const data = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      const info = await uploadMaterial(file, String(data.get('title')), String(data.get('module')))
      onImported(info)
    } catch (cause) {
      setError(errorMessage(cause))
      setBusy(false)
    }
  }
  return <LearningDialog title="导入资料" busy={busy} onClose={onClose}>
    <form onSubmit={upload}>
      <fieldset className="learn-form" disabled={busy}>
        <label>选择本地资料
          <input type="file" required accept=".pdf,.txt,.md,.mp4,.webm,.m4a,.mp3,.wav"
            onChange={e => { setFile(e.target.files?.[0]); setError('') }} />
        </label>
        <p>支持 PDF、TXT、Markdown、MP4、WebM、M4A、MP3 和 WAV。相同文件会沿用原有进度与书签。</p>
        <label>资料标题<input name="title" placeholder={file?.name || '留空使用文件名'} /></label>
        <label>科目<input name="module" placeholder="例如资料分析" /></label>
        {error && <p className="learn-error" role="alert">{error}</p>}
        {busy && <p role="status">正在上传和解析，请保持窗口打开…</p>}
        <button className="primary" disabled={!file}>{busy ? '导入中…' : '确认导入'}</button>
      </fieldset>
    </form>
  </LearningDialog>
}

function progress(info: MaterialInfo) {
  const position = resumePosition(info)
  if (isMedia(info)) return clock(position) + (info.duration_seconds == null ? '' : ' / ' + clock(info.duration_seconds))
  return locationText(info.kind, position) + ' / 共 ' + info.segment_count + (info.kind === 'pdf' ? ' 页' : ' 段')
}

export function RecentCourse({ concise = false }: { concise?: boolean }) {
  const { state } = useRead(getMaterials)
  const material = state.status === 'ready' && state.data.materials[0]
  if (!material) return null
  const Icon = icons[material.kind]
  const position = progress(material)
  const description = '继续学习 · ' + position
  const short = isMedia(material) ? position :
    resumePosition(material) + ' / ' + material.segment_count + (material.kind === 'pdf' ? ' 页' : ' 段')
  return <a href={materialUrl(material.id)} className="recent-course" title={description}
    aria-label={concise ? material.title + ' · ' + description : undefined}><Icon /><span>{material.title}
    <small>{concise ? short : description}</small></span><ArrowRight /></a>
}

export function Library() {
  const { state, retry, refresh } = useRead(getMaterials)
  const [importing, setImporting] = useState(false)
  const [notice, setNotice] = useState('')
  const [query, setQuery] = useState('')
  const [module, setModule] = useState('')
  const [kind, setKind] = useState('')
  const materials = state.status === 'ready' ? state.data.materials : []
  const matches = materials.filter(item => (!module || module === item.module) && (!kind || kind === item.kind)
    && [item.title, item.filename, item.module].some(value => value.toLowerCase().includes(query.trim().toLowerCase())))

  useEffect(() => {
    function restore(event: PageTransitionEvent) { if (event.persisted) refresh() }
    window.addEventListener('pageshow', restore)
    return () => window.removeEventListener('pageshow', restore)
  }, [refresh])

  return <section className="library">
    <header className="chapter-heading chapter-bamboo"><h1>课程与讲义</h1>
      <button className="primary" onClick={() => setImporting(true)}><Upload size={17} />导入资料</button>
    </header>
    {notice && <p role="status" className="notice">{notice}</p>}
    {state.status === 'loading' && <p role="status">正在读取资料库…</p>}
    {state.status === 'error' && <div className="panel library-state">
      <p role="alert">{errorMessage(state.error)}</p><button className="secondary" onClick={retry}>重试</button>
    </div>}
    {state.status === 'ready' && (!materials.length
      ? <div className="panel library-state"><BookOpen size={38} /><h2>从一本讲义或一节课开始</h2>
          <p>导入本地文件，边读边记疑问。下次从上次的页码、段落或播放位置继续。</p></div>
      : <>
        <div className="library-tools">
          <label className="catalog-search"><Search size={18} />
            <input aria-label="搜索资料" type="search" placeholder="找标题、文件名或科目" value={query} onChange={e => setQuery(e.target.value)} />
          </label>
          <select aria-label="筛选科目" value={module} onChange={e => setModule(e.target.value)}>
            <option value="">全部科目</option>
            {Array.from(new Set(materials.map(item => item.module)), name => <option key={name}>{name}</option>)}
          </select>
          <select aria-label="资料类型" value={kind} onChange={e => setKind(e.target.value)}>
            <option value="">全部类型</option>
            {Object.entries(formats).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </select>
        </div>
        {matches.length ? <ol className="panel course-list">
          {matches.map(item => {
            const Icon = icons[item.kind]
            const latest = item.id === materials[0].id
            return <li key={item.id} className={latest ? 'recent-course' : undefined}>
              <a href={materialUrl(item.id)}>
                <span className={'course-icon type-' + item.kind}><Icon size={24} /></span>
                <div className="course-title">
                  <small>{item.module} · {formats[item.kind]}{latest && ' · 最近打开'}</small>
                  <h2>{item.title}</h2>
                  {item.filename !== item.title && <small title={item.filename}>{item.filename}</small>}
                </div>
                <div className="course-progress">
                  <span>{progress(item)}</span>
                  {item.transcript_status === 'running' && <small>正在转写</small>}
                  {item.transcript_status === 'failed' && <small>转写失败，可重试</small>}
                </div>
                <span className="course-link">{resumePosition(item) > (isMedia(item) ? 0 : 1) ? '继续学习' : '打开'}<ArrowRight size={16} /></span>
              </a>
            </li>
          })}
        </ol> : <div className="panel library-state"><h2>没有匹配的资料</h2>
          <button className="secondary" onClick={() => { setQuery(''); setModule(''); setKind('') }}>清空筛选</button></div>}
      </>)}
    {importing && <ImportDialog onClose={() => setImporting(false)} onImported={info => {
      const duplicate = materials.some(item => item.id === info.id)
      setNotice('《' + info.title + '》' + (duplicate ? '已在资料库，已保留原进度。' : '导入成功。'))
      setQuery('')
      setModule('')
      setKind('')
      setImporting(false)
      refresh()
    }} />}
  </section>
}
