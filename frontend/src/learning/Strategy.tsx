import { useCallback, useEffect, useState } from 'react'
import { ApiError, scheduleKnowledge, type StrategyItem } from '../api'
import { getStrategy } from '../api/learningTools'
import { mapUrl } from '../knowledge/topics'
import { useRead, errorMessage } from '../useRead'
import { LearningDialog } from './RecordDialog'
import { actions, conceptUrl } from './summary'
import { ReadError, networkUrl } from './tools'

function planUrl(day: string,id: string) {
  return '/plan?day=' + day + '#item-' + encodeURIComponent(id)
}

function destination(item: StrategyItem) {
  return mapUrl({module:item.module,topic:item.concept},undefined,item.concept_id ?? undefined)
}

function actionUrl(item: StrategyItem) {
  if (!item.concept_id || item.action==='practice' || item.action==='retest') return destination(item)
  return conceptUrl(item.concept_id)+(item.action==='verify'||item.action==='continue'?'#practices':'')
}

function Confirm({item,day,close}: {item: StrategyItem, day: string, close: (refresh: boolean) => void}) {
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [stale,setStale] = useState(false)
  async function adopt() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const {module,concept,concept_id,action,minutes} = item
      const {id} = await scheduleKnowledge({module,topic:concept,day,concept_id:concept_id ?? undefined,action,minutes})
      location.assign(planUrl(day,id))
    } catch (e) {
      setStale(e instanceof ApiError && (e.status===409 || e.status===404))
      setError(errorMessage(e))
      setBusy(false)
    }
  }
  return <LearningDialog title="采纳到计划" busy={busy} onClose={()=>close(stale)}>
    <p>{item.module} · {item.concept}</p>
    <p><strong>{day}　{actions[item.action].label} · {item.minutes} 分钟</strong></p>
    <p>当天已有该概念的任务时，将直接打开原安排，保留原有内容。</p>
    {error && <p role="alert" className="learn-error">{error}</p>}
    <div className="dialog-actions">{stale
      ? <button className="primary" onClick={()=>close(true)}>重新核对建议</button>
      : <button className="primary" disabled={busy} onClick={adopt}>{busy ? '正在保存…' : '确认采纳'}</button>}</div>
  </LearningDialog>
}

export default function Strategy() {
  const [input,setInput] = useState('15')
  const [budget,setBudget] = useState(15)
  const [selected,setSelected] = useState<StrategyItem>()
  const load = useCallback((signal:AbortSignal)=>getStrategy(budget,signal),[budget])
  const {state,retry,refresh} = useRead(load)
  const valid = input !== '' && Number.isInteger(Number(input)) && Number(input)>=0 && Number(input)<=1440
  const changed = !valid || budget !== Number(input)
  const result = state.status === 'ready' ? state.data : undefined
  useEffect(()=>{
    function restore(e: PageTransitionEvent) {
      if (e.persisted) {
        setSelected(undefined)
        refresh()
      }
    }
    window.addEventListener('pageshow',restore)
    return ()=>window.removeEventListener('pageshow',restore)
  },[refresh])
  return <>
    <header className="learn-title chapter-heading chapter-bamboo"><h1>个性化建议</h1></header>
    <form className="study-controls strategy-budget" onSubmit={e=>{
      e.preventDefault()
      if (valid) {
        setBudget(Number(input))
        retry()
      }
    }}>
      <label>明日还可安排的时间（分钟）<input type="number" required min="0" max="1440" value={input} onChange={e=>setInput(e.target.value)}/></label>
      <button className="secondary" disabled={!valid}>重新计算</button>
      {!valid ? <p role="alert">请填写 0 到 1440 之间的整数。</p>
        : changed && <p role="status">预算已修改，请重新计算。</p>}
    </form>
    {state.status==='loading' && <p role="status">正在核对学习记录…</p>}
    {state.status==='error' && <ReadError error={state.error} retry={retry}/>}
    {result && !changed && <>
      <section className="strategy-summary">
        <h2 className="chapter-title">{result.day} · 明日安排</h2>
        <p role="status">建议新增 <strong>{result.used}</strong> 分钟 / 可追加 {result.budget} 分钟</p>
        {result.items.some(item=>item.plan_item_id) && <small>已有待办按实际计划时长展示，不占新增预算。</small>}
      </section>
      {!result.items.length ? <section className="panel learn-panel learn-welcome">
        <h2>{!result.budget ? '明日暂不安排' : '当前预算内暂无合适的建议'}</h2>
        <p>{!result.budget ? '有时间时可以调整预算，再重新计算。' : '可增加可用分钟，或补充学习记录后再来查看。'}</p>
        <a className="learn-back" href="/learning">回到学习日志</a>
      </section> : <>
        <ol className="strategy-items">
          {result.items.map(item=><li key={JSON.stringify([item.module,item.concept])}>
            <div>
              <small>{item.module} · {item.plan_item_id ? '已有待办 · ' : actions[item.action].label+' · 建议 '}{item.minutes} 分钟</small>
              <h3><a href={item.concept_id ? conceptUrl(item.concept_id) : destination(item)}>{item.concept}</a></h3>
              <p>{item.reason}</p>
              <div className="learn-actions">
                <small>{item.total ? '独立新题答对 '+item.correct+' / '+item.total : '暂无独立新题记录'}</small>
                {item.concept_id && <a href={networkUrl(item.concept_id)}>查看关系</a>}
                <a href={actionUrl(item)}>{item.concept_id ? actions[item.action].label : '打开知识地图'}</a>
              </div>
            </div>
            {item.plan_item_id ? <a href={planUrl(result.day,item.plan_item_id)}>查看已有安排</a>
              : <button className="primary" onClick={()=>setSelected(item)}>采纳到计划</button>}
          </li>)}
        </ol>
        <p>优先推荐未安排的内容，最多三项。独立新题只统计本人确认独立完成的首次作答。改期或修改时长后，以计划中的安排为准。</p>
      </>}
      {selected && <Confirm item={selected} day={result.day} close={reload=>{setSelected(undefined);if (reload) retry()}}/>}
    </>}
  </>
}
