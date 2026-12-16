import { useCallback, useEffect, useRef, useState } from 'react'
import { generateReview, getAttempt, type Attempt, type ReviewItem, type ReviewMode } from '../api'
import { errorMessage } from '../useRead'

// A poll can start before a correction or adoption and arrive after its PUT/POST.
// Preserve newer personal fields while accepting changes to the server's rules.
function merge(next: ReviewItem, old?: ReviewItem): ReviewItem {
  if (!old) return next
  const personal = old.version > next.version ? old : next
  const plan = next.plan_item_id ? next : old
  return {
    ...next, cause: personal.cause, reflection: personal.reflection, version: personal.version,
    plan_item_id: plan.plan_item_id, plan_day: plan.plan_day, plan_status: plan.plan_status,
    concept_id: plan.concept_id ?? next.concept_id ?? old.concept_id,
    ai_prompt: next.ai_prompt ?? old.ai_prompt,
  }
}

export function useReview(initial: Attempt | null) {
  const [attempt, setAttempt] = useState(initial)
  const [pending, setPending] = useState<ReviewMode>()
  const [error, setError] = useState('')
  const reading = useRef<AbortController | null>(null)
  const id = initial?.id

  const accept = useCallback((data: Attempt) => {
    setAttempt(previous => {
      if (!previous?.review || !data.review) return data
      const old = new Map(previous.review.items.map(item => [item.question_id, item]))
      return { ...data, review: { ...data.review, items: data.review.items.map(item => merge(item, old.get(item.question_id))) } }
    })
    setError('')
  }, [])

  const reload = useCallback(async () => {
    if (!id) return
    reading.current?.abort()
    const controller = new AbortController()
    reading.current = controller
    try {
      const next = await getAttempt(id, controller.signal)
      if (!controller.signal.aborted) accept(next)
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorMessage(cause))
    }
  }, [id, accept])

  useEffect(() => {
    if (!attempt?.review || pending) return
    function refresh() { if (!document.hidden) void reload() }
    function restore(event: PageTransitionEvent) { if (event.persisted) refresh() }
    window.addEventListener('focus', refresh)
    window.addEventListener('pageshow', restore)
    return () => {
      window.removeEventListener('focus', refresh)
      window.removeEventListener('pageshow', restore)
    }
  }, [Boolean(attempt?.review), pending, reload])

  useEffect(() => {
    if (attempt?.review_status !== 'running' || pending || error) return
    const timer = window.setTimeout(reload, 1400)
    return () => clearTimeout(timer)
  }, [attempt, reload, pending, error])

  useEffect(() => () => reading.current?.abort(), [])

  async function generate(mode: ReviewMode) {
    if (!id || pending) return
    reading.current?.abort()
    setPending(mode)
    setError('')
    try {
      accept(await generateReview(id, mode))
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setPending(undefined)
    }
  }

  function update(next: ReviewItem) {
    setAttempt(previous => {
      if (!previous?.review) return previous
      const items = previous.review.items.map(old => old.question_id === next.question_id ? merge(next, old) : old)
      return { ...previous, review: { ...previous.review, items } }
    })
  }
  return { attempt, pending, error, generate, update, reload }
}

export type ReviewSession = ReturnType<typeof useReview>
