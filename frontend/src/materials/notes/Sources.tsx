import { useCallback, useEffect, useState } from 'react'
import { ExternalLink, X } from 'lucide-react'
import { listSources, type Source } from '../../api/courseNotes'
import { LearningDialog } from '../../learning/RecordDialog'
import { ReadError } from '../../learning/tools'
import { useRead } from '../../useRead'
import { kinds, refKey, sourceUrl } from './notes'
import { useTrashChanges } from '../../trash/lifecycle'

export function References({refs,remove,locked}:{refs:Source[],remove?:(s:Source)=>void,locked?:Set<string>}) {
  return <ul className="lesson-refs">{refs.map(source=>{
    const url=sourceUrl(source)
    return <li key={refKey(source)}>
      <div>
        <small>{kinds[source.kind]}</small>
        {url ? <a href={url} target="_blank" rel="noreferrer">{source.label} <ExternalLink size={13}/></a>
          : <strong>{source.label} · 来源已失效</strong>}
        {source.excerpt && <p>{source.excerpt}</p>}
      </div>
      {remove && <button type="button" className="learn-link" disabled={locked?.has(refKey(source))}
        title={locked?.has(refKey(source))?'请先移除正文中的引用块':'移除引用'} aria-label={'移除引用 '+source.label}
        onClick={()=>remove(source)}><X size={16}/></button>}
    </li>
  })}</ul>
}

export function SourcePicker({mid,refs,close,apply,embed,locked}:{mid:string,refs:Source[],close:()=>void,apply:(refs:Source[])=>void,
  embed?:'scratch'|'knowledge',locked?:Set<string>}) {
  const [kind,setKind]=useState<Source['kind']>(embed ?? 'capture')
  const [picked,setPicked]=useState(refs)
  const [text,setText]=useState('')
  const [query,setQuery]=useState('')
  const [offset,setOffset]=useState(0)
  const limit=20
  const search=new URLSearchParams({kind,offset:String(offset),limit:String(limit)})
  if (query) search.set('q',query)
  const key=search.toString()
  const {state,retry,refresh}=useRead(useCallback(async(signal:AbortSignal)=>({...await listSources(mid,key,signal),key}),[mid,key]))
  useTrashChanges(()=>refresh())
  useEffect(()=>{
    const timer=setTimeout(()=>{setQuery(text.trim());setOffset(0)},220)
    return ()=>clearTimeout(timer)
  },[text])
  const data=state.status==='ready' && state.data.key===key && query===text.trim() ? state.data : null
  const selected=new Set(picked.map(refKey))
  return <LearningDialog title={embed?'插入'+kinds[embed]:'添加引用'} busy={false} onClose={close}>
    <div className="lesson-picker">
      {!embed && <div className="lesson-kinds" role="group" aria-label="来源类型">
        {(Object.keys(kinds) as Source['kind'][]).map(name=><button type="button" key={name} aria-pressed={kind===name}
          onClick={()=>{setKind(name);setOffset(0);setText('');setQuery('')}}>{kinds[name]}</button>)}
      </div>}
      {!!locked?.size && <small>正文中使用的引用需先删除对应内容块，再移除关联。</small>}
      <label>搜索来源<input type="search" value={text} onChange={e=>setText(e.target.value)}
        placeholder={kind==='scratch'?'按日期、主题或内容查找':kind==='knowledge'?'搜索模块或考点':'仅查找本资料的'+kinds[kind]}/></label>
      {state.status==='error'?<ReadError error={state.error} retry={retry}/>: !data ? <p role="status">正在查找…</p>
        : !data.items.length ? <p>没有匹配的{kinds[kind]}。可以先写正文，稍后再引用。</p>
        : <>
          <div className="lesson-choices">
            {data.items.map(source=>{
              const id=refKey(source)
              const checked=selected.has(id)
              return <label key={id}><input type="checkbox" checked={checked} disabled={locked?.has(id) || (source.missing && !checked)}
                onChange={()=>setPicked(checked ? picked.filter(s=>refKey(s)!==id) : [...picked,source])}/>
                <span><strong>{source.label}</strong>{source.excerpt && <small>{source.excerpt}</small>}</span>
              </label>
            })}
          </div>
          {data.total>limit && <div className="lesson-row">
            <button className="learn-link" disabled={!offset} onClick={()=>setOffset(offset-limit)}>上一页</button>
            <span>{1+offset/limit} / {Math.ceil(data.total/limit)}</span>
            <button className="learn-link" disabled={offset+limit>=data.total} onClick={()=>setOffset(offset+limit)}>下一页</button>
          </div>}
        </>}
      <div className="lesson-row lesson-picker-actions">
        <span role="status">已选 {picked.length} 条</span>
        <button type="button" className="primary" disabled={!!embed && !picked.length} onClick={()=>apply(picked)}>确认引用</button>
      </div>
    </div>
  </LearningDialog>
}
