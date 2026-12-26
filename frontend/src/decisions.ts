import { ApiError, getDecisions, saveDecision, type Answers, type Decision, type Task } from './api'
import { errorMessage } from './useRead'
import { isChosen, isCombination, normalizeAnswer } from './objective'

function blank(id: string, selected?: string, written = false): Decision {
  return { question_id: id, version: 0, note: '', excluded: [], uncertain: [], confidence: 'unknown',
    seconds: null, selected: selected ?? null, choices: written || selected === undefined ? [] : [selected] }
}

function sameRecord(a: Decision, b: Decision) {
  return a.selected === b.selected && a.note === b.note && a.confidence === b.confidence &&
    a.seconds === b.seconds && JSON.stringify([a.choices, a.excluded, a.uncertain]) === JSON.stringify([b.choices, b.excluded, b.uncertain])
}

export const decisionDraftKey = (taskId: string) => 'exam.decisions.v1:' + taskId

type Pending = { draft: Decision, sent?: Decision }

function readPending(task: Task): Pending[] {
  try {
    const records: (Pending | Decision)[] = JSON.parse(sessionStorage.getItem(decisionDraftKey(task.id)) ?? '[]')
    const valid = (record: Decision) => {
      const question = task.questions.find(q => q.id === record.question_id)
      if (!question || typeof record.note !== 'string' || !Number.isInteger(record.version) || !Array.isArray(record.choices)) return false
      const ids = new Set(question.options.map(o => o.id))
      const selected = record.selected === null ? null : normalizeAnswer(question, record.selected)
      if (selected === undefined || ![record.excluded, record.uncertain].every(list =>
        Array.isArray(list) && list.every(id => ids.has(id)))) return false
      record.selected = selected
      if (question.question_type === 'written') return !record.choices.length
      const choices = record.choices.map(value => value === '' && isCombination(question.question_type)
        ? '' : normalizeAnswer(question, value))
      if (choices.some(value => value === undefined)) return false
      record.choices = choices as string[]
      return true
    }
    return records.map(item => 'draft' in item ? item : { draft: item }).filter(({ draft, sent }: Pending) =>
      valid(draft) && (!sent || (sent.question_id === draft.question_id && valid(sent))))
  } catch {
    return []
  }
}

