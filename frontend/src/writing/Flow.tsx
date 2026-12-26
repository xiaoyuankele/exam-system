import { useId, useMemo, useState } from 'react'
import { Graph, graphlib, layout } from '@dagrejs/dagre'
import { Scroll } from './Scroll'

const measure=(label:string)=>Math.max(82,[...label].length*16+26)
function diagram(text:string) {
  const lines=text.split(/\r?\n/).map(v=>v.trim()).filter(Boolean)
  if (!lines.length || lines.length>60 || text.length>5000) return
  const graph=new Graph({multigraph:true}).setGraph({rankdir:'TB',nodesep:24,ranksep:40,marginx:10,marginy:10})
  const ids=new Map<string,string>()
  function node(name:string) {
    if (!ids.has(name)) {
      const id=String(ids.size)
      ids.set(name,id)
      graph.setNode(id,{label:name,width:measure(name),height:42})
    }
    return ids.get(name)!
  }
  for(const line of lines) {
    const match=/^([^<>|]+?)\s*(?:--?>|→)\s*(?:\|([^<>|]+)\|\s*)?([^<>|]+)$/.exec(line)
    if(!match || /(?:https?:|javascript:|%%|^click\s|^style\s|^classDef\s)/i.test(line)) return
    const [,from,label='',to]=match.map(v=>v?.trim())
    if(!from || !to || Math.max(from.length,to.length,label.length)>70) return
    graph.setEdge(node(from),node(to),{label,width:label?measure(label):0,height:label?24:0,labelpos:'c'},String(graph.edgeCount()))
  }
  if(!graphlib.alg.isAcyclic(graph)) return
  layout(graph)
  return graph
}

export default function Flow({text,change}:{text:string,change?:(s:string)=>void}) {
  const marker=useId().replaceAll(':','')+'end'
  const [from,setFrom]=useState('')
  const [label,setLabel]=useState('')
  const [to,setTo]=useState('')
  const graph=useMemo(()=>{try{return diagram(text)}catch{return undefined}},[text])
  return <>
    {change && <>
      <textarea rows={3} aria-label="流程图源码" value={text} onChange={e=>change(e.target.value)} placeholder="每行一条连线，如 判断条件 -->|是| 代入"/>
      <details className="flow-add">
        <summary>添加连线</summary>
        <div className="write-actions">
          <input aria-label="起点" value={from} onChange={e=>setFrom(e.target.value)} placeholder="起点"/>
          <input aria-label="条件" value={label} onChange={e=>setLabel(e.target.value)} placeholder="条件（选填）"/>
          <input aria-label="终点" value={to} onChange={e=>setTo(e.target.value)} placeholder="终点"/>
          <button type="button" disabled={!from.trim()||!to.trim()} onClick={()=>{
            change([text.trimEnd(),from.trim()+' -->'+(label.trim()?'|'+label.trim()+'|':'')+' '+to.trim()].filter(Boolean).join('\n'))
            setLabel('');setTo('')
          }}>添加</button>
        </div>
      </details>
    </>}
    {!graph ? <><p className="write-warning">请每行写一条无环连线，如「起点 → 终点」。不支持脚本、链接、交互指令或超长图。</p>{!change && <pre>{text}</pre>}</> :
      <Scroll label="流程图预览">
        <svg role="img" aria-label="流程图" width={graph.graph().width} height={graph.graph().height}>
          <title>{text}</title>
          <defs><marker id={marker} markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
            <path d="M0 0 7 3.5 0 7Z" fill="var(--accent)"/></marker></defs>
          {graph.edges().map(edge=>{
            const e=graph.edge(edge)
            return <g key={edge.name}>
              <polyline points={e.points.map((p:{x:number,y:number})=>p.x+','+p.y).join(' ')} fill="none" stroke="var(--accent)" strokeWidth="1.5" markerEnd={'url(#'+marker+')'}/>
              {e.label && <text x={e.x} y={e.y} stroke="var(--paper)" strokeWidth={6} paintOrder="stroke">{e.label}</text>}
            </g>
          })}
          {graph.nodes().map(id=>{
            const n=graph.node(id)
            return <g key={id}><rect x={n.x-n.width/2} y={n.y-21} rx={6} width={n.width} height={42} fill="var(--wash)" stroke="var(--bronze)"/>
              <text x={n.x} y={n.y}>{n.label}</text></g>
          })}
        </svg>
      </Scroll>}
  </>
}
