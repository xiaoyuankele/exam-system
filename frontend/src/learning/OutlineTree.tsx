import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { ApiError, getLearning, type OutlineDoc, type OutlineNode } from '../api'
import { getOutlineDocument, linkOutlineConcept } from '../api/learningTools'
import { errorMessage, useRead } from '../useRead'
import { LearningDialog } from './RecordDialog'
import { conceptUrl } from './summary'
import { ReadError } from './tools'

function LinkDialog({doc, node, close}: {doc: OutlineDoc, node: OutlineNode, close: (refresh: boolean) => void}) {
  const { state,retry } = useRead(getLearning)
  const [expected,setExpected] = useState(node.concept_id ?? null)
  const [id,setId] = useState(node.concept_id ?? '')
  const [module,setModule] = useState('')
  const [concept,setConcept] = useState(node.title)
  const [busy,setBusy] = useState(false)
  const [stale,setStale] = useState(false)
  const [checked,setChecked] = useState(false)
  const [error,setError] = useState('')
  async function recheck() {
    setBusy(true)
    try {
      const latest = await getOutlineDocument(doc.id,null)
      const current = latest.nodes.find(n=>n.id===node.id)
      if (latest.document.version !== doc.version || !current) {
        setError('大纲已更新，请保留需要的文字，关闭后到最新版核对。')
        return
      }
      setExpected(current.concept_id ?? null)
      setId(current.concept_id ?? '')
      setChecked(true)
      setStale(false)
      setError('')
      retry()
    } catch (e) {setError(errorMessage(e))}
    finally {setBusy(false)}
  }
  async function save(unlink = false) {
    if (busy || stale) return
    setBusy(true)
    try {
      const link = unlink ? {} : id ? {concept_id:id} : {module:module.trim(),concept:concept.trim()}
      await linkOutlineConcept(doc.id,node.id,{version:doc.version,expected_concept_id:expected,...link})
      close(true)
    } catch (e) {
      setStale(e instanceof ApiError && e.code !== 'ambiguous_concept' && (e.status === 409 || e.status === 404))
      setError(errorMessage(e))
      setBusy(false)
    }
  }
  return <LearningDialog title={expected ? '更改关联' : '关联概念'} busy={busy} onClose={() => close(stale || checked)}>
    <p>{node.path}</p>
    <p>关联后可在学习中心查回出处。解除关联不会删除概念、笔记或作答。</p>
    {state.status === 'error' && <ReadError error={state.error} retry={retry}/>}
    {state.status === 'loading' && <p role="status">正在读取概念…</p>}
    {checked && !stale && <p role="status">已显示当前关联，请核对后再操作。手填内容保留在「按模块与名称创建或复用」中。</p>}
    {state.status === 'ready' && <form onSubmit={e => {e.preventDefault();void save()}}>
      <fieldset disabled={busy || stale} className="learn-form">
        <label>已有概念<select value={id} onChange={e=>setId(e.target.value)}>
          <option value="">按模块与名称创建或复用</option>
          {state.data.concepts.map(c=><option key={c.id} value={c.id}>{c.module} · {c.concept}</option>)}
        </select></label>
        {!id && <>
          <label>模块<input required value={module} list="outline-modules" onChange={e=>setModule(e.target.value)}/></label>
          <datalist id="outline-modules">{[...new Set(state.data.concepts.map(c=>c.module))].map(m=><option key={m}>{m}</option>)}</datalist>
          <label>概念名称<input required value={concept} onChange={e=>setConcept(e.target.value)}/></label>
        </>}
        <div className="learn-row">
          {expected && <button type="button" className="learn-link" onClick={()=>save(true)}>解除关联</button>}
          <button className="primary" disabled={!id && (!module.trim() || !concept.trim())}>确认关联</button>
        </div>
      </fieldset>
    </form>}
    {error && <p role="alert" className="learn-error">{error}</p>}
    {stale && <button className="secondary" disabled={busy} onClick={recheck}>刷新核对</button>}
  </LearningDialog>
}

const pageSize = 100

