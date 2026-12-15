import type { components } from './schema'

type Schemas = components['schemas']
export type Question = Schemas['Question']
export type Task = Schemas['Task']
export type Annotation = Schemas['Annotation']
export type Attempt = Schemas['Attempt']
export type QuestionResult = Schemas['QuestionResult']
export type AttemptSummary = Schemas['AttemptSummary']
export type Answers = Schemas['Submission']['answers']
export type BankQuestion = Schemas['BankQuestion']
export type ImportPreview = Schemas['ImportPreview']
export type StudyTime = Schemas['StudyTime']
export type StudyTimer = Schemas['StudyTimer']
export type StudyEntry = Schemas['StudyEntry']
export type StudyEntryInput = Schemas['StudyEntryInput']
export type WeekPlan = Schemas['WeekPlan']
export type TimerCommand = Schemas['TimerCommand']

export class ApiError extends Error {
  readonly status: number
  readonly code?: string

  constructor(status: number, message: string, code?: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

async function requestResponse(url: string, init: RequestInit): Promise<Response> {
  let response: Response
  try {
    response = await fetch(url, { cache: 'no-store', ...init })
  } catch (error) {
    if (init.signal?.aborted) throw error
    throw new ApiError(0, '无法连接服务，请检查网络后重试。')
  }

  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null)
    if (body && typeof body === 'object' && 'message' in body && typeof body.message === 'string') {
      const code = 'code' in body && typeof body.code === 'string' ? body.code : undefined
      throw new ApiError(response.status, body.message, code)
    }
    throw new ApiError(response.status, `服务请求失败（HTTP ${response.status}），请重试。`)
  }
  return response
}

async function request<T>(url: string, init: RequestInit): Promise<T> {
  const response = await requestResponse(url, init)
  try {
    return await response.json()
  } catch (error) {
    if (init.signal?.aborted) throw error
    throw new ApiError(response.status, '未能读取完整的服务响应，请重试。')
  }
}

export function getToday(signal?: AbortSignal) {
  return request<Schemas['TodayResponse']>('/api/tasks/today', { signal })
}

export function getTask(id: string, signal?: AbortSignal) {
  return request<Schemas['TaskResponse']>(`/api/tasks/${encodeURIComponent(id)}`, { signal })
}

export function submitTask(taskId: string, answers: Answers) {
  return request<Schemas['SubmissionResult']>(`/api/tasks/${encodeURIComponent(taskId)}/submission`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ answers } satisfies Schemas['Submission']),
  })
}

export async function getAttempt(id: string, signal?: AbortSignal): Promise<Attempt> {
  const attempt = await request<Attempt>(`/api/attempts/${encodeURIComponent(id)}`, { signal })
  return { ...attempt, annotations: attempt.annotations ?? [], results: attempt.results ?? [] }
}

export function listAttempts(signal?: AbortSignal) {
  return request<Schemas['AttemptList']>('/api/attempts', { signal })
}

function annotationListUrl(taskId: string) {
  return `/api/tasks/${encodeURIComponent(taskId)}/annotations`
}

export function getAnnotations(taskId: string, signal?: AbortSignal) {
  return request<Schemas['AnnotationList']>(annotationListUrl(taskId), { signal })
}

export function putAnnotation(taskId: string, annotation: Annotation) {
  const { id, ...body } = annotation
  return request<Annotation>(`${annotationListUrl(taskId)}/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body satisfies Schemas['AnnotationInput']),
  })
}

export async function deleteAnnotation(taskId: string, id: string) {
  await requestResponse(`${annotationListUrl(taskId)}/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function previewImport(file: File) {
  return request<ImportPreview>('/api/bank/imports/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/zip' },
    body: file,
  })
}

export function commitImport(id: string) {
  return request<Schemas['ImportResult']>(
    `/api/bank/imports/${encodeURIComponent(id)}/commit`,
    { method: 'POST' },
  )
}

export function listBankQuestions(signal?: AbortSignal) {
  return request<Schemas['BankQuestionList']>('/api/bank/questions', { signal })
}

export function createPractice(ids: string[]) {
  return request<Schemas['PracticeResult']>('/api/bank/practices', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question_ids: ids } satisfies Schemas['PracticeSelection']),
  })
}

export function getStudyTime(day?: string, signal?: AbortSignal): Promise<StudyTime> {
  const query = day === undefined ? '' : `?day=${encodeURIComponent(day)}`
  return request<StudyTime>(`/api/study-time${query}`, { signal })
}

async function sendStudyUpdate(url: string, method: 'PUT' | 'POST', body: object): Promise<void> {
  await requestResponse(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

export function setStudyPlan(plan: WeekPlan): Promise<void> {
  return sendStudyUpdate('/api/study-time/plan', 'PUT', plan)
}

export function saveStudyEntry(id: string, input: StudyEntryInput): Promise<void> {
  return sendStudyUpdate(`/api/study-time/entries/${encodeURIComponent(id)}`, 'PUT', input)
}

export function updateStudyTimer(command: TimerCommand): Promise<void> {
  return sendStudyUpdate('/api/study-time/timer', 'POST', command)
}
