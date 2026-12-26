import { useEffect } from 'react'
import { ChevronRight, Map } from 'lucide-react'
import { getKnowledge } from '../api'
import { useRead } from '../useRead'
import { due } from './topics'
import { useTrashChanges } from '../trash/lifecycle'

export function useKnowledge() {
  const read = useRead(getKnowledge)
  const { refresh } = read
  useTrashChanges(({items})=>{if(items.some(t=>t.kind==='record'||t.kind==='material'))refresh()})
  useEffect(() => {
    let midnight: number
    function schedule() {
      const now = new Date()
      const next = new Date(now)
      next.setHours(24, 0, 1, 0)
      midnight = window.setTimeout(() => { refresh(); schedule() }, +next - +now)
    }
    function restore(event: PageTransitionEvent) { if (event.persisted) refresh() }
    schedule()
    window.addEventListener('pageshow', restore)
    window.addEventListener('focus', refresh)
    return () => {
      clearTimeout(midnight)
      window.removeEventListener('pageshow', restore)
      window.removeEventListener('focus', refresh)
    }
  }, [refresh])
  return read
}

export function DueSummary() {
  const { state } = useKnowledge()
  if (state.status !== 'ready' || !state.data.topics.length) return null
  const { today, topics } = state.data
  const count = topics.filter(t => due(t, today)).length
  return <a href={count ? '/knowledge?view=due' : '/knowledge'}><Map />
    <span>到期复习 · {count} 个考点<small>{count ? '写下回答，再对照上次的记录' : '打开知识地图，做一次辨析自检'}</small></span>
    <ChevronRight />
  </a>
}
