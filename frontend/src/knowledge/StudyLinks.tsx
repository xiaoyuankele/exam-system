import { useCallback, useEffect, useState } from 'react'
import { ArrowUpRight, CalendarPlus, CirclePlay, NotebookPen, RotateCcw } from 'lucide-react'
import {
  ApiError, confirmPracticeMode, getLearning, getPlan, practiceKnowledge, scheduleKnowledge,
  type KnowledgeTopic, type PracticeMode,
} from '../api'
import { PracticeModes } from '../learning/ConceptDetail'
import { conceptUrl, localDay, practiceUrl } from '../learning/summary'
import { outcomeText } from '../AnswerComparison'
import { locationText, materialUrl } from '../materials/format'
import { errorMessage, useRead } from '../useRead'
import { shiftDay } from '../studyTime'

function taskLink(item: KnowledgeTopic, taskId: string, concept: string) {
  return practiceUrl(taskId, concept) + '&' + new URLSearchParams({ module: item.module, topic: item.topic })
}

export function PracticeEvidence({ item, refresh, task }: { item: KnowledgeTopic, refresh: () => void, task?: string | null }) {
  const { state, refresh: readAgain, retry } = useRead(getLearning)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (state.status === 'error') return <p role="alert">练习记录读取失败。<button className="learn-link" onClick={retry}>重试读取</button></p>
  if (state.status === 'loading') return null
  const attempts = state.data.concepts.filter(c => item.concept_ids.includes(c.id))
    .flatMap(c => c.practices.filter(p => p.attempt_id).map(p => ({ conceptId: c.id, practice: p })))
    .sort((a,b) => (b.practice.submitted_at || '').localeCompare(a.practice.submitted_at || ''))
  const current = task ? attempts.find(a => a.practice.task_id === task) : attempts[0]
  if (!current) return null
  const { practice, conceptId } = current

  async function choose(mode: PracticeMode) {
    setBusy(true)
    setError('')
    try {
      await confirmPracticeMode(practice.task_id, mode)
      readAgain()
      refresh()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return <section className="km-attempt">
    <div className="km-row">
      <strong>{task ? '本次练习' : '最近练习'} · {practice.outcome && outcomeText[practice.outcome]}
        {practice.submitted_at && ' · ' + localDay(practice.submitted_at)}</strong>
      <a href={taskLink(item, practice.task_id, conceptId)}>回看作答与括注</a>
    </div>
    <PracticeModes practice={practice} disabled={busy} onChoose={choose} />
    {error && <p role="alert">{error}</p>}
  </section>
}

export function PracticeLink({ item }: { item: KnowledgeTopic }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [missing, setMissing] = useState(false)
  useEffect(() => {
    function restore() { setBusy(false) }
    window.addEventListener('pageshow', restore)
    return () => window.removeEventListener('pageshow', restore)
  }, [])
  async function start() {
    setBusy(true)
    setError('')
    try {
      const result = await practiceKnowledge(item)
      location.assign(taskLink(item, result.task_id, result.concept_id))
    } catch (cause) {
      setError(errorMessage(cause))
      setMissing(cause instanceof ApiError && cause.status === 409)
      setBusy(false)
    }
  }
  const bank = new URLSearchParams({ module: item.module, category: item.category, topic: item.topic })
  const open = Boolean(item.open_task_id)
  return <section className="km-practice" aria-label="新题验证">
    <div className="km-row">
      <div><h3 className="chapter-title">新题验证</h3>
        <p>独立新题答对 {item.correct} / {item.attempted} 道
          {!missing && item.available > 0 ? <small>可用新题 {item.available} 道</small>
            : !open && !error && <small>暂无新题</small>}
        </p></div>
      {!missing && (open || item.available > 0)
        ? <button className="secondary" disabled={busy} onClick={start}>
            <CirclePlay size={17} />{open ? '继续练习' : '开始新题练习'}</button>
        : <a href={'/bank?' + bank}>去题库补充新题 <ArrowUpRight size={16} /></a>}
    </div>
    {error && <p role="alert">{error}</p>}
    {(item.wrong + item.unanswered + item.guess + item.assisted > 0) && <p className="km-past">
      历史累计　答错 {item.wrong} 次 · 未答 {item.unanswered} 次 · 猜答 {item.guess} 次 · 借助提示 {item.assisted} 次</p>}
  </section>
}

export function Sources({ item }: { item: KnowledgeTopic }) {
  if (!item.material_bookmarks.length && !item.concept_ids.length) return null
  return <section className="km-sources">
    <h3 className="chapter-title">关联学习记录</h3>
    {item.concept_ids.map((id, i) => <a key={id} href={conceptUrl(id)}><NotebookPen size={16} />
      原笔记与概念练习{item.concept_ids.length > 1 && ' ' + (i + 1)}</a>)}
    {item.material_bookmarks.map(ref => <a key={ref.id} href={materialUrl(ref.material_id, ref.position)}>
      <RotateCcw size={16} />{ref.title} · {locationText(ref.kind, ref.position)}</a>)}
  </section>
}

export function Tomorrow({ item, today }: { item: KnowledgeTopic, today: string }) {
  const day = shiftDay(today, 1)
  const load = useCallback((signal: AbortSignal) => getPlan(day, signal), [day])
  const { state, refresh } = useRead(load)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const added = state.status === 'ready' && state.data.items.some(plan => plan.day === day && plan.status !== 'cancelled'
    && plan.review_module === item.module && plan.review_topic === item.topic)
  useEffect(() => {
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [refresh])
  async function adopt() {
    setBusy(true)
    setError('')
    try {
      await scheduleKnowledge({ day, module: item.module, topic: item.topic })
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      refresh()
      setBusy(false)
    }
  }
  return <section className="km-tomorrow" aria-label="明日安排">
    <div className="km-row">
      <div><h3 className="chapter-title">明日安排</h3>
        <small>{day.slice(5).replace('-', ' 月 ')} 日 · {added ? '已安排这项复习' : '复习此考点，预计 10 分钟'}</small></div>
      {added ? <a href={'/plan?day=' + day}>查看明日计划 <ArrowUpRight size={16} /></a>
        : <button className="secondary" disabled={busy} onClick={adopt}><CalendarPlus size={16} />加入明日计划</button>}
    </div>
    {error && !added && <p role="alert">{error}</p>}
  </section>
}
