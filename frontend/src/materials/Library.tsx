import { lazy, Suspense, useEffect, useState } from 'react'
import { ArrowRight, BookOpen, FileText, Headphones, MonitorPlay, PencilLine, Search, Upload } from 'lucide-react'
import { getMaterials, type MaterialInfo } from '../api'
import { errorMessage, useRead } from '../useRead'
import { clock, fileSize, formats, isMedia, locationText, materialUrl } from './format'
import { resumePosition } from './useReaderState'
import { extraInfo, useMaterialChanges } from './metadata'
import { BatchTrash, TrashButton } from '../trash/Controls'
import { useTrashChanges } from '../trash/lifecycle'
import '../learning/chapter.css'
import './materials.css'

const ImportDialog = lazy(() => import('./ImportDialog'))
const MetadataDialog = lazy(() => import('./MetadataDialog'))
const icons = { pdf: BookOpen, text: FileText, video: MonitorPlay, audio: Headphones }

function progress(info: MaterialInfo) {
  const position = resumePosition(info)
  if (isMedia(info)) return clock(position) + (info.duration_seconds == null ? '' : ' / ' + clock(info.duration_seconds))
  return locationText(info.kind, position) + ' / 共 ' + info.segment_count + (info.kind === 'pdf' ? ' 页' : ' 段')
}

