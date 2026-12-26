import type { components } from './schema'

type Schemas = components['schemas']
export type Question = Schemas['Question']
export type Task = Schemas['Task']
export type MaterialInfo = Schemas['MaterialInfo']
export type MaterialPatch = Schemas['MaterialPatch']
export type MaterialImportResult = Schemas['MaterialImportResult']
export type MaterialDetail = Schemas['MaterialDetail']
export type MaterialBookmark = Schemas['MaterialBookmark']
export type MaterialSegment = Schemas['MaterialSegment']
export type TaskKind = Task['kind']
export type PaperPage = Schemas['PaperPage']
export type PaperRegion = Schemas['PaperRegion']
export type PaperTransfer = Schemas['PaperTransfer']
export type PaperRecognition = Schemas['PaperRecognition']
export type Annotation = Schemas['Annotation']
export type Attempt = Schemas['Attempt']
export type ReviewItem = Schemas['ReviewItem']
export type ReviewCorrection = Schemas['ReviewCorrection']
export type ReviewAdoption = Schemas['ReviewAdoption']
export type ReviewMode = Schemas['ReviewRequest']['mode']
export type WrittenAssessment = Schemas['WrittenAssessment']
export type AssessmentInput = Schemas['WrittenAssessmentInput']
export type WeekReport = Schemas['WeekReport']
export type ReportPeriod = Schemas['ReportPeriod']
export type ReportDay = Schemas['ReportDay']
export type SearchScope = Schemas['SearchInput']['scope']
export type SearchGroup = Schemas['SearchGroup']
export type QuestionResult = Schemas['QuestionResult']
export type Decision = Schemas['Decision']
export type PerformanceRow = Schemas['PerformanceRow']
export type Classification = Pick<PerformanceRow, 'module' | 'category' | 'topic'>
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
export type PlanWeek = Schemas['PlanWeek']
export type PlanStage = Schemas['PlanStage']
export type PlanFocus = Schemas['PlanFocus']
export type PlanItem = Schemas['PlanItem']
export type PlanItemInput = Schemas['PlanItemInput']
export type LearningConcept = Schemas['LearningConcept']
export type Capture = Schemas['Capture']
export type CaptureInput = Schemas['CaptureInput']
export type CaptureContext = Schemas['CaptureContext']
export type CaptureAttachment = Schemas['CaptureAttachment']
export type CaptureEntry = Schemas['CaptureEntry']
export type CaptureResolveItem = Schemas['CaptureResolveItem']
export type OutlineDoc = Schemas['OutlineDoc']
export type OutlineNode = Schemas['OutlineNode']
export type OutlinePreview = Schemas['OutlinePreview']
export type LearningNetwork = Schemas['LearningNetwork']
export type NetworkNode = Schemas['NetworkNode']
export type NetworkEdge = Schemas['NetworkEdge']
export type StrategyItem = Schemas['StrategyItem']
export type KnowledgeMap = Schemas['KnowledgeMap']
export type KnowledgeTopic = Schemas['KnowledgeTopic']
export type KnowledgeCheck = Schemas['KnowledgeCheck']
export type LearningRecord = Schemas['LearningRecord']
export type LearningEntry = Schemas['LearningEntry']
export type LearningPreview = Schemas['LearningPreview']
export type LearningProgress = Schemas['LearningProgress']
export type PracticeMode = Schemas['PracticeMode']['mode']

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

export async function requestResponse(url: string, init: RequestInit): Promise<Response> {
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
    if (body && typeof body === 'object' && 'detail' in body && typeof body.detail === 'string') {
      throw new ApiError(response.status, body.detail)
    }
    throw new ApiError(response.status, `服务请求失败（HTTP ${response.status}），请重试。`)
  }
  return response
}

export async function request<T>(url: string, init: RequestInit): Promise<T> {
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

export function submitTask(taskId: string, answers: Answers, decision_versions: Record<string, number>) {
  return request<Schemas['SubmissionResult']>(`/api/tasks/${encodeURIComponent(taskId)}/submission`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ answers, decision_versions } satisfies Schemas['Submission']),
  })
}

export async function getAttempt(id: string, signal?: AbortSignal): Promise<Attempt> {
  const attempt = await request<Attempt>(`/api/attempts/${encodeURIComponent(id)}`, { signal })
  return { ...attempt, annotations: attempt.annotations ?? [], results: attempt.results ?? [], decisions: attempt.decisions ?? [] }
}

