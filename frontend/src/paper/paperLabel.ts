import type { Task } from '../api'

export function paperLabel(task: Task, index: number, showPosition = false) {
  const question = task.questions[index]
  if (!question) return '未匹配题目'
  const number = question.number ?? index + 1
  const duplicate = task.questions.some((q, i) => i !== index && (q.number ?? i + 1) === number)
  if (!duplicate && !showPosition) return '第 ' + number + ' 题'
  if (question.number == null) return '练习第 ' + (index + 1) + ' 题'
  return '原卷第 ' + number + ' 题 · 练习第 ' + (index + 1) + ' 题'
}
