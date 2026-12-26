import { useEffect, useRef, useState } from 'react'
import { ApiError, type MaterialInfo } from '../../api'
import { getNote, putNote, type Block, type Input, type Note } from '../../api/courseNotes'
import type { Cut } from '../../art/paint'
import { errorMessage } from '../../useRead'
import { content, merge, payload, problem, protectDraft, readDraft, refKey, same, summaryFor, writeDraft, type Content, type Draft } from './notes'
import { exportNote } from './exportNote'
import { useTrashChanges } from '../../trash/lifecycle'

type Model=Draft & {busy:boolean,dirty:boolean,manual:boolean,error:string,conflict?:Note,temporary:boolean}
const clean={dirty:false,busy:false,error:'',manual:false,temporary:false}

function matches(request:Input,note:Note) {
  return JSON.stringify(request)===JSON.stringify(payload(content(note),request.base_revision))
}

export function initial(mid:string,id:string,note:Note|null,start:Content):Model {
  const stored=readDraft(mid,id)
  const value=note?content(note):start
  const saved={...clean,base:note,value}
  if (!stored) return saved
  if (note && same(note,stored.value) && (!stored.sent || matches(stored.sent,note))) {
    writeDraft(mid,id)
    return saved
  }
  const draft={...clean,...stored,dirty:true,manual:true}
  if (!note) return draft
  if (stored.sent && matches(stored.sent,note)) return {...draft,base:note,sent:undefined}
  if (note.revision!==stored.base?.revision) return {...draft,conflict:note}
  return {...draft,base:note,value:merge(stored.base,stored.value,note)}
}

