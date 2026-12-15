import { listAttempts } from './api'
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
  return (
    <section className="review-history" aria-labelledby="history-heading">
      <header className="review-history-heading">
        <h1 id="history-heading">历次复盘</h1>
        {state.status === 'ready' && state.data.attempts.length > 0 && (
          <span>共 {state.data.attempts.length} 次交卷</span>
        )}
      </header>
      {state.status === 'loading' && <p className="panel history-status" role="status">正在读取交卷记录…</p>}
      {state.status === 'error' && (
        <div className="panel history-status">
          <p role="alert">交卷记录读取失败。{errorMessage(state.error)}</p>
          <button className="secondary" onClick={retry}>重试</button>
        </div>
      )}
      {state.status === 'ready' && (state.data.attempts.length === 0
        ? <div className="panel history-status"><h2>暂无交卷记录</h2><p>完成一次正式交卷后，可在这里回看答案和解析。</p></div>
        : <ol className="panel history-list" aria-label="交卷记录">
            {state.data.attempts.map(attempt => (
              <li key={attempt.id}>
                <a className="history-record" href={'/practice/' + encodeURIComponent(attempt.task_id)} aria-label={attempt.title}>
                  <div className="history-info">
                    <h2>{attempt.title}</h2>
                    <div className="history-date"><SubmissionTime timestamp={attempt.submitted_at} /></div>
                    <div className="history-counts">
                      <span>答对 {attempt.correct_count} 题</span>
                      <span>答错 {attempt.wrong_count} 题</span>
                      <span>未答 {attempt.unanswered_count} 题</span>
                    </div>
                  </div>
                  <div className="history-score">
                    <span>得分</span>
                    <strong>{attempt.score}</strong> / {attempt.max_score} 分
                    <span className="arrow" aria-hidden="true" />
                  </div>
                </a>
              </li>
            ))}
          </ol>
      )}
    </section>
  )
}
