import { useCallback, useEffect, useState } from 'react'
import { Search } from 'lucide-react'
import { listNotes, type Filter } from '../../api/courseNotes'
import { ReadError } from '../../learning/tools'
import { useRead } from '../../useRead'
import { fields, noteUrl, savedDrafts } from './notes'
import { BatchTrash, TrashButton } from '../../trash/Controls'
import { useTrashChanges } from '../../trash/lifecycle'
import './notes.css'

export function NoteList({filter,related=false}:{filter:Filter,related?:boolean}) {
  const [text,setText]=useState('')
  const [query,setQuery]=useState('')
  const [offset,setOffset]=useState(0)
  const limit=30
  const search=new URLSearchParams({...filter,offset:String(offset),limit:String(limit)})
  if(query) search.set('q',query)
  const key=search.toString()
  const {state,retry,refresh}=useRead(useCallback(async (signal:AbortSignal)=>
    ({...await listNotes(key,signal),key}),[key]))
  useEffect(()=>{
    const timer=setTimeout(()=>{setQuery(text.trim());setOffset(0)},200)
    return ()=>clearTimeout(timer)
  },[text])
  useEffect(()=>{
    function resume(e:PageTransitionEvent) {if(e.persisted)refresh()}
    window.addEventListener('pageshow',resume)
    window.addEventListener('focus',refresh)
    return ()=>{window.removeEventListener('pageshow',resume);window.removeEventListener('focus',refresh)}
  },[refresh])
  const drafts=filter.material_id ? savedDrafts(filter.material_id) : []
  const data=state.status==='ready' && state.data.key===key ? state.data : null
  useTrashChanges(({items})=>{if(items.some(t=>t.kind==='note'||t.kind==='material'))refresh()})
  useEffect(()=>{
    if(data && !data.items.length && offset) setOffset(Math.max(0,Math.floor((data.total-1)/limit)*limit))
  },[data,offset])
  return <div className="lesson-list">
    {!related && <div className="lesson-row">
      <label className="catalog-search"><Search size={17}/><input type="search" aria-label="搜索课程笔记" value={text}
        onChange={e=>setText(e.target.value)} placeholder="搜索标题或笔记内容"/></label>
      {data && <small>已保存 {data.total} 篇</small>}
      {!!data?.items.length && <BatchTrash choices={data.items.map(n=>({target:{kind:'note',id:n.id},
        title:n.title,detail:n.day+' · '+n.material_title+' · 第 '+n.revision+' 版'}))}/>}
    </div>}
    {!query && offset===0 && drafts.map(d=><a className="lesson-entry loose" key={d.token || d.id}
      href={noteUrl(filter.material_id!,d.id)+(d.token?'&recover='+encodeURIComponent(d.token):'')}>
      <small>{d.token?'找回关闭前的手稿':'本标签页未保存'} · {d.value.day}</small><strong>{d.value.title || '未命名笔记'}</strong>
      <span>{d.value.summary.slice(0,80)}</span>
    </a>)}
    {state.status==='error' ? <ReadError error={state.error} retry={retry}/> : !data ? <p role="status">正在查找笔记…</p>
      : !data.total ? <p className="lesson-empty">{related?'还没有课程笔记引用这一项。':query?'未找到匹配的笔记。':'还没有课程笔记。可以先写一句今天最想记住的内容。'}</p>
      : <>
        {data.items.map(note=><div key={note.id} className={related?undefined:'trash-pair'}>
          <a className="lesson-entry" href={noteUrl(note.material_id,note.id)}>
          <small className="lesson-facts"><span>{note.day}</span><span>{note.material_title}</span>
            <span>第 {note.revision} 版</span><span>{note.refs.length} 条引用</span></small>
          <strong>{note.title}</strong><span>{note.summary || fields.map(k=>note[k]).find(Boolean) || note.refs[0]?.label}</span>
          </a>
          {!related && <TrashButton compact target={{kind:'note',id:note.id}}/>}
        </div>)}
        {data.total>limit && <div className="lesson-row">
          <button className="secondary" disabled={!offset} onClick={()=>setOffset(offset-limit)}>上一页</button>
          <span>{1+offset/limit} / {Math.ceil(data.total/limit)}</span>
          <button className="secondary" disabled={offset+limit>=data.total} onClick={()=>setOffset(offset+limit)}>下一页</button>
        </div>}
      </>}
  </div>
}
