import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { PlanWeek } from '../api'
import { weekOf } from '../learning/summary'
import { duration, shiftDay } from '../studyTime'
import { WeekTerrain } from './WeekTerrain'

function rangeText(start: string, end: string) {
  const [year, month, day] = start.split('-').map(Number)
  const [lastYear, lastMonth, lastDay] = end.split('-').map(Number)
  const right = (year === lastYear ? '' : lastYear + ' 年 ') +
    (month === lastMonth ? '' : lastMonth + ' 月 ') + lastDay + ' 日'
  return year + ' 年 ' + month + ' 月 ' + day + ' — ' + right
}

function schedule(week: PlanWeek) {
  const days = Array.from('一二三四五六日', (weekday, index) => ({
    day: shiftDay(week.week_start, index), weekday, count: 0, done: 0, minutes: 0,
  }))
  const byDate = new Map(days.map(day => [day.day, day]))
  let count = 0, done = 0, minutes = 0
  for (const task of week.items) {
    const day = byDate.get(task.day)
    if (!day || task.status === 'cancelled') continue
    day.count++
    day.minutes += task.minutes
    count++
    minutes += task.minutes
    if (task.status === 'done') {
      day.done++
      done++
    }
  }
  const peak = Math.max(...days.map(day => day.minutes))
  const heights = days.map(day => peak ? 90 - 72 * day.minutes / peak : 90)
  return { days, heights, minutes, count, done }
}

export default function MountainWeek({ week, selected, choose, loading }: {
  week: PlanWeek, selected: string, choose: (day: string) => void, loading: boolean
}) {
  const { days, heights, minutes, count, done } = schedule(week)
  const { start, end } = weekOf(selected)
  const range = rangeText(start, end)
  return <section className="week-strip mountain-week" aria-labelledby="week-title">
    <div className="plan-heading">
      <h2 id="week-title">每周安排</h2>
      <div className="week-controls">
        <button type="button" aria-label="上一周" onClick={() => choose(shiftDay(selected, -7))}><ChevronLeft /></button>
        <label className="week-range" title="查看日期">
          <span>{range}</span>
          <input type="date" aria-label="查看日期" value={selected}
            onChange={e => e.target.value && choose(e.target.value)} />
        </label>
        <button type="button" aria-label="下一周" onClick={() => choose(shiftDay(selected, 7))}><ChevronRight /></button>
        <button type="button" className="jump" onClick={() => choose(week.today)}>回到本周</button>
      </div>
      {loading ? <div className="totals" role="status">正在读取这周的安排…</div> : <div className="totals">
        <span>预计 <b>{minutes < 60 ? minutes + ' 分钟' : duration(minutes * 60)}</b></span>
        <i aria-hidden="true" />
        <span>已完成 <b>{done}{count > 0 && ' / ' + count}</b> 项</span>
      </div>}
    </div>
    <div className="day-strip" role="group" aria-label="选择日期">
      {days.map(({ day, weekday, minutes, count, done }, index) => {
        const today = day === week.today
        const complete = count > 0 && done === count
        const number = Number(day.slice(8))
        const date = day.slice(0, 4) + '年' + Number(day.slice(5, 7)) + '月' + number + '日星期' + weekday
        const plan = count ? count + ' 项，预计 ' + minutes + ' 分钟，完成 ' + done + ' 项' : '未安排'
        return <button key={day} type="button" className={count ? undefined : 'nodata'}
          aria-pressed={selected === day} aria-current={today ? 'date' : undefined}
          aria-label={date + (today ? '，今天' : '') + '，' + plan} onClick={() => choose(day)}>
          <strong>{number}</strong>
          <span className="weekday">周{weekday}{today && <sup>今</sup>}
            {complete && <svg className="week-check" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="m5 12 4 4L20 5" /></svg>}
          </span>
          <span className="point-track" aria-hidden="true"><span className="dot" style={{ top: heights[index] + '%' }} /></span>
          <em>{count ? count + ' 项 · ' + minutes + ' 分钟' : '未安排'}</em>
        </button>
      })}
      <WeekTerrain heights={heights} />
    </div>
  </section>
}