export function useWriter(material:MaterialInfo,id:string,first:Model) {
  const mid=material.id
  const [state,setState]=useState(first)
  const [checkNotice,setCheckNotice]=useState('')
  const [packing,setPacking]=useState(false)
  const [unavailable,setUnavailable]=useState(false)
  const [drawing,setDrawing]=useState<{block?:Block,cut?:Cut}>()
  const painting=useRef(false)
  const hidden=useRef(false)
  const checking=useRef(0)
  const live=useRef(state)
  const mounted=useRef(true)
  const composing=useRef(false)
  const timer=useRef<number | undefined>(undefined)
  const valid=problem(material,state.value)

  function commit(next:Model) {
    if(!mounted.current) return
    const {value,base,sent}=next
    const ok=writeDraft(mid,id,next.dirty || sent ? {value,base,sent} : undefined)
    live.current={...next,temporary:!ok}
    setState(live.current)
  }
  function pause() {
    ++checking.current
    clearTimeout(timer.current)
    hidden.current=true
    setUnavailable(true)
    if(live.current.dirty) commit({...live.current,manual:true})
  }
  useTrashChanges(({action,items},external)=>{
    if(!external) return
    if(items.some(t=>t.kind==='note' && t.id===id || t.kind==='material' && t.id===mid)) {
      if(action!=='restore') {pause();return}
      if(!live.current.base) {hidden.current=false;setUnavailable(false)}
    }
    void check()
  })
  function schedule() {
    clearTimeout(timer.current)
    const current=live.current
    if (!current.manual && !current.conflict && current.dirty && !composing.current && !painting.current && !hidden.current &&
      !current.busy && !problem(material,current.value)) timer.current=window.setTimeout(save,1500)
  }
  function edit(patch:Partial<Content>|((current:Content)=>Partial<Content>)) {
    const old=live.current
    setCheckNotice('')
    const value={...old.value,...(typeof patch==='function'?patch(old.value):patch)}
    if (value.blocks.length) value.summary=summaryFor(value.blocks)
    const dirty=!!old.sent || !old.base || !same(old.base,value)
    commit({...old,value,dirty})
    schedule()
  }
  function composition(active:boolean) {
    composing.current=active
    schedule()
  }

  function draw(next?:typeof drawing) {
    painting.current=!!next
    setDrawing(next)
    schedule()
  }
  // Revalidate on both sides of the asset PUT. A drawing is immutable and
  // replaces exactly one (block ID, asset ID), never the latest block by ID.
  async function protectDrawing(append:boolean,apply?:()=>void) {
    const current=live.current
    if(current.busy)throw new Error('笔记仍在保存，请稍后重试。')
    let latest:Note|undefined
    if(current.base) {
      try {latest=await getNote(mid,id)}
      catch(e){if(e instanceof ApiError && e.status===404)pause();throw e}
    }
    if(!mounted.current || hidden.current || !painting.current)throw new Error('笔记暂不可用，请先下载画稿。')
    if(latest && (latest.id!==id || latest.material_id!==mid))throw new Error('笔记归属不符，请核对原稿。')
    const old=drawing?.block
    const changed=latest && latest.revision!==current.base?.revision
    if(!append && (changed || old && !live.current.value.blocks.some(b=>b.id===old.id && b.kind===old.kind && b.asset_id===old.asset_id)))
      throw new ApiError(409,'笔记已更新，原图可能已修改或移除。请另插为新块或下载。','drawing_conflict')
    if(!apply)return
    if(latest && changed) {
      if(live.current.dirty)commit({...live.current,conflict:latest,manual:true})
      else commit({...clean,base:latest,value:content(latest)})
    }
    apply()
  }

  async function save() {
    clearTimeout(timer.current)
    if (hidden.current || painting.current || live.current.busy || live.current.conflict || composing.current) return
    while (mounted.current && !hidden.current && !painting.current) {
      const current=live.current
      if (!current.dirty || problem(material,current.value)) return
      // A dropped response may already have committed. Replay it unchanged first.
      const sent=current.sent ?? payload(current.value,current.base?.revision)
      ++checking.current
      setCheckNotice('')
      commit({...current,busy:true,error:'',sent})
      try {
        const note=await putNote(mid,id,sent)
        if (!mounted.current) return
        if (note.id!==id || note.material_id!==mid) throw new ApiError(409,'返回的笔记归属不符，请核对。')
        const value=live.current.value
        if (value.position && (JSON.stringify(sent)===JSON.stringify(payload(value,sent.base_revision)) || same(note,value))) {
          commit({...clean,base:note,value:content(note)})
          return
        }
        commit({...clean,dirty:true,base:note,value})
        if (composing.current) return
      } catch(e) {
        if (!mounted.current) return
        const rejected=e instanceof ApiError && e.status>=400 && e.status<500
        let conflict:Note|undefined
        if (e instanceof ApiError && e.status===409) {
          const other=await getNote(mid,id).catch(()=>undefined)
          if (other && other.revision!==current.base?.revision) conflict=other
        }
        commit({...live.current,busy:false,sent:rejected ? undefined : sent,manual:true,
          conflict,error:errorMessage(e)+' 手稿已保留，请核对后再保存。'})
        if(current.base && e instanceof ApiError && e.status===404) pause()
        return
      }
    }
  }

  async function check(download=false,offline=false) {
    const base=live.current.base
    if (!base || live.current.busy) return
    const sequence=++checking.current
    try {
      const note=await getNote(mid,id)
      const current=live.current
      if(!mounted.current || sequence!==checking.current || current.busy || current.base!==base) return
      if(note.material_id!==mid || note.id!==id || note.revision<base.revision) throw new Error()
      hidden.current=false
      setUnavailable(false)
      if(painting.current)return
      setCheckNotice('')
      if(current.dirty) {
        if(note.revision!==base.revision) {
          clearTimeout(timer.current)
          commit({...current,conflict:note,manual:true})
        } else {
          // Metadata and deleted sources can change without a new note revision.
          const liveRefs=new Map(note.refs.map(r=>[refKey(r),r]))
          const refs=current.value.refs.map(r=>liveRefs.get(refKey(r)) ?? r)
          commit({...current,base:note,value:{...current.value,refs}})
        }
        return
      }
      commit({...clean,base:note,value:content(note)})
      if (download) {
        if (base.revision===note.revision) {
          setPacking(true)
          try {await exportNote(note,material,offline)}
          catch {setCheckNotice('未能完整读取本篇图片，未导出。请检查本机原件后重试。')}
          finally {setPacking(false)}
        }
        else setCheckNotice('笔记有新版本，请核对后再次导出。')
      }
    } catch(e) {
      if(!mounted.current || sequence!==checking.current) return
      if(e instanceof ApiError && e.status===404) pause()
      else setCheckNotice(download?'来源核对失败，未导出。请重新连接后重试。':'暂时无法核对最新来源。')
    }
  }

  function resolve(keep:boolean) {
    const {conflict,base,value}=live.current
    if (!conflict) return
    const next=keep ? merge(base,value,conflict) : content(conflict)
    commit({...clean,base:conflict,value:next,manual:keep,dirty:!same(conflict,next)})
  }
  function restore(note:Note) {
    if(live.current.busy || live.current.dirty) return
    edit(content(note))
    void save()
  }
  useEffect(()=>{
    mounted.current=true
    function backup() {
      const {value,base,sent,dirty}=live.current
      return !dirty || protectDraft(mid,id,{value,base,sent})
    }
    function protect(e:BeforeUnloadEvent) {
      if (!backup()) {e.preventDefault();e.returnValue=true}
    }
    function focus() {void check()}
    function reopen(e:PageTransitionEvent) { if(e.persisted) location.reload() }
    window.addEventListener('beforeunload',protect)
    window.addEventListener('pagehide',backup)
    window.addEventListener('focus',focus)
    window.addEventListener('pageshow',reopen)
    return ()=>{
      // Browser Back to the list is a same-document navigation, with no pagehide.
      backup()
      mounted.current=false
      clearTimeout(timer.current)
      window.removeEventListener('beforeunload',protect)
      window.removeEventListener('pagehide',backup)
      window.removeEventListener('focus',focus)
      window.removeEventListener('pageshow',reopen)
    }
  },[])
  return {state,valid,edit,save,resolve,restore,composition,checkNotice,packing,unavailable,
    studio:{drawing,draw,protectDrawing,unavailable},download:()=>check(true),offline:()=>check(true,true)}
}
