import { useEffect, useState } from 'react'
import type { AssessmentInput, ReviewCorrection } from '../api'

type Fields = AssessmentInput | ReviewCorrection
type Draft<T> = T & { sent?: T }
const memory = new Map<string, Draft<Fields>>()

function readDraft<T extends Fields>(key: string): Draft<T> | undefined {
  if (memory.has(key)) return memory.get(key) as Draft<T>
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (Number.isInteger(value?.version) && typeof value.reflection === 'string' &&
      (typeof value.cause === 'string' || value.score === null || Number.isFinite(value.score))) return value
  } catch { /* Restore the server's version if tab storage is unavailable. */ }
}

function keepDraft(key: string, next?: Draft<Fields>) {
  if (next) memory.set(key, next)
  else memory.delete(key)
  try {
    if (next) sessionStorage.setItem(key, JSON.stringify(next))
    else sessionStorage.removeItem(key)
  } catch { /* Question navigation still retains edits in memory. */ }
}

function same(a: Fields, b: Fields) {
  return a.reflection === b.reflection && ('score' in a && 'score' in b
    ? a.score === b.score : 'cause' in a && 'cause' in b && a.cause === b.cause)
}

// Only a matching sent snapshot can advance a newer draft to the acknowledged
// version. A different window's edit still requires explicit comparison.
function acknowledge<T extends Fields>(key: string, item: T) {
  const latest = readDraft<T>(key)
  const sent = latest?.sent
  if (!latest || !sent || sent.version !== latest.version || sent.version + 1 !== item.version || !same(sent, item)) return latest
  const resolved = same(latest, item) ? undefined : { ...latest, sent: undefined, version: item.version }
  keepDraft(key, resolved)
  return resolved
}

export function useVersionDraft<T extends Fields>(key: string, base: T) {
  const [draft, setDraft] = useState(() => readDraft<T>(key))
  useEffect(() => { setDraft(acknowledge(key, base)) }, [key, base])

  function change(next?: T, sent = draft?.sent) {
    const current = next && { ...next, sent: next.version === sent?.version ? sent : undefined }
    keepDraft(key, current)
    setDraft(current)
  }
  function confirm(item: T) {
    const latest = acknowledge(key, item)
    setDraft(latest)
    return latest
  }
  return { draft, change, confirm }
}
