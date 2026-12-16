import { useEffect, useState } from 'react'
import { ChevronRight, History } from 'lucide-react'
import { getOpenTasks } from './api'
import { errorMessage, useRead } from './useRead'
import { kinds } from './performance'
import './exam.css'

const localTime = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

export function OpenPractices({ compact = false }: { compact?: boolean }) {
  const { state, refresh, retry } = useRead(getOpenTasks)
  const [all, setAll] = useState(false)
  useEffect(() => {
    function resume(event: PageTransitionEvent) { if (event.persisted) refresh() }
    window.addEventListener('pageshow', resume)
    return () => window.removeEventListener('pageshow', resume)
  }, [refresh])
  if (state.status === 'error') return <div className="panel open-practices">
    <p role="alert">未交练习读取失败。{errorMessage(state.error)}</p>
    <button className="secondary" onClick={retry}>重试读取练习</button>
  </div>
  if (state.status !== 'ready' || !state.data.tasks.length) return null
  const { tasks } = state.data
  const limit = compact ? 2 : 3
  return <section className="panel open-practices" aria-label="未交练习">
    <header><h2><History size={19} />未交练习</h2>
      {tasks.length > limit && <button onClick={() => setAll(!all)} aria-expanded={all}>
        {all ? '收起' : '全部 ' + tasks.length + ' 份'}</button>}
    </header>
    {tasks.slice(0, all ? tasks.length : limit).map(task => <a key={task.id} href={'/practice/' + encodeURIComponent(task.id)}>
      <span><strong>{task.title}</strong>
        <small>{kinds[task.kind ?? 'practice']} · 已答 {task.answered} / {task.total}
          {task.deadline && ' · ' + localTime.format(new Date(task.deadline)) + ' 截止'}
          {!task.deadline && task.started_at && ' · ' + localTime.format(new Date(task.started_at)) + ' 开始'}
        </small>
      </span>
      <ChevronRight size={17} />
    </a>)}
  </section>
}
