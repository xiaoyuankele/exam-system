import { useCallback, useEffect, useState } from 'react'
import { ChevronRight, History } from 'lucide-react'
import { getOpenTasks, setTaskHidden } from './api'
import { errorMessage, useRead } from './useRead'
import { kinds } from './performance'
import './exam.css'

const localTime = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

export function OpenPractices({ compact = false, showProgress = false }: { compact?: boolean, showProgress?: boolean }) {
  const load = useCallback((signal: AbortSignal) => getOpenTasks(signal, !compact), [compact])
  const { state, refresh, retry } = useRead(load)
  const [all, setAll] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function change(id: string, hidden: boolean) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await setTaskHidden(id, hidden)
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
      refresh()
    }
  }
  useEffect(() => {
    function resume(event: PageTransitionEvent) { if (event.persisted) refresh() }
    window.addEventListener('pageshow', resume)
    window.addEventListener('focus', refresh)
    return () => {
      window.removeEventListener('pageshow', resume)
      window.removeEventListener('focus', refresh)
    }
  }, [refresh])
  if (state.status === 'error') return <div className="panel open-practices">
    <p role="alert">未交练习读取失败。{errorMessage(state.error)}</p>
    <button className="secondary" onClick={retry}>重试读取练习</button>
  </div>
  if (state.status !== 'ready' || !state.data.tasks.length) return null
  const tasks = state.data.tasks.filter(t => !t.hidden || t.kind === 'mock')
  const hidden = state.data.tasks.filter(t => t.hidden && t.kind !== 'mock')
  if (compact && !tasks.length) return null
  const limit = compact ? 2 : 3
  return <section className="panel open-practices" aria-label="未交练习">
    <header><h2>{!showProgress && <History size={19} />}未交练习</h2>
      {showProgress && tasks.length <= limit && <span>{tasks.length} 份</span>}
      {tasks.length > limit && <button onClick={() => setAll(!all)} aria-expanded={all}>
        {all ? '收起' : '全部 ' + tasks.length + ' 份'}</button>}
    </header>
    {error && <p role="alert">{error}</p>}
    {tasks.slice(0, all ? tasks.length : limit).map(task => <div className="open-row" key={task.id}>
      <a href={'/practice/' + encodeURIComponent(task.id)}>
      <span><strong>{task.title}</strong>
        <small><span className={showProgress && (task.kind ?? 'practice') === 'practice' ? 'daily-sr' : undefined}>{kinds[task.kind ?? 'practice']} · </span>已答 {task.answered} / {task.total}
          {task.deadline && ' · ' + localTime.format(new Date(task.deadline)) + ' 截止'}
          {!task.deadline && task.started_at && ' · ' + localTime.format(new Date(task.started_at)) + ' 开始'}
        </small>
      </span>
      <ChevronRight size={17} />
      </a>
      {task.kind !== 'mock' && <button className="learn-link" disabled={busy} aria-label={'收起练习 ' + task.title}
        onClick={() => change(task.id, true)}>收起</button>}
      {showProgress && task.total > 0 && <progress aria-label={task.title + ' 作答进度'} max={task.total} value={task.answered} />}
    </div>)}
    {!compact && hidden.length > 0 && <details>
      <summary>已收起 · {hidden.length} 份</summary>
      <p>作答和原稿均已保留，恢复后可继续原练习。</p>
      {hidden.map(task => <div className="open-row" key={task.id}>
        <span>{task.title}<small>{kinds[task.kind]} · 已答 {task.answered} / {task.total}</small></span>
        <button className="learn-link" disabled={busy} aria-label={'恢复练习 ' + task.title}
          onClick={() => change(task.id, false)}>恢复</button>
      </div>)}
    </details>}
  </section>
}
