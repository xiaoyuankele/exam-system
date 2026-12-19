import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { getPlan, type StudyEntryInput, type WeekPlan } from './api'
import { useRead } from './useRead'
import './time-forms.css'

type Activity = StudyEntryInput['activity']
export const activityLabels: Record<Activity, string> = {
  theory: '理论学习',
  practice: '专项练习',
  mock: '整卷模考',
  review: '复盘复测',
}

export function ActivitySelect({ value, onChange, disabled }: {
  value: Activity
  onChange: (value: Activity) => void
  disabled?: boolean
}) {
  return (
    <label className="time-form-field">
      <span>活动</span>
      <select value={value} disabled={disabled} onChange={event => onChange(event.target.value as Activity)}>
        {Object.entries(activityLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </label>
  )
}

type DialogProps = {
  busy: boolean
  error: string | null
  onClose: () => void
}

export function TimeDialog({ title, saveLabel, busy, error, onClose, onSubmit, children }: DialogProps & {
  title: string
  saveLabel: string
  onSubmit: () => void
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const headingId = useId()
  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal()
  }, [])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!busy) onSubmit()
  }

  return (
    <dialog ref={dialog} className="confirm-dialog time-form-dialog" aria-labelledby={headingId}
      onCancel={event => {
        event.preventDefault()
        if (!busy) onClose()
      }}>
      <h2 id={headingId}>{title}</h2>
      <form onSubmit={submit}>
        <fieldset className="time-form-fields" disabled={busy}>{children}</fieldset>
        {error && <p className="time-form-error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="secondary" onClick={onClose} disabled={busy}>取消</button>
          <button type="submit" className="primary" disabled={busy}>{busy ? '正在保存…' : saveLabel}</button>
        </div>
      </form>
    </dialog>
  )
}

export function PlanDialog({ weekStart, minutes, busy, error, onSave, onClose }: DialogProps & {
  weekStart: string
  minutes: number | null
  onSave: (plan: WeekPlan) => void
}) {
  const [value, setValue] = useState(minutes === null ? '' : String(minutes))
  const hintId = useId()
  return (
    <TimeDialog title="设置周目标" saveLabel="保存周目标" busy={busy} error={error} onClose={onClose}
      onSubmit={() => onSave({ day: weekStart, planned_minutes: value === '' ? null : Number(value) })}>
      <p className="time-form-context"><time dateTime={weekStart}>{weekStart}</time> 起的一周</p>
      <label className="time-form-field">
        周目标（分钟）
        <input type="number" min="1" max="10080" step="1" aria-describedby={hintId}
          value={value} onChange={event => setValue(event.target.value)} />
      </label>
      <p className="time-form-hint" id={hintId}>填入 1 至 10080 分钟。留空后保存可清除本周目标。</p>
    </TimeDialog>
  )
}

export function EntryDialog({ initial, today, editing, busy, error, onSave, onClose }: DialogProps & {
  initial: StudyEntryInput
  today: string
  editing: boolean
  onSave: (entry: StudyEntryInput) => void
}) {
  const [day, setDay] = useState(initial.day)
  const [activity, setActivity] = useState(initial.activity)
  const [itemId, setItemId] = useState(initial.plan_item_id ?? '')
  const load = useCallback((signal: AbortSignal) => getPlan(day || today, signal), [day, today])
  const { state, retry } = useRead(load)
  const tasks = state.status === 'ready' ? [...state.data.items, ...state.data.carryover] : []
  const [minutes, setMinutes] = useState(String(Math.floor(initial.seconds / 60)))
  const [seconds, setSeconds] = useState(String(initial.seconds % 60))
  const [checkDuration, setCheckDuration] = useState(false)
  const total = Number(minutes) * 60 + Number(seconds)
  const validDuration = Number.isInteger(total) && total >= 1 && total <= 86400
  function save() {
    if (!validDuration) {
      setCheckDuration(true)
      return
    }
    const body: StudyEntryInput = { day, activity, seconds: total }
    if (itemId || initial.plan_item_id) body.plan_item_id = itemId || null
    onSave(body)
  }
  return (
    <TimeDialog title={editing ? '更正学习记录' : '补记学习时间'} saveLabel="保存记录" busy={busy}
      error={checkDuration && !validDuration ? '学习时长须在 1 秒至 24 小时之间。' : error}
      onClose={onClose} onSubmit={save}>
      <label className="time-form-field">
        日期
        <input type="date" required max={today} value={day} onChange={event => setDay(event.target.value)} />
      </label>
      <ActivitySelect value={activity} onChange={setActivity} />
      <label className="time-form-field">关联计划任务
        <select value={itemId} onChange={event => {
          const item = tasks.find(task => task.id === event.target.value)
          setItemId(event.target.value)
          if (item) setActivity(item.activity)
        }}>
          <option value="">不关联</option>
          {itemId && !tasks.some(item => item.id === itemId) && <option value={itemId}>保留原任务关联</option>}
          {tasks.filter(item => item.status !== 'cancelled' || item.id === itemId).map(item =>
            <option value={item.id} key={item.id}>{item.day} · {item.title}</option>)}
        </select>
      </label>
      {state.status === 'error' && <button type="button" className="secondary" onClick={retry}>重试读取计划</button>}
      <fieldset className="time-form-duration">
        <legend>学习时长</legend>
        <div>
          <label className="time-form-field">
            分钟
            <input type="number" min="0" max="1440" step="1" value={minutes} onChange={event => setMinutes(event.target.value)} />
          </label>
          <label className="time-form-field">
            秒
            <input type="number" min="0" max="59" step="1" value={seconds} onChange={event => setSeconds(event.target.value)} />
          </label>
        </div>
      </fieldset>
    </TimeDialog>
  )
}