function reviewPath(id: string, question?: string) {
  return '/api/attempts/' + encodeURIComponent(id) + '/review' + (question ? '/' + encodeURIComponent(question) : '')
}

function reviewRequest<T>(url: string, method: 'PUT' | 'POST', body: object) {
  return request<T>(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
}

export function generateReview(id: string, mode: ReviewMode) {
  return reviewRequest<Attempt>(reviewPath(id), 'POST', { mode })
}

export function correctReview(id: string, question: string, body: ReviewCorrection) {
  return reviewRequest<ReviewItem>(reviewPath(id, question), 'PUT', body)
}

export function assessWritten(id: string, question: string, body: AssessmentInput) {
  return reviewRequest<WrittenAssessment>('/api/attempts/' + encodeURIComponent(id) +
    '/written/' + encodeURIComponent(question), 'PUT', body)
}

export function adoptReview(id: string, question: string, body: ReviewAdoption) {
  return reviewRequest<ReviewItem>(reviewPath(id, question) + '/adopt', 'POST', body)
}

function decisionsPath(taskId: string) {
  return '/api/tasks/' + encodeURIComponent(taskId) + '/decisions'
}

export function getDecisions(taskId: string, signal?: AbortSignal) {
  return request<Schemas['DecisionList']>(decisionsPath(taskId), { signal })
}

export function saveDecision(taskId: string, decision: Decision) {
  const { question_id, ...body } = decision
  const payload = JSON.stringify(body satisfies Schemas['DecisionInput'])
  return request<Decision>(decisionsPath(taskId) + '/' + encodeURIComponent(question_id), {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    keepalive: new Blob([payload]).size < 64 * 1024, body: payload,
  })
}

export function getOutline(signal?: AbortSignal) {
  return request<Schemas['Outline']>('/api/outline', { signal })
}

export function classifyQuestions(body: Schemas['ClassificationInput']) {
  return sendUpdate('/api/bank/classification', 'PUT', body)
}

export function getPerformance(start: string, end: string, signal?: AbortSignal) {
  const params = new URLSearchParams()
  if (start) params.set('start', start)
  if (end) params.set('end', end)
  return request<Schemas['Performance']>('/api/performance' + (params.size ? '?' + params : ''), { signal })
}

export function retryAttempt(id: string, question_ids: string[]) {
  return request<Schemas['PracticeResult']>('/api/attempts/' + encodeURIComponent(id) + '/retry', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question_ids } satisfies Schemas['QuestionSelection']),
  })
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
    headers: { 'Content-Type': /\.(md|markdown)$/i.test(file.name) ? 'text/markdown' : 'application/zip' },
    body: file,
  })
}

export function previewSample(sample: 'starter' | 'mixed') {
  return request<ImportPreview>('/api/bank/imports/' + sample, { method: 'POST' })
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

export function getOpenTasks(signal?: AbortSignal, includeHidden = false) {
  return request<Schemas['OpenTasks']>('/api/tasks/open' + (includeHidden ? '?include_hidden=true' : ''), { signal })
}

export function setTaskHidden(taskId: string, hidden: boolean) {
  return sendUpdate('/api/tasks/' + encodeURIComponent(taskId) + '/visibility', 'PUT', { hidden } satisfies Schemas['TaskVisibility'])
}

export function getWeekReport(day: string, signal?: AbortSignal) {
  return request<WeekReport>('/api/reports/week' + (day ? '?day=' + encodeURIComponent(day) : ''), { signal })
}

export function searchWorkspace(query: string, scope: SearchScope, signal: AbortSignal) {
  return request<Schemas['SearchResponse']>('/api/search', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
    body: JSON.stringify({ query, scope } satisfies Schemas['SearchInput']),
  })
}

export function createPractice(ids: string[], kind: TaskKind = 'practice', minutes?: number) {
  const selection: Schemas['QuestionSelection'] | Schemas['PracticeSelection'] = kind === 'practice'
    ? { question_ids: ids } : { question_ids: ids, kind, duration_minutes: kind === 'mock' ? minutes : undefined }
  return request<Schemas['PracticeResult']>('/api/bank/practices', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(selection),
  })
}

