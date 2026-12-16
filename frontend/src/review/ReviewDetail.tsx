import { useEffect, useState, type FormEvent } from 'react'
import { ArrowUpRight, CalendarPlus, PenLine } from 'lucide-react'
import {
  adoptReview, ApiError, correctReview, type QuestionResult, type ReviewCorrection, type ReviewItem,
} from '../api'
import { LearningDialog } from '../learning/RecordDialog'
import { conceptUrl, localDay } from '../learning/summary'
import { mapUrl } from '../knowledge/topics'
import { shiftDay } from '../studyTime'
import { errorMessage } from '../useRead'
import { signals } from './ReviewBar'
import type { ReviewSession } from './useReview'

type Props = {
  attemptId: string, item: ReviewItem, update: ReviewSession['update'], reload: ReviewSession['reload']
}

type Draft = ReviewCorrection & { sent?: ReviewCorrection }
const memory = new Map<string, Draft>()

function readDraft(key: string): Draft | undefined {
  if (memory.has(key)) return memory.get(key)
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (Number.isInteger(value?.version) && typeof value.cause === 'string' && typeof value.reflection === 'string') return value
  } catch { /* Restore the server's correction if tab storage is unavailable. */ }
}

function keepDraft(key: string, next?: Draft) {
  if (next) memory.set(key, next)
  else memory.delete(key)
  try {
    if (next) sessionStorage.setItem(key, JSON.stringify(next))
    else sessionStorage.removeItem(key)
  } catch { /* The same tab can still keep edits while navigating questions. */ }
}

// Only a matching sent snapshot can advance a newer draft to the acknowledged
// version. A different window's correction still requires explicit comparison.
function reconcile(draft: Draft | undefined, item: ReviewItem): Draft | undefined {
  const sent = draft?.sent
  if (!draft || !sent || sent.version !== draft.version || sent.version + 1 !== item.version
    || sent.cause !== item.cause || sent.reflection !== item.reflection) return draft
  if (draft.cause === item.cause && draft.reflection === item.reflection) return undefined
  return { cause: draft.cause, reflection: draft.reflection, version: item.version }
}

function acknowledge(key: string, item: ReviewItem) {
  const latest = readDraft(key)
  const resolved = reconcile(latest, item)
  if (resolved !== latest) keepDraft(key, resolved)
  return resolved
}

function Correction({ attemptId, item, update, reload }: Props) {
  const key = 'exam.correction:' + JSON.stringify([attemptId, item.question_id])
  const [draft, setDraft] = useState(() => readDraft(key))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [conflict, setConflict] = useState(false)
  const { cause, reflection, version } = draft ?? item
  const changed = cause !== item.cause || reflection !== item.reflection
  const stale = changed && (version !== item.version || conflict)

  useEffect(() => {
    setDraft(acknowledge(key, item))
  }, [key, item])

  function edit(next?: ReviewCorrection, sent = draft?.sent) {
    const current = next && { ...next, sent: next.version === sent?.version ? sent : undefined }
    keepDraft(key, current)
    setDraft(current)
    setSaved(false)
    setError('')
    setConflict(false)
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy || stale || !changed) return
    setBusy(true)
    const snapshot = { cause, reflection, version }
    edit(snapshot, snapshot)
    try {
      const confirmed = await correctReview(attemptId, item.question_id, snapshot)
      const latest = acknowledge(key, confirmed)
      update(confirmed)
      setDraft(latest)
      setSaved(!latest)
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        setConflict(true)
        await reload()
      }
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return <form className="review-edit" onSubmit={save}>
    <h4><PenLine size={16} />本人订正</h4>
    <label htmlFor="review-cause">我的错因</label>
    <input id="review-cause" placeholder="例如漏看了条件，可留空" value={cause} readOnly={busy || stale}
      onChange={e => edit({ cause: e.target.value, reflection, version })} />
    <label htmlFor="review-reflection">我的反思</label>
    <textarea id="review-reflection" rows={2} placeholder="我的判断依据是什么？下次怎样核对？" value={reflection}
      readOnly={busy || stale} onChange={e => edit({ cause, reflection: e.target.value, version })} />
    {stale && <div className="review-conflict">
      <p role="alert">订正已更新，已保留本页草稿。请先核对已保存的版本。</p>
      {version === item.version ? <button type="button" className="learn-link" onClick={reload}>读取最新订正</button>
        : <>
          <strong>已保存 · 第 {item.version} 版</strong>
          <p>{item.cause || '未填写错因'}</p><p>{item.reflection || '未填写反思'}</p>
          <button type="button" className="secondary" onClick={() => edit({ cause, reflection, version: item.version })}>保留草稿并基于新版修改</button>
          <button type="button" className="learn-link" onClick={() => edit()}>用新版替换草稿</button>
        </>}
    </div>}
    <div className="review-actions">
      <button className="secondary" disabled={busy || stale || !changed}>{busy ? '保存中…' : '保存订正'}</button>
      {saved && <span role="status">订正已保存。</span>}
      {changed && !busy && !stale && <button className="learn-link" type="button" onClick={() => edit()}>放弃修改</button>}
    </div>
    {!stale && error && <p role="alert">{error}</p>}
  </form>
}

