import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, getPlan, getStudyTime, saveStudyEntry, setStudyPlan } from './api'
import type { StudyEntry, StudyEntryInput, StudyTime, TimerCommand } from './api'
import { ActivitySelect, activityLabels, EntryDialog, PlanDialog } from './TimeForms'
import { errorMessage, useRead } from './useRead'
import { duration, shiftDay } from './studyTime'
import { TimerClock, useTimerCommands } from './StudyTimer'
import { ChartNoAxesColumn, ListChecks, Pause, Play, Plus, Square, Timer } from 'lucide-react'
import './study-time.css'

type Activity = StudyEntry['activity']
type Dialog = { kind: 'plan' } | { kind: 'entry', id: string, initial: StudyEntryInput, editing: boolean }

function WeeklySummary({ week, isCurrent, onEdit, disabled }: {
  week: StudyTime, isCurrent: boolean, onEdit: () => void, disabled: boolean
}) {
  const minutes = week.planned_minutes
  const goal = minutes === null ? null : minutes * 60
  const difference = goal === null ? null : goal - week.total_seconds
  const gapLabel = difference !== null && difference < 0 ? '超出目标' : '距目标还差'
  const todaySeconds = week.entries.reduce((sum, entry) =>
    entry.day === week.today ? sum + entry.seconds : sum, 0)
  return (
    <section className="panel study-plan" aria-label="周计划">
      <div className="study-panel-heading">
        <h2>周计划</h2>
        <button className="time-action" disabled={disabled} onClick={onEdit}>
          {minutes === null ? '设置周目标' : '修改周目标'}
        </button>
      </div>
      <dl className="time-stats">
        <div><dt>计划</dt><dd>{goal === null ? '未设置' : duration(goal)}</dd></div>
        <div><dt>已记</dt><dd>{duration(week.total_seconds)}</dd></div>
        <div><dt>{gapLabel}</dt><dd>{difference === null ? '—' : duration(Math.abs(difference))}</dd></div>
      </dl>
      {goal !== null && <progress aria-label="周目标完成进度" max={goal} value={Math.min(week.total_seconds, goal)} />}
      {isCurrent && <p className="study-today">今日已记 <strong>{duration(todaySeconds)}</strong></p>}
    </section>
  )
}

