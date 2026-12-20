import { useEffect, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import type { LearningNetwork, NetworkEdge, NetworkNode } from '../api'
import { addNetworkLink, deleteNetworkLink, getLearningNetwork } from '../api/learningTools'
import { useCapture } from '../capture/CaptureProvider'
import { useRead, errorMessage } from '../useRead'
import { LearningDialog } from './RecordDialog'
import { conceptUrl } from './summary'
import { networkUrl, outlineUrl, ReadError } from './tools'
import './network.css'

const kindNames = {manual:'手工关联',outline:'大纲层级',evidence:'学习证据'}
const name = (node: NetworkNode) => node.module + ' · ' + node.concept
type Neighbor = {node: NetworkNode, edges: NetworkEdge[]}

function neighbors(data: LearningNetwork, id: string) {
  const nodes = new Map(data.nodes.map(node=>[node.id,node]))
  const result = new Map<string,Neighbor>()
  for (const edge of data.edges) {
    const other = edge.from_id === id ? edge.to_id : edge.to_id === id ? edge.from_id : null
    const node = other && nodes.get(other)
    if (!node) continue
    const entry = result.get(node.id)
    if (entry) entry.edges.push(edge)
    else result.set(node.id,{node,edges:[edge]})
  }
  return [...result.values()]
}

function RelationDialog({active,options,remove,close,updated}: {
  active: NetworkNode, options: NetworkNode[], remove?: {edge: NetworkEdge, node: NetworkNode},
  close: () => void, updated: (message: string) => void
}) {
  const [target,setTarget] = useState('')
  const [reason,setReason] = useState('')
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  async function save() {
    if (busy) return
    setBusy(true)
    try {
      if (remove) await deleteNetworkLink(remove.edge.id)
      else await addNetworkLink({from_id:active.id,to_id:target,reason:reason.trim()})
      updated(remove ? '手工关系已删除，概念和原有证据均保留。' : '已添加手工关系。')
    } catch (e) {
      setError(errorMessage(e))
      setBusy(false)
    }
  }
  return <LearningDialog title={remove?'删除手工关系':'添加关系'} busy={busy} onClose={close}>
    <p>{name(active)}{remove && ' 与 ' + name(remove.node)}</p>
    <form onSubmit={e=>{e.preventDefault();void save()}}>
      <fieldset className="learn-form" disabled={busy}>
        {remove ? <p>仅删除这条手工关系。原理由为「{remove.edge.reason}」。</p> : <>
          <label>关联目标<select required value={target} onChange={e=>setTarget(e.target.value)}>
            <option value="">选择另一个概念</option>
            {options.map(node=><option key={node.id} value={node.id}>{name(node)}</option>)}
          </select></label>
          <label>关联理由<textarea rows={3} required value={reason} onChange={e=>setReason(e.target.value)}
            placeholder="例如，两道题都要先确认比较基准。"/></label>
        </>}
        {error && <p role="alert" className="learn-error">{error}</p>}
        <button className="primary" disabled={!remove && (!target || !reason.trim())}>{remove?'确认删除':'保存关系'}</button>
      </fieldset>
    </form>
  </LearningDialog>
}

function Diagram({active,items,choose}: {active: NetworkNode, items: Neighbor[], choose: (id:string) => void}) {
  const height = items.length * 100
  return <div role="group" aria-label="相邻概念关系图" className="network-map">
    <div className="network-hub"><span>{active.module}</span><strong>{active.concept}</strong></div>
    <svg aria-hidden="true" viewBox={'0 0 100 '+height} preserveAspectRatio="none">
      {items.map(({node,edges},i)=>{
        const y = i*100+50
        return <path key={node.id} d={'M0 '+height/2+' C50 '+height/2+' 50 '+y+' 100 '+y}
          vectorEffect="non-scaling-stroke" className={'relation-'+edges[0].kind}/>
      })}
    </svg>
    <div className="network-leaves">
      {items.map(({node,edges})=><button key={node.id} onClick={()=>choose(node.id)}
        className={'relation-'+edges[0].kind} aria-label={'切换到 '+name(node)}>
        <small>{node.module}</small><strong>{node.concept}</strong>
      </button>)}
    </div>
  </div>
}

function Explorer({data,refresh}: {data: LearningNetwork, refresh: () => void}) {
  const [query,setQuery] = useState('')
  const [module,setModule] = useState('')
  const [id,setId] = useState(new URLSearchParams(location.search).get('concept') ?? '')
  const [page,setPage] = useState(0)
  const [notice,setNotice] = useState('')
  const [dialog,setDialog] = useState<'add'|{edge: NetworkEdge,node: NetworkNode}>()
  const heading = useRef<HTMLHeadingElement>(null)
  const filtered = data.nodes.filter(n=>(!module || n.module===module) && name(n).toLowerCase().includes(query.trim().toLowerCase()))
  const active = filtered.find(n=>n.id===id) ?? filtered[0]
  const nearby = active ? neighbors(data,active.id) : []
  const manual = new Set(nearby.filter(entry=>entry.edges.some(e=>e.kind==='manual')).map(entry=>entry.node.id))
  const options = data.nodes.filter(n=>n.id!==active?.id && !manual.has(n.id))
  const sources = data.sources.filter(s=>s.concept_id===active?.id)
  const pages = Math.ceil(nearby.length/5)
  const current = Math.max(0,Math.min(page,pages-1))
  const visible = nearby.slice(current*5,current*5+5)
  useCapture(()=>active ? {label:name(active),context:{kind:'knowledge',concept_id:active.id,
    module:active.module,concept:active.concept}} : undefined)

  function choose(next: string) {
    setId(next)
    setQuery('')
    setModule('')
    setNotice('')
    setPage(0)
    history.replaceState(null,'',networkUrl(next))
    requestAnimationFrame(()=>heading.current?.focus())
  }

  if (!data.nodes.length) return <section className="learn-panel panel learn-welcome">
    <h2>还没有可连接的概念</h2>
    <p>先在 <a href="/learning?view=outlines">大纲中关联概念</a>，或从 <a href="/learning?view=captures">速记收件箱</a> 确认一条笔记。</p>
  </section>
  return <>
    <div className="study-controls">
      <label>筛选模块<select value={module} onChange={e=>{setModule(e.target.value);setPage(0);setNotice('')}}>
        <option value="">全部模块</option>
        {[...new Set(data.nodes.map(n=>n.module))].map(m=><option key={m}>{m}</option>)}
      </select></label>
      <label className="grow">搜索网络<input type="search" value={query} placeholder="输入概念或模块"
        onChange={e=>{setQuery(e.target.value);setPage(0);setNotice('')}}/></label>
      {!!filtered.length && <label className="grow">选择概念<select value={active.id}
        onChange={e=>{setId(e.target.value);setPage(0);setNotice('');history.replaceState(null,'',networkUrl(e.target.value))}}>
        {filtered.map(n=><option key={n.id} value={n.id}>{name(n)}</option>)}
      </select></label>}
      {(module || query) && <button className="learn-link" onClick={()=>choose(id || data.nodes[0].id)}>清空筛选</button>}
    </div>
    {!active ? <p role="status">没有匹配的概念，请更换关键词或清空筛选。</p> : <>
      {notice && <p role="status" className="notice">{notice}</p>}
      <div className="learn-row network-title">
        <div>
          <h2 ref={heading} tabIndex={-1} className="chapter-title">{active.concept}</h2>
          <small>{active.module} · {nearby.length} 个相邻概念 · {sources.length} 处大纲来源</small>
        </div>
        <div className="learn-actions">
          <a href={conceptUrl(active.id)}>概念详情</a>
          <a href={conceptUrl(active.id)+'#practices'}>关联练习</a>
          {options.length>0 && <button className="primary" onClick={()=>setDialog('add')}><Plus size={16}/>添加关系</button>}
        </div>
      </div>
      {visible.length ? <>
        {pages>1 && <div className="learn-row network-pager">
          <button className="learn-link" disabled={!current} onClick={()=>setPage(current-1)}>上一组</button>
          <span>第 {current+1} / {pages} 组</span>
          <button className="learn-link" disabled={current+1>=pages} onClick={()=>setPage(current+1)}>下一组</button>
        </div>}
        <div className="network-columns">
          <Diagram active={active} items={visible} choose={choose}/>
          <section className="network-list">
            <h3>关系依据</h3>
            {visible.map(({node,edges})=><article key={node.id}>
              <button className="learn-link" onClick={()=>choose(node.id)}>{name(node)}</button>
              {edges.map(edge=><div key={edge.id} className={'relation-'+edge.kind}>
                <small>{kindNames[edge.kind]}</small><p>{edge.reason}</p>
                {edge.kind==='manual' && <button className="learn-link" aria-label={'删除关系 '+node.concept}
                  onClick={()=>setDialog({node,edge})}>删除关系</button>}
              </div>)}
            </article>)}
          </section>
        </div>
      </> : <p>此概念还没有关系。大纲上下级或共同学习证据可形成关系，也可以手工添加。</p>}
      <section className="network-sources">
        <h3>大纲出处</h3>
        {!sources.length && <p>尚未关联大纲节点。<a href="/learning?view=outlines">查看大纲</a></p>}
        {sources.map(s=><a className="learn-log" key={JSON.stringify([s.document_id,s.version,s.node_id])}
          href={outlineUrl(s.document_id,s.version,s.node_id)}>
          <small>{s.archived?'历史版本 · ':''}{s.title} · 第 {s.version} 版</small>
          <strong>{s.path}</strong>
        </a>)}
      </section>
      {dialog && <RelationDialog active={active} options={options} remove={dialog==='add'?undefined:dialog}
        close={()=>setDialog(undefined)} updated={message=>{setNotice(message);setDialog(undefined);refresh()}}/>}
    </>}
  </>
}

export default function Network() {
  const {state,retry,refresh} = useRead(getLearningNetwork)
  useEffect(()=>{
    function restore(e: PageTransitionEvent) { if (e.persisted) refresh() }
    window.addEventListener('pageshow',restore)
    return ()=>window.removeEventListener('pageshow',restore)
  },[refresh])
  return <>
    <header className="learn-title chapter-heading chapter-bamboo"><h1>知识网络</h1>
      <button className="secondary" onClick={refresh}>刷新关系</button></header>
    {state.status==='loading' ? <p role="status">正在读取知识网络…</p>
      : state.status==='error' ? <ReadError error={state.error} retry={retry}/>
      : <Explorer data={state.data} refresh={refresh}/>}
  </>
}
