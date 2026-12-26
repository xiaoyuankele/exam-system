import { lazy, Suspense, useEffect, useState } from 'react'
import { inboxUrl, useCapture } from '../capture/CaptureProvider'
import { getLearning, type LearningConcept, type LearningProgress } from '../api'
import { errorMessage, useRead } from '../useRead'
import { shiftDay } from '../studyTime'
import { CalendarPlus, FileDown, FileInput, PenLine } from 'lucide-react'
import { outcomeText } from '../AnswerComparison'
import { ConceptDetail } from './ConceptDetail'
import { RecordDialog } from './RecordDialog'
import { ReportDialog } from './ReportDialog'
import { actions, conceptUrl, localDay, logSummary, modeNames, practiceUrl, searchable, statistics, tomorrowPlan } from './summary'
import './chapter.css'
import './learning.css'
import { LearningTools } from './tools'
import { BatchTrash, TrashButton } from '../trash/Controls'
import { binUrl, recordTarget, useTrashChanges } from '../trash/lifecycle'

const TrashPage = lazy(() => import('../trash/TrashPage'))
const CaptureInbox = lazy(() => import('../capture/CaptureInbox'))
const Scratch = lazy(() => import('../scratch/Scratch'))
const Outlines = lazy(() => import('./Outlines'))
const Network = lazy(() => import('./Network'))
const Strategy = lazy(() => import('./Strategy'))

function ConceptIndex({ topics, today }: { topics: LearningConcept[], today: string }) {
  const [module, setModule] = useState('')
  const [query, setQuery] = useState('')
  const matches = topics.filter(topic => (!module || module === topic.module) && searchable(topic, query))
  return <section className="panel learn-panel concept-index" aria-labelledby="concept-index">
    <div className="learn-row">
      <h2 id="concept-index" className="chapter-title">概念索引</h2>
      <div className="learn-actions">
        <select aria-label="筛选模块" value={module} onChange={e => setModule(e.target.value)}>
          <option value="">全部模块</option>
          {Array.from(new Set(topics.map(topic => topic.module)), name => <option key={name}>{name}</option>)}
        </select>
        <input type="search" aria-label="搜索概念" placeholder="搜索概念、别名或笔记" value={query} onChange={e => setQuery(e.target.value)} />
      </div>
    </div>
    {!matches.length && <p>没有匹配的概念，请试试其他关键词或模块。</p>}
    {matches.map(topic => <a className="concept-row" key={topic.id} href={conceptUrl(topic.id)}>
      <span><strong>{topic.concept}</strong><small>{topic.module} · {topic.records.length} 条记录</small></span>
      <span>{topic.defer_until && topic.defer_until > today ? '推迟至 ' + topic.defer_until : actions[topic.suggestion.action].label}</span>
    </a>)}
  </section>
}

function Tomorrow({ topics, today }: { topics: LearningConcept[], today: string }) {
  const [minutes, setMinutes] = useState('15')
  const budget = Number(minutes)
  const plan = tomorrowPlan(topics, today, budget)
  return <section className="panel learn-panel tomorrow" aria-labelledby="tomorrow">
    <div className="learn-row">
      <h2 id="tomorrow" className="chapter-title">明日建议</h2>
      <label>可用 <input type="number" aria-label="明日可用分钟" min="0" max="1440" value={minutes}
        onChange={event => setMinutes(event.target.value)} /> 分钟</label>
    </div>
    {!Number.isInteger(budget) || budget < 0 || budget > 1440
      ? <p>请填写 0 至 1440 之间的整数。</p>
      : !plan.length ? <p>当前时间内暂无可安排的建议。</p>
      : plan.map(topic => {
        const action = actions[topic.suggestion.action]
        return <div key={topic.id} className="suggestion-row">
          <a href={conceptUrl(topic.id)}>
            <small>{action.label} · 约 {action.minutes} 分钟</small>
            <strong>{topic.concept}</strong>
            <span>{topic.suggestion.reason}</span>
          </a>
          <button className="adopt-suggestion" onClick={() =>
            location.assign('/plan?day=' + shiftDay(today, 1) + '&concept=' + encodeURIComponent(topic.id))}>
            <CalendarPlus size={16} />加入明日计划</button>
        </div>
      })}
  </section>
}

