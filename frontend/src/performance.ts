import type { PerformanceRow } from './api'
import { duration } from './studyTime'

export const kinds = { practice: '普通练习', mock: '限时模考', paper: '纸卷' }
export const modes = {
  independent: '独立新题', assisted: '使用提示', guess: '猜答', repeat: '重做', unknown: '未确认',
}

export function groupBy(rows: PerformanceRow[], key: keyof PerformanceRow) {
  const groups = new Map<string, PerformanceRow[]>()
  for (const row of rows) {
    const title = String(row[key] || '未分类')
    const group = groups.get(title)
    if (group) group.push(row)
    else groups.set(title, [row])
  }
  return groups
}

export function summarize(rows: PerformanceRow[]) {
  rows = rows.filter(row => row.question_type !== 'written')
  let earned = 0
  let points = 0
  let correct = 0
  let seconds = 0
  let unknown = 0
  for (const row of rows) {
    earned += row.earned ?? 0
    points += row.points ?? 0
    if (row.outcome === 'correct') correct++
    if (row.seconds == null) unknown++
    else seconds += row.seconds
  }
  const total = rows.length
  return {
    correct, total, earned, points, unknown,
    accuracy: total ? Number((correct * 100 / total).toFixed(1)) + '%' : '—',
    elapsed: !total || unknown === total ? '未知' : duration(seconds),
  }
}

export function originalUrl(row: PerformanceRow) {
  return '/practice/' + encodeURIComponent(row.task_id) + '?question=' + encodeURIComponent(row.question_id)
}
