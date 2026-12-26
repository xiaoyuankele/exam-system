import { useState } from 'react'
import { BatchTrash, TrashButton } from '../trash/Controls'
import { recordTarget } from '../trash/lifecycle'
import { confirmPracticeMode, linkQuestions, listBankQuestions, startConceptPractice, updateProgress } from '../api'
import type { LearningConcept, LearningProgress, PracticeMode } from '../api'
import { outcomeText } from '../AnswerComparison'
import { errorMessage, useRead } from '../useRead'
import { shiftDay } from '../studyTime'
import { EntryContent, LearningDialog } from './RecordDialog'
import { actions, localDay, modeNames, practiceUrl, sourceText } from './summary'
import { typeNames } from '../objective'
import { originalUrl } from '../capture/SourceLink'
import { networkUrl } from './tools'
import { locationText, materialUrl } from '../materials/format'

function LinkDialog({ topic, onClose, onSaved }: {
  topic: LearningConcept, onClose: () => void, onSaved: () => void
}) {
  const { state, retry } = useRead(listBankQuestions)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const linked = new Set(topic.links.map(link => link.question_id))
  const choices = state.status === 'ready' ? state.data.questions.filter(question =>
    !linked.has(question.id) && [question.paper, question.qid, question.stem, String(question.number)]
      .some(value => value.toLowerCase().includes(query.trim().toLowerCase()))) : []

  async function save() {
    setBusy(true)
    setError('')
    try {
      await linkQuestions(topic.id, selected)
      onSaved()
    } catch (cause) {
      setError(errorMessage(cause))
      setBusy(false)
    }
  }

  return <LearningDialog title="关联题目" busy={busy} onClose={onClose}>
    {state.status === 'loading' && <p role="status">正在读取题库…</p>}
    {state.status === 'error' && <><p role="alert">{errorMessage(state.error)}</p><button className="secondary" onClick={retry}>重试</button></>}
    {state.status === 'ready' && <>
      <p>选与「{topic.concept}」有关、还没看过解答的练习题。</p>
      <label>搜索题库<input type="search" value={query} placeholder="卷名、题号、题干或 qid" onChange={e => setQuery(e.target.value)} /></label>
      <div className="learn-choices">
        {choices.map(question => <label key={question.id} className="learn-check">
          <input type="checkbox" disabled={busy} checked={selected.includes(question.id)}
            onChange={event => setSelected(event.target.checked
              ? [...selected, question.id] : selected.filter(id => id !== question.id))} />
          <span><small>{question.paper} · 第 {question.number} 题 · {question.qid} · {typeNames[question.question_type ?? 'single']}</small>{question.stem}</span>
        </label>)}
        {!choices.length && <p>没有匹配的可选题目。<a href="/bank">前往题库</a></p>}
      </div>
      {error && <p role="alert" className="learn-error">{error}</p>}
      <div className="dialog-actions">
        <span>已选 {selected.length} 题</span>
        <button className="primary" disabled={busy || !selected.length} onClick={save}>确认关联</button>
      </div>
    </>}
  </LearningDialog>
}

const modes: PracticeMode[] = ['independent', 'assisted', 'guess']

export function PracticeModes({ practice, disabled, onChoose }: {
  practice: LearningConcept['practices'][number], disabled: boolean, onChoose: (mode: PracticeMode) => void
}) {
  if (!practice.attempt_id || practice.outcome === 'unanswered') return null
  if (practice.mode === 'repeat') return <p>旧题重做，单独记录。</p>
  return <div role="group" aria-label="确认作答方式" className="learn-modes">
    <p>{practice.mode === 'unknown' ? '这次是怎样答出来的？' : '作答方式'}</p>
    {modes.map(mode => <button className="secondary" key={mode} type="button"
      aria-pressed={practice.mode === mode} disabled={disabled} onClick={() => onChoose(mode)}>{modeNames[mode]}</button>)}
  </div>
}

