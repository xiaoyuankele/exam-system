import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { applyTrash, previewTrash, type Operation, type Preview } from '../api/trash'
import { errorMessage } from '../useRead'
import { actions, draftWarning, key, kinds, type Task } from './lifecycle'

function matches(op:Operation,preview:Preview) {
  const ids=new Set(op.items.map(key))
  return !!preview.token && ids.size===op.items.length && preview.items.length===ids.size &&
    preview.items.every(row=>ids.delete(key(row.target)) && Array.isArray(row.impacts))
}

export default function TrashDialog({task,close,done}:{task:Task,close:()=>void,done:(op:Operation)=>void}) {
  const {action,select,choices}=task
  const dialog=useRef<HTMLDialogElement>(null)
  const cancel=useRef<HTMLButtonElement>(null)
  const heading=useRef<HTMLHeadingElement>(null)
  const applying=useRef(false)
  const [picking,setPicking]=useState(!!select)
  const [selection,setSelection]=useState(()=>select ? [] : choices)
  const [preview,setPreview]=useState<Preview>()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [final,setFinal]=useState(false)
  const [ack,setAck]=useState(false)
  const [attempt,retry]=useState(0)
  const eligible=choices.filter(c=>!c.disabled)
  const picked=new Set(selection.map(c=>key(c.target)))
  const purge=action==='purge'
  const allowed=preview?.allowed===true && preview.items.every(row=>row.blocked_reason==='')
  const items=selection.map(c=>c.target)
  const valid=items.length>0 && items.length<=100 && picked.size===items.length
  useLayoutEffect(()=>{
    const node=dialog.current!
    node.showModal()
    return ()=>node.close()
  },[])
  useLayoutEffect(()=>{
    // The previous step's submit button is removed or disabled on transition.
    const target=busy?heading.current:cancel.current
    target?.focus()
  },[attempt,final,busy])
  useEffect(()=>{
    if(picking || !valid) return
    let current=true
    const op={action,items:selection.map(c=>c.target)}
    previewTrash(op).then(result=>{
      if(!current) return
      if(matches(op,result)) setPreview(result)
      else setError('预览与所选内容不一致，请重新核对。')
    }).catch(e=>{if(current)setError(errorMessage(e))})
    return ()=>{current=false}
  },[action,picking,selection,attempt,valid])
  function reset(choose=false) {
    setError('')
    setPreview(undefined)
    setAck(false)
    setFinal(false)
    setPicking(choose)
    retry(a=>a+1)
  }
  async function submit() {
    if(!allowed || !preview || !valid || applying.current) return
    if(purge && !final) {setFinal(true);return}
    if(purge && !ack) return
    applying.current=true
    setBusy(true)
    const op={action,items}
    try {
      const result=await applyTrash(op,preview.token,purge && ack)
      if(result.count!==items.length) throw new Error()
    } catch(e) {
      setPreview(undefined)
      setFinal(false)
      setAck(false)
      setError(errorMessage(e)+' 请重新预览，或返回列表核实结果。')
      applying.current=false
      setBusy(false)
      return
    }
    done(op)
  }
  return <dialog ref={dialog} className="confirm-dialog trash-dialog" aria-label="核对影响"
    onCancel={e=>{e.preventDefault();if(!applying.current) close()}}
    onKeyDown={e=>{
      if(e.repeat && e.key==='Enter')e.preventDefault()
      if(e.key!=='Tab')return
      const stops=e.currentTarget.querySelectorAll<HTMLElement>('button:enabled,input:enabled,[tabindex="0"]')
      const first=stops[0],last=stops[stops.length-1]
      if(e.target===(e.shiftKey?first:last) || busy) {
        e.preventDefault()
        const next=e.shiftKey?last:first
        next?.focus()
      }
    }}>
    <header className="trash-bar"><h2 ref={heading} tabIndex={-1}>{picking?'选择要回收的内容':final?'最后确认':actions[action]} · {selection.length} 项</h2>
      <button ref={cancel} className="learn-link" disabled={busy} onClick={close}>取消</button></header>
    {picking ? <>
      <div className="trash-bar">
        <label><input type="checkbox" aria-label={eligible.length>100?'选择前 100 项':'全选当前列表'} checked={valid && selection.length===Math.min(100,eligible.length)}
          disabled={!eligible.length} onChange={e=>setSelection(e.target.checked?eligible.slice(0,100):[])}/>
          {eligible.length>100?'选择前 100 项':'全选当前列表'}</label><small>每次最多 100 项</small>
      </div>
      <div className="trash-lines">{choices.map(c=><label key={key(c.target)}>
        <input type="checkbox" checked={picked.has(key(c.target))} disabled={c.disabled || (!picked.has(key(c.target)) && picked.size>=100)}
          onChange={e=>setSelection(e.target.checked?[...selection,c]:selection.filter(item=>item!==c))}/>
        <span>{c.title}<small>{c.detail}{c.disabled?' · 请先完成当前编辑或操作':''}</small></span>
      </label>)}</div>
      <footer className="trash-bar"><button className="primary" disabled={!valid} onClick={()=>reset()}>预览影响</button></footer>
    </> : <>
      {(!valid || error) && <p role="alert">{error || '请一次选择 1 至 100 个不同的条目。'}</p>}
      {!error && !preview && valid && <p role="status">正在核对关联与影响…</p>}
      {preview && <>
        <p>{purge?'永久删除后无法从回收站恢复，专属附件也会删除。':action==='restore'
          ?'恢复到原位置，保留原有历史。单独回收的其他内容仍留在回收站。'
          :'可从学习中心的回收站恢复，不会自动清理。'}
          {action==='trash' && items.some(t=>t.kind==='material') && '专属课程笔记和例题将暂时隐藏，独立的学习成果和作答记录保留。'}</p>
        {action!=='restore' && draftWarning(items) && <p className="trash-warning">发现本地未保存的手稿或待处理内容。建议取消并先保存，手稿不会随此操作保存。</p>}
        <div className="trash-lines" role="region" aria-label="关联与影响" tabIndex={0}>{preview.items.map(({target,title,impacts,blocked_reason})=>
          <div key={key(target)}><small>{kinds[target.kind]} {target.day}</small><strong>{title}</strong>
            <small>{impacts.map(i=>i.label+' '+i.count).join(' · ') || '没有其他关联'}</small>
            {blocked_reason && <b role="alert">{blocked_reason}</b>}
          </div>)}</div>
        {!allowed && <p role="alert">当前整批无法{actions[action]}，请先处理依赖或调整选择。</p>}
        {final && <label className="trash-ack"><input type="checkbox" checked={ack} onChange={e=>setAck(e.target.checked)}/>
          我已核对这 {items.length} 项，了解永久删除后无法恢复</label>}
      </>}
      <footer className="trash-bar">
        {select && !busy && <button className="learn-link" onClick={()=>reset(true)}>修改选择</button>}
        {(error || preview && !allowed) && <button className="secondary" onClick={()=>reset()}>重新预览</button>}
        <button className={purge?'primary trash-danger':'primary'} disabled={busy || !allowed || (final && !ack)} onClick={submit}>
          {busy?'正在提交…':(purge && !final?'继续':'确认')+actions[action]}</button>
      </footer>
    </>}
  </dialog>
}
