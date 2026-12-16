import { useCallback, useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, Download } from 'lucide-react'
import { getWeekReport, type ReportDay, type ReportPeriod, type WeekReport } from './api'
import { duration, shiftDay } from './studyTime'
import { activityLabels } from './TimeForms'
import { errorMessage, useRead } from './useRead'

type Measure = Exclude<keyof ReportDay, 'by_activity' | 'day'>
const sample = (correct: number, total: number) => total
  ? correct + ' / ' + total + '（' + Math.round(100 * correct / total) + '%）' : '暂无可比数据'
const budget = (period: ReportPeriod) => period.planned_minutes == null ? '未设置' : duration(period.planned_minutes * 60)
const span = (p: ReportPeriod) => p.start + ' 至 ' + p.through

function totals(period: ReportPeriod) {
  const sum = (key: Measure) => period.days.reduce((n, d) => n + d[key], 0)
  return [
    duration(sum('seconds')), budget(period),
    sum('planned_tasks') ? sum('done_tasks') + ' / ' + sum('planned_tasks') + ' 项' : '未安排',
    sum('entries') + ' 条', sum('retellings') + ' 条', sum('checks') + ' 次', sum('attempts') + ' 次',
    sample(sum('objective_correct'), sum('objective_total')), sample(sum('independent_correct'), sum('independent_total')),
    sum('written') + ' 题',
  ]
}

const labels = ['已记时长', '整周时间目标', '任务完成', '学习笔记', '本人复述', '短答自检', '正式交卷', '客观题答对', '其中独立新题答对', '主观题已写']
function comparisons(report: WeekReport) {
  const current = totals(report.current)
  const previous = totals(report.previous)
  return labels.map((name, i) => [name, current[i], previous[i]])
}

function activityBreakdown(days: ReportDay[]) {
  return Object.entries(activityLabels).map(([key,label]) => {
    const seconds = days.reduce((n, d) => n + (d.by_activity[key] ?? 0), 0)
    return seconds ? label + ' ' + duration(seconds) : ''
  }).filter(Boolean)
}

function activities(days: ReportDay[]) {
  return activityBreakdown(days).join(' · ') || '还没有已记时长'
}

