import {useCallback,useState} from 'react'
import {ApiError} from '../api'
import {courseStats,setExposure,type Exposure} from '../api/coursePractice'
import type {Saved} from '../api/materialQuestions'
import {LearningDialog} from '../learning/RecordDialog'
import {errorMessage,useRead} from '../useRead'
import './contact.css'

export const courseUrl=(material?:string)=>'/course-practice'+(material?'?material='+encodeURIComponent(material):'')
export const exposureNames={unknown:'未确认',taught:'听过讲解',known:'已知',unseen:'未听讲'}
export function Status({item}:{item:Saved}) {
  const effective=item.exposure || 'unknown'
  const marked=item.exposure_label || 'unknown'
  return <span className="course-status" data-value={effective}>
    {exposureNames[effective]}{effective!==marked && <small>（本人标记为{exposureNames[marked]}）</small>}
  </span>
}
export function MarkContact({item,update,disabled}:{item:Saved,update:(next:Saved)=>void,disabled?:boolean}) {
  const [open,setOpen]=useState(false)
  const [choice,setChoice]=useState<Exposure>(item.exposure_label || 'unknown')
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [start,setStart]=useState(item)
  async function save() {
    if(busy)return
    setError('');setBusy(true)
    try {
      const next=await setExposure(start,choice)
      if(next.id!==start.id || next.material_id!==start.material_id)throw new ApiError(409,'标记结果与原例题不符。')
      update(next)
      setOpen(false)
    } catch(e){setError(errorMessage(e))}
    finally {setBusy(false)}
  }
  return <>
    <button type="button" className="learn-link" aria-haspopup="dialog" disabled={disabled} onClick={()=>{
      setError('');setStart(item);setChoice(item.exposure_label || 'unknown');setOpen(true)
    }}>标记听讲</button>
    {open && <LearningDialog title="标记听讲" busy={busy} onClose={()=>setOpen(false)}>
      <div className="learn-form course-mark">
        <strong>{start.material_title} · 第 {start.page} 页</strong>
        <p>{start.candidate.stem}</p>
        <label>听讲状态<select aria-label="听讲状态" value={choice} disabled={busy} onChange={e=>setChoice(e.target.value as Exposure)}>
          <option value="unknown">未确认</option><option value="taught">听过讲解</option><option value="unseen">未听讲</option>
        </select></label>
        <p>当前统计口径　<Status item={start}/></p>
        <p>标记听过讲解后，题库同题在各入口都不再算独立新题。之后可更正标签，已有接触证据和历史成绩会保留。</p>
        {error && <p role="alert">{error} 请关闭窗口、刷新清单后重新核对。</p>}
        <button type="button" className="primary" disabled={busy || choice===(start.exposure_label||'unknown')} onClick={save}>保存听讲状态</button>
      </div>
    </LearningDialog>}
  </>
}

const groups={taught:'听过讲解',independent:'独立新题',other:'其他'}
export function CourseStats({task}:{task?:string}) {
  const {state,retry}=useRead(useCallback((signal:AbortSignal)=>courseStats(signal,task),[task]))
  return <section className="course-stats" id="results" tabIndex={-1} aria-label={task?'本次接触与成绩':'累计接触与成绩'}>
    <h2>{task?'本次接触与成绩':'累计接触与成绩'}</h2>
    {state.status==='loading'?<p role="status">正在读取已交卷数据…</p>:state.status==='error'?<p role="alert">
      {errorMessage(state.error)} <button type="button" className="learn-link" onClick={retry}>重新读取统计</button></p>:
      <dl>{(Object.keys(groups) as (keyof typeof groups)[]).map(key=>{
        const c=state.data[key]
        return <div key={key}><dt>{groups[key]}</dt><dd>{c.total?
          <>答对 <b>{c.correct}</b> / {c.total} 题次 · 未答 {c.unanswered}</>: '暂无样本'}</dd></div>
      })}</dl>}
    <p>{!task && '统计全部已交卷的客观题次。'}讲义专项须先标「未听讲」，作答时确认独立、未见且无提示，才计入独立新题。未确认的专项题归「其他」。</p>
    <details><summary>哪些题不算独立新题？</summary>
      <p>单纯关联讲义出处不代表听过讲解。普通题库沿用本人明确的独立标记。已听或已知的同题从任何入口都不再算新题，也不作陌生题复测。人工补答案算已知。已知、重做、猜测和借助提示等，未归入已听组时计入其他。历史成绩保持不变。</p>
    </details>
  </section>
}