export async function recordMockTime(attemptId: string) {
  await requestResponse('/api/attempts/' + encodeURIComponent(attemptId) + '/study-time', { method: 'PUT' })
}

function paperPath(id: string) {
  return '/api/tasks/' + encodeURIComponent(id)
}

function pagePath(taskId: string, pageId: string) {
  return paperPath(taskId) + '/pages/' + encodeURIComponent(pageId)
}

export function getPages(taskId: string, signal?: AbortSignal) {
  return request<Schemas['PaperPages']>(paperPath(taskId) + '/pages', { signal })
}

export function uploadPage(taskId: string, pageId: string, file: File) {
  return request<PaperPage>(pagePath(taskId, pageId) + '?filename=' + encodeURIComponent(file.name), {
    method: 'PUT', headers: { 'Content-Type': file.type }, body: file,
  })
}

export function saveRegions(taskId: string, page: PaperPage, regions: PaperRegion[]) {
  return request<PaperPage>(pagePath(taskId, page.id) + '/regions', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ regions, base_revision: page.revision } satisfies Schemas['PageRegions']),
  })
}

export async function deletePage(taskId: string, page: PaperPage) {
  const revision = encodeURIComponent(page.revision)
  await requestResponse(pagePath(taskId, page.id) + '?base_revision=' + revision, { method: 'DELETE' })
}

export function startTransfer(taskId: string) {
  return request<PaperTransfer>(paperPath(taskId) + '/transfer', { method: 'POST' })
}

export async function stopTransfer(taskId: string) {
  await requestResponse(paperPath(taskId) + '/transfer', { method: 'DELETE', keepalive: true })
}

export function recognizePage(taskId: string, pageId: string) {
  return request<PaperRecognition>(pagePath(taskId, pageId) + '/recognize', { method: 'POST' })
}

export function getStudyTime(day?: string, signal?: AbortSignal): Promise<StudyTime> {
  const query = day === undefined ? '' : `?day=${encodeURIComponent(day)}`
  return request<StudyTime>(`/api/study-time${query}`, { signal })
}

export function getPlan(day?: string, signal?: AbortSignal) {
  return request<PlanWeek>('/api/plan' + (day ? '?day=' + encodeURIComponent(day) : ''), { signal })
}

export function saveStage(id: string, body: Schemas['PlanStageInput']) {
  return sendUpdate('/api/plan/stages/' + encodeURIComponent(id), 'PUT', body)
}

export function saveFocus(id: string, body: Schemas['PlanFocusInput']) {
  return sendUpdate('/api/plan/focuses/' + encodeURIComponent(id), 'PUT', body)
}

export function saveItem(id: string, body: PlanItemInput) {
  return sendUpdate('/api/plan/items/' + encodeURIComponent(id), 'PUT', body)
}

async function sendUpdate(url: string, method: 'PUT' | 'POST', body: object): Promise<void> {
  await requestResponse(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

export function setStudyPlan(plan: WeekPlan): Promise<void> {
  return sendUpdate('/api/study-time/plan', 'PUT', plan)
}

export function saveStudyEntry(id: string, input: StudyEntryInput): Promise<void> {
  return sendUpdate(`/api/study-time/entries/${encodeURIComponent(id)}`, 'PUT', input)
}

export function updateStudyTimer(command: TimerCommand): Promise<void> {
  return sendUpdate('/api/study-time/timer', 'POST', command)
}

export function getLearning(signal?: AbortSignal) {
  return request<Schemas['LearningCenter']>('/api/learning', { signal })
}

const captures = '/api/learning/captures'
const capturePath = (id: string) => captures + '/' + encodeURIComponent(id)

export function listCaptures(filters: { day?: string, q?: string, status?: Capture['status'] | '' }, signal: AbortSignal) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value)
  return request<Schemas['CaptureList']>(captures + (params.size ? '?' + params : ''), { signal })
}

export function getCapture(id: string, signal?: AbortSignal) {
  return request<Capture>(capturePath(id), { signal })
}

export function attachmentUrl(id: string) {
  return capturePath(id) + '/attachment'
}