export function RecentCourse({ concise = false }: { concise?: boolean }) {
  const { state,refresh } = useRead(getMaterials)
  useMaterialChanges(refresh)
  useTrashChanges(({items})=>{if(items.some(t=>t.kind==='material'))refresh()})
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
  const [importing, setImporting] = useState<File[]>()
  const [dragging,setDragging] = useState(false)
  const [notice, setNotice] = useState('')
  const [query, setQuery] = useState('')
  const [module, setModule] = useState('')
  const [kind, setKind] = useState('')
  const [selecting,setSelecting] = useState(false)
  const [selected,setSelected] = useState<MaterialInfo[]>([])
  const [editing,setEditing] = useState<MaterialInfo[]>()
  const materials = state.status === 'ready' ? state.data.materials : []
  const modules = Array.from(new Set(materials.map(item => item.module)))
  const words = query.trim().toLowerCase().split(/\s+/)
  const matches = materials.filter(item => {
    if ((module && module !== item.module) || (kind && kind !== item.kind)) return false
    const fields = [item.title,item.filename,item.module,extraInfo(item)].join(' ').toLowerCase()
    return words.every(word => fields.includes(word))
  })
  const visible = new Set(matches.map(m=>m.id))
  const chosen = selected.filter(m=>visible.has(m.id))
  const ids = new Set(chosen.map(m=>m.id))
  useMaterialChanges(refresh)
  useTrashChanges(({items})=>{
    if(!items.some(t=>t.kind==='material'))return
    toggleBatch(false)
    setNotice('')
    refresh()
  })

  function toggleBatch(active: boolean) {
    setSelected([])
    setSelecting(active)
  }

  useEffect(()=>{
    function drag(e: DragEvent) {
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      if (!importing && !editing && !document.querySelector('dialog[open]')) setDragging(true)
    }
    function leave(e: DragEvent) {
      if (!e.relatedTarget) setDragging(false)
    }
    function drop(e: DragEvent) {
      setDragging(false)
      const files=Array.from(e.dataTransfer?.files ?? [])
      if (!files.length) return
      e.preventDefault()
      if (importing || editing || document.querySelector('dialog[open]')) return
      toggleBatch(false)
      setImporting(files)
    }
    window.addEventListener('dragover',drag)
    window.addEventListener('dragleave',leave)
    window.addEventListener('drop',drop)
    return ()=>{
      window.removeEventListener('dragover',drag)
      window.removeEventListener('dragleave',leave)
      window.removeEventListener('drop',drop)
    }
  },[importing,editing])

  function finishEdit(updated: MaterialInfo[]) {
    setNotice(selecting ? '已更新 '+updated.length+' 份资料的科目。' : '《'+updated[0].title+'》资料信息已更新。')
    setEditing(undefined)
    toggleBatch(false)
    refresh()
  }

  return <section className="library">
    <header className="chapter-heading chapter-bamboo"><h1>课程与讲义</h1>
      <button className="primary" onClick={() => {toggleBatch(false);setImporting([])}}><Upload size={17} />导入资料</button>
    </header>
    {dragging && <div className="material-drop">松开文件，加入导入清单</div>}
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
            <input aria-label="搜索资料" type="search" placeholder="标题、科目、课程、老师等" title="可查标题、文件名、科目、课程、老师、章节和标签" value={query} onChange={e => {setQuery(e.target.value);setSelected([])}} />
          </label>
          <select aria-label="筛选科目" value={module} onChange={e => {setModule(e.target.value);setSelected([])}}>
            <option value="">全部科目</option>
            {[...new Set([...modules,module].filter(Boolean))].map(name => <option key={name}>{name}</option>)}
          </select>
          <select aria-label="资料类型" value={kind} onChange={e => {setKind(e.target.value);setSelected([])}}>
            <option value="">全部类型</option>
            {Object.entries(formats).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </select>
        </div>
        <div className="library-batch">
          {selecting ? <>
            <label><input type="checkbox" disabled={!matches.length} checked={!!chosen.length && chosen.length===matches.length}
              onChange={e=>setSelected(e.target.checked ? matches : [])}/>全选当前结果</label>
            <span>已选 {chosen.length} 份</span>
            <button className="secondary" disabled={!chosen.length} onClick={()=>setEditing(chosen)}>更改科目</button>
            <button className="learn-link" onClick={()=>toggleBatch(false)}>取消选择</button>
          </> : <>
            <span>共 {matches.length} 份资料</span>
            <button className="learn-link" disabled={!matches.length} onClick={()=>toggleBatch(true)}>批量改科目</button>
          </>}
          <BatchTrash selected={selecting} disabled={selecting && chosen.length>100}
            choices={(selecting?chosen:matches).map(m=>({target:{kind:'material',id:m.id},title:m.title,
              detail:[m.module,progress(m),fileSize(m.size)].join(' · ')}))}/>
          {selecting && chosen.length>100 && <small>每次最多回收 100 份</small>}
        </div>
        {matches.length ? <ol className="panel course-list">
          {matches.map(item => {
            const Icon = icons[item.kind]
            const latest = item.id === materials[0].id
            return <li key={item.id} className={latest ? 'recent-course' : undefined}>
              {selecting && <input type="checkbox" aria-label={'选择 '+item.title} checked={ids.has(item.id)}
                aria-describedby={'course-position-'+item.id}
                onChange={e=>setSelected(e.target.checked ? [...chosen,item] : chosen.filter(m=>m.id!==item.id))}/>}
              <a href={materialUrl(item.id)}>
                <span className={'course-icon type-' + item.kind}><Icon size={24} /></span>
                <div className="course-title">
                  <small>{item.module} · {formats[item.kind]}{latest && <span className="course-latest"> · 最近打开</span>}</small>
                  <h2 title={item.title}>{item.title}</h2>
                  {extraInfo(item) && <small className="course-extra">{extraInfo(item)}</small>}
                  {item.filename !== item.title && <small title={item.filename}>{item.filename}</small>}
                </div>
                <div className="course-progress" id={'course-position-'+item.id}>
                  <span>{progress(item)}</span>
                  {item.kind==='pdf' && <small title={item.size+' 字节'}>{fileSize(item.size)}</small>}
                  {item.transcript_status === 'running' && <small>正在转写</small>}
                  {item.transcript_status === 'failed' && <small>转写失败，可重试</small>}
                </div>
                <span className="course-link">{resumePosition(item) > (isMedia(item) ? 0 : 1) ? '继续学习' : '打开'}<ArrowRight size={16} /></span>
              </a>
              {!selecting && <div className="course-manage">
                <a href={materialUrl(item.id)+'?note=list'} title={'课程笔记 · '+item.title}>课程笔记</a>
                <button className="course-edit" onClick={()=>setEditing([item])} aria-label={'编辑资料 '+item.title}
                aria-describedby={'course-position-'+item.id}>
                <PencilLine size={16}/><span>编辑<span className="edit-object">资料</span></span></button>
                <TrashButton compact target={{kind:'material',id:item.id}}/>
              </div>}
            </li>
          })}
        </ol> : <div className="panel library-state"><h2>没有匹配的资料</h2>
          <button className="secondary" onClick={() => { setQuery(''); setModule(''); setKind(''); setSelected([]) }}>清空筛选</button></div>}
      </>)}
    {editing && <Suspense fallback={<p role="status">正在打开资料信息…</p>}>
      <MetadataDialog items={editing} batch={selecting} modules={modules} close={()=>{setEditing(undefined);refresh()}} saved={finishEdit}/>
    </Suspense>}
    {importing && <Suspense fallback={<p role="status">正在打开导入清单…</p>}>
      <ImportDialog initial={importing} materials={materials} close={message=>{
        if (message) {
          setNotice(message)
          setQuery('')
          setModule('')
          setKind('')
          refresh()
        }
        setImporting(undefined)
      }}/>
    </Suspense>}
  </section>
}
