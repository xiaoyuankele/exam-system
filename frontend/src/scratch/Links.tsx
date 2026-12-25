import { useState } from 'react'
import { getLearning, listBankQuestions } from '../api'
import { useRead } from '../useRead'
import { conceptUrl } from '../learning/summary'
import { ReadError } from '../learning/tools'
import { shiftDay } from '../studyTime'
import { today } from './fields'

type Kind='question'|'concept'
type Target={id:string,name:string,detail?:string}

async function questions(signal:AbortSignal):Promise<Target[]> {
  const data=await listBankQuestions(signal)
  return data.questions.map(q=>({id:q.id,name:q.paper+' · 第 '+q.number+' 题',detail:q.stem}))
}

async function concepts(signal:AbortSignal):Promise<Target[]> {
  const data=await getLearning(signal)
  return data.concepts.map(c=>({id:c.id,name:c.module+' · '+c.concept}))
}

function Picker({kind,choose}: {kind:Kind,choose:(target:Target)=>void}) {
  const {state,retry}=useRead(kind==='question' ? questions : concepts)
  const [query,setQuery]=useState('')
  if (state.status==='loading') return <small>正在读取…</small>
  if (state.status==='error') return <ReadError error={state.error} retry={retry}/>
  const terms=query.trim().toLowerCase().split(/\s+/)
  const matches=state.data.filter(t=>terms.every(s=>(t.name+' '+(t.detail||'')).toLowerCase().includes(s)))
  return <div className="scratch-picker">
    <label>查找{kind==='question'?'题目':'概念'}<input type="search" value={query} onChange={e=>setQuery(e.target.value)}/></label>
    {!matches.length && <small>暂无匹配结果，可以稍后再关联。</small>}
    {matches.length>30 && <small>先列出前 30 项，输入关键词可缩小范围。</small>}
    <div>{matches.slice(0,30).map(t=><button key={t.id} type="button" onClick={()=>choose(t)}>
      <strong>{t.name}</strong>{t.detail && <span>{t.detail}</span>}
    </button>)}</div>
  </div>
}

function plan(id:string) {
  return '/plan?day='+shiftDay(today(),1)+'&concept='+encodeURIComponent(id)
}

export function LinkField({kind,value,saved,change}: {
  kind:Kind,value:string|null,saved:string|null,change:(id:string|null)=>void
}) {
  const [open,setOpen]=useState(false)
  const [target,setTarget]=useState<Target>()
  const label=kind==='question'?'题目':'概念'
  return <div className="scratch-link">
    <div className="learn-actions">
      <button type="button" aria-expanded={open} className="learn-link" onClick={()=>setOpen(!open)}>
        {open?'收起':value?'更换':'关联'}{label}</button>
      {value && <button type="button" className="learn-link" onClick={()=>{change(null);setOpen(false)}}>解除{label}</button>}
      {value && value===saved && <>
        <a href={kind==='concept'?conceptUrl(value):'/bank?question='+encodeURIComponent(value)}>查看{label}</a>
        {kind==='concept' && <a href={plan(value)} onClick={e=>{e.currentTarget.href=plan(value)}}>安排明日复习</a>}
      </>}
    </div>
    {value && target?.id===value && <small>{target.name}</small>}
    {value!==saved && <small>{value?'保存后建立关联':'保存后解除关联'}</small>}
    {open && <Picker kind={kind} choose={t=>{setTarget(t);change(t.id);setOpen(false)}}/>}
  </div>
}
