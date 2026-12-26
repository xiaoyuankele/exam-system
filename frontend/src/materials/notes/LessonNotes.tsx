import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, BookOpen, FileDown, History, Link2, Plus } from 'lucide-react'
import { ApiError, getMaterials, type MaterialInfo } from '../../api'
import { getNote, historyOf, type Note } from '../../api/courseNotes'
import { LearningDialog } from '../../learning/RecordDialog'
import { ReadError } from '../../learning/tools'
import { errorMessage, useRead } from '../../useRead'
import { isMedia, locationText, materialUrl } from '../format'
import { useMaterialChanges } from '../metadata'
import { NoteList } from './NoteList'
import { References, SourcePicker } from './Sources'
import { empty, fields, needsBodyChoice, noteUrl, readDraft, recoverDraft, refKey, sections } from './notes'
import { initial, useWriter } from './useWriter'
import Composer from '../../writing/Composer'
import { awaitingImages } from '../../writing/Images'
import { DocumentView } from '../../writing/BlockView'
import { QuickMath } from '../../writing/QuickMath'
import { TrashButton } from '../../trash/Controls'
import { binUrl, useTrashChanges } from '../../trash/lifecycle'

function Snapshot({note,material}:{note:Note,material:MaterialInfo}) {
  return <article className="lesson-snapshot">
    <small>第 {note.revision} 版 · {note.day} · {locationText(material.kind,note.position)}</small>
    <h3>{note.title}</h3>
    {note.blocks?.length ? <DocumentView blocks={note.blocks} owner={{mid:material.id,id:note.id,refs:note.refs}}/>
      : note.summary && <p>{note.summary}</p>}
    {fields.map(field=>note[field] && <div key={field}><h4>{sections[field]}</h4><p>{note[field]}</p></div>)}
    {!!note.refs.length && <References refs={note.refs}/>}
  </article>
}

function HistoryDialog({note,material,close,restore}:{
  note:Note,material:MaterialInfo,close:()=>void,restore:(entry:Note)=>void
}) {
  const load=useCallback((signal:AbortSignal)=>historyOf(note.material_id,note.id,signal),[note.material_id,note.id])
  const {state,retry}=useRead(load)
  const [revision,setRevision]=useState<number>()
  const [confirm,setConfirm]=useState(false)
  const entries=state.status==='ready'?state.data.items:[]
  const active=entries.find(n=>n.revision===revision) ?? entries[0]
  return <LearningDialog title="版本历史" busy={false} onClose={close}>
    {state.status==='error'?<ReadError error={state.error} retry={retry}/>:state.status==='loading'?<p role="status">正在读取历史…</p>:<>
      <div className="lesson-kinds">
        {entries.map(entry=><button key={entry.revision} aria-label={'查看第 '+entry.revision+' 版'}
          aria-pressed={active===entry} onClick={()=>{setRevision(entry.revision);setConfirm(false)}}>
          第 {entry.revision} 版 · {new Date(entry.updated_at).toLocaleString('zh-CN')}</button>)}
      </div>
      {active && <Snapshot note={active} material={material}/>}
      {active && active.revision!==note.revision && <div className="lesson-restore">
        {confirm ? <>
          <p>将第 {active.revision} 版的正文和引用恢复为新版本，保留所有历史。</p>
          <div className="lesson-row">
            <button className="learn-link" onClick={()=>setConfirm(false)}>取消</button>
            <button className="primary" onClick={()=>restore(active)}>确认恢复</button>
          </div>
        </> : <button className="secondary" onClick={()=>setConfirm(true)}>恢复此版</button>}
      </div>}
    </>}
  </LearningDialog>
}

