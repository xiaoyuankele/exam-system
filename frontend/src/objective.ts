import type { Question } from './api'

export type QuestionType = Question['question_type']
export const typeNames = { single: '单选', multiple: '多选', variable: '不定项', judgment: '判断', written: '主观题' }
export const writingLimit = 20000
export const isCombination = (kind?: QuestionType) => kind === 'multiple' || kind === 'variable'

export function isChosen(kind: QuestionType, answer: string | null | undefined, option: string) {
  return isCombination(kind) ? Boolean(answer?.includes(option)) : answer === option
}

// Legacy single-choice IDs are opaque. Only multi-answer questions use a set of letters.
export function normalizeAnswer(question: Question, value: unknown) {
  if (typeof value !== 'string' || !value) return
  if (question.question_type === 'written') return value.trim() && [...value].length <= writingLimit ? value : undefined
  const ids = new Set(question.options.map(option => option.id))
  if (!isCombination(question.question_type)) return ids.has(value) ? value : undefined
  if (!/^[A-Z]+$/.test(value) || new Set(value).size !== value.length || [...value].some(id => !ids.has(id))) return
  return [...value].sort().join('')
}

export function answerText(kind: QuestionType | undefined, id: string, labels: ReadonlyMap<string, string>) {
  if (isCombination(kind)) return id ? [...id].map(value => labels.get(value) ?? value).join('、') : '未选'
  if (kind === 'judgment' && (id === 'A' || id === 'B')) return id === 'A' ? 'A（正确）' : 'B（错误）'
  return labels.get(id) ?? '选项未记录'
}
