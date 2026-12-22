import { useEffect, useRef, useState } from 'react'
import { Cloud, ScanText } from 'lucide-react'
import { ApiError, type MaterialInfo } from '../../api'
import { extract, getStatus, type Extraction, type Result, type Status } from '../../api/materialQuestions'
import { LearningDialog } from '../../learning/RecordDialog'
import { errorMessage, useRead } from '../../useRead'

type Mode = Extraction['mode']
type Job = {page:number, mode:Mode, id:string, state:'waiting'|'running'|'done'|'failed'|'stopped', message?:string}
type Authorization = {jobs:Job[], status:Status, retry:boolean}
const stateText = {waiting:'等待',running:'提取中',done:'完成',failed:'失败',stopped:'未发送'}

function pageNumbers(input:string, max:number) {
  const pages=new Set<number>()
  for (const token of input.trim().replace(/\s*[-–—至]\s*/g,'-').split(/[，,、\s]+/)) {
    const part=/^(\d+)(?:-(\d+))?$/.exec(token)
    if (!part) return []
    const start=Number(part[1]), end=Number(part[2] ?? part[1])
    if (start<1 || end<start || end>max) return []
    for (let i=start;i<=end;i++) pages.add(i)
  }
  return [...pages]
}

function compact(pages:number[]) {
  const spans:string[]=[]
  for (let i=0;i<pages.length;i++) {
    const start=pages[i]
    while (pages[i+1]===pages[i]+1) i++
    spans.push(start===pages[i]?String(start):start+'-'+pages[i])
  }
  return spans.join(', ')
}

// Remember an unacknowledged request, never the user's permission. A retry
// must go through the same consent dialog even after a lost response.
function requestKey(id:string,page:number,mode:Mode) {
  return 'exam.extract:'+id+':'+page+':'+mode
}

function pending(key:string) {
  try {return sessionStorage.getItem(key)} catch {return null}
}

function remember(key:string,id?:string) {
  try {
    if (id) sessionStorage.setItem(key,id)
    else sessionStorage.removeItem(key)
  } catch { /* Each on-screen retry also keeps its request ID. */ }
}

function Usage({status}: {status:Status}) {
  const {calls,input_tokens,output_tokens,cost_cny,limit_cny}=status.usage
  return <p className="extract-usage">累计 {calls} 次 · 输入 {input_tokens} / 输出 {output_tokens} Token · 估算费用 ¥{cost_cny}
    {limit_cny==null ? ' · 未设预算上限' : ' · 预算上限 ¥'+limit_cny}</p>
}

function CloudConsent({title,request,cancel,confirm}: {
  title:string, request:Authorization, cancel:()=>void, confirm:()=>void
}) {
  const [agreed,setAgreed]=useState(false)
  const {jobs,status}=request
  return <LearningDialog title="确认云端提取" busy={false} onClose={cancel}>
    <div className="learn-form">
      <p>《{title}》 · 共 {jobs.length} 页</p>
      <strong>PDF 第 {jobs.map(j=>j.page).join('、')} 页</strong>
      <p>仅向 {status.provider}（{status.model}）逐页发送所选页的单页图像和本页本机识别文字。不会上传整份 PDF 或转发给其他服务商。</p>
      <p>本次请求可能产生费用，实际费用以服务商账单为准。取消后仍可在本机提取或手动录题。</p>
      <Usage status={status}/>
      <label className="learn-check"><input type="checkbox" checked={agreed} onChange={e=>setAgreed(e.target.checked)}/>
        我同意仅发送上述页面，并了解可能产生的费用。</label>
      <div className="learn-row">
        <button className="secondary" onClick={cancel}>取消</button>
        <button className="primary" disabled={!agreed} onClick={()=>{if (agreed) confirm()}}>确认发送</button>
      </div>
    </div>
  </LearningDialog>
}

