import { useCallback, useState } from 'react'
import {
  getPlan, saveFocus, saveItem, saveStage,
  type LearningConcept, type PlanFocus, type PlanItem, type PlanItemInput, type PlanStage, type PlanWeek,
} from '../api'
import { ActivitySelect, TimeDialog } from '../TimeForms'
import { shiftDay } from '../studyTime'
import { actions, weekOf } from '../learning/summary'
import { errorMessage, useRead } from '../useRead'

export type Editor = { kind: 'stage', stage?: PlanStage } | { kind: 'focus', focus?: PlanFocus }
  | { kind: 'item', item?: PlanItem, suggestion?: LearningConcept, focusId?: string }

export function itemInput(item: PlanItem): PlanItemInput {
  const { day, title, activity, minutes, criterion, focus_id, concept_id, status } = item
  return { day, title, activity, minutes, criterion, focus_id, concept_id, status }
}

export function PlanEditor({ editor, week, day, concepts, runningId, onClose, onSaved }: {
  editor: Editor, week: PlanWeek, day: string, concepts: LearningConcept[], onClose: () => void, onSaved: (day: string) => void
  runningId?: string | null
}) {
  const [id] = useState(() => crypto.randomUUID())
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [focusRemoved, setFocusRemoved] = useState(false)
  const [stage, setStage] = useState(() => editor.kind === 'stage' && editor.stage ? editor.stage :
    { title: '', start_day: day, end_day: shiftDay(day, 27), goal: '', archived: false })
  const stages = week.stages.filter(s => !s.archived && s.start_day <= shiftDay(week.week_start, 6) && s.end_day >= week.week_start)
  const [focus, setFocus] = useState(() => editor.kind === 'focus' && editor.focus ? editor.focus :
    { stage_id: stages[0]?.id ?? '', title: '', week_start: week.week_start })
  const original = editor.kind === 'item' ? editor.item : undefined
  const suggestion = editor.kind === 'item' ? editor.suggestion : undefined
  const [item, setItem] = useState<PlanItemInput>(() => {
    if (original) return itemInput(original)
    const action = suggestion?.suggestion.action
    const focusId = editor.kind === 'item' ? editor.focusId : undefined
    const stageId = focusId && week.focuses.find(entry => entry.id === focusId)?.stage_id
    const parent = stages.find(entry => entry.id === stageId)
    const scheduledDay = parent && day < parent.start_day ? parent.start_day
      : parent && day > parent.end_day ? parent.end_day : day
    return {
      day: scheduledDay, title: suggestion && action ? actions[action].label + ' · ' + suggestion.concept : '',
      minutes: action ? actions[action].minutes || 15 : 25, criterion: suggestion?.suggestion.reason ?? '',
      activity: action === 'clarify' ? 'theory' : action === 'verify' ? 'review' : 'practice',
      focus_id: focusId ?? null, concept_id: suggestion?.id ?? null, status: 'todo',
    }
  })
  const targetWeek = item.day ? weekOf(item.day).start : week.week_start
  const load = useCallback((signal: AbortSignal) => targetWeek === week.week_start
    ? Promise.resolve(week) : getPlan(targetWeek, signal), [week, targetWeek])
  const { state, retry } = useRead(load)
  const options = state.status === 'ready' && state.data.week_start === targetWeek ? state.data : null
  const focuses = options?.focuses.filter(f => options.stages.some(s => s.id === f.stage_id
    && !s.archived && s.start_day <= item.day && item.day <= s.end_day)) ?? []

  function reschedule(next: string) {
    const linked = options?.focuses.find(entry => entry.id === item.focus_id)
    const parent = options?.stages.find(entry => entry.id === linked?.stage_id)
    const outside = next && linked && (weekOf(next).start !== linked.week_start ||
      (parent && (next < parent.start_day || next > parent.end_day)))
    if (outside) setFocusRemoved(true)
    setItem({ ...item, day: next, focus_id: outside ? null : item.focus_id })
  }

  async function save(write: () => Promise<void>, nextDay = day) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await write()
      onSaved(nextDay)
    } catch (cause) {
      setError(errorMessage(cause))
      setBusy(false)
    }
  }

  const shared = { busy, error, onClose }
  if (editor.kind === 'stage') {
    const { title, start_day, end_day, goal, archived } = stage
    return <TimeDialog {...shared} title={editor.stage ? '编辑阶段' : '新增阶段'} saveLabel="保存阶段"
      onSubmit={() => save(() => saveStage(editor.stage?.id ?? id, { title, start_day, end_day, goal, archived }))}>
      <label className="time-form-field">阶段名称<input required placeholder="如，行测基础巩固" value={title}
        onChange={e => setStage({ ...stage, title: e.target.value })} /></label>
      <label className="time-form-field">阶段目标<textarea rows={3} value={goal} placeholder="这段时间想练到什么程度？"
        onChange={e => setStage({ ...stage, goal: e.target.value })} /></label>
      <label className="time-form-field">开始日期<input type="date" required value={start_day}
        onChange={e => setStage({ ...stage, start_day: e.target.value })} /></label>
      <label className="time-form-field">结束日期<input type="date" required min={start_day} value={end_day}
        onChange={e => setStage({ ...stage, end_day: e.target.value })} /></label>
      {editor.stage && <label className="archive-check"><input type="checkbox" checked={archived}
        onChange={e => setStage({ ...stage, archived: e.target.checked })} />归档阶段</label>}
    </TimeDialog>
  }
  if (editor.kind === 'focus') {
    const { stage_id, title, week_start } = focus
    return <TimeDialog {...shared} title={editor.focus ? '编辑周重点' : '新增周重点'} saveLabel="保存周重点"
      onSubmit={() => save(() => saveFocus(editor.focus?.id ?? id, { stage_id, title, week_start }))}>
      <p className="time-form-context">{week_start} 至 {shiftDay(week_start, 6)}</p>
      <label className="time-form-field">所属阶段<select required value={stage_id} onChange={e => setFocus({ ...focus, stage_id: e.target.value })}>
        <option value="">选择阶段</option>
        {stages.map(s => <option value={s.id} key={s.id}>{s.title}</option>)}
      </select></label>
      <label className="time-form-field">周重点名称<input required value={title} placeholder="如，找准比较基准"
        onChange={e => setFocus({ ...focus, title: e.target.value })} /></label>
    </TimeDialog>
  }
  return <TimeDialog {...shared} title={original ? '编辑任务' : '添加任务'} saveLabel="保存任务"
    onSubmit={() => save(() => saveItem(original?.id ?? id, item), item.day)}>
    <label className="time-form-field">任务名称<input required value={item.title} placeholder="今天要做什么？"
      onChange={e => setItem({ ...item, title: e.target.value })} /></label>
    <label className="time-form-field">安排日期<input type="date" required value={item.day}
      onChange={e => reschedule(e.target.value)} /></label>
    <div className="form-pair">
      <ActivitySelect value={item.activity} onChange={activity => setItem({ ...item, activity })} />
      <label className="time-form-field">预计分钟<input required type="number" min="1" max="1440" value={item.minutes || ''}
        onChange={e => setItem({ ...item, minutes: Number(e.target.value) })} /></label>
    </div>
    <label className="time-form-field">关联周重点<select value={item.focus_id ?? ''} onChange={e => {
      setFocusRemoved(false)
      setItem({ ...item, focus_id: e.target.value || null })
    }}>
      <option value="">临时任务</option>
      {item.focus_id && !focuses.some(f => f.id === item.focus_id) && <option value={item.focus_id}>保留原周重点</option>}
      {focuses.map(f => <option key={f.id} value={f.id}>{f.title}</option>)}
    </select></label>
    {focusRemoved && <p className="time-form-hint" role="status">新日期超出原周或阶段范围，已取消周重点关联。可另选重点。</p>}
    {state.status === 'error' && <button type="button" className="secondary" onClick={retry}>重试读取周重点</button>}
    <label className="time-form-field">关联概念<select value={item.concept_id ?? ''} onChange={e => setItem({ ...item, concept_id: e.target.value || null })}>
      <option value="">不关联</option>
      {item.concept_id && !concepts.some(c => c.id === item.concept_id) && <option value={item.concept_id}>保留原概念</option>}
      {concepts.map(c => <option key={c.id} value={c.id}>{c.module} · {c.concept}</option>)}
    </select></label>
    <label className="time-form-field">完成标准<textarea rows={2} placeholder="如何确认这件事做完了？" value={item.criterion}
      onChange={e => setItem({ ...item, criterion: e.target.value })} /></label>
    {original && original.id === runningId && <p>正在计时。请先暂停或结束计时，再取消任务。</p>}
    {original && <button type="button" className="danger-text" disabled={original.id === runningId}
      onClick={() => save(() => saveItem(original.id, { ...itemInput(original), status: 'cancelled' }), original.day)}>取消任务</button>}
  </TimeDialog>
}
