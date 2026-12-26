import {useEffect,useRef,useState} from 'react'
import { ApiError, getCapture, saveCapture, type MaterialInfo } from '../api'
import { uncertain } from './retry'
import type { Owner, Source, Summary } from '../api/artworks'
import { getNote, listNotes, putNote, type Input, type Note } from '../api/courseNotes'
import { listExamples, type Saved } from '../api/materialQuestions'
import { content, empty, makeBlock, noteUrl, payload, readDraft } from '../materials/notes/notes'
import { materialUrl } from '../materials/format'
import { localDay } from '../learning/summary'
import { inboxUrl } from '../capture/CaptureProvider'
import { message } from './paint'

export type Target={owner:Owner,prepare?:()=>Promise<void>,attach?:(item:Summary)=>Promise<string>}
const choices={new:'新建笔记',note:'已有笔记',capture:'速记',example:'同页例题'}

export default function Destination({material,source,example,disabled,save}:{
  material:MaterialInfo,source:Source,example?:string,disabled:boolean,save:(target:Target)=>void
}) {
  const mid=material.id
  const [mode,setMode]=useState<keyof typeof choices>(example?'example':'new')
  const [id,setId]=useState(example || '')
  const [caption,setCaption]=useState('')
  const [notes,setNotes]=useState<Note[]>([])
  const [examples,setExamples]=useState<Saved[]>([])
  const [offset,setOffset]=useState(0)
  const [total,setTotal]=useState(0)
  const [loading,setLoading]=useState(false)
  const [error,setError]=useState('')
  const [retry,reload]=useState(0)
  const [created,setCreated]=useState('')
  const [checking,setChecking]=useState(false)
  const [day]=useState(()=>localDay(new Date().toISOString()))
  const ids=useRef(new Map<string,string>())
  const pending=useRef(new Map<string,Input>())
  const get=(key:string)=>{
    if(!ids.current.has(key))ids.current.set(key,crypto.randomUUID())
    return ids.current.get(key)!
  }
  const limit=30
  const page=source.page
  const note=notes.find(n=>n.id===id)
  const item=examples.find(q=>q.id===id)
  useEffect(()=>{
    const abort=new AbortController()
    const {signal}=abort
    async function read(){
      setLoading(true);setError('')
      try {
        if(mode==='note'){
          const data=await listNotes(new URLSearchParams({material_id:mid,offset:String(offset),limit:String(limit)}).toString(),signal)
          if(!signal.aborted){setNotes(data.items.filter(n=>n.material_id===mid));setTotal(data.total)}
        }
        if(mode==='example'){
          const data=await listExamples(mid,signal)
          if(!signal.aborted)setExamples(data.items.filter(q=>q.material_id===mid && q.page===page))
        }
      } catch(e){if(!signal.aborted)setError(message(e))}
      finally {if(!signal.aborted)setLoading(false)}
    }
    void read()
    return ()=>abort.abort()
  },[mode,mid,page,offset,retry])
  function submit() {
    const text=caption.trim() || '第 '+page+' 页截图'
    if(mode==='capture'){
      const cid=get('capture')
      save({owner:{kind:'capture',id:cid},
        prepare:async()=>{
          if(created)return
          const prior=checking ? await getCapture(cid).catch(e=>{
            if(e instanceof ApiError && e.status===404)return null
            throw e
          }) : null
          if(prior && (prior.id!==cid || prior.text!==text || prior.day!==day || prior.context.kind!=='material' ||
            prior.context.material_id!==mid || prior.context.position!==page))
            throw new Error('已存在的速记与原提交不一致，已停止关联。')
          if(!prior){
            try {await saveCapture(cid,{day,text,context:{kind:'material',material_id:mid,position:page}})}
            catch(e){setChecking(uncertain(e));throw e}
          }
          setChecking(false)
          setCreated(cid)
        },attach:async()=>inboxUrl+'&capture='+cid})
    }else if(mode==='example' && item){
      save({owner:{kind:'example',id:item.id},
        attach:async()=>materialUrl(mid,page)+'&example='+encodeURIComponent(item.id)})
    }else if(mode==='new' || mode==='note' && note){
      const existing=mode==='note'?note:undefined
      const nid=existing?.id ?? get('new-note')
      let data=existing?content(existing):{...empty(material),title:material.title+' · 第 '+page+' 页',day,position:String(page)}
      let revision=existing?.revision??0
      const draft=()=>{if(readDraft(mid,nid))throw new Error('这篇笔记有尚未保存的手稿，请先保存再插入。')}
      save({owner:{kind:'note',material_id:mid,id:nid},
        prepare:async()=>draft(),
        attach:async art=>{
          draft()
          const prior=pending.current.get(nid)
          const blockId=get('block:'+nid)
          const block={...makeBlock('drawing',text),id:blockId,asset_id:art.id}
          if(prior){
            // A lost response may already have inserted our block. Reuse only
            // that exact revision and slot, without replaying stale note text.
            const latest=await getNote(mid,nid).catch(e=>{
              if(!existing && e instanceof ApiError && e.status===404)return null
              throw e
            })
            if(latest && latest.revision!==revision){
              const old=prior.blocks?.find(b=>b.id===blockId)
              const mine=latest.blocks?.find(b=>b.id===blockId)
              if(!old || !mine || latest.revision!==prior.base_revision+1 || mine.asset_id!==old.asset_id || mine.text!==old.text)
                throw new Error('笔记已更新，请刷新列表重新核对。')
              revision=latest.revision
              data=content(latest)
            }
          }
          const blocks=data.blocks.length?data.blocks:data.summary?[{...makeBlock('plain',data.summary),id:get('plain:'+nid)}]:[]
          const updated=blocks.some(b=>b.id===blockId)?blocks.map(b=>b.id===blockId?block:b):[...blocks,block]
          const next=payload({...data,blocks:updated},revision)
          pending.current.set(nid,next)
          await putNote(mid,nid,next)
          return noteUrl(mid,nid)
        }})
    }
  }
  return <fieldset className="art-row art-dest" disabled={disabled}>
    <label>保存到<select aria-label="截图保存到" value={mode} disabled={!!created || checking} onChange={e=>{
      setId('');setOffset(0);setNotes([]);setExamples([]);setMode(e.target.value as keyof typeof choices)
    }}>{Object.entries(choices).map(([k,name])=><option key={k} value={k}>{name}</option>)}</select></label>
    {mode==='note' && <>
      <select aria-label="选择课程笔记" value={id} onChange={e=>setId(e.target.value)}>
        <option value="">{loading?'读取中…':notes.length?'请选择笔记':'本讲义暂无笔记'}</option>
        {notes.map(n=><option value={n.id} key={n.id}>{n.title} · {n.day} · 第 {n.revision} 版</option>)}
      </select>
      {total>limit && <>
        <button disabled={!offset} onClick={()=>{setId('');setOffset(offset-limit)}}>上页</button>
        <button disabled={offset+limit>=total} onClick={()=>{setId('');setOffset(offset+limit)}}>下页</button>
      </>}
    </>}
    {mode==='example'?<select aria-label="选择同页例题" value={id} onChange={e=>setId(e.target.value)}>
      <option value="">{loading?'读取中…':examples.length?'请选择已收录例题':'本页尚未收录例题'}</option>
      {examples.map(q=><option key={q.id} value={q.id}>{q.candidate.stem}</option>)}
    </select>:<input type="text" disabled={!!created || checking} value={caption} placeholder={mode==='capture'?'补一句速记（可选）':'图片说明（可选）'}
      aria-label={mode==='capture'?'速记原话':'截图说明'} onChange={e=>setCaption(e.target.value)}/>}
    {(mode==='note'||mode==='example') && <button type="button" className="learn-link"
      onClick={()=>{setId('');reload(v=>v+1)}}>刷新列表</button>}
    {error && <span role="alert">{error}</span>}
    <button type="button" className="primary" disabled={loading || !!error || (mode==='note'&&!note) || (mode==='example'&&!item)} onClick={submit}>
      {mode==='capture'?'保存到速记':mode==='example'?'关联例题':'插入课程笔记'}</button>
    {created && <small>原话已保存，截图待关联。请在此重试。</small>}
    {checking && <small>速记提交结果待确认，已保留首次原话与日期。请重试核对并关联截图。</small>}
  </fieldset>
}
