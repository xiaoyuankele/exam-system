import { lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  ArrowRight, CalendarDays, ChartNoAxesCombined, ChevronDown, ChevronLeft, ChevronRight, Clock3, Compass, CornerDownRight,
  FilePenLine, ListChecks, NotebookPen, Pause, Pencil, Play, Plus, RotateCcw, Square, Target,
} from 'lucide-react'
import {
  ApiError, getLearning, getPlan, getStudyTime, getToday, saveItem,
  type LearningConcept, type PlanItem, type PlanWeek, type TimerCommand,
} from '../api'
import { conceptUrl, weekOf } from '../learning/summary'
import { TimerClock, useTimerCommands } from '../StudyTimer'
import { OpenPractices } from '../OpenPractices'
import { RecentCourse } from '../materials/Library'
import { DueSummary } from '../knowledge/DueSummary'
import { mapUrl } from '../knowledge/topics'
import { useCapture, type CaptureSource } from '../capture/CaptureProvider'
import { activityLabels, ActivitySelect } from '../TimeForms'
import { shiftDay, duration } from '../studyTime'
import { errorMessage, useRead } from '../useRead'
import { itemInput, PlanEditor, type Editor } from './PlanEditor'
import './plan.css'
import './daily.css'
import './mountain-week.css'

const desktop = window.matchMedia('(min-width: 941px)')
const MountainWeek = lazy(() => import('./MountainWeek'))
function watchDesktop(update: () => void) {
  desktop.addEventListener('change', update)
  return () => desktop.removeEventListener('change', update)
}

const dateLabel = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'UTC', month: 'long', day: 'numeric', weekday: 'long',
})
const weekday = ['一', '二', '三', '四', '五', '六', '日']

function WeekStrip({ week, selected, choose, home }: {
  week: PlanWeek, selected: string, choose: (day: string) => void, home: boolean
}) {
  const monday = week.week_start
  return <div className="week-strip">
    <div className="plan-heading">
      <h2>{home ? '本周安排' : '每周安排'}</h2>
      {home ? <a href={'/plan?day=' + selected}>查看计划<ChevronRight size={15} /></a> :
        <div className="week-controls">
          <button aria-label="上一周" onClick={() => choose(shiftDay(selected, -7))}><ChevronLeft size={16} /></button>
          <button onClick={() => choose(week.today)}>本周</button>
          <button aria-label="下一周" onClick={() => choose(shiftDay(selected, 7))}><ChevronRight size={16} /></button>
        </div>}
    </div>
    <div className="day-strip" role="group" aria-label="选择日期">
      {weekday.map((label, index) => {
        const day = shiftDay(monday, index)
        const tasks = week.items.filter(item => item.day === day && item.status !== 'cancelled')
        const completed = tasks.filter(item => item.status === 'done').length
        return <button key={day} type="button" aria-pressed={selected === day} aria-current={day === week.today ? 'date' : undefined}
          aria-label={dateLabel.format(new Date(day)) + '，' + tasks.length + ' 项，完成 ' + completed}
          onClick={() => choose(day)}>
          <span>{day === week.today && selected !== day ? '今天' : '周' + label}</span>
          <strong>{Number(day.slice(8))}</strong>
          <i className={!tasks.length ? '' : completed === tasks.length ? 'complete-dot' : 'task-dot'} />
        </button>
      })}
    </div>
  </div>
}