function Editor({material,id,first}:{material:MaterialInfo,id:string,first:ReturnType<typeof initial>}) {
  const {state,valid,edit,save,resolve,restore,composition,download,offline,packing,checkNotice,unavailable,studio}=useWriter(material,id,first)
  const {base,value,dirty,busy,conflict,error,temporary,manual}=state
  const used=new Set(value.blocks.flatMap(b=>b.ref?[refKey(b.ref)]:[]))
  const [dialog,setDialog]=useState<'sources'|'history'>()
  const summary=useRef<HTMLTextAreaElement>(null)
  const title=useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(()=>{
    if(unavailable) return
    const el=title.current!
    let width=0
    function fit() {
      width=el.clientWidth
      el.style.height='auto'
      el.style.height=el.scrollHeight+'px'
    }
    const observer=new ResizeObserver(()=>{if(width!==el.clientWidth) fit()})
    observer.observe(el)
    fit()
    document.fonts.addEventListener('loadingdone',fit)
    return ()=>{observer.disconnect();document.fonts.removeEventListener('loadingdone',fit)}
  },[value.title,unavailable])
  const media=isMedia(material)
  const position=Number(value.position)
  const status=conflict?'版本冲突，等待核对':busy?'正在保存…':error?'保存失败':dirty?
    valid || (manual?'本标签页手稿 · 待保存':'修改待自动保存'):base?'已保存 · 第 '+base.revision+' 版':'尚未写入'
  useEffect(()=>{if(!first.base)summary.current?.focus({preventScroll:true})},[first])
  if(unavailable && !studio.drawing) return <section className="panel learn-panel">
    <p role="alert">这篇笔记或所属资料暂不可用，已暂停自动保存。{dirty && '本页已保留手稿，恢复后请核对再保存。'}</p>
    <a href={binUrl} target="_blank" rel="noreferrer">在新标签页查看回收站</a>
  </section>
  return <div className="lesson-writing" onKeyDown={e=>{
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==='s' && !e.nativeEvent.isComposing && !dialog) {
      e.preventDefault()
      void save()
    }
  }} onCompositionStart={()=>composition(true)} onCompositionEnd={()=>composition(false)}>
    <div className="lesson-bar">
      <a href={noteUrl(material.id)}><ArrowLeft size={16}/>笔记列表</a>
      <div className="lesson-actions">
        <button className="learn-link" disabled={!base || dirty || busy} onClick={()=>setDialog('history')}><History size={16}/>版本历史</button>
        <button className="learn-link" disabled={!base || dirty || busy || packing} onClick={download}>
          <FileDown size={16}/>导出 Markdown</button>
        <button className="learn-link" disabled={!base || dirty || busy || packing} onClick={offline}>离线包</button>
        {base && <TrashButton compact target={{kind:'note',id}} disabled={busy || packing || dirty || !!conflict || !!error || awaitingImages(material.id,id)}
          after={()=>location.replace(noteUrl(material.id))}/>}
        <button className="primary" disabled={!dirty || !!valid || !!conflict} onClick={()=>save()}>保存笔记</button>
      </div>
    </div>
    <div className="lesson-row lesson-state">
      <span>{material.title}</span><small role="status">{status}</small>
    </div>
    {temporary && <p className="notice">浏览器无法暂存，请保存后再离开或刷新。</p>}
    {checkNotice && <p className="notice" role="status">{checkNotice}</p>}
    {error && <p role="alert" className="learn-error">{error}</p>}
    {conflict && <section className="lesson-conflict">
      <h2>核对另一窗口的最新版</h2>
      <Snapshot note={conflict} material={material}/>
      {needsBodyChoice(base,value,conflict) && <p role="alert">两份原文已不同，无法确定插入位置。「保留我的修改」将使用下方完整正文，另一版仍在版本历史中。请核对两份内容再决定。</p>}
      <p>保留修改后，请核对下方手稿并再次点「保存笔记」。</p>
      <div className="lesson-actions">
        <button className="secondary" onClick={()=>resolve(true)}>保留我的修改</button>
        <button className="learn-link" onClick={()=>resolve(false)}>采用最新版</button>
      </div>
    </section>}
    <div className={'lesson-page'+(value.refs.length?' cited':'')}>
      <div className="lesson-paper">
        <h1 className="lesson-caption">课程总结</h1>
        <textarea className="lesson-title" aria-label="笔记标题" placeholder="给这节课起个标题" value={value.title}
          ref={title} rows={1} onChange={e=>edit({title:e.target.value.replace(/[\r\n]+/g,' ')})}
          onKeyDown={e=>{if (e.key==='Enter' && !e.nativeEvent.isComposing) {e.preventDefault();summary.current?.focus()}}}/>
        <div className="lesson-meta">
          <label>学习日期<input type="date" required value={value.day} onChange={e=>edit({day:e.target.value})}/></label>
          <label>{media?'时间（秒）':material.kind==='pdf'?'页码':'段号'}
            <input type="number" aria-label="记录位置" min={media?0:1} max={media?material.duration_seconds??undefined:material.segment_count}
              step={media?'any':1} value={value.position} onChange={e=>edit({position:e.target.value})}/></label>
          {value.position && Number.isFinite(position) && position>=0 &&
            <a href={materialUrl(material.id,position)} target="_blank" rel="noreferrer">
              <BookOpen size={15}/>回到{locationText(material.kind,position)}</a>}
        </div>
        <Composer material={material} id={id} value={value} summary={summary} edit={edit} studio={studio}/>
        <div className="lesson-row lesson-under">
          <button className="secondary" onClick={()=>setDialog('sources')}><Link2 size={16}/>添加引用</button>
          <small>{[...value.summary].length} 字 · {value.refs.length} 条引用</small>
        </div>
        <details className="lesson-template" open={fields.some(key=>first.value[key].trim()) || undefined}>
          <summary>展开总结模板</summary>
          <div className="learn-form">
            {fields.map(key=><div key={key}><label>{sections[key]}<textarea id={'lesson-'+key} rows={3} aria-label={sections[key]}
              value={value[key]} onChange={e=>edit({[key]:e.target.value})}/></label>
              <QuickMath field={'lesson-'+key}/></div>)}
          </div>
        </details>
      </div>
      {!!value.refs.length && <section className="lesson-citations">
        <h2 className="chapter-title">引用来源</h2>
        {!!used.size && <small>正文引用须先移除对应内容块，再解除关联。</small>}
        <References refs={value.refs} locked={used} remove={source=>edit({refs:value.refs.filter(s=>refKey(s)!==refKey(source))})}/>
      </section>}
    </div>
    {dialog==='sources' && <SourcePicker mid={material.id} refs={value.refs} locked={used} close={()=>setDialog(undefined)}
      apply={refs=>{
        const current=new Map(value.refs.map(source=>[refKey(source),source]))
        setDialog(undefined)
        edit({refs:refs.map(source=>current.get(refKey(source)) ?? source)})
      }}/>}
    {dialog==='history' && base && <HistoryDialog note={base} material={material} close={()=>setDialog(undefined)}
      restore={entry=>{setDialog(undefined);restore(entry)}}/>}
  </div>
}