function ActivitySummary({ week }: { week: StudyTime }) {
  const sums: Record<Activity, number> = { theory: 0, practice: 0, mock: 0, review: 0 }
  for (const entry of week.entries) sums[entry.activity] += entry.seconds
  return (
    <section className="panel study-breakdown" aria-labelledby="breakdown-heading">
      <h2 id="breakdown-heading"><ChartNoAxesColumn />活动汇总</h2>
      <dl>
        {(Object.keys(sums) as Activity[]).map(activity => (
          <div key={activity}>
            <dt>{activityLabels[activity]}</dt>
            <dd>{duration(sums[activity])}</dd>
            <dd className="activity-meter"><progress aria-label={activityLabels[activity] + '占比'}
              value={sums[activity]} max={week.total_seconds || 1} /></dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

export function StudyTimeView() {
  const [day, setDay] = useState<string>()
  const load = useCallback(async (signal: AbortSignal) => {
    const week = await getStudyTime(day, signal)
    return { week, receivedAt: Date.now() }
  }, [day])
  const { state, retry, refresh } = useRead(load)
  const loadPlan = useCallback((signal: AbortSignal) => getPlan(day, signal), [day])
  const plan = useRead(loadPlan)
  const tasks = plan.state.status === 'ready' ? [...plan.state.data.items, ...plan.state.data.carryover] : []
  const [linkedId, setLinkedId] = useState('')
  const [activity, setActivity] = useState<Activity>('practice')
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const writing = useRef(false)
  const sendTimer = useTimerCommands()
  const week = state.status === 'ready' ? state.data.week : null
  const timer = week?.timer ?? null
  const linked = tasks.find(item => item.id === (timer?.plan_item_id ?? linkedId))
  const inactive = linked && linked.status !== 'todo'

  useEffect(() => {
    if (!week || dialog || busy) return
    function synchronize() {
      if (!document.hidden && !writing.current) {
        refresh()
        plan.refresh()
      }
    }
    function restore(event: PageTransitionEvent) {
      if (event.persisted) synchronize()
    }
    window.addEventListener('focus', synchronize)
    window.addEventListener('pageshow', restore)
    return () => {
      window.removeEventListener('focus', synchronize)
      window.removeEventListener('pageshow', restore)
    }
  }, [week, dialog, busy, refresh, plan.refresh])

  function readWeek(nextDay?: string, message = '', keepSelection = false) {
    setDay(nextDay)
    if (!keepSelection) setLinkedId('')
    setNotice(message)
    plan.refresh()
    retry()
  }

  async function save(write: () => Promise<void>, nextDay: string | undefined, message: string) {
    if (writing.current) return
    writing.current = true
    setBusy(true)
    setFormError(null)
    try {
      await write()
      setDialog(null)
      readWeek(nextDay, message)
    } catch (cause) {
      if (dialog) {
        setFormError(errorMessage(cause))
      } else if (cause instanceof ApiError && cause.status === 409) {
        readWeek(day, cause.code === 'timer_conflict' || cause.code === 'stale_timer'
          ? '计时状态已更新，请按最新记录继续。' : cause.message)
      } else {
        // A lost timer response can mean the change has already been applied.
        readWeek(day, '计时操作未能确认。' + errorMessage(cause), true)
      }
    } finally {
      writing.current = false
      setBusy(false)
    }
  }

  function changeTimer(action: TimerCommand['action']) {
    const finish = action === 'finish'
    void save(() => sendTimer(timer, action, activity, linked?.id), finish ? timer?.day : day,
      finish ? '计时已结束，时长已计入开始日。' : '计时状态已保存。')
  }

  function editEntry(entry?: StudyEntry) {
    if (!week) return
    const sunday = shiftDay(week.week_start, 6)
    const date = week.today > sunday ? sunday : week.today
    setDialog({
      kind: 'entry', id: entry?.id ?? crypto.randomUUID(), editing: Boolean(entry),
      initial: entry ?? { activity, day: date, seconds: 0 },
    })
  }

  function closeDialog() {
    if (writing.current) return
    setDialog(null)
    if (formError) refresh()
    setFormError(null)
  }

  if (!week || state.status !== 'ready') return (
    <div className="study-time">
      <h1>备考时间</h1>
      {state.status === 'error'
        ? <div className="panel time-error">
            <p role="alert">{notice}读取备考时间失败。{errorMessage(state.error)}</p>
            <button className="secondary" onClick={retry}>重试读取</button>
          </div>
        : <p role="status">正在读取备考时间…</p>}
    </div>
  )
  const monday = week.week_start
  const sunday = shiftDay(monday, 6)
  const isCurrent = monday <= week.today && week.today <= sunday
  const timerState = timer?.state === 'paused' ? '已暂停' : '计时中'
  const timerHint = isCurrent ? '跨日学习按开始日记录，暂停时间会扣除。' : '现在开始的计时将计入 ' + week.today

  return (
    <div className="study-time">
      <header className="study-time-heading">
        <h1>备考时间</h1>
        <div className="week-picker">
          <span>{monday.replaceAll('-', '.')} — {sunday.replaceAll('-', '.')}</span>
          <nav aria-label="按周查看">
            <button className="secondary" disabled={busy} onClick={() => readWeek(shiftDay(monday, -7))}>上一周</button>
            <button className="secondary" disabled={busy || isCurrent} onClick={() => readWeek()}>本周</button>
            <button className="secondary" disabled={busy} onClick={() => readWeek(shiftDay(monday, 7))}>下一周</button>
          </nav>
        </div>
      </header>
      {notice && <p className="time-notice" role="status">{notice}</p>}
      <div className="study-layout">
        <WeeklySummary week={week} isCurrent={isCurrent} onEdit={() => setDialog({ kind: 'plan' })} disabled={busy} />
        <section className="panel study-timer" aria-labelledby="timer-heading">
          <div className="study-panel-heading">
            <h2 id="timer-heading"><Timer />学习计时</h2>
            {timer
              ? <span className="timer-state">{activityLabels[timer.activity]} · {timerState}</span>
              : <ActivitySelect value={activity} onChange={setActivity} disabled={busy} />}
          </div>
          {timer?.plan_item_id ? <p>{linked?.title ?? '已关联计划任务'}</p>
            : !timer && tasks.some(item => item.status === 'todo') && <label className="timer-target">
              关联任务<select value={linked?.id ?? ''} disabled={busy} onChange={event => {
                const task = tasks.find(row => row.id === event.target.value)
                setLinkedId(event.target.value)
                if (task) setActivity(task.activity)
              }}>
                <option value="">不关联</option>
                {tasks.filter(item => item.status === 'todo').map(item => <option key={item.id} value={item.id}>{item.day} · {item.title}</option>)}
              </select>
            </label>}
          <TimerClock timer={timer} receivedAt={state.data.receivedAt} />
          <div className="timer-actions">
            {!timer
              ? <button className="primary" disabled={busy || inactive || Boolean(linkedId && !linked)} onClick={() => changeTimer('start')}><Play />开始计时</button>
              : <>
                {timer.state === 'running'
                  ? <button className="primary" disabled={busy} onClick={() => changeTimer('pause')}><Pause />暂停计时</button>
                  : <button className="primary" disabled={busy || inactive} onClick={() => changeTimer('resume')}><Play />继续计时</button>}
                <button className="secondary" disabled={busy} onClick={() => changeTimer('finish')}><Square />结束计时</button>
              </>}
          </div>
          {linkedId && !linked && !timer && <button className="secondary" onClick={() => setLinkedId('')}>取消任务关联</button>}
          {inactive && <p>请结束计时，或先<a href={'/plan?day=' + linked.day}>恢复计划任务</a>。</p>}
          <p>{timer ? '结束后计入 ' + timer.day : timerHint}</p>
        </section>
        <section className="panel study-entries" aria-labelledby="entries-heading">
          <div className="study-panel-heading">
            <h2 id="entries-heading"><ListChecks />时间明细</h2>
            <button className="secondary" disabled={busy} onClick={() => editEntry()}><Plus />补记时长</button>
          </div>
          {!week.entries.length
            ? <p className="time-empty">这周还没有已完成的学习记录。</p>
            : <ol aria-label="学习记录">
              {week.entries.map(entry => (
                <li key={entry.id}>
                  <time dateTime={entry.day}>{entry.day.slice(5, 7)} 月 {entry.day.slice(8)} 日</time>
                  <div>{activityLabels[entry.activity]}<small>{entry.source === 'timer' ? '计时' : '补记'}</small>
                    {entry.plan_item_id && <span className="time-item-title">{tasks.find(t => t.id === entry.plan_item_id)?.title ?? '已关联计划任务'}</span>}
                  </div>
                  <strong>{duration(entry.seconds)}</strong>
                  <button className="time-action" disabled={busy} onClick={() => editEntry(entry)}>更正</button>
                </li>
              ))}
            </ol>}
        </section>
        <ActivitySummary week={week} />
      </div>
      {dialog?.kind === 'plan' && <PlanDialog weekStart={monday} minutes={week.planned_minutes} busy={busy}
        error={formError} onClose={closeDialog}
        onSave={plan => void save(() => setStudyPlan(plan), monday, '周目标已保存。')} />}
      {dialog?.kind === 'entry' && <EntryDialog initial={dialog.initial} editing={dialog.editing}
        today={week.today} busy={busy} error={formError} onClose={closeDialog}
        onSave={input => void save(() => saveStudyEntry(dialog.id, input), input.day, '学习记录已保存。')} />}
    </div>
  )
}