export function OutlineTree({doc,nodes,historical,target,refresh}: {
  doc: OutlineDoc, nodes: OutlineNode[], historical: boolean, target: string | null, refresh: () => void
}) {
  const [query,setQuery] = useState('')
  const [folded,setFolded] = useState(new Set<string>())
  const [level,setLevel] = useState('all')
  const [link,setLink] = useState<OutlineNode>()
  const [page,setPage] = useState<number>()
  const selected = useRef<HTMLLIElement>(null)
  const start = useRef<HTMLOListElement>(null)
  const term = query.trim().toLowerCase()
  const root = nodes[0]?.depth ?? 0
  const depth = nodes.reduce((max,n)=>Math.max(max,n.depth-root+1),1)
  const parents = new Set(nodes.map(n=>n.parent_id))
  const hits = new Set<string>()
  // A reverse pass keeps ancestors of search results, even inside a folded branch.
  if (term) for (let i=nodes.length-1;i>=0;i--) {
    const n = nodes[i]
    if ((n.title + '\n' + n.note).toLowerCase().includes(term)) hits.add(n.id)
    if (hits.has(n.id) && n.parent_id) hits.add(n.parent_id)
  }
  let hiddenBelow = Infinity
  const visible = nodes.filter(n => {
    if (term) return hits.has(n.id)
    if (n.depth > hiddenBelow) return false
    hiddenBelow = folded.has(n.id) ? n.depth : Infinity
    return true
  })
  const index = visible.findIndex(n=>n.id===target)
  const current = Math.min(page ?? Math.max(0,Math.floor(index/pageSize)),Math.max(0,Math.ceil(visible.length/pageSize)-1))
  useEffect(()=>{
    if (target && selected.current) {
      selected.current.focus({preventScroll:true})
      selected.current.scrollIntoView({block:'center'})
    }
  },[target])

  function turn(next: number) {
    setPage(next)
    start.current?.focus()
    start.current?.scrollIntoView({block:'start'})
  }

  return <>
    <div className="study-controls">
      <label className="grow">搜索大纲<input type="search" placeholder="搜索标题或备注" value={query}
        onChange={e=>{setQuery(e.target.value);setPage(0)}}/></label>
      <label>展开层级<select value={level} disabled={!!term} onChange={e=>{
        const next = e.target.value
        setLevel(next)
        setPage(0)
        setFolded(new Set(nodes.filter(n=>n.depth-root+1===Number(next)).map(n=>n.id)))
      }}>
        <option value="all">全部展开</option>
        {level==='custom' && <option disabled value="custom">自定义展开</option>}
        {Array.from({length:depth-1},(_,i)=><option key={i} value={i+1}>展开至第 {i+1} 层</option>)}
      </select></label>
    </div>
    <small role="status">共 {nodes.length} 个节点 · 当前显示 {visible.length} 个{term && '（含上级节点）'}</small>
    {target && !nodes.some(n=>n.id===target) && <p role="alert">此版本没有该节点，请选择原始版本查找。</p>}
    {!visible.length && <p>没有找到匹配的节点。</p>}
    <ol className="outline-tree" ref={start} tabIndex={-1} aria-label="大纲节点">
      {visible.slice(current*pageSize,(current+1)*pageSize).map(node=>{
        const open = !!term || !folded.has(node.id)
        const Icon = open ? ChevronDown : ChevronRight
        const action = node.concept_id ? '更改关联' : '关联概念'
        const indent = node.depth-root
        return <li key={node.id} ref={node.id===target?selected:null} tabIndex={-1}
          aria-current={node.id===target || undefined} style={{paddingInlineStart:'min(' + indent*1.35 + 'rem, 20%)'}}>
          {parents.has(node.id) ? <button className="outline-toggle" disabled={!!term} aria-expanded={open}
            aria-label={(open?'收起 ':'展开 ')+node.title} onClick={()=>{
              const next = new Set(folded)
              if (open) next.add(node.id)
              else next.delete(node.id)
              setLevel('custom')
              setFolded(next)
            }}><Icon size={18}/></button> : <span className="outline-leaf" aria-hidden>·</span>}
          <div>
            <strong>{node.title}</strong>
            {node.note && <p>{node.note}</p>}
            {indent>0 && <small>第 {indent+1} 层 · {node.path}</small>}
          </div>
          <div className="learn-actions">
            {node.concept_id && <a href={conceptUrl(node.concept_id)}>查看概念</a>}
            {!historical && <button className="learn-link" aria-label={action+' '+node.title} onClick={()=>setLink(node)}>{action}</button>}
          </div>
        </li>
      })}
    </ol>
    {visible.length>pageSize && <div className="learn-row">
      <button className="secondary" disabled={!current} onClick={()=>turn(current-1)}>上一页</button>
      <span>第 {current+1} / {Math.ceil(visible.length/pageSize)} 页</span>
      <button className="secondary" disabled={(current+1)*pageSize>=visible.length} onClick={()=>turn(current+1)}>下一页</button>
    </div>}
    {link && <LinkDialog doc={doc} node={link} close={reload=>{setLink(undefined);if (reload) refresh()}}/>}
  </>
}