export function ConceptDetail({ topic, today, selectedDay, onSaved, edit, setEdit }: {
  topic: LearningConcept, today: string, selectedDay: string, onSaved: (message: string) => void
  edit: LearningProgress | null, setEdit: (progress:LearningProgress|null)=>void
}) {
  const [linking, setLinking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const deferred = Boolean(topic.defer_until && topic.defer_until > today)
  const progress = edit ?? {
    reflection: topic.reflection, resolved: topic.resolved, defer_until: deferred ? topic.defer_until : null,
  }
  const openPractice = topic.practices.find(practice => !practice.attempt_id)
  const expandedDay = topic.records.some(record => record.day === selectedDay) ? selectedDay : topic.records[0]?.day
  const available = topic.links.some(link => link.question_id && link.question_type !== 'written' && !link.seen
    && !topic.practices.some(practice => practice.question_id === link.question_id))

  async function run(request: () => Promise<void>, message?: string) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await request()
      if (message) onSaved(message)
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  function start() {
    void run(async () => {
      const practice = await startConceptPractice(topic.id)
      window.location.assign(practiceUrl(practice.task_id, topic.id))
    })
  }

  return <>
    <a className="learn-back" href={selectedDay ? '/learning?day=' + selectedDay : '/learning'}>返回学习中心</a>
    <header className="learn-title">
      <div><h1>{topic.concept}</h1><p>{[topic.module, ...topic.aliases].join(' · ')}</p></div>
      {!edit && <a href={networkUrl(topic.id)}>知识网络与大纲出处</a>}
    </header>
    <section className="learn-next panel" aria-label="下一步建议">
      <div>
        <h2>{deferred ? '已推迟至 ' + topic.defer_until : actions[topic.suggestion.action].label}</h2>
        {!deferred && <p>{topic.suggestion.reason}</p>}
      </div>
      <div className="learn-actions">
        <button className="secondary" disabled={busy || Boolean(edit)}
          onClick={() => location.assign('/plan?day=' + today + '&concept=' + encodeURIComponent(topic.id))}>加入计划</button>
        {deferred && <button className="secondary" disabled={busy || Boolean(edit)} onClick={() =>
          run(() => updateProgress(topic.id, { reflection: topic.reflection, resolved: topic.resolved, defer_until: null }), '建议已恢复。')}>恢复建议</button>}
        <button className="secondary" disabled={busy || Boolean(edit)} onClick={() => setLinking(true)}>关联题目</button>
        {openPractice
          ? <button className="primary" disabled={busy || Boolean(edit)} onClick={start}>继续练习</button>
          : available && <button className="primary" disabled={busy || Boolean(edit)} onClick={start}>开始练习</button>}
      </div>
    </section>
    {edit && <p className="notice" role="status">你有未保存的修改。请先保存或取消，再进行其他操作。</p>}
    {error && <p role="alert" className="learn-error">{error}</p>}
    <div className="learn-columns">
      <section className="panel learn-panel learn-history" aria-labelledby="records-title">
        <h2 id="records-title" className="chapter-title">学习记录</h2>
        {!!topic.records.length && <BatchTrash disabled={busy || !!edit} choices={topic.records.map(r=>({target:recordTarget(r),title:r.concept,detail:sourceText(r)}))}/>}
        {topic.material_bookmarks?.map(ref => <a key={ref.id} className="learn-log"
          href={materialUrl(ref.material_id, ref.position)}>
          <small>回到课程 · {locationText(ref.kind, ref.position)}</small><strong>{ref.title}</strong>
          {ref.note && <span>{ref.note}</span>}
        </a>)}
        {topic.records.map(record => <details key={JSON.stringify([record.day, record.source_id, record.id])} open={record.day === expandedDay}>
          <summary>{sourceText(record)}</summary>
          <EntryContent entry={record} />
          <TrashButton disabled={busy || !!edit} target={recordTarget(record)}/>
          {record.source_missing ? <small>原始出处暂不可用</small> :
            originalUrl(record.source_id) && <a href={originalUrl(record.source_id)!}>回看速记原话与出处</a>}
        </details>)}
      </section>
      <div className="learn-side">
        <section className="panel learn-panel">
          <h2 className="chapter-title">我的理解</h2>
          <form className="learn-form" onSubmit={e => {
            e.preventDefault()
            void run(() => updateProgress(topic.id, progress), '学习进度已保存。')
          }}>
            <label>补充复述<textarea rows={3} value={progress.reflection} disabled={busy} placeholder="合上讲义，用自己的话说一遍。"
              onChange={e => setEdit({ ...progress, reflection: e.target.value })} /></label>
            <label className="learn-check"><input type="checkbox" disabled={busy} checked={progress.resolved}
              onChange={e => setEdit({ ...progress, resolved: e.target.checked })} />疑问已解决</label>
            <label>推迟到<input type="date" min={shiftDay(today, 1)} value={progress.defer_until ?? ''} disabled={busy}
              onChange={e => setEdit({ ...progress, defer_until: e.target.value || null })} /></label>
            <div className="learn-actions">
              <button className="primary" disabled={busy || !edit}>保存学习进度</button>
              {edit && <button type="button" className="learn-link" disabled={busy} onClick={() => setEdit(null)}>取消</button>}
            </div>
          </form>
        </section>
        <section className="panel learn-panel" id="linked-questions" tabIndex={-1}>
          <h2 className="chapter-title">关联题目</h2>
          {!topic.links.length && <p>待补题。可以从题库选择一道还没做过的题。</p>}
          {topic.links.map(link => <div className="learn-reference" key={JSON.stringify([link.paper, link.qid])}>
            <span>{link.paper} · {link.number == null ? link.qid : '第 ' + link.number + ' 题'}</span>
            {link.question_type === 'written' && link.question_id
              ? <a href={'/bank?question=' + encodeURIComponent(link.question_id)}>主观练笔 · 去题库</a>
              : <small>{!link.question_id ? '待关联' : link.seen ? '已见例题' : '已关联'}</small>}
          </div>)}
        </section>
      </div>
      {topic.practices.length > 0 && <section id="practices" tabIndex={-1} className="panel learn-panel learn-practices">
        <h2 className="chapter-title">练习与回看</h2>
        {topic.practices.map(practice => {
          const link = topic.links.find(item => item.question_id === practice.question_id)
          return <article key={practice.task_id}>
            <div className="learn-row">
              <strong>{practice.outcome ? outcomeText[practice.outcome] : '尚未交卷'}
                {practice.submitted_at && ' · ' + localDay(practice.submitted_at)}</strong>
              {practice.attempt_id ? <a href={practiceUrl(practice.task_id, topic.id)}>回看作答与括注</a>
                : <button className="learn-link" disabled={busy || Boolean(edit)} onClick={start}>接着作答</button>}
            </div>
            {link && <p>{link.paper} · {link.number == null ? link.qid : '第 ' + link.number + ' 题'}</p>}
            <PracticeModes practice={practice} disabled={busy || Boolean(edit)}
              onChoose={mode => run(() => confirmPracticeMode(practice.task_id, mode), '作答方式已保存。')} />
          </article>
        })}
      </section>}
    </div>
    {linking && <LinkDialog topic={topic} onClose={() => setLinking(false)} onSaved={() => onSaved('题目已关联。')} />}
  </>
}
