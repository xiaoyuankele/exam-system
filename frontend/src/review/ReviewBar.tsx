import { ArrowDownToLine, BookOpenCheck, ChevronRight, ListChecks, MessageSquareText } from 'lucide-react'
import type { ReviewItem, Task } from '../api'
import type { ReviewSession } from './useReview'
import { exportReview, questionLabel } from './markdown'
import './review.css'

const labels: Record<string, string> = {
  wrong: '答错', unanswered: '未答', guess: '猜答', assisted: '借助提示', changed: '改选',
  uncertain: '待定', excluded: '排除', repeat: '旧题重做',
  written: '已写',
}

export function signals(item: ReviewItem) {
  return item.signals.map(key => labels[key] ?? key).join(' · ')
}

export function ReviewBar({ session, task, jump }: {
  session: ReviewSession, task: Task, jump: (index: number) => void
}) {
  const { attempt, generate, pending, error, reload } = session
  if (!attempt) return null
  const { review, review_status: status } = attempt
  const running = status === 'running' || pending === 'local'
  const positions = new Map(task.questions.map((question, index) => [question.id, index]))
  const items = (review?.items ?? []).flatMap(item => {
    const index = positions.get(item.question_id)
    return index === undefined ? [] : [{ index, item }]
  })
  const first = items[0]
  const local = items.filter(({ item }) => item.ai_prompt)
  return <section className="panel review-bar" aria-label="复盘助手">
    {!review ? <div className="review-row">
      <div>
        <h2><BookOpenCheck size={19} />作答复盘</h2>
        <p>按题核对选答、改选和括注，找出先看哪道题。</p>
      </div>
      {attempt.written_total > 0 && <button className="secondary" onClick={() => exportReview(task, attempt)}>
        <ArrowDownToLine size={16} />导出作答</button>}
      <button className="secondary" disabled={Boolean(pending) || running} onClick={() => generate('rules')}>
        <ListChecks size={17} />{pending ? '正在整理…' : '生成规则复盘'}
      </button>
    </div> : <>
      <div className="review-row">
        <div>
          <h2><BookOpenCheck size={19} />规则复盘</h2>
          <p>{review.summary}</p>
        </div>
        <button className="secondary" onClick={() => exportReview(task, attempt)}><ArrowDownToLine size={16} />导出复盘</button>
      </div>
      {first && <div className="review-row review-priority">
        <button className="primary" onClick={() => jump(first.index)}>
          优先回看第 {first.index + 1} 题{first.item.signals.length ? ' · ' + signals(first.item).split(' · ')[0] : ''}<ChevronRight size={16} />
        </button>
        <select aria-label="跳到复盘题目" value="" onChange={e => jump(Number(e.target.value))}>
          <option value="" disabled>按优先级查题（{items.length}）</option>
          {items.map(({ item, index }) => <option key={item.question_id} value={index}>
            {questionLabel(task.questions[index], index)} {signals(item)}{item.ai_prompt ? ' · 本机追问' : ''}
          </option>)}
        </select>
      </div>}
      {attempt.max_score != null && <div className="review-local">
        {running ? <p role="status">本机正在筛选追问，可继续查看题目、填写订正。</p>
          : review.source === 'local' ? <>
            <span>本机从候选中精选了 {local.length} 道题的追问</span>
            {local.map(({ index }) => <button key={index} className="learn-link" onClick={() => jump(index)}>
              查看第 {index + 1} 题追问</button>)}
          </> : attempt.local_review_available ? <>
            <button className="secondary" disabled={Boolean(pending)} onClick={() => generate('local')}>
              <MessageSquareText size={16} />{status === 'failed' ? '重试本机追问' : '本机精选追问'}
            </button>
            <span>从最多 3 道代表题的候选追问中筛选。只读本次文字，不读取照片。</span>
          </> : <span>本机模型未就绪。仍可逐题订正、采纳建议和导出复盘。</span>}
      </div>}
    </>}
    {status === 'failed' && !pending && <p role="alert">{attempt.review_error || '本机追问暂未完成。'}</p>}
    {error && <p role="alert">{error} <button className="learn-link" onClick={reload}>重新读取复盘</button></p>}
  </section>
}
