import { ChevronRight } from 'lucide-react'
import type { KnowledgeTopic } from '../api'
import { due, topicKey } from './topics'
import './atlas.css'

// Coordinates belong to the painted landmarks, independent of catalog order.
const places: Record<string, [number,number,number]> = {
  政治理论: [8.5,13,65], 常识判断: [21,4,40], 言语理解与表达: [32,24,128],
  数量关系: [46.5,11,96], 判断推理: [59.5,19,63], 资料分析: [73,6,85], 申论: [90,2,48],
}

function summarize(topics: KnowledgeTopic[], today: string) {
  const modules = new Map<string, KnowledgeTopic[]>()
  for (const item of topics) {
    const items = modules.get(item.module)
    if (items) items.push(item)
    else modules.set(item.module, [item])
  }
  return Array.from(modules, ([name,items]) => {
    const builtins = items.filter(t=>t.builtin)
    const categories = Array.from(new Set(items.map(t=>t.category))).join(' · ')
    const learned = builtins.filter(t=>t.learned).length
    const extra = items.length - builtins.length
    const weak = items.filter(t=>t.reasons.length).length
    const review = items.filter(t=>due(t,today)).length
    const marker = builtins.length && Object.hasOwn(places,name) ? places[name] : null
    return { name, first:builtins[0] ?? items[0], categories, total:builtins.length, learned, extra, weak, review, marker }
  })
}

type Choose = (item: KnowledgeTopic) => void

export function Atlas({topics,today,choose}: {topics: KnowledgeTopic[],today: string,choose: Choose}) {
  const modules = summarize(topics,today)
  return <>
    <div className="atlas-map" role="group" aria-label="山水全景">
      {modules.map(({name,first,marker}) => {
        if (!marker) return null
        const [x,y,length] = marker
        return <button id={'km-marker-'+name} key={name} onClick={()=>choose(first)} style={{
          left:x+'%', top:y+'%', '--line-height':length/14.4+'vw',
        } as React.CSSProperties}><span>{name}</span></button>
      })}
    </div>
    <section className="atlas-ledger" aria-labelledby="atlas-title">
      <div className="atlas-head">
        <h2 id="atlas-title" className="chapter-title">模块总览</h2>
        <span>分类</span><span>已学 / 参考考点</span><span>待巩固</span><span>到期复习</span>
      </div>
      {modules.map(({name,first,categories,total,learned,extra,weak,review}) =>
        <button className="atlas-row" id={'km-row-'+encodeURIComponent(name)} key={name} onClick={()=>choose(first)}
          aria-label={[name,categories,total ? '已学 '+learned+' / '+total : '',extra ? '补充 '+extra : '',
            '待巩固 '+weak,'到期复习 '+review].filter(Boolean).join('，')}>
          <strong>{name}{extra > 0 && <small>补充 {extra}</small>}</strong>
          <span className="atlas-categories">{categories}</span>
          <span className="atlas-bar">{total ? <>
            <progress aria-hidden="true" value={learned} max={total}/>
            <span><span className="atlas-mobile">已学 </span>{learned} / {total}</span>
          </> : '自定义模块'}</span>
          <span className={weak?'':'empty'}><span className="atlas-mobile">待巩固 </span>{weak || '—'}</span>
          <span className={review?'':'empty'}><span className="atlas-mobile">到期 </span>{review || '—'}</span>
          <ChevronRight size={18} aria-hidden/>
        </button>)}
      {!modules.length && <p className="km-empty">暂无考点，点击「自定义考点」记录第一条笔记。</p>}
    </section>
  </>
}

export function SearchResults({results,choose,clear}: {results: KnowledgeTopic[],choose: Choose,clear: () => void}) {
  const names = new Map<string,number>()
  for (const item of results) names.set(item.topic,(names.get(item.topic) ?? 0)+1)
  return <section aria-labelledby="atlas-results" className="atlas-results">
    <div className="km-row">
      <h2 id="atlas-results" className="chapter-title">搜索结果 · {results.length} 个考点</h2>
      <button className="learn-link" onClick={clear}>清空搜索</button>
    </div>
    {!results.length && <p>没有匹配的考点。换个关键词试试，或新建自定义考点。</p>}
    <div id="atlas-matches" onKeyDown={e=>{
      if (e.key==='Escape') { clear(); return }
      if (e.key!=='ArrowUp' && e.key!=='ArrowDown') return
      e.preventDefault()
      const target = e.target as HTMLButtonElement
      const next = e.key==='ArrowUp' ? target.previousElementSibling : target.nextElementSibling
      if (next instanceof HTMLElement) next.focus()
      else if (e.key==='ArrowUp') document.getElementById('km-search')?.focus()
    }}>
      {results.map(item=><button key={topicKey(item)} onClick={()=>choose(item)}
        aria-label={names.get(item.topic)===1 ? item.topic : item.topic+' · '+item.module+' · '+item.category}>
        <strong>{item.topic}</strong>
        <span>{item.module} / {item.category}</span>
        <ChevronRight size={17}/>
      </button>)}
    </div>
  </section>
}