function Goals({ week, open, split = false }: { week: PlanWeek, open: (editor: Editor) => void, split?: boolean }) {
  const current = week.stages.filter(stage => !stage.archived)
  const archived = week.stages.filter(stage => stage.archived)
  const canAdd = current.some(stage => stage.start_day <= shiftDay(week.week_start, 6) && stage.end_day >= week.week_start)
  const stages = <>
    <div className="plan-heading">
      <h2>阶段目标</h2>
      <button className="text-action" onClick={() => open({ kind: 'stage' })}><Plus />新增阶段</button>
    </div>
    {!current.length && <p className="plan-muted">先定一个阶段目标，再为每周安排重点。</p>}
    {current.map(stage => <article key={stage.id}>
      <div className="plan-heading"><strong>{stage.title}</strong>
        {split && <small>{stage.start_day.replaceAll('-', '.')} — {stage.end_day.replaceAll('-', '.')}</small>}
        <button className="icon-action" aria-label={'编辑阶段 ' + stage.title} onClick={() => open({ kind: 'stage', stage })}><Pencil /></button>
      </div>
      {!split && <small>{stage.start_day} 至 {stage.end_day}</small>}
      {stage.goal && <p>{stage.goal}</p>}
    </article>)}
    {archived.length > 0 && <details><summary>已归档阶段（{archived.length}）</summary>
      {archived.map(stage => <button key={stage.id} className="text-action" onClick={() => open({ kind: 'stage', stage })}>
        {stage.title} · 编辑与恢复</button>)}
    </details>}
  </>
  const focuses = <>
    <div className="plan-heading weekly-focus">
      <h2>周重点</h2>
      <button className="text-action" disabled={!canAdd} onClick={() => open({ kind: 'focus' })}><Plus />新增周重点</button>
    </div>
    {!week.focuses.length && <p className="plan-muted">{canAdd ? '这周还没有重点。' : '请先添加覆盖本周的阶段。'}</p>}
    {week.focuses.map(focus => {
      const stage = week.stages.find(stage => stage.id === focus.stage_id)
      return <article key={focus.id} id={'focus-' + focus.id} tabIndex={-1}>
        {(!split || current.length !== 1 || stage?.archived) && <small>{stage?.title}{stage?.archived && ' · 已归档'}</small>}
        <div className="plan-heading"><strong>{focus.title}</strong>
          {!stage?.archived && <button className="icon-action" aria-label={'编辑周重点 ' + focus.title}
            onClick={() => open({ kind: 'focus', focus })}><Pencil /></button>}
        </div>
        {!stage?.archived && <button className="text-action" onClick={() => open({ kind: 'item', focusId: focus.id })}>
          <CornerDownRight />拆为任务</button>}
      </article>
    })}
  </>
  return <section className="panel goals">
    {split ? <><div>{stages}</div><div>{focuses}</div></> : <>{stages}{focuses}</>}
  </section>
}

async function readTime(signal: AbortSignal) {
  const week = await getStudyTime(undefined, signal)
  return { ...week, receivedAt: Date.now() }
}

function activeStage(week: PlanWeek) {
  return week.stages.find(stage => !stage.archived && stage.start_day <= week.today && week.today <= stage.end_day)
}

function taskSource(item: PlanItem): CaptureSource {
  return { context: { kind: 'plan', plan_item_id: item.id, title: item.title }, day: item.day, label: '计划 · ' + item.title }
}

