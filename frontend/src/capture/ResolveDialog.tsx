import { useState, type FormEvent } from 'react'
import { ApiError, getCapture, resolveCaptures, type Capture, type CaptureEntry, type LearningConcept } from '../api'
import { LearningDialog } from '../learning/RecordDialog'
import { errorMessage } from '../useRead'

export const kinds = { note: '笔记', question: '疑问', tip: '技巧', reflection: '反思' }
type Worksheet = { version: number, entries: CaptureEntry[] }
const key = (id: string) => 'exam.capture-edit:' + id

function initial(item: Capture): Worksheet {
  const entries = item.suggestions.map(({ module, concept, kind, content }) => ({ module, concept, kind, content }))
  if (!entries.length) entries.push({ module: item.context.module || '', concept: item.context.concept || '',
    kind: 'note', content: [item.text, item.extracted_text].filter(Boolean).join('\n') })
  return { version: item.version, entries }
}

function restore(item: Capture): Worksheet {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key(item.id)) ?? 'null')
    if (saved?.entries?.length && Number.isInteger(saved.version)) return saved
  } catch { /* Suggestions are always available from the original. */ }
  return initial(item)
}

function persist(id: string, draft?: Worksheet) {
  try {
    if (draft) sessionStorage.setItem(key(id), JSON.stringify(draft))
    else sessionStorage.removeItem(key(id))
  } catch { /* Keep in-memory edits when storage is unavailable. */ }
}

export default function ResolveDialog({ items, concepts, close, complete }: {
  items: Capture[], concepts: LearningConcept[], close: () => void, complete: (items: Capture[]) => void
}) {
  const [records, setRecords] = useState(items)
  const [work, setWork] = useState(() => items.map(restore))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const stale = work.some((draft, i) => draft.version !== records[i].version)
  const locked = records.some(item => item.status !== 'pending')

  function edit(index: number, entries: CaptureEntry[]) {
    const item = records[index]
    const next = { entries, version: item.version }
    persist(item.id, next)
    setWork(work.map((draft,i) => i === index ? next : draft))
    setError('')
  }

  async function refresh() {
    setBusy(true)
    try {
      const latest = await Promise.all(records.map(item => getCapture(item.id)))
      setRecords(latest)
      setConflict(false)
      setError('')
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy || stale || locked || conflict) return
    if (work.some(row => row.entries.some(entry => !entry.module.trim() || !entry.concept.trim() || !entry.content.trim()
        || [...entry.content].length > 10000))) {
      setError('请逐项填写模块、概念和内容，每项内容最多 10000 字。')
      return
    }
    setBusy(true)
    setError('')
    try {
      const result = await resolveCaptures(records.map(({id,version},i) => ({
        id, version, action: 'file', entries: work[i].entries,
      })))
      result.items.forEach(item => persist(item.id))
      complete(result.items)
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) setConflict(true)
      setError(errorMessage(cause))
      setBusy(false)
    }
  }

  const options = new Set(concepts.map(topic => topic.module))
  records.forEach(note => note.suggestions.forEach(s => { if (s.module) options.add(s.module) }))
  return <LearningDialog title={records.length > 1 ? '批量核对速记' : '核对速记'} busy={busy} onClose={close}>
    <form className="learn-form capture-resolve" onSubmit={save}>
      <p>核对后再写入学习日志。系统建议和个人反思都不会计为本人复述或独立作答。</p>
      <datalist id="capture-modules">{[...options].map(name => <option key={name} value={name} />)}</datalist>
      {records.map((item,i) => {
        const draft = work[i]
        const outdated = item.version !== draft.version
        const entries = draft.entries
        function replace(j: number, patch: Partial<CaptureEntry>) {
          edit(i, entries.map((entry,n) => n === j ? { ...entry, ...patch } : entry))
        }
        return <section key={item.id} className="capture-group">
          <small>{i + 1} / {records.length}　{item.day} · {item.context.title || item.context.concept || '随手记'}</small>
          {item.text && <blockquote>{item.text}</blockquote>}
          {item.extracted_text && <p className="capture-raw">识别文字　{item.extracted_text}</p>}
          {item.duplicate_of && <p className="capture-warning">可能重复，请核对原件后再确认。</p>}
          {item.status !== 'pending' ? <p role="alert">此条已{item.status === 'filed' ? '整理' : '跳过'}。本批未提交，请关闭后重新选择。</p>
            : outdated && <div className="capture-conflict">
              <p>速记已更新。最新建议如下，请与保留的手稿对照。</p>
              {item.suggestions.map((s,n) => <p key={n}>{s.module} / {s.concept} · {s.content}</p>)}
              <button type="button" className="secondary" onClick={() => edit(i, entries)}>保留修改并核对新版</button>
              <button type="button" className="learn-link" onClick={() => edit(i, initial(item).entries)}>采用新版建议</button>
            </div>}
          <fieldset disabled={busy || outdated || locked || conflict}>
            {entries.map((entry,j) => {
              const hint = item.suggestions[j]
              const list = 'concepts-' + i + '-' + j
              return <div key={j} className="capture-part">
                <div className="learn-row">
                  <strong>第 {j + 1} 项</strong>
                  {entries.length > 1 && <button type="button" className="learn-link" onClick={() =>
                    edit(i,entries.filter((_,n) => n !== j))}>移除此项</button>}
                </div>
                {hint && <small>{hint.origin === 'model' ? '本机建议' : '规则建议'} · {hint.reason}</small>}
                <div className="learn-pair">
                  <label>模块<input list="capture-modules" required value={entry.module} placeholder="如资料分析"
                    onChange={e => replace(j,{module:e.target.value})} /></label>
                  <label>概念<input list={list} required value={entry.concept} placeholder="填写或选择"
                    onChange={e => replace(j,{concept:e.target.value})} /></label>
                </div>
                <datalist id={list}>{concepts.filter(t => t.module === entry.module).map(t => <option key={t.id} value={t.concept} />)}</datalist>
                <label>类型<select aria-label="类型" value={entry.kind} onChange={e => replace(j,{kind:e.target.value as CaptureEntry['kind']})}>
                  {Object.entries(kinds).map(([value,name]) => <option value={value} key={value}>{name}</option>)}
                </select></label>
                <label>内容<textarea aria-label="内容" required rows={3} value={entry.content} onChange={e => replace(j,{content:e.target.value})} /></label>
              </div>
            })}
            <button className="learn-link" type="button" onClick={() => edit(i, [...entries, {
              module:entries[0].module,concept:entries[0].concept,kind:'note',content:'',
            }])}>拆分一项</button>
          </fieldset>
        </section>
      })}
      <div className="capture-submit">
        {error && <p role="alert">{error} 修改已保留。</p>}
        {conflict && <button type="button" disabled={busy} className="learn-link" onClick={refresh}>读取最新版本</button>}
        <div className="learn-row">
          <small>{records.length} 条原话 · 共 {work.reduce((n,d) => n+d.entries.length,0)} 项</small>
          <button className="primary" disabled={busy || locked || stale || conflict}>确认整理</button>
        </div>
      </div>
    </form>
  </LearningDialog>
}
