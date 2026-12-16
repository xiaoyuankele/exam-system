import { useEffect, useRef, useState, type FormEvent } from 'react'
import { FilePenLine, Images } from 'lucide-react'
import { ApiError, assessWritten, type AssessmentInput, type Question, type QuestionResult } from './api'
import { IllustratedText } from './QuestionContent'
import { useVersionDraft } from './review/useVersionDraft'
import type { ReviewSession } from './review/useReview'
import { writingLimit } from './objective'
import { errorMessage } from './useRead'
import './written.css'

const empty: AssessmentInput = { version: 0, score: null, reflection: '' }
export const wordCount = (text: string) => [...text.replace(/\s/g, '')].length

function TextArea({ label, value, hint, onChange, disabled }: {
  label: string, value: string, hint: string, onChange: (value: string) => void, disabled: boolean
}) {
  const composing = useRef(false)
  const [text, setText] = useState(value)
  const [overflow, setOverflow] = useState(false)
  useEffect(() => { if (!composing.current) setText(value) }, [value])
  function write(next: string) {
    if (!composing.current && [...next].length > writingLimit) {
      setText(value)
      setOverflow(true)
      return
    }
    setText(next)
    if (!composing.current) {
      setOverflow(false)
      onChange(next)
    }
  }
  return <>
    <textarea aria-label={label} value={text} placeholder={hint} readOnly={disabled}
      onCompositionStart={() => { composing.current = true }}
      onCompositionEnd={event => { composing.current = false; write(event.currentTarget.value) }}
      onChange={event => write(event.target.value)} />
    {overflow && <p role="alert">最多保存 20000 个字符，已保留输入前的内容。请缩短后再试。</p>}
  </>
}

export function WrittenEditor({ question, value, disabled, onChange, paper, saving }: {
  question: Question, value: string, disabled: boolean, onChange: (value: string | null) => void, paper: boolean, saving: boolean
}) {
  const count = wordCount(value)
  const limit = question.word_limit
  return <section className="written written-editor" aria-label="主观题作答">
    <header><h3><FilePenLine size={18} />作答正文</h3>
      <span>{question.self_max_score != null ? '自评满分 ' + question.self_max_score + ' 分' : '自主练笔'}</span>
    </header>
    <TextArea label="作答正文" value={value} hint="按材料要点分段作答，回车换行。" disabled={disabled}
      onChange={text => onChange(text.trim() ? text : null)} />
    <div className="word-count">
      <span>{saving ? '正在保存…' : '自动保存草稿'}</span>
      <strong>已写 {count} 字{limit ? ' · 建议 ' + limit + ' 字以内' : ''}</strong>
    </div>
    {limit && count > limit && <p className="over-limit">超出建议 {count - limit} 字，正文会完整保留。</p>}
    {paper && <p>{value ? '同时附有纸面作答。' : '仅有纸面作答，交卷时保留关联原图。'}</p>}
  </section>
}

