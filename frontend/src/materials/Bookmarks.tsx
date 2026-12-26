import { useState, type FormEvent } from 'react'
import { Bookmark, Pencil, Trash2 } from 'lucide-react'
import { deleteBookmark, getLearning, saveBookmark, type MaterialBookmark, type MaterialDetail } from '../api'
import { LearningDialog } from '../learning/RecordDialog'
import { conceptUrl } from '../learning/summary'
import { errorMessage, useRead } from '../useRead'
import { locationText } from './format'
import { RelatedNotes } from './notes/RelatedNotes'

export function BookmarkDialog({ detail, initial, onClose, onSaved }: {
  detail: MaterialDetail, initial: MaterialBookmark, onClose: () => void, onSaved: (bookmark: MaterialBookmark) => void
}) {
  const { state, retry } = useRead(getLearning)
  const [note, setNote] = useState(initial.note)
  const [conceptId, setConceptId] = useState(initial.concept_id ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const concepts = state.status === 'ready' ? state.data.concepts : []
  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const bookmark = { ...initial, note: note.trim(), concept_id: conceptId || null }
    setBusy(true)
    try {
      await saveBookmark(detail.material.id, bookmark)
      onSaved(bookmark)
    } catch (cause) {
      setError(errorMessage(cause))
      setBusy(false)
    }
  }
  return <LearningDialog title="书签与疑问" busy={busy} onClose={onClose}>
    <form onSubmit={save}>
      <fieldset className="learn-form" disabled={busy}>
        <p>{detail.material.title} · {locationText(detail.material.kind, initial.position)}</p>
        <label>书签或疑问<textarea rows={4} placeholder="留下原话，或留空只记位置" value={note}
          onChange={event => setNote(event.target.value)} /></label>
        <label>关联概念<select value={conceptId} onChange={event => setConceptId(event.target.value)}>
          <option value="">暂不关联</option>
          {conceptId && !concepts.some(topic => topic.id === conceptId) && <option value={conceptId}>保留原概念</option>}
          {concepts.map(topic => <option key={topic.id} value={topic.id}>{topic.module} · {topic.concept}</option>)}
        </select></label>
        {state.status === 'error' && <button type="button" className="secondary" onClick={retry}>重试读取概念</button>}
        {error && <p role="alert" className="learn-error">{error}</p>}
        <button className="primary">保存书签</button>
      </fieldset>
    </form>
  </LearningDialog>
}

export function Bookmarks({ detail, jump, edit, onDeleted }: {
  detail: MaterialDetail, jump: (position: number) => void, edit: (bookmark: MaterialBookmark) => void,
  onDeleted: (id: string) => void
}) {
  const [removing, setRemoving] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function remove() {
    setBusy(true)
    try {
      await deleteBookmark(detail.material.id, removing)
      onDeleted(removing)
      setRemoving('')
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }
  if (!detail.bookmarks.length) return <p className="reader-message">还没有书签。读到想再看一遍的地方，点「记书签」留下位置或疑问。</p>
  return <ol className="reader-bookmarks">{detail.bookmarks.map(bookmark => <li key={bookmark.id}>
    <button className="bookmark-jump" onClick={() => jump(bookmark.position)}>
      <small><Bookmark size={15} />{locationText(detail.material.kind, bookmark.position)}</small>
      <span>{bookmark.note || '位置书签'}</span>
    </button>
    <div className="reader-actions">
      {bookmark.concept_id && <a href={conceptUrl(bookmark.concept_id)}>回看概念</a>}
      <RelatedNotes kind="bookmark" id={bookmark.id}/>
      <button aria-label="编辑书签" onClick={() => edit(bookmark)}><Pencil size={16} /></button>
      <button aria-label="删除书签" onClick={() => { setRemoving(bookmark.id); setError('') }}><Trash2 size={16} /></button>
    </div>
    {removing === bookmark.id && <>
      <div className="reader-actions">
        <button disabled={busy} onClick={remove}>确认删除</button>
        <button disabled={busy} onClick={() => setRemoving('')}>取消</button>
      </div>
      {error && <p role="alert">{error}</p>}
    </>}
  </li>)}</ol>
}
