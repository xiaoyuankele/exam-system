import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, ExternalLink, Minus, Plus, X } from 'lucide-react'
import { ApiError, type MaterialInfo } from '../../api'
import { confirmExample, listExamples, patchExample, type Result, type Saved } from '../../api/materialQuestions'
import { errorMessage } from '../../useRead'
import PdfPage from '../PdfPage'
import { announceChange, useMaterialChanges } from '../metadata'
import { BatchTrash, TrashButton } from '../../trash/Controls'
import { Gallery } from '../../art/Drawings'
import { useTrashChanges } from '../../trash/lifecycle'
import { keepDrafts, newDraft, readDrafts, sameCandidate, type Draft } from './drafts'
import { ExtractionPanel } from './ExtractionPanel'
import ExampleEditor from './ExampleEditor'
import { duplicateTip } from '../../course/LinkExample'
import { courseUrl } from '../../course/Contact'
import './questions.css'

function asDraft(item:Saved):Draft {
  return {id:item.id,page:item.page,candidate:item.candidate,question_id:item.question_id,base:item}
}

function selectionKey(id:string,page:number) {
  return 'exam.example-selection:'+id+':'+page
}

function restoreSelection(id:string,page:number) {
  try { return sessionStorage.getItem(selectionKey(id,page)) ?? '' }
  catch { return '' }
}