function SelfAssessment({ result, session, hasAnswer, maximum }: {
  result: QuestionResult, session: ReviewSession, hasAnswer: boolean, maximum?: number | null
}) {
  const prior = result.self_assessment
  const base = prior ?? empty
  const id = session.attempt!.id
  const key = 'exam.assessment:' + JSON.stringify([id, result.question_id])
  const { draft, change, confirm } = useVersionDraft<AssessmentInput>(key, base)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const canScore = hasAnswer && maximum != null
  const { reflection, version } = draft ?? base
  const score = canScore ? (draft ?? base).score : null
  const changed = score !== base.score || reflection !== base.reflection
  const stale = changed && (base.version !== version || conflict)
  const invalid = score == null ? !reflection.trim() : score < 0 || score > maximum!
  function edit(next?: AssessmentInput) {
    change(next)
    setConflict(false)
    setError('')
  }
  async function save(event: FormEvent) {
    event.preventDefault()
    if (!changed || busy || stale || invalid) return
    const snapshot = { score, reflection, version }
    change(snapshot, snapshot)
    setBusy(true)
    setError('')
    try {
      const saved = await assessWritten(id, result.question_id, snapshot)
      confirm(saved)
      session.assess(result.question_id, saved)
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        setConflict(true)
        await session.reload()
      }
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }
  return <form className="written-assess" onSubmit={save}>
    <header><h3>本人自评</h3>
      {prior ? <span>已自评 · {new Date(prior.assessed_at).toLocaleString('zh-CN', { hour12: false })} · 第 {prior.version} 版</span>
        : <span>{hasAnswer ? '待自评' : '未写'}</span>}
    </header>
    {canScore ? <label>我的自评分
      <input type="number" min={0} max={maximum} step="any" inputMode="decimal" placeholder="选填"
        readOnly={busy || stale} value={score ?? ''} onChange={e =>
          edit({ score: e.target.value === '' ? null : e.target.valueAsNumber, reflection, version })} />
      / {maximum} 分</label> : <p>{hasAnswer ? '此题未设置分值' : '没有正文或纸面作答'}，可填写反思。</p>}
    <TextArea label="自评反思" hint="自评反思 · 哪些要点有材料依据？还可以怎样改写？" value={reflection}
      disabled={busy || stale} onChange={text => edit({ score, reflection: text, version })} />
    {stale && <div className="review-conflict">
      <p role="alert">本题自评已更新，已保留本页手稿，请先核对。</p>
      {!prior || prior.version === version ? <button type="button" className="learn-link" onClick={session.reload}>重新读取自评</button>
        : <>
          <strong>已保存 · 第 {prior.version} 版 · {prior.score == null ? '未打分' : prior.score + ' 分'}</strong>
          <p>{prior.reflection || '未填写反思'}</p>
          <button type="button" className="secondary" onClick={() => edit({ score, reflection, version: prior.version })}>保留手稿并基于新版修改</button>
          <button type="button" className="learn-link" onClick={() => edit()}>用新版替换手稿</button>
        </>}
    </div>}
    {error && !stale && <p role="alert">{error}</p>}
    <div className="review-actions">
      <button className="primary" disabled={busy || !changed || invalid || stale}>{busy ? '保存中…' : '保存自评'}</button>
      {changed && !stale && <button className="learn-link" disabled={busy} type="button" onClick={() => edit()}>放弃修改</button>}
      <small>自评与原文分别保存，不计入客观题得分。</small>
    </div>
  </form>
}

export function WrittenResult({ question, result, session, value, viewPhoto }: {
  question: Question, result?: QuestionResult, session: ReviewSession, value: string, viewPhoto: (id?: string) => void
}) {
  const pages = result?.paper_page_ids ?? []
  const paper = Boolean(result?.has_paper_answer || pages.length)
  const hasAnswer = Boolean(value.trim()) || paper
  const original = value.trim() ? value : paper ? '仅有纸面作答，未录入正文。' : '未写'
  return <section className="written written-result" aria-label="主观题对照">
    <header><h3>我的定稿</h3><span>{value.trim() && '已写 ' + wordCount(value) + ' 字'}</span></header>
    <p className="written-original" tabIndex={value.length > 450 ? 0 : undefined}>{original}</p>
    {paper && <div className="review-actions">
      {(pages.length ? pages : [undefined]).map((id, i) => <button className="secondary" key={id ?? 'photo'}
        onClick={() => viewPhoto(id)}><Images size={16} />查看关联原图 {i + 1}</button>)}
    </div>}
    {result && <>
      <div className="written-reference">
        <h3>参考答案</h3>
        <p>{result.reference_answer || '未提供参考答案，可结合题干和材料自主核对。'}</p>
        {(result.explanation || result.explanation_images?.length > 0) && <>
          <h3>分点依据</h3>
          <p><IllustratedText text={result.explanation} images={result.explanation_images} /></p>
        </>}
      </div>
      <SelfAssessment result={result} session={session} hasAnswer={hasAnswer}
        maximum={result.self_max_score ?? question.self_max_score} />
    </>}
  </section>
}