export function LearningCenter() {
  const params = new URLSearchParams(location.search)
  const view = params.get('view')
  if (view === 'trash') return <Suspense fallback={<p role="status">正在打开回收站…</p>}><TrashPage /></Suspense>
  if (view === 'scratch' || view === 'outlines' || view === 'network' || view === 'strategy') return <div className="learning">
    <LearningTools view={view} />
    <Suspense fallback={<p role="status">正在读取学习工具…</p>}>
      {view === 'scratch' ? <Scratch /> : view === 'outlines' ? <Outlines /> : view === 'network' ? <Network /> : <Strategy />}
    </Suspense>
  </div>
  if (params.get('view') === 'captures' || params.get('capture')) {
    return <Suspense fallback={<p role="status">正在打开速记收件箱…</p>}><CaptureInbox /></Suspense>
  }
  return <LearningLog />
}

function LearningLog() {
  const { state, retry, refresh } = useRead(getLearning)
  useTrashChanges(({items})=>{if(items.some(t=>['material','record','capture'].includes(t.kind))) refresh()})
  const params = new URLSearchParams(window.location.search)
  const conceptId = params.get('concept')
  // A different tab can remove the last record, temporarily hiding the
  // entire concept. Its unsaved reflection belongs to this page.
  const [edit,setEdit]=useState<LearningProgress|null>(null)
  const [picked, setPicked] = useState(() => {
    const value = params.get('day') ?? ''
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) ? value : ''
  })
  const [dialog, setDialog] = useState<'quick' | 'import' | 'report' | null>(null)
  const [notice, setNotice] = useState('')
  const openCapture = useCapture(() => {
    if (state.status !== 'ready') return
    const concept = state.data.concepts.find(topic => topic.id === conceptId)
    if (concept) return { day: state.data.today, context: { kind: 'knowledge', module: concept.module, concept: concept.concept,
      concept_id: concept.id }, label: concept.module + ' · ' + concept.concept }
    return { day: picked || state.data.today, context: { kind: 'manual' }, detail: () => setDialog('quick') }
  })
  useEffect(() => {
    if (state.status === 'ready' && new URLSearchParams(location.search).get('quick') === '1') {
      history.replaceState(null, '', '/learning')
      openCapture()
    }
  }, [state, openCapture])
  function closeDialog() {
    setDialog(null)
    if (params.has('quick')) window.history.replaceState(null, '', '/learning')
  }
  useEffect(() => {
    if (state.status === 'ready' && window.location.hash === '#practices') {
      const target = document.getElementById('practices') ?? document.getElementById('linked-questions')
      target?.focus({preventScroll:true})
      target?.scrollIntoView()
    }
  }, [state])
  useEffect(() => {
    function restore(event: PageTransitionEvent) {
      if (event.persisted) retry()
    }
    window.addEventListener('pageshow', restore)
    return () => window.removeEventListener('pageshow', restore)
  }, [retry])

  function saved(message: string) {
    setEdit(null)
    closeDialog()
    setNotice(message)
    retry()
  }

  function selectDay(day: string) {
    if (!day) return
    setPicked(day)
    window.history.replaceState(null, '', '/learning?day=' + encodeURIComponent(day))
  }

  if (state.status === 'loading') return <p role="status">正在读取学习记录…</p>
  if (state.status === 'error') return <section className="panel learn-panel">
    <p role="alert">{notice}学习记录读取失败。{errorMessage(state.error)}</p>
    <button className="secondary" onClick={retry}>重试读取</button>
  </section>

  const { today, concepts } = state.data
  const day = picked || today
  const active = concepts.find(topic => topic.id === conceptId)
  if (conceptId) return <div className="learning">
    {notice && <p className="notice" role="status">{notice}</p>}
    {active ? <ConceptDetail topic={active} today={today} selectedDay={picked} onSaved={saved} edit={edit} setEdit={setEdit}/>
      : <section className="panel learn-panel">
          <p role="alert">找不到这个概念。<a href="/learning">返回学习中心</a> · <a href={binUrl} target="_blank" rel="noreferrer">查看回收站</a></p>
          {edit && <p>本页保留了未保存的修改，恢复后可继续核对。{edit.reflection}</p>}
        </section>}
  </div>

  const all = concepts.flatMap(topic => topic.records.map(record => ({ topic, record })))
  const submissions = concepts.flatMap(topic => topic.practices.flatMap(practice =>
    practice.attempt_id && practice.submitted_at && practice.outcome
      ? [{ topic, practice, day: localDay(practice.submitted_at), outcome: practice.outcome }] : []))
  const dates = Array.from(new Set([...all.map(item => item.record.day), ...submissions.map(item => item.day)])).sort().reverse()
  const daily = all.filter(item => item.record.day === day)
  const completed = submissions.filter(item => item.day === day)
  const stats = statistics(concepts)
  return <div className="learning">
    <header className="learn-title chapter-heading chapter-bamboo">
      <h1>学习中心</h1>
      <div className="learn-actions">
        {concepts.length > 0 && <button className="learn-link" aria-label="导出 Markdown" onClick={() => setDialog('report')}>
          <FileDown size={16} /><span>导出<span className="export-format"> Markdown</span></span>
        </button>}
        <button className="secondary" onClick={() => setDialog('import')}><FileInput size={17} />导入归档</button>
        <button className="primary" data-capture onClick={() => openCapture()}><PenLine size={17} />写速记</button>
      </div>
    </header>
    <div className="capture-entry">
      <a href={inboxUrl}>速记收件箱</a>
      <span>先记一句原话，之后再整理。</span>
      <button className="learn-link" onClick={() => setDialog('quick')}>详细录入</button>
      <a href={binUrl}>回收站</a>
    </div>
    <LearningTools />
    {notice && <p className="notice" role="status">{notice}</p>}
    {!concepts.length ? <section className="panel learn-panel learn-welcome">
      <h2>从一个没想通的问题开始</h2>
      <p>比如「为什么增长率要除以上期？」用速记留下原话，学完再补上自己的解释。</p>
      <p>已有整理好的学习对话？点「导入归档」预览，确认后就能按日期和概念回看。</p>
    </section> : <>
      <dl className="learn-stats" aria-label="累计学习情况">
        <div><dt>接触概念</dt><dd>{stats.encountered}</dd></div>
        <div><dt>已复述</dt><dd>{stats.retold}</dd></div>
        <div><dt>待验证</dt><dd>{stats.pending}</dd></div>
        <div><dt>独立新题答对</dt><dd>{stats.correct} / {stats.total}</dd></div>
      </dl>
      <p className="learn-stats-note">累计统计。待验证指还没有独立答对新题的概念。独立新题按本人确认的首次作答计算。</p>
      <div className="learn-columns">
        <section className="panel learn-panel" aria-labelledby="daily-log">
          <div className="learn-row">
            <h2 id="daily-log" className="chapter-title">学习日志</h2>
            <input aria-label="学习日期" type="date" value={day} onChange={e => selectDay(e.target.value)} />
          </div>
          <div className="log-days">
            <button className="learn-link" disabled={day === today} onClick={() => selectDay(today)}>今天</button>
            {dates.filter(value => value !== today).slice(0, 4).map(value =>
              <button key={value} className="learn-link" disabled={day === value} onClick={() => selectDay(value)}>{value}</button>)}
          </div>
          {!daily.length && !completed.length && <p>这天还没有学习记录。可以写一条速记，或选择其他日期回看。</p>}
          {completed.length > 0 && <p>学习记录 {daily.length} 条 · 概念练习 {completed.length} 次</p>}
          {!!daily.length && <BatchTrash choices={daily.map(({record:r})=>({target:recordTarget(r),title:r.concept,detail:r.module+' · '+r.source+' · '+logSummary(r)}))}/>}
          {daily.map(({ topic, record }) => <div className="trash-pair" key={JSON.stringify([record.source_id, record.id])}>
            <a className="learn-log" href={conceptUrl(topic.id) + '&day=' + day}>
            <small>{record.module} · {record.source}{record.location && ' · ' + record.location}</small>
            <strong>{record.concept}</strong>
            <span>{logSummary(record)}</span>
            </a>
            <TrashButton compact target={recordTarget(record)}/>
          </div>)}
          {completed.map(({ topic, practice, outcome }) => <div className="learn-log" key={practice.task_id}>
            <small>概念练习 · {topic.module}</small>
            <a href={conceptUrl(topic.id) + '&day=' + day + '#practices'}><strong>{topic.concept}</strong></a>
            <div className="learn-row">
              <span>{outcomeText[outcome]} · {modeNames[practice.mode]}</span>
              <a href={practiceUrl(practice.task_id, topic.id)}>回看作答与括注</a>
            </div>
          </div>)}
        </section>
        <Tomorrow topics={concepts} today={today} />
      </div>
      <ConceptIndex topics={concepts} today={today} />
    </>}
    {(dialog === 'quick' || dialog === 'import') && <RecordDialog quick={dialog === 'quick'} day={day}
      onClose={closeDialog} onSaved={(date, message) => { saved(message); selectDay(date) }} />}
    {dialog === 'report' && <ReportDialog topics={concepts} day={day} today={today} onClose={() => setDialog(null)} />}
  </div>
}
