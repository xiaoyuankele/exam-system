import { useEffect, useState } from 'react'
import { Check, ChevronRight, RotateCcw } from 'lucide-react'
import { ApiError, saveCheck, type KnowledgeCheck, type KnowledgeTopic } from '../api'
import { errorMessage } from '../useRead'
import { topicKey } from './topics'
import { QuickMath } from '../writing/QuickMath'

type Rating = KnowledgeCheck['rating']
const ratings = { again: '重学', hard: '较难', good: '记得', easy: '轻松' }
type Draft = { id: string, answer: string, compared: boolean, rating?: Rating }
const memory = new Map<string, Draft>()

function draftKey(item: KnowledgeTopic) {
  return 'exam.check:' + topicKey(item)
}

export function readDraft(item: KnowledgeTopic): Draft | undefined {
  const key = draftKey(item)
  if (memory.has(key)) return memory.get(key)
  try {
    const data = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (typeof data?.answer === 'string' && typeof data.id === 'string') return data
  } catch { /* The current page also retains the draft in memory. */ }
}

function keep(item: KnowledgeTopic, draft?: Draft) {
  const key = draftKey(item)
  if (draft) memory.set(key, draft)
  else memory.delete(key)
  try {
    if (draft) sessionStorage.setItem(key, JSON.stringify(draft))
    else sessionStorage.removeItem(key)
  } catch { /* Session storage is optional. */ }
}

function emptyDraft(): Draft {
  return { id: crypto.randomUUID(), answer: '', compared: false }
}

export function SelfCheck({ item, today, refresh, next }: {
  item: KnowledgeTopic, today: string, refresh: () => void, next?: () => void
}) {
  const [draft, setDraft] = useState(() => readDraft(item) ?? emptyDraft())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const record = item.history.find(check => check.id === draft.id)
  const saved = record && record.answer === draft.answer.trim() && record.rating === draft.rating ? record : undefined
  useEffect(() => {
    if (saved) keep(item)
  }, [saved, item])

  function update(value: Draft) {
    setError('')
    setSubmitted(false)
    setDraft(value)
    keep(item, value.answer ? value : undefined)
  }

  async function submit(rating: Rating) {
    if (busy || !draft.compared || !draft.answer.trim()) return
    setBusy(true)
    update({ ...draft, rating })
    try {
      await saveCheck(draft.id, { module: item.module, topic: item.topic, answer: draft.answer.trim(), rating })
      setSubmitted(true)
      refresh()
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) refresh()
      if (cause instanceof ApiError && cause.status === 422) update({ ...draft, rating: undefined, compared: false })
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  if (saved) return <section className="km-result" role="status">
    <h3><Check size={19} />已自评 · {ratings[saved.rating]}</h3>
    <p>下次复习　{saved.due_day}{saved.due_day <= today ? ' · 今天可以再试' : ' · 间隔 ' + saved.interval_days + ' 天'}</p>
    <div className="km-actions">
      <button className="secondary" onClick={() => update(emptyDraft())}><RotateCcw size={15} />再做一次</button>
      {next && <button className="primary" onClick={next}>下一个考点<ChevronRight size={17} /></button>}
    </div>
  </section>

  return <section className="km-check" aria-label="辨析自检">
    <h3 className="chapter-title">辨析自检</h3>
    <p className="km-question">{item.question || '用自己的话说说这个考点的适用条件，再举一个不适用的例子。'}</p>
    <label htmlFor="km-answer">我的回答</label>
      <textarea id="km-answer" value={draft.answer} rows={3} placeholder="先独立想一想，写下判断和理由。"
        readOnly={draft.compared} onChange={e => update({ ...draft, answer: e.target.value })}
        onKeyDown={e => {
          if (!draft.compared && draft.answer.trim() && (e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault()
            update({ ...draft, compared: true })
          }
        }} />
    {!draft.compared ? <div className="km-actions">
      <button className="primary" disabled={!draft.answer.trim()} onClick={() => update({ ...draft, compared: true })}>
        展开参考<ChevronRight size={16} />
      </button>
      <small>{draft.answer ? '切换考点会保留草稿' : '写下回答后再对照'}</small>
      <QuickMath field="km-answer"/>
    </div> : <>
      <div className="km-reference">
        <strong>{item.builtin ? '参考要点' : '本人笔记中的讲解或示例'}</strong>
        <p>{item.reference || '暂无参考。请核对自己的笔记，看看能否说清条件和例外。'}</p>
      </div>
      <p className="km-rating-caption">自评只安排复习，不计入独立新题成绩。</p>
      {!draft.rating ? <div className="km-ratings" role="group" aria-label="自评">
        {(Object.keys(ratings) as Rating[]).map(value =>
          <button key={value} className="secondary" onClick={() => submit(value)}>{ratings[value]}</button>)}
      </div> : busy ? <p role="status">正在保存自评…</p>
        : record ? <p role="alert">已保存的内容与本次草稿不一致，请在历史自检中核对。
            <button className="learn-link" onClick={() => update({ ...emptyDraft(), answer: draft.answer })}>保留回答重新自检</button></p>
        : submitted ? <p role="status">自评已提交，正在核对下次复习时间。<button className="learn-link" onClick={refresh}>刷新记录</button></p>
        : <div className="km-actions">
            <button className="secondary" onClick={() => submit(draft.rating!)}>重试保存自评</button>
            <small>尚未确认「{ratings[draft.rating]}」是否保存，重试会沿用本次编号。</small>
          </div>}
    </>}
    {error && !record && <p role="alert">{error}</p>}
  </section>
}

export function CheckHistory({ item }: { item: KnowledgeTopic }) {
  const checkId = new URLSearchParams(location.search).get('check')
  const found = item.history.some(check => check.id === checkId)
  useEffect(() => {
    if (!found) return
    const target = document.getElementById('matched-check')
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'center' })
  }, [found, checkId])
  if (!item.history.length) return null
  return <details className="km-history" open={found || undefined}>
    <summary>历史自检（{item.history.length}）</summary>
    {item.history.map(check => <article key={check.id} id={check.id === checkId ? 'matched-check' : undefined} tabIndex={-1}>
      <strong>{check.day} · {ratings[check.rating]}</strong>
      {check.question && <p>{check.question}</p>}
      <small>当时的回答</small><p>{check.answer}</p>
      {check.reference && <><small>当时的参考</small><p>{check.reference}</p></>}
      <small>间隔 {check.interval_days} 天 · 计划复习日 {check.due_day}</small>
    </article>)}
  </details>
}
