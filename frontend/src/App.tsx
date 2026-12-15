import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, getAttempt, getTask, getToday, submitTask } from './api'
import type { Answers, Task } from './api'
import { PracticeView, Shell, StatusView } from './PracticeView'
import { BankView } from './BankView'
import { errorMessage, useRead } from './useRead'
import { readUnsubmittedAnnotation, useAnnotations } from './useAnnotations'

function SavedAttempt({ task, id, notice }: { task: Task, id: string, notice?: string }) {
  const loadAttempt = useCallback((signal: AbortSignal) => getAttempt(id, signal), [id])
  const { state, retry } = useRead(loadAttempt)
  useEffect(() => {
    try {
      sessionStorage.removeItem('exam.practice.v1:' + task.id)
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

function readDraft(task: Task, key?: string): Answers {
  if (!key || task.attempt_id) return {}
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? '{}')
    const entries = task.questions.flatMap(question => {
      const option = question.options.find(item => item.id === saved?.[question.id])
      return option ? [[question.id, option.id]] : []
    })
    return Object.fromEntries(entries)
  } catch {
    return {}
  }
}

function TaskSession({ task, onConflict, onSubmitted, draftKey }: {
  task: Task, onConflict: () => void, onSubmitted: (id: string) => void, draftKey?: string
}) {
  const [answers, setAnswers] = useState<Answers>(() => readDraft(task, draftKey))
  const annotations = useAnnotations(task.id, onConflict)
  const [submissionError, setSubmissionError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)

  useEffect(() => {
    if (!draftKey) return
    try {
      sessionStorage.setItem(draftKey, JSON.stringify(answers))
    } catch {
      // Browsers that disable session storage can still submit the in-memory answers.
    }
  }, [answers, draftKey])

  function select(questionId: string, optionId: string) {
    if (submitting.current) return
    setAnswers(previous => ({ ...previous, [questionId]: optionId }))
    setSubmissionError(null)
  }

  async function submit() {
    if (submitting.current) return
    submitting.current = true
    setBusy(true)
    setSubmissionError(null)
    try {
      if (!await annotations.flush()) return
      const result = await submitTask(task.id, answers)
      onSubmitted(result.attempt_id)
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        onConflict()
      } else {
        setSubmissionError(errorMessage(error))
      }
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return <PracticeView task={task} answers={answers} attempt={null} annotationControls={annotations}
    busy={busy} submissionError={submissionError} onSelect={select} onSubmit={submit} />
}

function TaskPage({ taskId }: { taskId?: string }) {
  const load = useCallback((signal: AbortSignal) =>
    taskId ? getTask(taskId, signal) : getToday(signal), [taskId])
  const { state, retry } = useRead(load)
  const [conflictTaskId, setConflictTaskId] = useState<string | null>(null)
  const [submittedId, setSubmittedId] = useState<string | null>(null)
  if (state.status === 'loading') return <StatusView kind="loading" />
  if (state.status === 'error') {
    return <StatusView kind="error" message={`${taskId ? '自选练习' : '今日任务'}读取失败。${errorMessage(state.error)}`} onRetry={retry} />
  }
  const { task } = state.data
  if (!task) return <StatusView kind="empty" onRetry={retry} />

  const hasConflict = conflictTaskId === task.id
  const attemptId = task.attempt_id ?? submittedId
  if (attemptId) return <SavedAttempt task={task} id={attemptId}
    notice={hasConflict ? '此任务已有正式交卷记录，以下是当时保存的答案和成绩。' : undefined} />
  if (hasConflict && !task.attempt_id) {
    return <StatusView kind="error" message="此任务已交卷，暂未读到作答记录。请重新读取成绩。" onRetry={retry} />
  }
  return <TaskSession key={task.id} task={task}
    draftKey={taskId ? 'exam.practice.v1:' + task.id : undefined}
    onSubmitted={setSubmittedId}
    onConflict={() => {
      setConflictTaskId(task.id)
      retry()
    }} />
}

export function App() {
  const path = window.location.pathname.replace(/\/$/, '')
  const section = path === '/bank' ? 'bank' : path ? 'practice' : 'today'
  useEffect(() => {
    const titles = { bank: '题库', today: '今日任务', practice: '自选练习' }
    document.title = titles[section] + ' · 备考手记'
  }, [section])

  let page
  if (section === 'today') page = <TaskPage />
  else if (section === 'bank') page = <BankView />
  else {
    const match = path.match(/^\/practice\/([^/]+)$/)
    page = <StatusView kind="error" message="练习地址无效，可从题库重新选题。" />
    if (match) {
      try {
        page = <TaskPage taskId={decodeURIComponent(match[1])} />
      } catch {
        // The default message handles a malformed URL.
      }
    }
  }
  return <Shell section={section}>{page}</Shell>
}
