import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, deleteAnnotation, getAnnotations, putAnnotation } from './api'
import type { Annotation } from './api'
import { errorMessage, useRead } from './useRead'

type Action = 'put' | 'delete'
type Draft = { action: Action; annotation: Annotation; untouched?: boolean }

const draftKey = (taskId: string) => 'exam.annotations.v1:' + taskId

function readDraft(taskId: string): Draft | null {
  try {
    const draft = JSON.parse(sessionStorage.getItem(draftKey(taskId)) ?? 'null') as Draft | null
    if (!draft || (draft.action !== 'put' && draft.action !== 'delete')) return null
    const a = draft.annotation
    if (!a || typeof a.id !== 'string' || typeof a.question_id !== 'string' ||
      typeof a.quote !== 'string' || typeof a.note !== 'string') return null
    const targetValid = (a.target === 'stem' && a.option_id === null) ||
      (a.target === 'option' && typeof a.option_id === 'string')
    const offsetsValid = (a.start === null && a.end === null) ||
      (Number.isInteger(a.start) && Number.isInteger(a.end))
    return targetValid && offsetsValid ? draft : null
  } catch {
    return null
  }
}

export function readUnsubmittedAnnotation(taskId: string, submitted: readonly Annotation[]): Draft | null {
  const draft = readDraft(taskId)
  if (!draft || draft.untouched) return null
  const local = draft.annotation
  const saved = submitted.find(item => item.id === local.id)
  if (draft.action === 'delete') return saved ? draft : null
  if (saved && saved.note === local.note && saved.question_id === local.question_id &&
      saved.target === local.target && saved.option_id === local.option_id &&
      saved.start === local.start && saved.end === local.end && saved.quote === local.quote) return null
  return draft
}

export function useAnnotations(taskId: string, onConflict: () => void) {
  const read = useCallback((signal: AbortSignal) => getAnnotations(taskId, signal), [taskId])
  const { state, retry } = useRead(read)
  const [changes, setChanges] = useState(() => new Map<string, Annotation | null>())
  const items = useMemo(() => {
    const records = new Map<string, Annotation>()
    if (state.status === 'ready') {
      for (const item of state.data.annotations) records.set(item.id, item)
    }
    for (const [id, item] of changes) {
      if (item) records.set(id, item)
      else records.delete(id)
    }
    return Array.from(records.values())
  }, [state, changes])

  const [draft, setDraft] = useState<Draft | null>(() => readDraft(taskId))
  const current = useRef(draft)
  const [busy, setBusy] = useState(false)
  const [writeError, setWriteError] = useState<string | null>(null)
  const pending = useRef<{ action: Action; result: Promise<boolean> } | null>(null)
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  function remember(next: Draft | null) {
    current.current = next
    setDraft(next)
    try {
      if (next) sessionStorage.setItem(draftKey(taskId), JSON.stringify(next))
      else sessionStorage.removeItem(draftKey(taskId))
    } catch {
      // Editing and saving still work when the browser disallows local storage.
    }
  }

  function begin(annotation: Annotation) {
    if (state.status !== 'ready' || pending.current || current.current) return
    const original = items.find(item => item.id === annotation.id)
    remember({ action: 'put', annotation: original ?? annotation, untouched: Boolean(original) })
    setWriteError(null)
  }

  function changeNote(note: string) {
    const edit = current.current
    if (!edit || pending.current) return
    remember({ action: 'put', annotation: { ...edit.annotation, note } })
    setWriteError(null)
  }

  function cancel() {
    if (pending.current) return
    remember(null)
    if (writeError) {
      // A lost response may already have changed the server record.
      setChanges(new Map())
      retry()
    }
    setWriteError(null)
  }

  async function write(action: Action, annotation: Annotation) {
    try {
      let saved: Annotation | null = null
      if (action === 'delete') await deleteAnnotation(taskId, annotation.id)
      else saved = await putAnnotation(taskId, annotation)
      if (!active.current) return false
      setChanges(previous => new Map(previous).set(annotation.id, saved))
      remember(null)
      return true
    } catch (error) {
      if (!active.current) return false
      if (error instanceof ApiError && error.status === 409 && error.code !== 'annotation_anchor_conflict') {
        onConflict()
      } else {
        const reason = action === 'delete' ? '删除批注失败。' : '保存批注失败。'
        setWriteError(reason + errorMessage(error))
      }
      return false
    } finally {
      pending.current = null
      if (active.current) setBusy(false)
    }
  }

  function persist(action: Action): Promise<boolean> {
    if (pending.current) {
      return pending.current.action === action ? pending.current.result : Promise.resolve(false)
    }
    if (state.status !== 'ready') return Promise.resolve(false)
    const edit = current.current
    if (!edit) return Promise.resolve(true)
    if (action === 'put' && edit.untouched) {
      remember(null)
      return Promise.resolve(true)
    }
    if (action !== edit.action) remember({ action, annotation: edit.annotation })
    setBusy(true)
    setWriteError(null)
    const result = write(action, edit.annotation)
    pending.current = { action, result }
    return result
  }

  function flush() {
    return persist(current.current?.action ?? 'put')
  }

  return {
    items, editor: draft?.annotation ?? null, deleting: draft?.action === 'delete', begin, changeNote, cancel,
    save: flush, remove: () => persist('delete'), flush,
    busy, ready: state.status === 'ready', loading: state.status === 'loading', retryLoad: retry,
    error: writeError ?? (state.status === 'error' ? '读取批注失败。' + errorMessage(state.error) : null),
  }
}