export default function QuestionDesk({material,current,close}: {
  material:MaterialInfo, current:number, close:()=>void
}) {
  const {id,segment_count:total}=material
  const modal=useRef<HTMLDialogElement>(null)
  const [page,setPage]=useState(current)
  const [target,setTarget]=useState(()=>new URLSearchParams(location.search).get('example'))
  const [zoom,setZoom]=useState(1)
  const [selected,setSelected]=useState(()=>restoreSelection(id,current))
  const selections=useRef(new Map<number,string>())
  const [running,setRunning]=useState(false)
  const [saving,setSaving]=useState(false)
  const [drafts,setDrafts]=useState(()=>readDrafts(id))
  const [temporary,setTemporary]=useState(false)
  const [saved,setSaved]=useState<Saved[]>([])
  const [loading,setLoading]=useState(true)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const request=useRef(0)
  const locked=running || saving

  useLayoutEffect(()=>{
    const dialog=modal.current!
    const trigger=document.activeElement
    dialog.showModal()
    return ()=>{
      dialog.close()
      if (trigger instanceof HTMLElement) trigger.focus({preventScroll:true})
    }
  },[])
  useLayoutEffect(()=>{
    if (!selected) return
    try {sessionStorage.setItem(selectionKey(id,page),selected)} catch { /* Selection is still kept in this window. */ }
  },[id,page,selected])
  useLayoutEffect(()=>setTemporary(!keepDrafts(id,drafts)),[drafts,id])
  useEffect(()=>{
    if (!locked && !temporary) return
    function protect(e:BeforeUnloadEvent) {e.preventDefault();e.returnValue=true}
    window.addEventListener('beforeunload',protect)
    return ()=>window.removeEventListener('beforeunload',protect)
  },[locked,temporary])

  const load=useCallback(async()=>{
    const version=++request.current
    setLoading(true)
    try {
      const {items}=await listExamples(id)
      if(version===request.current) {
        setSaved(items)
        setError('')
      }
      return items
    } catch(e) {
      if(version===request.current) setError(errorMessage(e))
      throw e
    } finally { if(version===request.current) setLoading(false) }
  },[id])
  const refresh=useCallback(()=>{void load().catch(()=>{})},[load])
  useMaterialChanges(()=>{if(!locked)refresh()})
  useEffect(()=>{refresh()},[refresh])
  useTrashChanges(({items})=>{
    if(items.some(t=>t.kind==='example' || t.kind==='material' && t.id===id)) {
      setNotice('')
      refresh()
    }
  })
  useLayoutEffect(()=>{
    if (!target || loading) return
    const found=saved.find(item=>item.id===target && item.material_id===id)
    if (!found) return
    setPage(found.page)
    setSelected(found.id)
    setTarget(null)
    requestAnimationFrame(()=>jump('.example-editor'))
  },[target,loading,saved,id])

  // Updating an existing key keeps the server's original order within the page.
  const visible=new Map(saved.map(item=>[item.id,asDraft(item)]))
  for(const draft of drafts) if(!draft.base || visible.has(draft.id)) visible.set(draft.id,draft)
  const items=[...visible.values()].sort((a,b)=>a.page-b.page)
  const pending=items.filter(item=>!item.base)
  const confirmed=items.filter(item=>item.base)
  const active=target ? undefined : items.find(item=>item.id===selected && item.page===page)
    ?? pending.find(item=>item.page===page) ?? confirmed.find(item=>item.page===page)
  const editor=useRef<HTMLDivElement>(null)
  function jump(selector:string) {
    const target=modal.current?.querySelector<HTMLElement>(selector)
    target?.focus({preventScroll:true})
    target?.scrollIntoView({block:'start'})
  }
  function showPage(to:number,entry?:string) {
    if(saving || !Number.isInteger(to) || to<1 || to>total) return
    if (!entry && to===page) return
    setTarget(null)
    if (active) selections.current.set(page,active.id)
    setPage(to)
    setSelected(entry ?? selections.current.get(to) ?? restoreSelection(id,to))
    setNotice('')
  }
  function focusEntry(entry:Draft) {
    showPage(entry.page,entry.id)
    requestAnimationFrame(()=>{
      const section=editor.current
      if(section && (section.getBoundingClientRect().top>innerHeight*.65 || section.getBoundingClientRect().top<0))
        section.scrollIntoView({block:'start'})
    })
  }
  function manual() {
    const draft=newDraft(page)
    setDrafts(old=>[...old,draft])
    focusEntry(draft)
  }
  function receive(result:Result) {
    const fresh=result.candidates.map(c=>newDraft(result.page,c))
    setDrafts(old=>{
      const added=fresh.filter(next=>!old.some(d=>d.page===next.page && d.original && sameCandidate(d.original,next.candidate)))
      return added.length ? [...old,...added] : old
    })
  }
  function edit(draft:Draft) {
    setNotice('')
    setSelected(draft.id)
    setDrafts(old=>old.some(d=>d.id===draft.id) ? old.map(d=>d.id===draft.id ? draft : d) : [...old,draft])
  }
  function discard(draft:Draft) {
    setDrafts(old=>old.filter(d=>d.id!==draft.id))
    setNotice('')
  }

  function updated(item:Saved,message:string) {
    ++request.current
    setLoading(false)
    setSaved(old=>old.map(row=>row.id===item.id?item:row))
    setDrafts(old=>old.filter(d=>d.id!==item.id))
    setNotice(message)
    announceChange()
    refresh()
  }

  async function save(draft:Draft) {
    if (saving || draft.page!==page) return
    setSaving(true)
    setNotice('')
    try {
      const {candidate,question_id,base}=draft
      const {item,existing}=base
        ? {item:await patchExample(id,base.id,{base_revision:base.revision,candidate,question_id}),existing:false}
        : await confirmExample(id,{page:draft.page,candidate,question_id})
      if (item.material_id!==id || item.page!==draft.page || (base && base.id!==item.id))
        throw new ApiError(409,'返回的讲义或页码不符，请重新核对。')
      ++request.current
      if (base?.question_id || item.question_id) announceChange()
      setLoading(false)
      setSaved(old=>old.some(d=>d.id===item.id) ? old.map(d=>d.id===item.id?item:d) : [...old,item])
      if (existing) {
        const same=sameCandidate(candidate,item.candidate) && item.question_id===question_id
        setNotice((same?'本页已收录，未重复保存。':'本页已有这道例题。原收录信息未更改。')+'手稿已保留，请在已确认清单中核对。'+duplicateTip)
        return
      }
      discard(draft)
      setSelected(item.id)
      setNotice(base ? '已保存修改。' : '例题已收录到讲义。')
    } finally { setSaving(false) }
  }

  function entry(item:Draft) {
    return <button key={item.id} disabled={saving} aria-current={active?.id===item.id ? 'true':undefined}
      onClick={()=>focusEntry(item)}>
      <span>第 {item.page} 页 · {item.base ? drafts.includes(item) ? '有修改' : item.question_id?'已关联':'待关联' : '待核对'}</span>
      <strong>{item.candidate.stem || '手动录题草稿'}</strong>
    </button>
  }
  return <dialog ref={modal} className="example-desk learning-dialog" aria-label="提取例题"
    onCancel={e=>{e.preventDefault();if (e.target===e.currentTarget && !locked) close()}}>
    <header className="example-top">
      <div><h2>提取例题</h2><small>{material.title} · 共 {total} 页</small></div>
      <nav aria-label="提题窗口定位">
        <button aria-label="前往选页" onClick={()=>jump('.extract-controls')}>选页</button>
        <button aria-label="前往原页" onClick={()=>jump('.example-page .reader-actions')}>原页</button>
        <button aria-label="前往清单" onClick={()=>jump('.example-review')}>清单</button>
        <button aria-label="前往核对" disabled={!active} onClick={()=>jump('.example-editor')}>核对</button>
      </nav>
      <button className="learn-link" disabled={locked} aria-label="关闭提题" onClick={close}><X size={17}/>关闭</button>
    </header>
    <ExtractionPanel material={material} page={page} busy={locked} running={setRunning} received={receive} showPage={showPage}/>
    <div className="example-columns">
      <section className="example-page" aria-label="原页对照">
        <div className="reader-actions" tabIndex={-1}>
          <button aria-label="上一对照页" disabled={saving || page<=1} onClick={()=>showPage(page-1)}><ChevronLeft/></button>
          <input type="number" aria-label="对照页码" key={page} defaultValue={page} min={1} max={total}
            disabled={saving} onBlur={e=>{
              if (e.target.value && e.target.validity.valid) showPage(Number(e.target.value))
              else e.target.value=String(page)
            }} onKeyDown={e=>{if(e.key==='Enter') e.currentTarget.blur()}}/>
          <span>/ {total}</span>
          <button aria-label="下一对照页" disabled={saving || page>=total} onClick={()=>showPage(page+1)}><ChevronRight/></button>
          <button aria-label="缩小原页" disabled={zoom<=.8} onClick={()=>setZoom(zoom-.2)}><Minus/></button>
          <button aria-label="还原原页缩放" onClick={()=>setZoom(1)}>{Math.round(zoom*100)}%</button>
          <button aria-label="放大原页" disabled={zoom>=2} onClick={()=>setZoom(zoom+.2)}><Plus/></button>
          <a href={material.url+'#page='+page} target="_blank" rel="noreferrer">查看原页 <ExternalLink size={14}/></a>
        </div>
        <PdfPage material={material} url={material.url} page={page} zoom={zoom} example={active?.base?.id}/>
      </section>
      <div className="example-review" tabIndex={-1}>
        <div className="learn-row">
          <h3>例题清单</h3>
          <button className="secondary" disabled={saving} onClick={manual}><Plus size={16}/>手动录题</button>
        </div>
        <small>切换时保留本标签页的草稿。关闭标签页前请确认收录。</small>
        {temporary && <p role="alert">浏览器暂存空间不足，刷新前请先保存手稿。</p>}
        {!loading && !error && drafts.some(d=>!visible.has(d.id)) &&
          <p role="status">部分原例题暂不可用，已保留本标签页手稿。恢复例题后可继续核对。</p>}
        {error && <p role="alert">已收录例题读取失败。{error} <button className="learn-link" onClick={refresh}>重新读取</button></p>}
        <div className="example-index">
          <h4>待核对 · {pending.length}</h4>
          {!!pending.length && <div>{pending.map(entry)}</div>}
          <div className="learn-row"><h4>已确认 · {confirmed.length}</h4>
            <a className="learn-link" href={courseUrl(id)}>本讲义组卷</a>
            <button className="learn-link" disabled={loading || saving} onClick={refresh}>{loading?'正在读取…':'刷新清单'}</button></div>
          {!!confirmed.length && <div>{confirmed.map(entry)}</div>}
        </div>
        {!!confirmed.length && <div className="learn-row">
          <BatchTrash disabled={locked || loading || !!error} choices={confirmed.map(d=>({target:{kind:'example',id:d.id},
            title:d.candidate.stem,detail:'第 '+d.page+' 页',disabled:drafts.includes(d)}))}/>
          {active?.base && <TrashButton target={{kind:'example',id:active.id}} disabled={locked || loading || !!error || drafts.includes(active)}/>}
        </div>}
        {notice && <p id="example-updated" tabIndex={-1} role="status" className="notice">{notice}</p>}
        <div ref={editor} className="example-editor" tabIndex={-1}>
          {target ? !loading && !error && <p role="alert">找不到这道已收录例题，请从清单重新选择。</p>
          : active ? <ExampleEditor key={active.id} draft={active} saved={saved.find(s=>s.id===active.id)} edit={edit}
            discard={()=>discard(active)} locked={saving} save={save} reload={load} module={material.module} updated={updated}/>
            : <p className="example-empty">第 {page} 页暂无例题。可点「本机提取」，也可以对照原页手动录题。</p>}
          {active?.base && <Gallery key={'art:'+active.id} owner={{kind:'example',id:active.id}}/>}
        </div>
      </div>
    </div>
  </dialog>
}
