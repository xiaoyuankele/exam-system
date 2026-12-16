import type { KnowledgeTopic } from '../api'
import { shiftDay } from '../studyTime'

type Identity = Pick<KnowledgeTopic, 'module' | 'topic'>

export function topicKey({ module, topic }: Identity) {
  return JSON.stringify([module, topic])
}

export function mapUrl({ module, topic }: Identity, task?: string, concept?: string) {
  const params = new URLSearchParams({ module, topic })
  if (task) params.set('task', task)
  if (concept) params.set('concept', concept)
  return '/knowledge?' + params
}

export function due(topic: KnowledgeTopic, today: string) {
  return Boolean(topic.due_day && topic.due_day <= today)
}

export const groups = {
  all: '全部考点', due: '到期复习', weak: '待巩固', tomorrow: '明日到期',
}
export type Group = keyof typeof groups

export function inGroup(item: KnowledgeTopic, group: Group, today: string) {
  if (group === 'due') return due(item, today)
  if (group === 'tomorrow') return item.due_day === shiftDay(today, 1)
  if (group === 'weak') return item.reasons.length > 0
  return true
}

export const progress = {
  learned: '已学', retold: '已复述', checked: '已自检', tested: '已做独立新题', verified: '独立答对过新题',
  fresh: '有新题', open: '未交练习', custom: '自定义',
}
export type Progress = keyof typeof progress

export function matches(item: KnowledgeTopic, filter: Progress | '') {
  switch (filter) {
    case 'learned': return item.learned
    case 'retold': return item.retold
    case 'checked': return item.history.length > 0
    case 'tested': return item.attempted > 0
    case 'verified': return item.correct > 0
    case 'open': return Boolean(item.open_task_id)
    case 'fresh': return item.available > 0
    case 'custom': return !item.builtin
    default: return true
  }
}

export function reviewTitle(item: Identity) {
  return '考点复习 · ' + item.module + ' · ' + item.topic
}
