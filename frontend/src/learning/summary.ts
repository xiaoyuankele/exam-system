import type { LearningConcept, LearningEntry, LearningRecord } from '../api'
import { shiftDay } from '../studyTime'

export const entryFields = [
  ['question', '原问题'], ['explanation', '讲解'], ['self_explanation', '本人复述'],
  ['unresolved', '待解疑问'], ['example', '已讲例子'], ['next_step', '下一步'],
] as const

export const modeNames = {
  unknown: '待确认', independent: '独立作答', assisted: '使用提示', guess: '猜答', repeat: '旧题重做',
}

export const actions = {
  clarify: { label: '弄清疑问', minutes: 10 },
  link: { label: '补充题目', minutes: 5 },
  practice: { label: '做一道新题', minutes: 10 },
  continue: { label: '继续练习', minutes: 5 },
  verify: { label: '确认作答方式', minutes: 3 },
  retest: { label: '换题复测', minutes: 10 },
  done: { label: '已验证', minutes: 0 },
}

export function conceptUrl(id: string) {
  return '/learning?concept=' + encodeURIComponent(id)
}

export function practiceUrl(taskId: string, conceptId: string) {
  return '/practice/' + encodeURIComponent(taskId) + '?concept=' + encodeURIComponent(conceptId)
}

export function localDay(timestamp: string) {
  const date = new Date(timestamp)
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(value => String(value).padStart(2, '0')).join('-')
}

export function weekOf(day: string) {
  const start = shiftDay(day, -((new Date(day + 'T00:00:00Z').getUTCDay() + 6) % 7))
  return { start, end: shiftDay(start, 6) }
}

export function hasRetelling(topic: LearningConcept) {
  return Boolean(topic.reflection.trim() || topic.records.some(record => record.self_explanation.trim()))
}

export function searchable(topic: LearningConcept, query: string) {
  const words = [topic.module, topic.concept, ...topic.aliases, topic.reflection]
  for (const record of topic.records) {
    words.push(record.source, record.location, record.concept, ...entryFields.map(([key]) => record[key]))
  }
  return words.some(word => word.toLowerCase().includes(query.trim().toLowerCase()))
}

export function logSummary(record: LearningEntry) {
  return record.unresolved || record.question || record.self_explanation || record.explanation
    || record.example || record.next_step || record.location || '已关联题目'
}

export function statistics(topics: LearningConcept[]) {
  const attempts = new Map<string, string>()
  let pending = 0
  for (const topic of topics) {
    let passed = false
    for (const practice of topic.practices) {
      if (!practice.attempt_id || practice.mode !== 'independent') continue
      if (practice.outcome !== 'correct' && practice.outcome !== 'wrong') continue
      attempts.set(practice.attempt_id, practice.outcome)
      if (practice.outcome === 'correct') passed = true
    }
    if (!passed) pending++
  }
  return {
    encountered: topics.length,
    retold: topics.filter(hasRetelling).length,
    pending,
    correct: Array.from(attempts.values()).filter(outcome => outcome === 'correct').length,
    total: attempts.size,
  }
}

export function tomorrowPlan(topics: LearningConcept[], today: string, budget: number) {
  const tomorrow = shiftDay(today, 1)
  const order = ['clarify', 'continue', 'verify', 'retest', 'practice', 'link']
  const plan: LearningConcept[] = []
  for (const action of order) {
    for (const topic of topics) {
      if (topic.suggestion.action !== action || (topic.defer_until && topic.defer_until > tomorrow)) continue
      const { minutes } = actions[topic.suggestion.action]
      if (minutes > budget) continue
      plan.push(topic)
      budget -= minutes
      if (plan.length === 3) return plan
    }
  }
  return plan
}

export function sourceText(record: LearningRecord) {
  return [record.day, record.source, record.location, record.revision > 1 && '第 ' + record.revision + ' 版']
    .filter(Boolean).join(' · ')
}