function Adoption({ attemptId, item, label, update, reload, onClose }: Props & {
  label: string, onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    const day = String(data.get('day'))
    setBusy(true)
    try {
      const updated = await adoptReview(attemptId, item.question_id, {
        day, title: String(data.get('title')).trim(), minutes: Number(data.get('minutes')),
      })
      update(updated)
      onClose()
    } catch (cause) {
      setError(errorMessage(cause))
      if (cause instanceof ApiError && cause.status === 409) await reload()
      setBusy(false)
    }
  }
  return <LearningDialog title="采纳复盘建议" busy={busy} onClose={onClose}>
    <form onSubmit={submit}>
      <fieldset className="learn-form" disabled={busy || Boolean(item.plan_item_id)}>
        <p>{label}</p>
        <p>{item.suggestion}</p>
        <label>任务标题<input name="title" required defaultValue={'复盘 · ' + label} /></label>
        <div className="learn-pair">
          <label>复习日期<input name="day" type="date" required defaultValue={shiftDay(localDay(new Date().toISOString()), 1)} /></label>
          <label>预计分钟<input name="minutes" type="number" required min={1} max={1440} defaultValue={10} /></label>
        </div>
        <button className="primary">确认加入计划</button>
      </fieldset>
      {error && <p role="alert" className="learn-error">{error}</p>}
    </form>
  </LearningDialog>
}

export function ReviewDetail(props: Props & { label: string, result?: QuestionResult }) {
  const { item, label, result } = props
  const [adopting, setAdopting] = useState(false)
  const planState = item.plan_status === 'cancelled' ? '已取消' : item.plan_status === 'done' ? '已完成' : '已采纳'
  const topic = item.concept_id ? '/knowledge?concept=' + encodeURIComponent(item.concept_id)
    : result?.module && result.topic && ![result.module, result.topic].includes('未分类') ? mapUrl(result) : null
  return <section id="review-evidence" className="review-detail" aria-label="本题复盘" tabIndex={-1}>
    <div className="review-row"><h3>本题复盘</h3><span>{signals(item)}</span></div>
    <h4>定稿证据</h4>
    <ul>{item.evidence.map((text, i) => <li key={i}>{text}</li>)}</ul>
    <div className="review-prompt">
      <h4>规则追问</h4><p>{item.prompt}</p>
      {item.ai_prompt && <><h4>本机精选追问</h4><p>{item.ai_prompt}</p></>}
    </div>
    <Correction {...props} />
    <div className="review-step">
      <h4>下一步建议</h4>
      <p>{item.suggestion}</p>
      <div className="review-actions">
        {!item.plan_item_id ? <button className="primary" onClick={() => setAdopting(true)}>
          <CalendarPlus size={16} />采纳到计划</button>
          : item.plan_day ? <a href={'/plan?day=' + item.plan_day + '#item-' + item.plan_item_id}>
            {planState} · {item.plan_day} · 查看复习计划{item.plan_status === 'cancelled' && '并恢复任务'}<ArrowUpRight size={15} /></a>
          : <button className="learn-link" onClick={props.reload}>已采纳，重新读取计划日期</button>}
        {topic && <a href={topic}>去考点验证<ArrowUpRight size={15} /></a>}
        <a href={item.concept_id ? conceptUrl(item.concept_id) : '/learning?quick=1'}>
          {item.concept_id ? '查看概念笔记' : '去学习中心补笔记'}</a>
      </div>
    </div>
    {adopting && <Adoption {...props} label={label} onClose={() => setAdopting(false)} />}
  </section>
}