export function createDecisions(task: Task, initial: Decision[], legacy: Answers, update: () => void, locked: () => void,
  deadline: () => number | undefined) {
  const key = decisionDraftKey(task.id)
  const written = new Set(task.questions.filter(q => q.question_type === 'written').map(q => q.id))
  const records = new Map(initial.map(record => [record.question_id, record]))
  const dirty = new Set<string>()
  const unconfirmed = new Map<string, Decision>()
  const writes = new Map<string, Promise<boolean>>()
  const failed = new Map<string, { message: string, stale: boolean }>()
  const fractions = new Map<string, number>()
  let current = ''
  let since: number | null = null
  let delay: number | undefined
  let stopped = false
  let submitting = false
  let reloading = false
  let recovering = 0

  function expired() {
    const end = deadline()
    return end !== undefined && performance.now() >= end
  }

  for (const [id, option] of Object.entries(legacy)) {
    if (!records.has(id)) {
      records.set(id, blank(id, option, written.has(id)))
      dirty.add(id)
    }
  }
  for (const { draft, sent } of readPending(task)) {
    const id = draft.question_id
    const saved = records.get(id)
    if (saved && saved.version > 0 && sameRecord(draft, saved)) continue
    dirty.add(id)
    if (saved && sent && saved.version === sent.version + 1 && sameRecord(sent, saved)) {
      records.set(id, { ...draft, version: saved.version })
      continue
    }
    records.set(id, draft)
    if (saved && saved.version > draft.version) {
      failed.set(id, { message: '另一窗口已更新这道题。请复制需要保留的草稿，再载入最新记录。', stale: true })
    } else if (sent) unconfirmed.set(id, sent)
  }

  function remember() {
    try {
      if (dirty.size) sessionStorage.setItem(key, JSON.stringify(Array.from(dirty, id => ({
        draft: get(id), sent: unconfirmed.get(id),
      }))))
      else sessionStorage.removeItem(key)
    } catch {
      // The server save remains available when browser storage is disabled.
    }
    update()
  }

  function get(id: string) {
    return records.get(id) ?? blank(id)
  }

  function change(id: string, fields: Partial<Decision>) {
    if (failed.get(id)?.stale || stopped || submitting || expired()) return
    records.set(id, { ...get(id), ...fields })
    dirty.add(id)
    remember()
    clearTimeout(delay)
    if ((task.kind === 'paper' && !written.has(id)) ||
        (task.kind === 'mock' && (('selected' in fields && !written.has(id)) || (deadline() ?? Infinity) - performance.now() <= 10000))) {
      if (!failed.has(id)) void flush(id)
    } else {
      delay = window.setTimeout(() => { if (!failed.has(id)) void flush(id) }, 500)
    }
  }

  function select(id: string, optionId: string | null) {
    const question = task.questions.find(q => q.id === id)
    if (!question) return
    const record = get(id)
    const multi = isCombination(question.question_type)
    let selected = optionId === null ? null : normalizeAnswer(question, optionId)
    if (selected === undefined) return
    if (written.has(id)) {
      if (record.selected !== selected) change(id, { selected })
      return
    }
    // A bubble toggles one letter. A confirmed OCR combination replaces the whole set.
    if (multi && selected?.length === 1) {
      const before = record.selected || ''
      selected = before.includes(selected) ? before.replace(selected, '') || null : [...before, selected].sort().join('')
    }
    if (record.selected === selected) return
    const choices = selected || multi ? [...record.choices, selected ?? ''] : record.choices
    change(id, { selected, choices, excluded: record.excluded.filter(value => !isChosen(question.question_type, selected, value)) })
  }

  function mark(id: string, optionId: string, field: 'excluded' | 'uncertain') {
    const record = get(id)
    const question = task.questions.find(q => q.id === id)
    if (!question || (field === 'excluded' && isChosen(question.question_type, record.selected, optionId))) return
    const excluded = record.excluded.filter(value => value !== optionId)
    const uncertain = record.uncertain.filter(value => value !== optionId)
    if (!record[field].includes(optionId)) {
      if (field === 'excluded') excluded.push(optionId)
      else uncertain.push(optionId)
    }
    change(id, { excluded, uncertain })
  }

  function checkpoint() {
    if (since === null || !current) return
    const now = performance.now()
    const elapsed = Math.max(now - since, 0) + (fractions.get(current) ?? 0)
    since = now
    fractions.set(current, elapsed % 1000)
    const record = get(current)
    if (failed.get(current)?.stale || (elapsed < 1000 && record.seconds !== null)) return
    records.set(current, { ...record, seconds: (record.seconds ?? 0) + Math.floor(elapsed / 1000) })
    dirty.add(current)
    remember()
  }

  // Serialize writes for a question. A response acknowledges only the snapshot sent.
  async function drain(id: string) {
    while (dirty.has(id) && !expired()) {
      // If the server wrote an earlier payload but the response was lost, replay
      // exactly that payload to recover its version before sending later edits.
      const sent = unconfirmed.get(id) ?? get(id)
      unconfirmed.set(id, sent)
      remember()
      try {
        const saved = await saveDecision(task.id, sent)
        unconfirmed.delete(id)
        const latest = get(id)
        if (sent === latest || sameRecord(latest, saved)) {
          dirty.delete(id)
          records.set(id, saved)
        } else {
          records.set(id, { ...latest, version: saved.version })
        }
        failed.delete(id)
        remember()
      } catch (cause) {
        if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500) unconfirmed.delete(id)
        if (cause instanceof ApiError && cause.code === 'decisions_locked') {
          stopped = true
          locked()
          return false
        }
        const stale = cause instanceof ApiError && cause.status === 409
        failed.set(id, { stale, message: errorMessage(cause) })
        remember()
        return false
      }
    }
    return true
  }

  function flush(id: string) {
    if (stopped || expired() || failed.get(id)?.stale) return Promise.resolve(false)
    if (id === current) checkpoint()
    const writing = writes.get(id)
    if (writing) return writing
    if (!dirty.has(id)) return Promise.resolve(true)
    const request = drain(id).finally(() => {
      writes.delete(id)
      update()
    })
    writes.set(id, request)
    update()
    return request
  }

  function pause() {
    checkpoint()
    since = null
    clearTimeout(delay)
  }

  function recover() {
    if (stopped || submitting || expired() || recovering) return
    const pending = Array.from(dirty).filter(id => !failed.get(id)?.stale)
    if (!pending.length) return
    recovering = pending.length
    update()
    for (const id of pending) {
      void flush(id).finally(() => {
        recovering--
        update()
      })
    }
  }

  function resume() {
    if (current && !document.hidden && since === null && !stopped && !submitting) since = performance.now()
  }

  function visit(id: string) {
    current = id
    resume()
    function hide() {
      pause()
      if (!failed.has(id)) void flush(id)
    }
    function visibility() { if (document.hidden) hide(); else resume() }
    const tick = window.setInterval(checkpoint, 1000)
    const autosave = window.setInterval(() => {
      if (since !== null && !failed.has(id)) void flush(id)
    }, 15000)
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', resume)
    return () => {
      clearInterval(tick)
      clearInterval(autosave)
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', resume)
      pause()
      current = ''
      if (!failed.has(id) && dirty.has(id)) void flush(id)
    }
  }

  async function leave() {
    pause()
    if (!current || await flush(current)) return true
    resume()
    return false
  }

  async function checkVersions() {
    const { decisions } = await getDecisions(task.id)
    const versions = new Map(decisions.map(row => [row.question_id, row.version]))
    for (const { id } of task.questions) {
      if (get(id).version !== (versions.get(id) ?? 0)) {
        failed.set(id, { stale: true, message: '另一窗口已修改作答，请核对最新记录后交卷。' })
      }
    }
    update()
    return !failed.size
  }

  async function submitReady() {
    pause()
    // Keep this snapshot fixed even across visibilitychange and pageshow.
    submitting = true
    for (const id of dirty) if (!await flush(id)) return null
    if (!await checkVersions()) return null
    return Object.fromEntries(Array.from(records).flatMap(([id, row]) =>
      row.version > 0 ? [[id, row.version]] : []))
  }

  function finishSubmission(final:boolean) {
    if(final) stopped=true
    submitting=false
    if(!stopped)resume()
  }

  async function reload(id: string) {
    if (reloading) return
    reloading = true
    update()
    try {
      const { decisions } = await getDecisions(task.id)
      const latest = decisions.find(record => record.question_id === id)
      records.set(id, latest ?? blank(id))
      unconfirmed.delete(id)
      dirty.delete(id)
      failed.delete(id)
      fractions.delete(id)
      if (current === id && since !== null) since = performance.now()
      remember()
    } catch (cause) {
      failed.set(id, { stale: true, message: errorMessage(cause) })
    } finally {
      reloading = false
      update()
    }
  }

  return {
    get, change, select, mark, visit, leave, finishSubmission, submitReady, checkVersions, flush, reload, expired, recover,
    get recovering() { return recovering },
    get error() {
      const id = failed.keys().next().value
      return id ? { id, ...failed.get(id)! } : null
    },
    get saving() { return writes.size > 0 || reloading },
    get answers(): Answers {
      return Object.fromEntries(Array.from(records).flatMap(([id, row]) =>
        row.selected === null ? [] : [[id, row.selected]]))
    },
  }
}

export type DecisionSession = ReturnType<typeof createDecisions>
