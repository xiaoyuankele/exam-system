import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, ScanText } from 'lucide-react'
import { downloadSheets, extractSheet, listSheets, type Filters, type Sheet } from '../api/scratch'
import { errorMessage, useRead } from '../useRead'
import { ReadError } from '../learning/tools'
import { shiftDay } from '../studyTime'
import { Collector } from './Collector'
import { SheetDialog } from './SheetDialog'
import { BatchTrash } from '../trash/Controls'
import { useTrashChanges } from '../trash/lifecycle'
import { statuses, title, today } from './fields'
import './scratch.css'

const limit=30
const pageUrl='/learning?view=scratch'
const sheetParam=()=>new URLSearchParams(location.search).get('sheet')
function filtersFor(day:string):Filters {
  return {start:day,end:day,q:'',topic:'',module:'',reviewed:''}
}
function params(filters:Filters) {
  const query=new URLSearchParams()
  for(const [field,value] of Object.entries(filters)) if(value) query.set(field,value)
  return query
}

type Job={sheet:Sheet,status:string,failed?:boolean}
export default function Scratch() {
  const [day,setDay]=useState(today)
  const [filters,setFilters]=useState(()=>filtersFor(day))
  const [query,setQuery]=useState('')
  const [offset,setOffset]=useState(0)
  const [id,setId]=useState(sheetParam)
  const [jobs,setJobs]=useState<Job[]>([])
  const [running,setRunning]=useState(false)
  const [downloading,setDownloading]=useState(false)
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')
  const stop=useRef(false)
  const latest=useRef(new Map<string,Sheet>())
  const rangeValid=!filters.start || !filters.end || filters.start<=filters.end
  const load=useCallback(async(signal:AbortSignal)=>{
    if (!rangeValid) return null
    const search=params(filters)
    search.set('offset',String(offset))
    search.set('limit',String(limit))
    return {filters,offset,rows:await listSheets(search,signal)}
  },[filters,offset,rangeValid])
  const {state,refresh,retry}=useRead(load)
  const previous=state.status==='ready' ? state.data : null
  const data=previous?.filters===filters && previous.offset===offset ? previous.rows : undefined
  const pending=query.trim()!==filters.q
  const rows=data?.items ?? []
  useTrashChanges(({items})=>{
    const changed=new Set(items.filter(t=>t.kind==='scratch').map(t=>t.id))
    if(!changed.size) return
    for(const key of changed) latest.current.delete(key)
    setJobs(old=>old.filter(job=>!changed.has(job.sheet.id)))
    refresh()
  })
  const currentDay=filters.start && filters.start===filters.end ? filters.start : ''
  const count=jobs.filter(j=>j.status!=='等待' && j.status!=='提取中').length

  useEffect(()=>{
    const timer=setTimeout(()=>{
      if(query.trim()!==filters.q) {
        setFilters(old=>({...old,q:query.trim()}))
        setOffset(0)
      }
    },220)
    return ()=>clearTimeout(timer)
  },[query,filters.q])

  useEffect(()=>{
    if (data && !rows.length && offset) setOffset(Math.max(0,Math.floor((data.total-1)/limit)*limit))
  },[data,rows.length,offset])

  useEffect(()=>{
    function restore() {setId(sheetParam());refresh()}
    function focus() {refresh()}
    function leave() {stop.current=true}
    window.addEventListener('popstate',restore)
    window.addEventListener('pageshow',restore)
    window.addEventListener('focus',focus)
    window.addEventListener('pagehide',leave)
    return ()=>{
      window.removeEventListener('popstate',restore)
      window.removeEventListener('pageshow',restore)
      window.removeEventListener('focus',focus)
      window.removeEventListener('pagehide',leave)
    }
  },[refresh])

  function change(patch:Partial<Filters>) {
    setOffset(0)
    setFilters(old=>({...old,...patch}))
    setNotice('')
    setError('')
  }
  function selectDay(next:string) {
    setDay(next)
    if(next) {setQuery('');change(filtersFor(next))}
  }
  function open(sheet:string) {
    history.pushState({fromScratch:true},'',pageUrl+'&sheet='+encodeURIComponent(sheet))
    setId(sheet)
  }
  function close() {
    if (history.state?.fromScratch) history.back()
    else {history.replaceState(null,'',pageUrl);setId(null)}
  }
  function updated(sheet:Sheet,moved=false) {
    latest.current.set(sheet.id,sheet)
    if (moved) selectDay(sheet.day)
    else refresh()
  }
  function current(sheet:Sheet) {
    const item=latest.current.get(sheet.id)
    return item && item.revision>sheet.revision ? item : sheet
  }
  async function extract(items:Sheet[],force=false) {
    if (running) return
    const eligible=items.map(current).filter(item=>force || item.ocr_status!=='ready')
    const queue=[...new Map(eligible.map(item=>[item.id,item])).values()]
    if (!queue.length) {setNotice('本批演草纸均已提取，可打开单张重新识别。');return}
    setNotice('')
    stop.current=false
    setRunning(true)
    if (!force) setJobs(queue.map(sheet=>({sheet,status:'等待'})))
    function update(job:Job) {setJobs(old=>old.map(j=>j.sheet.id===job.sheet.id ? job : j))}
    for(const sheet of queue) {
      if(stop.current) {update({sheet,status:'已停止'});continue}
      update({sheet,status:'提取中'})
      try {
        const next=await extractSheet(sheet)
        latest.current.set(next.id,next)
        const failed=next.ocr_status==='failed'
        update({sheet:next,status:failed ? next.ocr_notice || '提取失败' : statuses[next.ocr_status],failed})
      } catch(e) {update({sheet,status:errorMessage(e),failed:true})}
    }
    setRunning(false)
    refresh()
  }
  async function download() {
    setDownloading(true)
    setError('')
    try {setNotice('已导出 '+await downloadSheets(params(filters))+' 张演草纸的结构化记录，不含图片。')}
    catch (e) {setError(errorMessage(e))}
    finally {setDownloading(false)}
  }

  const days=new Map<string,Sheet[]>()
  for (const row of rows) {
    const group=days.get(row.day)
    if (group) group.push(row)
    else days.set(row.day,[row])
  }
  const options=(field:'topic'|'module',values:string[]=[])=>Array.from(new Set([filters[field],...values].filter(Boolean)),
    value=><option key={value}>{value}</option>)

  return <div className="scratch">
    <header className="learn-title chapter-heading chapter-bamboo">
      <h1>每日演草纸</h1>
      <button className="secondary" disabled={downloading || !data?.total || pending} onClick={download}>
        <Download size={16}/>{downloading?'正在导出…':'导出 JSON'}</button>
    </header>
    <Collector day={day} setDay={selectDay} refresh={refresh} open={open} extract={extract} extracting={running}/>
    {!!jobs.length && <section className="scratch-progress" aria-label="提取进度">
      <div className="learn-row">
        <strong role="status">本机提取 · 已处理 {count} / {jobs.length} 张</strong>
        {running ? <button className="learn-link" onClick={()=>{stop.current=true}}>停止后续提取</button>
          : <button className="learn-link" onClick={()=>setJobs([])}>收起结果</button>}
      </div>
      <ol>{jobs.map((job,index)=><li key={job.sheet.id}>
        <button className="learn-link" onClick={()=>open(job.sheet.id)}>第 {index+1} 张 · {title(job.sheet)}</button>
        <span>{job.status}</span>
        {job.failed && <button className="secondary" disabled={running} onClick={()=>extract([rows.find(i=>i.id===job.sheet.id) ?? job.sheet],true)}>重试提取</button>}
      </li>)}</ol>
    </section>}
    <section className="scratch-browse" aria-labelledby="scratch-date">
      <div className="learn-row">
        <h2 id="scratch-date" className="chapter-title">{currentDay || '按日期回看'}</h2>
        <div className="learn-actions">
          <button aria-label="前一天" className="scratch-arrow" onClick={()=>selectDay(shiftDay(currentDay||day||today(),-1))}><ChevronLeft size={18}/></button>
          <button className="learn-link" onClick={()=>selectDay(today())}>今天</button>
          <button aria-label="后一天" className="scratch-arrow" onClick={()=>selectDay(shiftDay(currentDay||day||today(),1))}><ChevronRight size={18}/></button>
          <button className="learn-link" onClick={()=>change({start:'',end:''})}>全部日期</button>
        </div>
      </div>
      <div className="study-controls scratch-filters">
        <label>起始日期<input type="date" value={filters.start} onChange={e=>change({start:e.target.value})}/></label>
        <label>截止日期<input type="date" value={filters.end} onChange={e=>change({end:e.target.value})}/></label>
        <label>筛选主题<select value={filters.topic} onChange={e=>change({topic:e.target.value})}>
          <option value="">全部主题</option>{options('topic',previous?.rows.topics)}</select></label>
        <label>筛选科目<select value={filters.module} onChange={e=>change({module:e.target.value})}>
          <option value="">全部科目</option>{options('module',previous?.rows.modules)}</select></label>
        <label>复盘状态<select value={filters.reviewed} onChange={e=>change({reviewed:e.target.value})}>
          <option value="">全部状态</option><option value="false">待复盘</option><option value="true">已复盘</option>
        </select></label>
        <label>关键词<input type="search" placeholder="标签、识别稿、复盘…" value={query}
          onChange={e=>{setQuery(e.target.value);setNotice('')}}/></label>
      </div>
      {!rangeValid && <p role="alert">起始日期不能晚于截止日期。</p>}
      {notice && <p role="status" className="notice">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      {state.status==='error' && <ReadError error={state.error} retry={retry}/>}
      {rangeValid && !data && state.status!=='error' && <p role="status">正在读取演草纸…</p>}
      {data && <>
        <div className="learn-row scratch-counts">
          <section aria-label="演草纸列表" className="scratch-results">
            <div className="scratch-tally">共 {data.total} 张　已复盘 {data.reviewed_count} 张　待复盘 {data.total-data.reviewed_count} 张</div>
            {Array.from(days,([date,group])=><div key={date}>
              {!currentDay && <h3>{date}</h3>}
              <ol className="scratch-grid">{group.map(item=><li key={item.id}>
                <button onClick={()=>open(item.id)}>
                  <img src={item.thumbnail_url} loading="lazy" alt="" />
                  <span className="scratch-caption">
                    <small>{item.module || '未分科'} · {statuses[item.ocr_status]}</small>
                    <strong>{item.topic || '演草纸 '+(offset+rows.indexOf(item)+1)}</strong>
                    <small>{item.tags.length ? item.tags.map(t=>'#'+t).join(' ') : new Date(item.created_at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})}</small>
                    <span className={item.reviewed?'done':''}>{item.reviewed?'已复盘':'待复盘'}</span>
                  </span>
                </button>
              </li>)}</ol>
            </div>)}
          </section>
        </div>
        {!rows.length && <section className="scratch-empty panel learn-panel">
          <h3>还没有符合条件的演草纸</h3>
          <p>选择图片或扫码收录。已有照片可切换日期，或清空筛选回看。</p>
          <button className="learn-link" onClick={()=>{setQuery('');change(filtersFor(''))}}>清空筛选</button>
        </section>}
        {!!rows.length && <div className="learn-row scratch-pages">
          <BatchTrash disabled={running || pending || downloading} choices={rows.map((s,i)=>({
            target:{kind:'scratch',id:s.id},title:s.topic || '演草纸 '+(offset+i+1),
            detail:s.day+' · '+(s.module || '未分科')+' · '+new Date(s.created_at).toLocaleTimeString('zh-CN'),
          }))}/>
          <button className="secondary" disabled={running || pending || rows.every(r=>r.ocr_status==='ready')} onClick={()=>extract(rows)}>
            <ScanText size={16}/>提取本页未完成项</button>
          <div className="learn-actions">
            {data.total>limit && <>
              <button className="secondary" disabled={!offset} onClick={()=>setOffset(offset-limit)}>上一页</button>
              <span>第 {1+offset/limit} / {Math.ceil(data.total/limit)} 页</span>
              <button className="secondary" disabled={offset+limit>=data.total} onClick={()=>setOffset(offset+limit)}>下一页</button>
            </>}
          </div>
        </div>}
      </>}
    </section>
    {id && <SheetDialog key={id} id={id} close={close} updated={updated} running={running}
      recent={latest.current.get(id)}/>}
  </div>
}
