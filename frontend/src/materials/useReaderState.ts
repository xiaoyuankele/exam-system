import { useCallback, useEffect, useRef, useState } from 'react'
import { getLearning, saveBookmark, savePosition, type MaterialBookmark, type MaterialDetail, type MaterialInfo } from '../api'
import { errorMessage } from '../useRead'
import { limitPosition } from './format'

type PendingLink = { id: string, day: string, position: number }
const positionKey = (id: string) => 'exam.position:' + id

function readPending(key: string) {
  try { return JSON.parse(sessionStorage.getItem(key) ?? 'null') } catch { return null }
}

function remember(key: string, value: PendingLink | number | null) {
  try {
    if (value == null) sessionStorage.removeItem(key)
    else sessionStorage.setItem(key, JSON.stringify(value))
  } catch { /* Continue with the in-memory queue when session storage is disabled. */ }
}

export function resumePosition(info: MaterialInfo) {
  const local = readPending(positionKey(info.id))
  return typeof local === 'number' ? limitPosition(info, local) : info.position
}

export function usePosition(info: MaterialInfo) {
  const [position, setPosition] = useState(() => {
    const target = new URLSearchParams(location.search).get('position')
    return limitPosition(info, target ? Number(target) : resumePosition(info))
  })
  const [error, setError] = useState('')
  const desired = useRef(position)
  const saved = useRef<number | undefined>(readPending(positionKey(info.id)) == null ? info.position : undefined)
  const pending = useRef(false)
  const persist = useCallback(async () => {
    if (pending.current) return
    pending.current = true
    try {
      while (saved.current !== desired.current) {
        remember(positionKey(info.id), desired.current)
        const next = desired.current
        await savePosition(info.id, next)
        saved.current = next
        if (readPending(positionKey(info.id)) === next) remember(positionKey(info.id), null)
      }
      setError('')
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      pending.current = false
    }
  }, [info.id])

  function move(value: number, immediate = true) {
    const next = limitPosition(info, value)
    desired.current = next
    setPosition(next)
    remember(positionKey(info.id), pending.current || next !== saved.current ? next : null)
    if (immediate || saved.current === undefined || Math.abs(next - saved.current) >= 5) void persist()
  }

  useEffect(() => {
    const url = new URL(location.href)
    // Once the link has located its destination, reloads should use the latest progress.
    if (url.searchParams.has('position')) {
      url.searchParams.delete('position')
      history.replaceState(null, '', url)
    }
    void persist()
    function flush() { void persist() }
    function hide() { if (document.hidden) flush() }
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', hide)
      flush()
    }
  }, [persist])
  return { position, move, error, persist }
}

export function useQuickLink({ material, bookmarks }: MaterialDetail, addMark: (mark: MaterialBookmark) => void) {
  const key = 'exam.course-link:' + material.id
  const [pending, setPending] = useState<PendingLink | undefined>(() => {
    const value = readPending(key)
    if (typeof value?.id === 'string' && typeof value.day === 'string' && Number.isFinite(value.position)
      && !bookmarks.some(mark => mark.id === value.id)) return value
  })
  const [linking, setLinking] = useState(false)
  const [savedConcept, setSavedConcept] = useState('')

  function clear() {
    remember(key, null)
    setPending(undefined)
  }

  async function attach(source: PendingLink, linked?: { concept_id: string, note: string }) {
    setSavedConcept('')
    setLinking(true)
    remember(key, source)
    setPending(source)
    try {
      if (!linked) {
        const { concepts } = await getLearning()
        for (const topic of concepts) {
          const entry = topic.records.find(record => record.id === source.id && record.day === source.day
            && record.source_id === 'material-' + material.id)
          if (entry) {
            linked = { concept_id: topic.id, note: entry.unresolved || entry.self_explanation || entry.question || entry.concept }
            break
          }
        }
      }
      if (!linked) return
      const mark = { id: source.id, position: source.position, ...linked }
      await saveBookmark(material.id, mark)
      addMark(mark)
      setSavedConcept(linked.concept_id)
      clear()
    } catch {
      // The learning record has already been committed. Retry the link only.
    } finally {
      setLinking(false)
    }
  }
  return { pending, linking, savedConcept, attach, clear }
}