export function Planner({ home = false }: { home?: boolean }) {
  const isDesktop = useSyncExternalStore(watchDesktop, () => desktop.matches)
  const wide = home && isDesktop
  const mountain = !home && isDesktop
  const [expandedDay, setExpandedDay] = useState('')
  const pendingTarget = useRef<HTMLElement | null>(null)
  const params = new URLSearchParams(location.search)
  const [picked, setPicked] = useState(home ? '' : params.get('day') || '')
  // The data belongs to a week, independent of the viewport. selectDay pins
  // the current date in the URL before a new read or a later focus refresh.
  const load = useCallback((signal: AbortSignal) => {
    const day = home ? null : new URLSearchParams(location.search).get('day')
    return getPlan(day || undefined, signal)
  }, [home])
  const plan = useRead(load)
  const study = useRead(readTime)
  const learning = useRead(getLearning)
  const daily = useRead(getToday)
  const [editor, setEditor] = useState<Editor | null>(null)
  const [activity, setActivity] = useState<PlanItem['activity']>('practice')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [pendingStatus, setPendingStatus] = useState<{ id: string, status: PlanItem['status'], week: PlanWeek } | null>(null)
  const sendTimer = useTimerCommands()
  const week = plan.state.status === 'ready' ? plan.state.data : null
  const time = study.state.status === 'ready' ? study.state.data : null
  const concepts = learning.state.status === 'ready' ? learning.state.data.concepts : []
  const today = daily.state.status === 'ready' ? daily.state.data : null
  const original = today?.task
  const timer = time?.timer
  const selected = home && week && (!picked || weekOf(picked).start !== week.week_start)
    ? week.today : picked || week?.today || ''
  const changingWeek = Boolean(!home && week && weekOf(selected).start !== week.week_start)
  const openCapture = useCapture(() => {
    const current = week?.items.find(item => item.id === timer?.plan_item_id) ??
      week?.items.find(item => item.day === selected && item.status === 'todo')
    return !changingWeek && current ? taskSource(current) : undefined
  })
  const [suggestionId, setSuggestionId] = useState(params.get('concept'))
  const suggestion = concepts.find(topic => topic.id === suggestionId)
  const edit = editor ?? (suggestion && week ? {
    kind: 'item' as const, suggestion,
    item: week.items.find(item => item.day === selected && item.concept_id === suggestion.id && item.status === 'todo'),
  } : null)

  useEffect(() => {
    if (!week) return
    function locate() {
      if (!/^#(focus|item)-/.test(location.hash)) return
      const target = document.getElementById(location.hash.slice(1))
      if (target?.closest('#more-tasks[hidden]')) {
        pendingTarget.current = target
        setExpandedDay(selected)
        return
      }
      const earlier = target?.closest('details')
      if (earlier) earlier.open = true
      target?.focus({ preventScroll: true })
      target?.scrollIntoView({ block: 'center' })
    }
    locate()
    window.addEventListener('hashchange', locate)
    return () => window.removeEventListener('hashchange', locate)
  }, [week, selected, isDesktop])

  useEffect(() => {
    const target = pendingTarget.current
    if (!target || expandedDay !== selected) return
    pendingTarget.current = null
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'center' })
  }, [expandedDay, selected])

  useEffect(() => {
    if (edit || busy) return
    function sync() {
      if (document.hidden) return
      plan.refresh()
      study.refresh()
      daily.refresh()
      learning.refresh()
    }
    function restore(event: PageTransitionEvent) { if (event.persisted) sync() }
    window.addEventListener('focus', sync)
    window.addEventListener('pageshow', restore)
    return () => {
      window.removeEventListener('focus', sync)
      window.removeEventListener('pageshow', restore)
    }
  }, [edit, busy, plan.refresh, study.refresh, daily.refresh, learning.refresh])

  function selectDay(day: string) {
    if (day !== selected) setExpandedDay('')
    setPicked(day)
    if (!home) window.history.replaceState(null, '', '/plan?day=' + day)
    // Keep the desktop controls mounted so focus stays with the user while
    // loading. A quick return to the displayed week supersedes a pending read.
    if (weekOf(day).start !== week?.week_start || changingWeek) {
      if (mountain) plan.refresh()
      else plan.retry()
    }
  }

  function closeEditor() {
    setEditor(null)
    setSuggestionId(null)
    if (suggestionId) window.history.replaceState(null, '', '/plan?day=' + selected)
  }

  function onSaved(day: string) {
    closeEditor()
    setError('')
    if (home && weekOf(day).start !== week?.week_start) {
      location.assign('/plan?day=' + day)
      return
    }
    selectDay(day)
    if (home && edit?.kind === 'item') setExpandedDay(day)
    plan.retry()
  }

  async function changeItem(item: PlanItem, status: PlanItem['status']) {
    if (busy || !week) return
    setPendingStatus({ id: item.id, status, week })
    setBusy(true)
    setError('')
    try {
      await saveItem(item.id, { ...itemInput(item), status })
      plan.refresh()
    } catch (cause) {
      setPendingStatus(null)
      setError(errorMessage(cause))
      if (cause instanceof ApiError && cause.status === 409) { study.refresh(); plan.refresh() }
    } finally {
      setBusy(false)
    }
  }

  async function changeTimer(action: TimerCommand['action'], item?: PlanItem) {
    if (busy || !time) return
    setBusy(true)
    setError('')
    try {
      await sendTimer(time.timer, action, item?.activity ?? activity, item?.id)
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      study.retry()
      plan.refresh()
      setBusy(false)
    }
  }

  if (!week || (changingWeek && !mountain)) return plan.state.status === 'error'
    ? <div className="panel plan-failure" role="alert">计划读取失败。{errorMessage(plan.state.error)}
        <button className="secondary" onClick={plan.retry}>重试</button>
        {original && <a href="/today">进入今日练习</a>}
        <a href="/bank">去题库练习</a>
      </div>
    : <p role="status">正在读取计划…</p>

  const all = [...week.items, ...week.carryover]
  const overdue = all.filter(item => item.day < week.today && item.status === 'todo' && item.day !== selected)
  const scheduled = week.items.filter(item => item.day === selected)
  const open = scheduled.filter(item => item.status === 'todo')
  const completed = scheduled.filter(item => item.status === 'done')
  const tasks = [...open, ...completed, ...scheduled.filter(item => item.status === 'cancelled')]
  const extra = wide ? tasks.slice(2) : []
  const expanded = expandedDay === selected
  const stage = activeStage(week)
  const primary = week.items.find(item => item.day === week.today && item.status === 'todo')
  const active = all.find(item => item.id === timer?.plan_item_id)
  const activeTitle = active?.title || (timer ? activityLabels[timer.activity] : '')
  const title = timer ? activeTitle : primary?.title || stage?.title || original?.title || '安排今天的学习'
  const shortCaption = /^\p{Script=Han}{1,10}$/u.test(title)
  const continuation = today?.learning ?? recentLearning(concepts)
  const dayLabel = selected === week.today ? '今日' : Number(selected.slice(5, 7)) + '月' + Number(selected.slice(8)) + '日'
  const canStart = Boolean(time && !timer && !busy)
  const linkedRunning = timer?.state === 'running' && active
  const allowResume = !active || active.status === 'todo'
  const todaySeconds = time?.entries.reduce((sum, entry) => sum + (entry.day === time.today ? entry.seconds : 0), 0)

  function row(item: PlanItem) {
    const cancelled = item.status === 'cancelled'
    const changing = pendingStatus?.id === item.id && pendingStatus.week === week
    const done = (changing ? pendingStatus.status : item.status) === 'done'
    const focus = week?.focuses.find(focus => focus.id === item.focus_id)
    const concept = concepts.find(c => c.id === item.concept_id)
    const running = linkedRunning && linkedRunning.id === item.id
    const targeted = location.hash === '#item-' + item.id
    return <li key={item.id} id={'item-' + item.id} tabIndex={-1} className={'plan-item ' + item.status + (targeted ? ' highlighted' : '')}>
      {!cancelled && <input type="checkbox" aria-label={item.title} checked={done} disabled={busy || changing || Boolean(running)}
        onChange={() => changeItem(item, done ? 'todo' : 'done')} />}
      <div className="item-body">
        <strong>{item.title}</strong>
        <div className="item-meta">
          <span className={'kind-' + item.activity}>{activityLabels[item.activity]}</span>
          <span><Clock3 size={13} />{item.minutes} 分钟</span>
          <button className="task-capture" data-capture aria-label={'速记 ' + item.title}
            onClick={() => openCapture(taskSource(item))}><NotebookPen size={14} />速记</button>
          {item.actual_seconds > 0 && <span>实记 {duration(item.actual_seconds)}</span>}
          {item.day !== selected && <span>{item.day}</span>}
          {item.day !== item.original_day && <a href={'/plan?day=' + item.original_day + (item.original_focus_id ? '#focus-' + item.original_focus_id : '')}>
            原定 {item.original_day}{item.original_focus_id && ' · 原周重点'}</a>}
          {focus && <a href={'/plan?day=' + focus.week_start + '#focus-' + focus.id}>{focus.title}</a>}
          {concept && <a href={conceptUrl(concept.id)}>{concept.concept}</a>}
          {item.review_module && item.review_topic &&
            <a href={mapUrl({ module: item.review_module, topic: item.review_topic })}>回到考点</a>}
          {item.source_task_id && item.source_attempt_id && item.source_question_id &&
            <a href={'/practice/' + encodeURIComponent(item.source_task_id) + '?' + new URLSearchParams({
              question: item.source_question_id, attempt: item.source_attempt_id,
            })}>回看原题与思路</a>}
        </div>
        {item.criterion && <p>{item.criterion}</p>}
        {running && <small>计时中，请先暂停或结束再完成任务。</small>}
      </div>
      <div className="item-actions">
        {cancelled ? <button className="text-action" disabled={busy} onClick={() => changeItem(item, 'todo')}>
          <RotateCcw />恢复任务</button> : !done && <>
          {!timer && <button className="icon-action play-task" title="开始任务计时" aria-label={'为' + item.title + '计时'}
            disabled={!canStart} onClick={() => changeTimer('start', item)}><Play /></button>}
          <button className="icon-action" title="编辑或改期" aria-label={'编辑任务 ' + item.title} onClick={() =>
            setEditor({ kind: 'item', item })}><Pencil /></button>
        </>}
      </div>
    </li>
  }

  const weekly = <a href="/stats?view=week"><ChartNoAxesCombined /><span>每周回顾<small>时间、任务与学习产出</small></span><ChevronRight /></a>
  const resume = <section className="panel resume-links">
    <h2>接着学</h2>
    {home && <><DueSummary /><RecentCourse concise={wide} /></>}
    {home && !wide && weekly}
    {continuation && <a href={conceptUrl(continuation.concept_id)} title={continuation.reason}><Compass /><span>继续学习 · {continuation.concept}<small>{continuation.reason}</small></span><ChevronRight /></a>}
    {original && <a href="/today" aria-label="进入今日练习"><FilePenLine /><span>{original.attempt_id ? '回看今日练习' : '进入今日练习'}<small>{original.title} · {original.questions.length} 题</small></span><ChevronRight /></a>}
    {!continuation && <a href="/learning?quick=1"><NotebookPen /><span>写一条学习速记</span><ChevronRight /></a>}
    {!stage && home && <a href="/plan"><Target /><span>制定阶段目标</span><ChevronRight /></a>}
    {wide && weekly}
  </section>

  const plannerClass = home ? (wide ? 'planner daily desktop' : 'planner daily')
    : mountain ? 'planner plan-desktop' : 'planner'
  return <div className={plannerClass} data-changing-week={changingWeek || undefined}>
    {home ? <section className="landscape">
      <div className="home-date"><CalendarDays size={16} />{week.today.slice(0, 4)}年{dateLabel.format(new Date(week.today))}</div>
      <h1 className={shortCaption ? 'brush-title' : undefined}>{title}</h1>
      <p>{timer ? '当前计时' + (timer.state === 'paused' ? '已暂停' : '进行中')
        : primary?.criterion || stage?.goal || (original ? '共 ' + original.questions.length + ' 题 · ' + (original.attempt_id ? '已交卷' : '单项选择') : '从一项具体的小任务开始。')}</p>
      <div className="hero-actions">
        {timer ? <a className="primary" href="#quick-timer">查看计时 <ArrowRight /></a>
          : primary ? <button className="primary" disabled={!canStart} onClick={() => changeTimer('start', primary)}><Play />开始任务</button>
          : original ? <a className="primary" href="/today">{original.attempt_id ? '回看今日练习' : '开始今日练习'} <ArrowRight /></a>
          : <button className="primary" onClick={() => { selectDay(week.today); setEditor({ kind: 'item' }) }}><Plus />安排今日任务</button>}
        <a href="/bank" className="hero-link">去题库练习 <ChevronRight /></a>
      </div>
    </section> : <header className="planner-title">
      <h1>备考计划</h1>
      {!mountain && <label>查看日期<input type="date" value={selected} onChange={event => event.target.value && selectDay(event.target.value)} /></label>}
    </header>}

    {error && <p role="alert" className="plan-error">{error}</p>}
    {mountain && <>
      <Goals week={week} open={setEditor} split />
      <Suspense fallback={<div className="mountain-week" role="status">正在绘制周历…</div>}>
        <MountainWeek week={week} selected={selected} choose={selectDay} loading={changingWeek} />
      </Suspense>
    </>}
    <div className="planning-grid">
      <div className="schedule-stack">
        {!home && !mountain && <Goals week={week} open={setEditor} />}
        <section className="panel schedule">
          {!mountain && <WeekStrip week={week} selected={selected} choose={selectDay} home={home} />}
          <div className="plan-heading checklist-title">
            <h2>{dayLabel}清单{(open.length > 0 || completed.length > 0) &&
              <small>{completed.length} / {open.length + completed.length}</small>}</h2>
            <button className="text-action" onClick={() => setEditor({ kind: 'item' })}><Plus />添加任务</button>
          </div>
          {!scheduled.length && <div className="empty-checklist"><ListChecks size={28} />
            <strong>{dayLabel}暂无任务</strong><p>添加一项安排，或从学习中心挑一个概念继续。</p></div>}
          <ul className="plan-items">{(wide ? tasks.slice(0, 2) : tasks).map(row)}</ul>
          {extra.length > 0 && <>
            <button className="more-tasks" type="button" aria-expanded={expanded} aria-controls="more-tasks"
              onClick={() => setExpandedDay(expanded ? '' : selected)}>
              {expanded ? '收起其余' : '展开其余'} {extra.length} 项 <ChevronDown aria-hidden />
            </button>
            <ul id="more-tasks" className="plan-items" hidden={!expanded}>{extra.map(row)}</ul>
          </>}
        </section>
        {overdue.length > 0 && <details className="panel earlier-tasks">
          <summary>之前未完成的任务（{overdue.length}）</summary>
          <ul className="plan-items">{overdue.map(row)}</ul>
        </details>}
      </div>
      <aside className="planner-side">
        {time && <section className="panel quick-timer" id="quick-timer">
          <div className="plan-heading"><h2>学习计时</h2><a href="/time">明细<ChevronRight /></a></div>
          {timer && <p>{activeTitle} · {timer.state === 'running' ? '计时中' : '已暂停'}</p>}
          <div className="timer-readout">
            {!timer && <ActivitySelect value={activity} onChange={setActivity} disabled={busy} />}
            <TimerClock timer={time.timer} receivedAt={time.receivedAt} />
          </div>
          <div className="timer-actions">
            {!timer ? <button className="primary" disabled={busy} onClick={() => changeTimer('start')}><Play />开始计时</button> : <>
              {timer.state === 'running'
                ? <button className="primary" disabled={busy} onClick={() => changeTimer('pause')}><Pause />暂停计时</button>
                : <button className="primary" disabled={busy || !allowResume} onClick={() => changeTimer('resume')}><Play />继续计时</button>}
              <button className="secondary" disabled={busy} onClick={() => changeTimer('finish')}><Square />结束计时</button>
            </>}
          </div>
          {!allowResume && <p>任务已完成或取消。请结束计时，或先恢复任务再继续。</p>}
          <dl className="home-time">
            <div><dt>今日已记</dt><dd>{duration(todaySeconds ?? 0).replaceAll(' ', '')}</dd></div>
            <div><dt>本周已记</dt><dd>{duration(time.total_seconds).replaceAll(' ', '')}</dd></div>
          </dl>
          {time.planned_minutes ? <>
            <progress aria-label="本周投入进度" max={time.planned_minutes * 60} value={time.total_seconds} />
            <a className="time-target" href="/time">本周目标 {duration(time.planned_minutes * 60)}<ChevronRight /></a>
          </> : <a className="time-target" href="/time">设置本周时间目标 <ChevronRight /></a>}
        </section>}
        {home ? <div className="follow">
          {stage && <section className="panel current-stage"><div className="plan-heading"><h2>当前目标</h2>
            <a href="/plan">调整 <ChevronRight /></a></div>
            <strong>{stage.title}</strong><p>{stage.goal}</p>
            {week.focuses.filter(f => f.stage_id === stage.id).map(f => <p key={f.id}>本周 · {f.title}</p>)}
          </section>}
          <OpenPractices compact showProgress={wide} />
          {resume}
        </div> : resume}
        {[study, daily, learning].map(({ state, retry }, index) => state.status === 'error' &&
          <div key={index} className="panel plan-failure" role="alert">{errorMessage(state.error)}
            <button className="secondary" onClick={retry}>重试</button></div>)}
      </aside>
    </div>
    {!changingWeek && edit && <PlanEditor editor={edit} week={week} day={selected} concepts={concepts} runningId={timer?.state === 'running' ? timer.plan_item_id : null}
      onClose={closeEditor} onSaved={onSaved} />}
  </div>
}

function recentLearning(concepts: LearningConcept[]) {
  const latest = concepts.reduce<LearningConcept | null>((last, topic) =>
    (topic.records[0]?.day ?? '') > (last?.records[0]?.day ?? '') ? topic : last, null)
  if (!latest) return null
  return { concept_id: latest.id, concept: latest.concept, reason: latest.records[0].source }
}