function EditPage({material,id,fresh}:{material:MaterialInfo,id:string,fresh:boolean}) {
  const mid=material.id
  const load=useCallback(async(signal:AbortSignal)=>{
    const token=new URLSearchParams(location.search).get('recover')
    if (token) {
      recoverDraft(mid,id,token)
      history.replaceState(null,'',noteUrl(mid,id))
    }
    const local=readDraft(mid,id)
    let note:Note|null=null
    if (!fresh) {
      try {
        note=await getNote(mid,id,signal)
        if (note.material_id!==mid || note.id!==id) throw new ApiError(409,'笔记与资料不匹配。')
      } catch(e) {
        if (!(e instanceof ApiError && ((e.status===0 && local) ||
          (e.status===404 && !local?.base && (local || awaitingImages(mid,id)))))) throw e
        note=local?.base ?? null
      }
    }
    return initial(mid,id,note,empty(material))
  },[mid,id,fresh])
  const {state,retry}=useRead(load)
  useTrashChanges(({action,items})=>{
    if(action==='restore' && state.status==='error' && items.some(t=>t.id===id || t.id===mid))retry()
  })
  if (state.status==='error') return <><a href={noteUrl(mid)}>笔记列表</a> · <a href={binUrl}>回收站</a><ReadError error={state.error} retry={retry}/></>
  if (state.status==='loading') return <p role="status">正在读取笔记…</p>
  return <Editor id={id} material={material} first={state.data}/>
}

export default function LessonNotes({materialId,noteId}:{materialId:string,noteId:string}) {
  const [active,setActive]=useState(noteId)
  const [created,setCreated]=useState('')
  const [material,setMaterial]=useState<MaterialInfo>()
  const [issue,setIssue]=useState('')
  const [scope,setScope]=useState<'this'|'all'>('this')
  const serial=useRef(0)
  const load=useCallback(()=>{
    const ticket=++serial.current
    getMaterials().then(({materials})=>{
      if(ticket!==serial.current) return
      const current=materials.find(m=>m.id===materialId)
      if (!current) {setIssue('这份资料已不存在。');return}
      setMaterial(current)
      setIssue('')
    },e=>{if(ticket===serial.current) setIssue(errorMessage(e))})
  },[materialId])
  useMaterialChanges(load)
  useTrashChanges(({items})=>{if(items.some(t=>t.kind==='material' && t.id===materialId))load()})
  useEffect(()=>{
    load()
    function pop(){setActive(new URLSearchParams(location.search).get('note') || 'list');setCreated('')}
    window.addEventListener('popstate',pop)
    return ()=>window.removeEventListener('popstate',pop)
  },[load])
  function start() {
    const id=crypto.randomUUID()
    const url=new URL(location.href)
    url.searchParams.set('note',id)
    history.pushState(null,'',url)
    setCreated(id)
    setActive(id)
  }
  return <div className="learning lesson">
    {!material && !issue && <p role="status">正在读取资料…</p>}
    {issue && <p role="alert">{issue} <button className="learn-link" onClick={load}>重新读取</button> · <a href={binUrl}>回收站</a></p>}
    {material && (active!=='list' ? <EditPage key={active} material={material} id={active} fresh={created===active}/> : !issue && <>
      <a className="learn-back" href="/materials"><ArrowLeft size={14}/> 返回资料库</a>
      <header className="learn-title chapter-heading chapter-bamboo">
        <h1>课程笔记</h1><button className="primary" onClick={start}><Plus size={17}/>新建笔记</button>
      </header>
      <div className="lesson-row lesson-origin">
        <h2 className="chapter-title">{material.title}</h2>
        <a href={materialUrl(material.id)}>继续阅读</a>
      </div>
      <div className="lesson-kinds" role="group" aria-label="查找范围">
        <button aria-pressed={scope==='this'} onClick={()=>setScope('this')}>本资料</button>
        <button aria-pressed={scope==='all'} onClick={()=>setScope('all')}>全部资料</button>
      </div>
      <NoteList key={scope} filter={scope==='this'?{material_id:materialId}:{}}/>
    </>)}
  </div>
}
