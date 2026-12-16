import { useState } from 'react'
import { ArrowUpRight, BookCheck, Search } from 'lucide-react'
import { listAttempts } from './api'
import { MistakeBook } from './StatsView'
import { kinds } from './performance'
import { duration } from './studyTime'
import { localDay } from './learning/summary'
import { errorMessage, useRead } from './useRead'
import './review-history.css'

const submittedTime = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  hourCycle: 'h23',
})

function SubmissionTime({ timestamp }: { timestamp: string }) {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return <span>交卷时间未知</span>
  return <time dateTime={timestamp}>{submittedTime.format(date)} 交卷</time>
}

export function ReviewHistory() {
  const { state, retry } = useRead(listAttempts)
  const [query, setQuery] = useState('')
  const [day, setDay] = useState(() => new URLSearchParams(location.search).get('day') ?? '')
  const [mistakes, setMistakes] = useState(false)
  const [filter, setFilter] = useState('all')
  const attempts = state.status === 'ready' ? state.data.attempts : []
  const visible = attempts.filter(item => (!day || localDay(item.submitted_at) === day)
    && item.title.toLowerCase().includes(query.trim().toLowerCase())
    && (filter === 'all' || (filter === 'wrong' ? item.wrong_count > 0 : filter === 'pending' ? item.written_pending > 0
      : item.unanswered_count > 0 || item.written_count < item.written_total)))
  return (
    <section className="review-history" aria-labelledby="history-heading">
      {day && <p className="notice">正在回看 {day} 的交卷记录。<button className="learn-link" onClick={() => {
        setDay('')
        history.replaceState(null, '', '/review')
      }}>查看全部日期</button></p>}
      <header className="review-history-heading">
        <h1 id="history-heading">历次复盘</h1>
        {state.status === 'ready' && state.data.attempts.length > 0 && (
          <span>共 {state.data.attempts.length} 次交卷</span>
        )}
      </header>
      <div className="review-tabs">
        <button aria-pressed={!mistakes} onClick={() => setMistakes(false)}>交卷记录</button>
        <button aria-pressed={mistakes} onClick={() => setMistakes(true)}>错题本</button>
      </div>
      {mistakes ? <MistakeBook /> : <>
      {state.status === 'loading' && <p className="panel history-status" role="status">正在读取交卷记录…</p>}
      {state.status === 'error' && (
        <div className="panel history-status">
          <p role="alert">交卷记录读取失败。{errorMessage(state.error)}</p>
          <button className="secondary" onClick={retry}>重试</button>
        </div>
      )}
      {state.status === 'ready' && (state.data.attempts.length === 0
        ? <div className="panel history-status"><BookCheck size={30} /><h2>暂无交卷记录</h2><p>完成一次正式交卷后，可在这里回看答案和解析。</p>
            <a className="primary" href="/bank">去题库练习 <ArrowUpRight size={16} /></a></div>
        : <>
          <div className="history-tools">
            <label className="catalog-search"><Search size={18} /><input type="search" aria-label="搜索交卷记录"
              value={query} onChange={e => setQuery(e.target.value)} placeholder="按试卷或练习名称查找" /></label>
            <div className="review-filters" role="group" aria-label="筛选交卷记录">
              {Object.entries({ all: '全部', wrong: '有错题', missed: '有未答' }).map(([key,label]) =>
                <button key={key} aria-pressed={key === filter} onClick={() => setFilter(key)}>{label}</button>)}
              {attempts.some(a => a.written_total) && <button aria-pressed={filter === 'pending'} onClick={() => setFilter('pending')}>待自评</button>}
            </div>
          </div>
          {!visible.length && <p className="panel history-status">没有符合条件的交卷记录。</p>}
          <ol className="panel history-list" aria-label="交卷记录">
            {visible.map(attempt => (
              <li key={attempt.id}>
                <a className="history-record" href={'/practice/' + encodeURIComponent(attempt.task_id)} aria-label={attempt.title}>
                  <div className="history-info">
                    <h2>{attempt.title}</h2>
                    <div className="history-date">{kinds[attempt.kind ?? 'practice']} · <SubmissionTime timestamp={attempt.submitted_at} />
                      {attempt.kind === 'mock' && ' · 模考用时 ' + (attempt.duration_seconds == null ? '未知' : duration(attempt.duration_seconds))}
                    </div>
                    {attempt.max_score != null && <div className="history-counts">
                      <span>答对 {attempt.correct_count} 题</span>
                      <span>答错 {attempt.wrong_count} 题</span>
                      <span>未答 {attempt.unanswered_count} 题</span>
                    </div>}
                    {attempt.written_total > 0 && <div className="history-counts">
                      <span>主观题已写 {attempt.written_count} / {attempt.written_total} 题</span>
                      <span>待自评 {attempt.written_pending} 题</span>
                    </div>}
                  </div>
                  <div className="history-bar" aria-hidden>
                    <i style={{ flexGrow: attempt.max_score == null ? attempt.written_count : attempt.correct_count }} /><i style={{ flexGrow: attempt.wrong_count }} />
                    <i style={{ flexGrow: attempt.max_score == null ? attempt.written_total - attempt.written_count : attempt.unanswered_count }} />
                  </div>
                  <div className="history-score">
                    {attempt.max_score == null ? <span>查看定稿</span> : <>
                      <span>{attempt.written_total ? '客观题练习分' : '练习分'}</span>
                      <strong>{attempt.score}</strong> / {attempt.max_score} 分
                    </>}
                    <ArrowUpRight size={18} aria-hidden />
                  </div>
                </a>
              </li>
            ))}
          </ol>
        </>
      )}
      </>}
    </section>
  )
}
