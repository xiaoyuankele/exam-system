import { useEffect, useState } from 'react'
import { getTrash, type Action, type Item } from '../api/trash'
import { ReadError } from '../learning/tools'
import { useRead } from '../useRead'
import { TrashNotice, useTrashAction } from './Controls'
import { kinds, key, useTrashChanges } from './lifecycle'

export default function TrashPage() {
  const {state,retry,refresh}=useRead(getTrash)
  const [kind,setKind]=useState('')
  const [query,setQuery]=useState('')
  const [selected,setSelected]=useState<string[]>([])
  const start=useTrashAction()
  useTrashChanges(({items},external)=>{
    const changed=new Set(items.map(key))
    setSelected(old=>external?old.filter(id=>!changed.has(id)):[])
    refresh()
  })
  useEffect(()=>{
    function restore(e:PageTransitionEvent) {if(e.persisted) refresh()}
    window.addEventListener('pageshow',restore)
    window.addEventListener('focus',refresh)
    return ()=>{window.removeEventListener('pageshow',restore);window.removeEventListener('focus',refresh)}
  },[refresh])
  const items=state.status==='ready'?state.data.items:[]
  const rows=items.filter(({target,title,deleted_at})=>(!kind || kind===target.kind) &&
    [title,kinds[target.kind],target.day,deleted_at].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const chosen=rows.filter(row=>selected.includes(key(row.target)))
  function act(action:Action,list:Item[]) {
    start({action,choices:list.map(({target,title})=>({title,target:target.kind==='record'?target:{kind:target.kind,id:target.id}}))})
  }
  return <section className="learning trash-page">
    <header className="chapter-heading"><h1>回收站</h1><a href="/learning">返回学习中心</a></header>
    <TrashNotice/>
    <div className="panel learn-panel">
      <p>这里的内容不会自动清理。恢复资料时，之前单独回收的笔记和例题仍留在这里。</p>
      <div className="trash-bar">
        <select aria-label="对象类型" value={kind} onChange={e=>{setKind(e.target.value);setSelected([])}}>
          <option value="">全部类型</option>
          {Object.entries(kinds).map(([k,label])=><option key={k} value={k}>{label}</option>)}
        </select>
        <input type="search" aria-label="搜索回收站" placeholder="搜索标题或日期" value={query} onChange={e=>{setQuery(e.target.value);setSelected([])}}/>
      </div>
      {state.status==='error'?<ReadError error={state.error} retry={retry}/>:state.status==='loading'?<p role="status">正在读取…</p>:
        !rows.length?<h2>{items.length?'没有匹配的回收内容':'回收站是空的'}</h2>:<>
          <div className="trash-bar">
            <label><input type="checkbox" aria-label={rows.length>100?'选择前 100 项':'全选当前列表'} checked={chosen.length===Math.min(rows.length,100)}
              onChange={e=>setSelected(e.target.checked?rows.slice(0,100).map(row=>key(row.target)):[])}/>{rows.length>100?'选择前 100 项':'全选当前列表'}</label>
            <span>已选 {chosen.length} / {rows.length} 项</span>
            <button className="secondary" disabled={!chosen.length} onClick={()=>act('restore',chosen)}>批量恢复</button>
            <button className="learn-link" disabled={!chosen.length} onClick={()=>act('purge',chosen)}>批量永久删除</button>
          </div>
          <ul>{rows.map(row=>{
            const {target,title,deleted_at,blocked_reason}=row
            const id=key(target)
            const checked=selected.includes(id)
            return <li key={id}>
              <label><input type="checkbox" checked={checked} disabled={!checked && chosen.length>=100}
                onChange={e=>setSelected(e.target.checked?[...selected,id]:selected.filter(k=>k!==id))}/>
                <span><small>{kinds[target.kind]} {target.day}</small><strong>{title}</strong>
                  {deleted_at && <small>回收于 {new Date(deleted_at).toLocaleString('zh-CN')}</small>}
                  {blocked_reason && <small>{blocked_reason}</small>}</span></label>
              <div className="trash-bar">
                <button className="secondary" onClick={()=>act('restore',[row])}>恢复</button>
                <button className="learn-link" onClick={()=>act('purge',[row])}>永久删除</button>
              </div>
            </li>
          })}</ul>
        </>}
    </div>
  </section>
}
