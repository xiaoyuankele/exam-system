import { useEffect, useRef } from 'react'
import { Check, CircleDashed } from 'lucide-react'
import type { KnowledgeTopic } from '../api'
import { due, matches, progress, topicKey, type Group, type Progress } from './topics'

export const emptyFilters = { query: '', module: '', category: '', status: '' as Progress | '' }
type Filters = typeof emptyFilters

export function filterTopics(items: KnowledgeTopic[], { query, module, category, status }: Filters) {
  const words = query.toLowerCase().trim().split(/\s+/)
  return items.filter(t => (!module || t.module === module) && (!category || t.category === category)
    && matches(t, status) && words.every(word => [t.module, t.category, t.topic].some(field => field.toLowerCase().includes(word))))
}

export function Catalog({ items, results, filters, onFilter, current, today, group, choose, visible, scoped }: {
  items: KnowledgeTopic[], results: KnowledgeTopic[], filters: Filters, onFilter: (filters: Filters) => void,
  current: KnowledgeTopic, today: string, group: Group, choose: (item: KnowledgeTopic) => void, visible: boolean, scoped: boolean
}) {
  const { query, module, category, status } = filters
  const list = useRef<HTMLDivElement>(null)
  const modules = [...new Set(items.map(t => t.module))]
  const categories = [...new Set(items.filter(t => !module || t.module === module).map(t => t.category))]
  const Heading = scoped ? 'h3' : 'h4'
  const counts = new Map<string,number>()
  const names = new Set<string>()
  const duplicates = new Set<string>()
  for (const item of results) {
    const key = JSON.stringify([item.module,item.category])
    counts.set(key,(counts.get(key) ?? 0)+1)
    if (names.has(item.topic)) duplicates.add(item.topic)
    names.add(item.topic)
  }
  const key = topicKey(current)
  useEffect(() => { if (list.current) list.current.scrollTop = 0 }, [query, module, category, status])
  useEffect(() => {
    const box = list.current!
    function reveal() {
      const entry = box.querySelector<HTMLElement>('[aria-current]')
      if (!entry || !box.clientHeight) return
      const room = window.innerHeight - box.getBoundingClientRect().top - 18
      box.style.setProperty('--catalog-height', Math.max(158, Math.floor(room)) + 'px')
      if (entry.offsetTop < box.scrollTop || entry.offsetTop + entry.offsetHeight > box.scrollTop + box.clientHeight)
        box.scrollTop = Math.max(0, entry.offsetTop - box.clientHeight / 3)
    }
    const observer = new ResizeObserver(reveal)
    observer.observe(box)
    window.addEventListener('resize', reveal)
    reveal()
    return () => { observer.disconnect(); window.removeEventListener('resize', reveal) }
  }, [key, visible, query, module, category, status])
  return <section aria-labelledby="km-catalog-title" className={'panel km-catalog' + (visible ? ' expanded' : '')}>
    <h2 id="km-catalog-title">考点目录</h2>
    <div className="km-filters">
      {!scoped && <select aria-label="筛选模块" value={module} onChange={e => onFilter({ ...filters, module: e.target.value, category: '' })}>
        <option value="">全部模块</option>{modules.map(v => <option key={v}>{v}</option>)}
      </select>}
      <select aria-label="筛选分类" value={category} onChange={e => onFilter({ ...filters, category: e.target.value })}>
        <option value="">全部分类</option>{categories.map(v => <option key={v}>{v}</option>)}
      </select>
      <select aria-label="筛选学习进度" value={status} onChange={e => onFilter({ ...filters, status: e.target.value as Progress | '' })}>
        <option value="">全部进度</option>
        {Object.entries(progress).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
      </select>
      {!scoped && <small>{results.length} 个考点</small>}
    </div>
    <div className="km-list" ref={list}>
      {!results.length && <p>没有匹配的考点。
        <button className="learn-link" onClick={() => onFilter(emptyFilters)}>清空筛选</button></p>}
      {results.map((item, index) => {
        const prev = results[index - 1]
        const active = topicKey(item) === key
        return <div key={topicKey(item)}>
          {!scoped && prev?.module !== item.module && <h3>{item.module}</h3>}
          {(prev?.category !== item.category || prev?.module !== item.module) && <Heading className="km-category">
            {item.category}<span>{counts.get(JSON.stringify([item.module,item.category]))} 项</span>
          </Heading>}
          <button aria-label={duplicates.has(item.topic) ? item.topic+' · '+item.module : item.topic}
            aria-current={active ? 'location' : undefined} onClick={() => choose(item)}>
            <span>{item.topic}</span>
            {due(item, today) ? <small>到期</small> : item.open_task_id ? <small>未交</small>
              : item.correct ? <Check size={16} aria-label="独立答对过新题" /> : item.history.length ? <CircleDashed size={15} aria-label="已自检" /> : null}
            {group === 'weak' && <small>{item.reasons.join(' · ')}</small>}
          </button>
        </div>
      })}
    </div>
  </section>
}