export function ExtractionPanel({material,page,busy,running,received,showPage}: {
  material:MaterialInfo, page:number, busy:boolean, running:(value:boolean)=>void,
  received:(result:Result)=>void, showPage:(value:number)=>void
}) {
  const {state,refresh,retry}=useRead(getStatus)
  const status=state.status==='ready' ? state.data : undefined
  const available=status?.configured && status.available
  const [selection,setSelection]=useState<string>()
  const [jobs,setJobs]=useState<Job[]>([])
  const [approval,setApproval]=useState<Authorization>()
  const active=useRef(false)
  const stop=useRef(false)
  const input=selection ?? String(page)
  const pages=pageNumbers(input,material.segment_count)
  const done=jobs.filter(j=>j.state==='done' || j.state==='failed').length

  useEffect(()=>{
    function halt() {stop.current=true}
    window.addEventListener('pagehide',halt)
    return ()=>{halt();window.removeEventListener('pagehide',halt)}
  },[])

  async function run(batch:Job[],singleRetry:boolean,approved?:Status) {
    if (active.current || !batch.length) return
    active.current=true
    stop.current=false
    running(true)
    function update(job:Job,state:Job['state'],message?:string) {
      setJobs(old=>old.map(j=>j.id===job.id ? {...job,state,message} : j))
    }
    if (!singleRetry) setJobs(batch)
    for (const job of batch) {
      if (stop.current) {update(job,'stopped');continue}
      const {mode,page,id}=job
      const key=requestKey(material.id,page,mode)
      update(job,'running')
      try {
        if (mode==='cloud') {
          const current=await getStatus()
          if (!current.configured || !current.available || current.provider!==approved?.provider ||
              current.model!==approved.model || current.usage.limit_cny!==approved.usage.limit_cny) {
            stop.current=true
            update(job,'failed','云端配置已变化，已停止发送。'+current.notice)
            continue
          }
          if (stop.current) {update(job,'stopped');continue}
        }
        remember(key,id)
        const result=await extract(material.id,{page,mode,request_id:id,consent:mode==='cloud'})
        if (result.page!==page) throw new ApiError(409,'响应页码不符，已忽略该页候选。')
        remember(key)
        received(result)
        update(job,'done',[result.engine,result.candidates.length ? result.candidates.length+' 道候选' : '未发现例题',result.notice].filter(Boolean).join(' · '))
      } catch(e) {
        if (e instanceof ApiError && e.status>=400 && e.status<500) remember(key)
        update(job,'failed',errorMessage(e))
      }
    }
    if (batch[0].mode==='cloud') refresh()
    active.current=false
    running(false)
  }

  function start(mode:Mode,again?:Job) {
    if (busy || active.current || approval) return
    const batch:Job[]=again ? [again] : pages.map(page=>({
      page, mode, state:'waiting', id:pending(requestKey(material.id,page,mode)) || crypto.randomUUID(),
    }))
    if (!batch.length) return
    if (mode==='local') void run(batch,!!again)
    else if (status && available) setApproval({jobs:batch,status,retry:!!again})
  }

  return <section className="extract-controls" tabIndex={-1} aria-label="选择提取页">
    <div className="extract-toolbar">
      <label>提取页码<input aria-label="提取页码" disabled={busy} value={input} placeholder="如 2, 4-6"
        onChange={e=>setSelection(e.target.value)}/></label>
      <button className="secondary" disabled={busy || !pages.length}
        onClick={()=>setSelection(selection===undefined ? String(page) :
          compact(pages.includes(page) ? pages.filter(value=>value!==page) : [...pages,page]))}>
        {selection===undefined?'选中':pages.includes(page)?'移出':'追加'}第 {page} 页</button>
      <button className="learn-link" disabled={busy} onClick={()=>setSelection(undefined)}>仅当前页</button>
      <button className="primary" disabled={busy || !pages.length} onClick={()=>start('local')}><ScanText size={16}/>本机提取</button>
      <button className="secondary" disabled={busy || !pages.length || !available} onClick={()=>start('cloud')}><Cloud size={16}/>云端提取</button>
    </div>
    {!pages.length ? <p role="alert">请填写 1 至 {material.segment_count} 的有效页码或正序范围。</p> :
      <small>共选 {pages.length} 页 · 按 PDF 实际页码填写，例如 2, 4-6。{selection===undefined?'跟随对照页。':'翻页不改变已选范围。'}</small>}
    <details className="extract-info">
      <summary>识别方式与费用 · {state.status==='loading'?'读取中':available?'可选云端':'仅本机可用'}</summary>
      <p>本机提取不需要密钥{status?.local_engine ? '，使用 '+status.local_engine : ''}。本机结果可手工修订。</p>
      {status && <><p>云端　{status.provider} · {status.model}　{status.notice}</p><Usage status={status}/></>}
      {state.status==='error' && <p role="alert">{errorMessage(state.error)}</p>}
      <p>如需使用百炼北京地域，请在运行后端的电脑设置环境变量 <code>DASHSCOPE_API_KEY</code>，可用 <code>EXAM_AI_BUDGET_CNY</code> 设置预算上限，重启后端后刷新。请勿把密钥填入浏览器。</p>
      <button className="learn-link" disabled={busy} onClick={retry}>刷新配置</button>
    </details>
    {!!jobs.length && <section className="extract-results" aria-label="逐页结果">
      <div className="learn-row"><strong role="status">已完成 {done} / {jobs.length} · {jobs[0].mode==='cloud'?'云端':'本机'}</strong>
        {busy && <button className="learn-link" onClick={()=>{stop.current=true}}>停止后续页面</button>}
      </div>
      <ul tabIndex={0} aria-label="逐页提取进度">
        {jobs.map(job=><li key={job.id}>
          <button className="learn-link" onClick={()=>showPage(job.page)}>第 {job.page} 页</button>
          <span>{stateText[job.state]}　{job.message}</span>
          {(job.state==='failed' || job.state==='stopped') &&
            <button className="secondary" disabled={busy || (job.mode==='cloud' && !available)}
              onClick={()=>start(job.mode,job)}>重试第 {job.page} 页</button>}
        </li>)}
      </ul>
    </section>}
    {approval && <CloudConsent title={material.title} request={approval} cancel={()=>setApproval(undefined)}
      confirm={()=>{setApproval(undefined);void run(approval.jobs,approval.retry,approval.status)}}/>}
  </section>
}
