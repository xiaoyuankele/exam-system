import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronLeft, ChevronRight, Search } from 'lucide-react'
import { ApiError, listBankQuestions } from '../api'
import { createSet, examples, type Example, type Selection } from '../api/coursePractice'
import { materialUrl } from '../materials/format'
import { useMaterialChanges } from '../materials/metadata'
import { useTrashChanges } from '../trash/lifecycle'
import { errorMessage, useRead } from '../useRead'
import { CourseStats, courseUrl, exposureNames, MarkContact, Status } from './Contact'
import '../learning/chapter.css'
import './practice.css'

const filters={course:'课程',teacher:'老师',chapter:'章节',module:'模块',category:'分类',topic:'考点'}
type Field=keyof typeof filters
const keys=Object.keys(filters) as Field[]
const limit=50
const empty={course:'',teacher:'',chapter:'',module:'',category:'',topic:'',exposure:'',status:'',q:''}
type Ready=Example & { item:{question_id:string} }
const playable=(r:Example):r is Ready=>!!r.item.question_id && !!r.question_type && r.question_type!=='written'
const choice=(r:Ready):Selection=>({example_id:r.item.id,revision:r.item.revision,question_id:r.item.question_id})
const count=(rows:Ready[])=>new Set(rows.map(r=>r.item.question_id)).size
const pendingKey='exam.course-sets.pending'
type OpenSet={id:string,items:Selection[]}
function readRequests():OpenSet[] {
  try {
    const rows=JSON.parse(sessionStorage.getItem(pendingKey)||'[]')
    return rows.filter((r:OpenSet)=>typeof r.id==='string' && Array.isArray(r.items) && r.items.length)
  } catch {return []}
}

async function read(signal:AbortSignal) {
  const {items}=await examples(signal)
  if(!items.some(r=>r.item.question_id && r.question_type===undefined))return items
  // Compatibility for an older local service without the linked question type.
  const bank=new Map((await listBankQuestions(signal)).questions.map(q=>[q.id,q]))
  return items.map(r=>{
    const q=r.item.question_id?bank.get(r.item.question_id):undefined
    return q && r.question_type===undefined?{...r,question_type:q.question_type,paper:q.paper}:r
  })
}