export function writeJson<T>(path: string, method: 'PUT' | 'POST' | 'PATCH', body: object) {
  return request<T>(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
}

export function saveCapture(id: string, input: CaptureInput) {
  return writeJson<Capture>(capturePath(id), 'PUT', input)
}

export function analyzeCapture({ id, version }: Capture) {
  return writeJson<Capture>(capturePath(id) + '/analyze', 'POST', { version } satisfies Schemas['CaptureAnalyze'])
}

export function resolveCaptures(items: CaptureResolveItem[]) {
  return writeJson<Schemas['CaptureList']>(captures + '/resolve', 'POST', { items } satisfies Schemas['CaptureResolve'])
}

export function getKnowledge(signal?: AbortSignal) {
  return request<KnowledgeMap>('/api/knowledge', { signal })
}

export function scheduleKnowledge(body: Schemas['KnowledgeScheduleInput']) {
  return request<Schemas['KnowledgeScheduleResult']>('/api/knowledge/schedule', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
}

export function saveCheck(id: string, check: Schemas['KnowledgeCheckInput']) {
  return sendUpdate('/api/knowledge/checks/' + encodeURIComponent(id), 'PUT', check)
}

export function practiceKnowledge({ module, topic }: Schemas['KnowledgePracticeInput']) {
  return request<Schemas['KnowledgePracticeResult']>('/api/knowledge/practice', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ module, topic }),
  })
}

function materialPath(id: string) {
  return '/api/materials/' + encodeURIComponent(id)
}

export function getMaterials(signal?: AbortSignal) {
  return request<Schemas['MaterialList']>('/api/materials', { signal })
}

export function getMaterial(id: string, signal?: AbortSignal) {
  return request<MaterialDetail>(materialPath(id), { signal })
}

export function uploadMaterial(file: File, title: string, module: string) {
  const params = new URLSearchParams({ filename: file.name })
  if (title.trim()) params.set('title', title.trim())
  if (module.trim()) params.set('module', module.trim())
  return request<MaterialImportResult>('/api/materials?' + params, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
  })
}

export function patchMaterial(id: string, changes: MaterialPatch) {
  return writeJson<MaterialInfo>(materialPath(id), 'PATCH', changes)
}

export function patchModules(input: Schemas['MaterialBatchPatch']) {
  return writeJson<Schemas['MaterialList']>('/api/materials', 'PATCH', input)
}

export async function savePosition(id: string, position: number) {
  await requestResponse(materialPath(id) + '/position', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, keepalive: true,
    body: JSON.stringify({ position } satisfies Schemas['MaterialPosition']),
  })
}

export function saveBookmark(id: string, bookmark: MaterialBookmark) {
  const { id: uuid, ...body } = bookmark
  return sendUpdate(materialPath(id) + '/bookmarks/' + encodeURIComponent(uuid), 'PUT', body)
}

export async function deleteBookmark(id: string, uuid: string) {
  await requestResponse(materialPath(id) + '/bookmarks/' + encodeURIComponent(uuid), { method: 'DELETE' })
}

export function saveTranscript(id: string, text: string, base_revision: number) {
  return request<MaterialInfo>(materialPath(id) + '/transcript', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, base_revision } satisfies Schemas['TranscriptInput']),
  })
}

export function transcribe(id: string) {
  return request<MaterialInfo>(materialPath(id) + '/transcribe', { method: 'POST' })
}

export function getLearningInbox() {
  return request<Schemas['LearningInbox']>('/api/learning/inbox', {})
}

export function previewLearning(archive: unknown) {
  return request<LearningPreview>('/api/learning/imports/preview', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(archive),
  })
}

export function commitLearning(id: string) {
  return request<Schemas['LearningImportResult']>(`/api/learning/imports/${encodeURIComponent(id)}/commit`, { method: 'POST' })
}

function conceptPath(id: string) {
  return '/api/learning/concepts/' + encodeURIComponent(id)
}

export function updateProgress(id: string, body: LearningProgress) {
  return sendUpdate(conceptPath(id) + '/progress', 'PUT', body)
}

export function linkQuestions(id: string, question_ids: string[]) {
  return sendUpdate(conceptPath(id) + '/links', 'PUT', { question_ids } satisfies Schemas['LearningLinks'])
}

export function startConceptPractice(id: string) {
  return request<Schemas['PracticeResult']>(conceptPath(id) + '/practice', { method: 'POST' })
}

export function confirmPracticeMode(taskId: string, mode: PracticeMode) {
  return sendUpdate(`/api/learning/practices/${encodeURIComponent(taskId)}/mode`, 'PUT', { mode })
}