function download(report: WeekReport) {
  const period = report.current
  const lines = ['# 每周回顾 · ' + span(period), '', '上周同期　' + span(report.previous), '',
    '| 指标 | 所选周 | 上周同期 |','| --- | --- | --- |',
    ...comparisons(report).map(row => '| ' + row.join(' | ') + ' |'), '', activities(period.days),
    '', '仅统计已记账的学习时间。练习结果不用于预测考试成绩。']
  for (const d of period.days) {
    lines.push('', '## ' + d.day + ' · ' + duration(d.seconds), '', activities([d]), '',
      '已完成 ' + d.done_tasks + ' 项任务，共安排 ' + d.planned_tasks + ' 项。学习笔记 ' + d.entries +
      ' 条，其中本人复述 ' + d.retellings + ' 条。短答自检 ' + d.checks + ' 次。', '',
      '交卷 ' + d.attempts + ' 次，主观已写 ' + d.written + ' 题。客观题答对 ' + sample(d.objective_correct, d.objective_total)
        + '，独立新题答对 ' + sample(d.independent_correct, d.independent_total) + '。', '',
      '[计划](' + location.origin + '/plan?day=' + d.day + ') · [笔记](' + location.origin +
      '/learning?day=' + d.day + ') · [作答](' + location.origin + '/review?day=' + d.day + ')')
  }
  lines.push('', '## 继续向 Codex 提问', '', '结合本周记录和上周同期的题量，哪些变化有充分依据？下周先用什么任务验证？','')
  const url = URL.createObjectURL(new Blob([lines.join('\n')],{ type: 'text/markdown;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = '每周回顾-' + period.start + '.md'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function WeekChart({ period }: { period: ReportPeriod }) {
  const [selected, setSelected] = useState(period.through)
  const day = period.days.find(d => d.day === selected) ?? period.days.at(-1)
  const maximum = Math.max(1, ...period.days.map(d => d.seconds))
  const breakdown = activityBreakdown(period.days)
  if (!day) return null
  return <section className="panel report-block report-daily">
    <h2 className="chapter-title">每日投入</h2>
    <p className="report-activities">{breakdown.length
      ? breakdown.map(item => <span key={item}>{item}</span>) : '还没有已记时长'}</p>
    <div className="report-bars">
      {Array.from({ length: 7 }, (_, i) => {
        const date = shiftDay(period.start, i)
        const item = period.days.find(d => d.day === date)
        return <button key={date} disabled={!item} aria-pressed={date === day.day}
          aria-label={date + ' ' + (item ? duration(item.seconds) : '未到')} onClick={() => setSelected(date)}>
          <span><i style={{height: (item?.seconds || 0) / maximum * 100 + '%'}} /></span>
          <strong>周{'一二三四五六日'[i]}</strong><small>{Number(date.slice(-2))}</small>
        </button>
      })}
    </div>
    <div className="report-day">
      <h3 className="chapter-title">{day.day} · {duration(day.seconds)}</h3>
      <p>任务完成 {day.done_tasks} 项 · 笔记 {day.entries} 条 · 复述 {day.retellings} 条 · 自检 {day.checks} 次</p>
      <p>交卷 {day.attempts} 次 · 主观已写 {day.written} 题</p>
      <p>独立新题答对　{sample(day.independent_correct, day.independent_total)}</p>
      <div><a href={'/plan?day=' + day.day}>当天计划</a><a href={'/learning?day=' + day.day}>当天笔记</a>
        <a href={'/review?day=' + day.day}>当天作答</a></div>
    </div>
  </section>
}

export default function WeeklyReport() {
  const [day, setDay] = useState(() => new URLSearchParams(location.search).get('day') ?? '')
  const read = useCallback((signal: AbortSignal) => getWeekReport(day, signal), [day])
  const { state, refresh, retry } = useRead(read)
  useEffect(() => {
    function restore(event: PageTransitionEvent) { if (event.persisted) refresh() }
    window.addEventListener('pageshow', restore)
    window.addEventListener('focus', refresh)
    return () => { window.removeEventListener('pageshow', restore); window.removeEventListener('focus', refresh) }
  }, [refresh])
  function choose(next: string) {
    setDay(next)
    history.replaceState(null, '', '/stats?view=week' + (next ? '&day=' + next : ''))
    retry()
  }
  if (state.status === 'loading') return <p role="status">正在整理两周的记录…</p>
  if (state.status === 'error') return <section className="panel report-block">
    <p role="alert">{errorMessage(state.error)}</p>
    <button className="secondary" onClick={retry}>重试</button>
    <button className="learn-link" onClick={() => choose('')}>回到本周</button>
  </section>
  const { current, previous, today } = state.data
  return <>
    <div className="report-toolbar">
      <button className="secondary" aria-label="上一周" onClick={() => choose(shiftDay(current.start,-7))}><ChevronLeft size={16} /></button>
      <button className="secondary" onClick={() => choose('')}>回到本周</button>
      <button className="secondary" aria-label="下一周" disabled={current.end >= today}
        onClick={() => choose(shiftDay(current.start,7))}><ChevronRight size={16} /></button>
      <button className="primary" onClick={() => download(state.data)}><Download size={16} />导出周回顾</button>
    </div>
    <div className="report-grid report-week">
      <section className="panel report-block">
        <h2 className="chapter-title">{span(current)}</h2>
        <p>上周同期　{span(previous)}</p>
        <table aria-label="两周学习记录对照">
          <thead><tr><th>学习记录</th><th>所选周</th><th>上周同期</th></tr></thead>
          <tbody>{comparisons(state.data).map(([name,value,last]) => <tr key={name}>
            <th scope="row">{name}</th><td>{value}</td><td>{last}</td>
          </tr>)}</tbody>
        </table>
        <p>{current.through === today ? '本周截至今天，与上周相同天数对照。' : '所选周与前一整周对照。'}时间目标按整周显示。练习数据不用于预测考试成绩。</p>
      </section>
      <WeekChart key={current.start} period={current} />
    </div>
  </>
}