export default function CoursePractice() {
  const {state,refresh,retry}=useRead(read)
  const material=new URLSearchParams(location.search).get('material')
  const [values,setValues]=useState(empty)
  const [expanded,setExpanded]=useState(false)
  const [selected,setSelected]=useState(new Map<string,Selection>())
  const [page,setPage]=useState(0)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [stale,setStale]=useState(false)
  const [updated,setUpdated]=useState('')
  const pending=useRef(false)
  const [requests,setRequests]=useState(readRequests)
  const [temporary,setTemporary]=useState(false)
  const wantStats=useRef(location.hash==='#results')
  useLayoutEffect(()=>{
    if(!wantStats.current || state.status!=='ready')return
    wantStats.current=false
    const results=document.getElementById('results')
    if(location.hash==='#results' && (document.activeElement===document.body || document.activeElement===results)) {
      results?.focus({preventScroll:true})
      results?.scrollIntoView({block:'start'})
    }
  },[state.status])
  const start=useRef<HTMLDivElement>(null)
  useMaterialChanges(refresh)
  useTrashChanges(({items})=>{if(items.some(t=>t.kind==='material'||t.kind==='example'))refresh()})
  const rows=state.status==='ready'?state.data.filter(r=>!material || r.item.material_id===material):[]
  const words=values.q.toLowerCase().trim().split(/\s+/)
  const filterCount=[...keys.map(k=>values[k]),values.exposure,values.status].filter(Boolean).length
  const matches=rows.filter(r=>{
    if(keys.some(k=>values[k] && values[k]!==r[k]))return false
    if(values.exposure && r.exposure!==values.exposure)return false
    if(values.status && values.status!==(playable(r)?'ready':r.item.question_id?'unavailable':'missing'))return false
    const c=r.item.candidate
    const text=[r.item.material_title,r.paper,c.stem,c.source_number,c.source_label,'第'+r.item.page+'页',...keys.map(k=>r[k])].join(' ').toLowerCase()
    return words.every(w=>/^\d+$/.test(w)?text.match(/\d+/g)?.includes(w):text.includes(w))
  })
  const filtered=matches.filter(playable)
  const course=rows.filter(playable)
  const chosen=course.filter(r=>selected.has(r.item.id))
  const changed=state.status==='ready' && (chosen.length!==selected.size || chosen.some(r=>{
    const prior=selected.get(r.item.id)!
    return prior.revision!==r.item.revision || prior.question_id!==r.item.question_id
  }))
  const total=count(filtered)
  const missing=matches.filter(r=>!r.item.question_id).length
  const all=!!filtered.length && filtered.every(r=>selected.has(r.item.id))
  const pages=Math.ceil(matches.length/limit)
  const current=Math.min(page,Math.max(0,pages-1))
  const visible=matches.slice(current*limit,current*limit+limit)
  function filter(next:Partial<typeof empty>) {
    setPage(0);setValues({...values,...next})
  }
  function toggle(items:Ready[],include:boolean) {
    const next=new Map(selected)
    for(const r of items)if(include)next.set(r.item.id,choice(r));else next.delete(r.item.id)
    setSelected(next)
  }
  function store(next:OpenSet[]) {
    setRequests(next)
    try {
      if(next.length)sessionStorage.setItem(pendingKey,JSON.stringify(next))
      else sessionStorage.removeItem(pendingKey)
      setTemporary(false)
    }catch{setTemporary(true)}
  }
  async function create(list:Ready[],previous?:OpenSet) {
    if(pending.current || (!previous && (!list.length || stale || changed)))return
    setError('');setBusy(true);pending.current=true
    const items=previous?.items ?? list.map(choice)
    const signature=JSON.stringify(items)
    const requestId=requests.find(r=>JSON.stringify(r.items)===signature)?.id ?? crypto.randomUUID()
    const rest=requests.filter(r=>r.id!==requestId)
    // Persist only the ordered IDs, revisions and request ID before sending.
    // A reload between commit and response can then safely replay the request.
    store([...rest,{id:requestId,items}])
    try {
      const result=await createSet(requestId,items)
      if(!result.task_id || result.count<1 || result.count+result.duplicates!==items.length)
        throw new ApiError(0,'组卷结果与选择不一致，请重新核对。')
      store(rest)
      location.assign('/practice/'+encodeURIComponent(result.task_id))
    }catch(e){
      setError(errorMessage(e))
      if(e instanceof ApiError && [403,404,409,422].includes(e.status))store(rest)
      if(e instanceof ApiError && [409,404].includes(e.status)) {setStale(true);refresh()}
      setBusy(false);pending.current=false
    }
  }
  function jump(next:number){
    setPage(next)
    start.current?.focus({preventScroll:true})
    start.current?.scrollIntoView({block:'start'})
  }
  const back=material?materialUrl(material):'/bank'
  return <article className="course-practice learning">
    <a className="learn-back" href={back}><ArrowLeft size={16}/> {material?'返回讲义':'返回题库'}</a>
    <header className="chapter-heading chapter-bamboo">
      <h1>讲义专项练习</h1>
      {material?<a href={courseUrl()}>跨讲义组卷</a>:<a href="/materials">打开讲义</a>}
    </header>
    {temporary && <p>当前标签页不能持久暂存请求，请先核实组卷结果再刷新。</p>}
    {!busy && requests.map(r=><div className="course-change" key={r.id}>
      <p>{r.items.length} 条例题的组卷结果待确认。按原选择重试不会重复建卷。放弃重试不会删除已建的练习。</p>
      <div className="learn-actions">
        <button className="secondary" disabled={busy} onClick={()=>create([],r)}>按原选择重试</button>
        <button className="learn-link" disabled={busy} onClick={()=>{store(requests.filter(v=>v!==r));setError('')}}>放弃本次重试</button>
      </div>
    </div>)}
    {error && <p role="alert">{error}</p>}
    {material && !!rows.length && <div className="course-start"><strong>{rows[0].item.material_title}</strong>
      <button className="primary" disabled={busy||changed||stale||!course.length} onClick={()=>create(course)}>
        <span className="course-wide">本讲义开练</span><span className="course-small">本讲义开练（全部 {count(course)} 题）</span>
      </button>
      <span><span className="course-wide">全部 {count(course)} 道可练题，</span>不受筛选影响</span></div>}
    {state.status==='loading'?<p role="status">正在整理讲义例题…</p>:state.status==='error'?
      <p role="alert">{errorMessage(state.error)} <button className="secondary" onClick={retry}>重试读取</button></p>:
      !rows.length?<section className="panel learn-panel"><h2>暂无可见的已收录例题</h2>
        <p>从 PDF 的「提取例题」进入，先核对收录，再匹配题库或补录入库。</p>
        <a href={back==='/bank'?'/materials':back}>去看讲义</a></section>:<>
      <div className="course-tools" data-expanded={expanded}>
        <label className="catalog-search"><Search size={17}/><input type="search" aria-label="搜索讲义例题" placeholder="讲义、页码、卷名、题干或考点"
          value={values.q} onChange={e=>filter({q:e.target.value})}/></label>
        <button type="button" className="learn-link course-expand" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
          {expanded?'收起筛选':'筛选条件'}{filterCount>0?'（'+filterCount+'）':''}
        </button>
        {keys.map(k=><select key={k} aria-label={filters[k]} value={values[k]} onChange={e=>filter({[k]:e.target.value})}>
          <option value="">全部{filters[k]}</option>
          {[...new Set([...rows.map(r=>r[k]),values[k]].filter(Boolean))].map(v=><option key={v}>{v}</option>)}
        </select>)}
        <select aria-label="接触情况" value={values.exposure} onChange={e=>filter({exposure:e.target.value})}>
          <option value="">全部接触情况</option>
          {Object.entries(exposureNames).map(([k,v])=><option key={k} value={k}>{v}</option>)}
        </select>
        <select aria-label="关联情况" value={values.status} onChange={e=>filter({status:e.target.value})}>
          <option value="">全部关联情况</option><option value="ready">可练</option><option value="missing">未关联</option>
          <option value="unavailable">暂不可练</option>
        </select>
        <button className="learn-link" onClick={()=>filter(empty)}>清空筛选</button>
      </div>
      <div ref={start} className="course-tally" tabIndex={-1}>
        <p>可练 {total} 题 · 未关联 {missing} 条 · 重复 {filtered.length-total} 条
          {matches.length-filtered.length-missing>0 && ' · 暂不可练 '+(matches.length-filtered.length-missing)+' 条'}</p>
        <div className="learn-actions">
          <button type="button" className="learn-link" disabled={!filtered.length||busy} onClick={()=>toggle(filtered,!all)}>{all?'取消全选':'全选可练题'}</button>
          <span>已选 {selected.size} 条 · 去重后 {count(chosen)} 题{chosen.length>filtered.filter(r=>selected.has(r.item.id)).length?'（含筛选外）':''}</span>
          {!!selected.size && <button type="button" className="learn-link" disabled={busy} onClick={()=>setSelected(new Map())}>清空选择</button>}
          <button className="primary" disabled={!chosen.length||changed||stale||busy} onClick={()=>create(chosen)}>{busy?'正在组卷…':<>
            <span className="course-wide">开始专项练习</span><span className="course-small">按已选开练（{count(chosen)} 题）</span>
          </>}</button>
        </div>
      </div>
      {(changed || stale) && <div className="course-change"><p>例题或题库版本有变动。请核对下方内容，失效项将移出选择。</p>
        <button className="secondary" onClick={()=>{
          setSelected(new Map(chosen.map(r=>[r.item.id,choice(r)])));setStale(false);setError('')
        }}>按当前版本更新选择</button></div>}
      <div className="learn-row course-hint">
        <small>按讲义、页码和收录顺序组卷。同题合并，采用已有的接触证据。</small>
        <button className="learn-link" disabled={busy} onClick={refresh}>刷新清单</button>
      </div>
      {updated && <p role="status">{updated}</p>}
      {!visible.length?<p>没有符合条件的例题，请调整筛选条件。</p>:
      <ol className="course-catalog" aria-label="讲义例题">{visible.map((r,i)=>{
        const {item:e}=r
        const ready=playable(r)
        const target=materialUrl(e.material_id,e.page)+'&example='+encodeURIComponent(e.id)
        return <li key={e.id}>
          <label>
            <input type="checkbox" disabled={!ready||busy} checked={selected.has(e.id)}
              onChange={event=>{if(playable(r))toggle([r],event.target.checked)}}/>
            <span><small>{current*limit+i+1} · {e.material_title} · 第 {e.page} 页</small>
              <strong>{e.candidate.stem}</strong>
              <small>{[r.course,r.teacher,r.chapter,r.module,r.category,r.topic].filter(Boolean).join(' · ')}</small></span>
          </label>
          <div className="course-actions">
            <Status item={e}/>
            <MarkContact item={e} disabled={busy} update={next=>{
              setUpdated('已更新听讲标记。实际口径为「'+exposureNames[next.exposure]+'」。')
              if(selected.has(e.id))setSelected(old=>new Map(old).set(e.id,{...old.get(e.id)!,revision:next.revision}))
              refresh()
            }}/>
            <a href={target}>{!e.question_id?'去核对入库':ready?'回看例题':'核对关联'}</a>
            <small>{ready?[r.paper,r.number==null?'':'第 '+r.number+' 题'].filter(Boolean).join(' · '):
              r.question_type==='written'?'主观题暂不组卷':e.question_id?'题目版本不可用':'未关联题库'}</small>
          </div>
        </li>
      })}</ol>}
      {pages>1 && <nav className="course-pages" aria-label="例题翻页">
        <button className="secondary" disabled={!current} onClick={()=>jump(current-1)}><ChevronLeft size={16}/>上一页</button>
        <label>第 <select aria-label="前往例题页" value={current} onChange={e=>jump(+e.target.value)}>
          {Array.from({length:pages},(_,i)=><option key={i} value={i}>{i+1}</option>)}</select> / {pages} 页</label>
        <button className="secondary" disabled={current+1>=pages} onClick={()=>jump(current+1)}>下一页<ChevronRight size={16}/></button>
      </nav>}
      {visible.length>8 && <div className="course-pages">
        <button className="learn-link" onClick={()=>jump(current)}>返回选题区</button>
        {!!chosen.length && <button className="secondary" disabled={busy||changed||stale} onClick={()=>create(chosen)}>练习已选 {count(chosen)} 题</button>}
      </div>}
    </>}
    <CourseStats/>
  </article>
}
