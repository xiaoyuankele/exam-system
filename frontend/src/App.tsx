import { lazy, Suspense, useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { ApiError, getAttempt, getDecisions, getTask, getToday, submitTask } from './api'
import type { Answers, Decision, Task } from './api'
import { createDecisions, decisionDraftKey } from './decisions'
import { normalizeAnswer } from './objective'
import { PracticeView, StatusView } from './PracticeView'
import { Shell } from './Shell'
import { Planner } from './plan/Planner'
import { BankView } from './BankView'
import { ReviewHistory } from './ReviewHistory'
import { StatsView } from './StatsView'
import { StudyTimeView } from './StudyTimeView'
import { LearningCenter } from './learning/LearningCenter'
import { mapUrl } from './knowledge/topics'
import { Library } from './materials/Library'
import { MaterialReader } from './materials/MaterialReader'
import { conceptUrl } from './learning/summary'
import { errorMessage, useRead } from './useRead'
import { readUnsubmittedAnnotation, useAnnotations } from './useAnnotations'

const KnowledgeView = lazy(() => import('./knowledge/KnowledgeView'))
const CoursePractice = lazy(() => import('./course/CoursePractice'))
const answerDraftKey = (taskId: string) => 'exam.practice.v1:' + taskId

function SavedAttempt({ task, id, notice }: { task: Task, id: string, notice?: string }) {
  const loadAttempt = useCallback((signal: AbortSignal) => getAttempt(id, signal), [id])
  const { state, retry } = useRead(loadAttempt)
  useEffect(() => {
    try {
      sessionStorage.removeItem(answerDraftKey(task.id))
      sessionStorage.removeItem(decisionDraftKey(task.id))
    } catch {
      // Submitted records are read from the server even when storage is unavailable.
    }
  }, [task.id])

  if (state.status === 'loading') {
    return <StatusView kind="loading" message="正在读取已保存的成绩…" />
  }
  if (state.status === 'error') {
    return <StatusView kind="error" message={`已交卷，成绩读取失败。${errorMessage(state.error)}`} onRetry={retry} />
  }
  const attempt = state.data
  const pending = readUnsubmittedAnnotation(task.id, attempt.annotations ?? [])
  return <>
    {pending && <aside className="retained-note" aria-label="本标签页未同步的标注">
      <strong>{pending.action === 'delete' ? '交卷前未完成的删除' : '交卷前未写入的标注草稿'}</strong>
      <p>本标签页保留了这条记录，可复制其中的文字。</p>
      <blockquote>{pending.annotation.quote.replace(/\[\[image:\d+\]\]/g, '〔图〕')
        || '整项批注'}{pending.annotation.note && '（' + pending.annotation.note + '）'}</blockquote>
    </aside>}
    <PracticeView task={task} answers={attempt.answers} attempt={attempt} notice={notice}
      busy={false} submissionError={null} onSelect={() => {}} onSubmit={() => {}} />
  </>
}

function readDraft(task: Task): Answers {
  try {
    const saved = JSON.parse(sessionStorage.getItem(answerDraftKey(task.id)) ?? '{}')
    const entries = task.questions.flatMap(question => {
      const choice = normalizeAnswer(question, saved?.[question.id])
      return choice ? [[question.id, choice]] : []
    })
    return Object.fromEntries(entries)
  } catch {
    return {}
  }
}

type SessionProps = {
  task: Task, onConflict: () => void, onSubmitted: (id: string) => void
  expiresAt?: number
}

function TaskSession(props: SessionProps) {
  const load = useCallback((signal: AbortSignal) => getDecisions(props.task.id, signal), [props.task.id])
  const annotations = useAnnotations(props.task.id, props.onConflict)
  const { state, retry } = useRead(load)
  if (state.status === 'loading') return <StatusView kind="loading" message="正在恢复作答记录…" />
  if (state.status === 'error') return <StatusView kind="error" message={errorMessage(state.error)} onRetry={retry} />
  return <EditableTask {...props} annotations={annotations} initial={state.data.decisions} />
}

function EditableTask({ task, initial, annotations, onConflict, onSubmitted, expiresAt }: SessionProps & {
  initial: Decision[], annotations: ReturnType<typeof useAnnotations>
}) {
  const [, render] = useReducer(value => value + 1, 0)
  const deadline = useRef(expiresAt)
  deadline.current = expiresAt
  const [decisions] = useState(() => createDecisions(task, initial, readDraft(task), render, onConflict, () => deadline.current))
  const answers = decisions.answers
  const [submissionError, setSubmissionError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)

  useEffect(() => {
    if (task.kind !== 'mock') return
    decisions.recover()
    window.addEventListener('online', decisions.recover)
    return () => window.removeEventListener('online', decisions.recover)
  }, [task.kind, decisions])

  useEffect(() => {
    try {
      sessionStorage.setItem(answerDraftKey(task.id), JSON.stringify(answers))
    } catch {
      // Browsers that disable session storage can still submit the in-memory answers.
    }
  }, [answers, task.id])

  function select(questionId: string, optionId: string | null) {
    if (submitting.current) return
    decisions.select(questionId, optionId)
    setSubmissionError(null)
  }

  async function submit() {
    if (submitting.current || decisions.expired()) return
    submitting.current = true
    let final = false
    setBusy(true)
    setSubmissionError(null)
    try {
      if (!await annotations.flush()) return
      const versions = await decisions.submitReady()
      if (!versions || decisions.expired()) return
      const result = await submitTask(task.id, decisions.answers, versions)
      final = true
      onSubmitted(result.attempt_id)
    } catch (error) {
      if (error instanceof ApiError && error.code === 'stale_decision') {
        try {
          if (await decisions.checkVersions()) setSubmissionError(error.message)
        } catch (cause) {
          setSubmissionError('读取其他窗口的记录失败。' + errorMessage(cause))
        }
      } else if (error instanceof ApiError && error.status === 409) {
        final = true
        onConflict()
      } else {
        setSubmissionError(errorMessage(error))
      }
    } finally {
      submitting.current = false
      decisions.finishSubmission(final)
      setBusy(false)
    }
  }

  return <PracticeView task={task} answers={answers} attempt={null} annotationControls={annotations} decisions={decisions}
    expiresAt={expiresAt} onLocked={onConflict} busy={busy} submissionError={submissionError} onSelect={select} onSubmit={submit} />
}

function TaskPage({ taskId }: { taskId?: string }) {
  const load = useCallback(async (signal: AbortSignal) => {
    const requestedAt = performance.now()
    const response = taskId ? await getTask(taskId, signal) : await getToday(signal)
    return { ...response, requestedAt }
  }, [taskId])
  const { state, retry, refresh } = useRead(load)
  const [conflictTaskId, setConflictTaskId] = useState<string | null>(null)
  const [submittedId, setSubmittedId] = useState<string | null>(null)
  const task = state.status === 'ready' ? state.data.task : null
  const attemptId = task?.attempt_id ?? submittedId
  const timed = task?.kind === 'mock' && !attemptId
  const expiresAt = timed && task.deadline && task.server_now && state.status === 'ready'
    ? state.data.requestedAt + Date.parse(task.deadline) - Date.parse(task.server_now) : undefined
  useEffect(() => {
    if (expiresAt === undefined || !Number.isFinite(expiresAt)) return
    const timeout = window.setTimeout(retry, Math.max(150, expiresAt - performance.now()))
    function sync() {
      if (!document.hidden) refresh()
    }
    function restore(event: PageTransitionEvent) { if (event.persisted) sync() }
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('pageshow', restore)
    return () => {
      clearTimeout(timeout)
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('pageshow', restore)
    }
  }, [expiresAt, retry, refresh])
  const hint = state.status === 'ready' && 'learning' in state.data ? state.data.learning : null
  const params = new URLSearchParams(window.location.search)
  const conceptId = taskId && params.get('concept')
  const module = params.get('module')
  const topic = params.get('topic')
  const section = !taskId ? 'today' : attemptId ? 'submitted' : task?.kind ?? 'practice'
  let content
  if (state.status === 'loading') content = <StatusView kind="loading" />
  else if (state.status === 'error') {
    content = <StatusView kind="error" message={`${taskId ? '练习' : '今日任务'}读取失败。${errorMessage(state.error)}`} onRetry={retry} />
  } else if (!task) content = <StatusView kind="empty" onRetry={retry} />
  else if (timed && !Number.isFinite(expiresAt)) {
    content = <StatusView kind="error" message="未能校准模考时间，请重新读取。" onRetry={retry} />
  } else if (expiresAt !== undefined && expiresAt <= performance.now()) {
    content = <StatusView kind="loading" message="正在核对自动收卷结果…" />
  }
  else if (attemptId) {
    content = <SavedAttempt task={task} id={attemptId}
      notice={conflictTaskId === task.id ? '此任务已有正式交卷记录，以下是当时保存的答案和成绩。' : undefined} />
  } else if (conflictTaskId === task.id) {
    content = <StatusView kind="error" message="此任务已交卷，暂未读到作答记录。请重新读取成绩。" onRetry={retry} />
  } else {
    content = <TaskSession key={task.id} task={task} expiresAt={expiresAt} onSubmitted={setSubmittedId}
      onConflict={() => {
        setConflictTaskId(task.id)
        retry()
      }} />
  }
  return <Shell section={section}>
    {module && topic && taskId && conceptId && <a className="learn-back" style={{ marginRight: 18 }}
      href={mapUrl({ module, topic }, attemptId ? taskId : undefined, conceptId)}>
      {attemptId ? '返回考点，确认作答方式' : '返回考点'}</a>}
    {conceptId && <a className="learn-back" href={conceptUrl(conceptId) + (attemptId ? '#practices' : '')}>
      {attemptId ? '返回概念，确认作答方式' : '返回概念'}
    </a>}
    {content}
    {hint && <a className="learning-hint" href={conceptUrl(hint.concept_id)}>
      <strong>继续学习 · {hint.concept}</strong><span>{hint.reason}</span>
    </a>}
  </Shell>
}

export function App() {
  const path = window.location.pathname.replace(/\/$/, '')
  if (!path) return <Shell section="home"><Planner home /></Shell>
  if (path === '/plan') return <Shell section="plan"><Planner /></Shell>
  if (path === '/today') return <TaskPage />
  if (path === '/bank') return <Shell section="bank"><BankView /></Shell>
  if (path === '/course-practice') return <Shell section="course">
    <Suspense fallback={<p role="status">正在读取讲义例题…</p>}><CoursePractice/></Suspense>
  </Shell>
  if (path === '/review') return <Shell section="review"><ReviewHistory /></Shell>
  if (path === '/stats') return <Shell section="stats"><StatsView /></Shell>
  if (path === '/time') return <Shell section="time"><StudyTimeView /></Shell>
  if (path === '/learning') return <Shell section="learning"><LearningCenter /></Shell>
  if (path === '/knowledge') return <Shell section="knowledge">
    <Suspense fallback={<p role="status">正在打开知识地图…</p>}><KnowledgeView /></Suspense>
  </Shell>
  if (path === '/materials') return <Shell section="materials"><Library /></Shell>
  const course = path.match(/^\/materials\/([^/]+)$/)
  if (course) {
    try {
      return <Shell section="materials"><MaterialReader id={decodeURIComponent(course[1])} /></Shell>
    } catch {
      return <Shell section="materials"><p role="alert">资料地址无效。<a href="/materials">返回资料库</a></p></Shell>
    }
  }
  const match = path.match(/^\/practice\/([^/]+)$/)
  if (match) {
    try {
      return <TaskPage taskId={decodeURIComponent(match[1])} />
    } catch {
      // Malformed percent encoding falls through to the invalid-link message.
    }
  }
  return <Shell section="practice"><StatusView kind="error" message="练习地址无效，可从题库重新选题。" /></Shell>
}
