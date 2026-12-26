import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Check, X } from 'lucide-react'
import { ApiError, saveCapture, type Capture, type CaptureContext } from '../api'
import { LearningDialog } from '../learning/RecordDialog'
import { QuickMath } from '../writing/QuickMath'
import { errorMessage } from '../useRead'
import { inboxUrl, type CaptureSource } from './CaptureProvider'
import { MediaInput } from './MediaInput'
import { keepMedia, loadMedia, forgetMedia, encodeMedia, cleanupMedia, temporaryMedia } from './media'

interface Draft {
  id: string
  day: string
  text: string
  context: CaptureContext
  label?: string
  mediaId?: string
  sent?: boolean
}

const volatileDrafts = new Map<string, Draft>()
function remember(key: string, draft?: Draft) {
  volatileDrafts.delete(key)
  try {
    if (draft) sessionStorage.setItem(key, JSON.stringify(draft))
    else sessionStorage.removeItem(key)
  } catch {
    if (draft) volatileDrafts.set(key, draft)
  }
}

function read(key: string): Draft | undefined {
  if (volatileDrafts.has(key)) return volatileDrafts.get(key)
  try {
    const draft = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (typeof draft?.id === 'string' && typeof draft.text === 'string' && draft.context?.kind) return draft
  } catch { /* Unavailable tab storage */ }
}

export default function CaptureDialog({ origin, close, saved }: {
  origin: CaptureSource, close: () => void, saved: (item: Capture) => void
}) {
  const ctx = origin.context
  const key = 'exam.capture:' + JSON.stringify([ctx.kind,ctx.material_id,ctx.plan_item_id,ctx.concept_id,ctx.concept,ctx.task_id,ctx.question_id])
  const field = useRef<HTMLTextAreaElement>(null)
  const fresh = (): Draft => ({ id: crypto.randomUUID(), day: origin.day!, text: '', context: ctx, label: origin.label })
  const [restored, setRestored] = useState(() => read(key))
  const [draft, setDraft] = useState<Draft>(() => restored ?? fresh())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [file, setFile] = useState<Blob>()
  const [loadingFile, setLoadingFile] = useState(Boolean(draft.mediaId))
  const [recording, setRecording] = useState(false)
  const length = [...draft.text].length
  const valid = draft.day && length <= 10000 && (draft.text.trim() || file) && !recording && !loadingFile && (!draft.mediaId || file)
  useEffect(() => { field.current?.focus(); void cleanupMedia() }, [])
  useEffect(() => {
    if (!restored?.mediaId) return
    let active = true
    loadMedia(restored.mediaId).catch(() => undefined).then(blob => {
      if (!active) return
      setFile(blob)
      setLoadingFile(false)
      if (!blob) setError('草稿附件未能恢复，请重新选择原件，或移除附件后仅保存文字。')
    })
    return () => { active = false }
  }, [restored])

  function change(patch: Partial<Draft>) {
    const next = { ...draft, ...patch, sent: false, id: draft.sent ? crypto.randomUUID() : draft.id }
    setDraft(next)
    remember(key, next.text || next.mediaId ? next : undefined)
    setConflict(false)
    setError('')
  }

  function changeMedia(next?: Blob) {
    forgetMedia(draft.mediaId)
    const mediaId = next ? Date.now() + '-' + crypto.randomUUID() : undefined
    setFile(next)
    change({ mediaId })
    if (next && mediaId) {
      setLoadingFile(true)
      void keepMedia(mediaId, next).finally(() => setLoadingFile(false))
    }
  }

  function discard() {
    remember(key)
    forgetMedia(draft.mediaId)
    setFile(undefined)
    setRestored(undefined)
    setDraft(fresh())
    setError('')
    setConflict(false)
    field.current?.focus()
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!valid || busy || conflict) return
    setBusy(true)
    setError('')
    const sent = { ...draft, sent: true }
    remember(key, sent)
    setDraft(sent)
    try {
      const attachment = file ? await encodeMedia(file) : undefined
      const result = await saveCapture(draft.id, { day: draft.day, text: draft.text, context: draft.context, attachment })
      remember(key)
      forgetMedia(draft.mediaId)
      saved(result)
    } catch (cause) {
      setConflict(cause instanceof ApiError && cause.status === 409)
      setError(errorMessage(cause))
      setBusy(false)
    }
  }

  return <LearningDialog title="一句话速记" busy={busy || recording || loadingFile} onClose={close}>
    <form onSubmit={save} className="capture-form">
      <fieldset disabled={busy}>
        {restored && <p className="capture-recovery">已恢复本标签页的草稿，保留原出处。
          <button type="button" className="learn-link" disabled={recording || loadingFile} onClick={discard}>放弃草稿</button></p>}
        <div className="capture-source">
          <span>{draft.label || '手动速记'}</span>
          <input type="date" aria-label="记录日期" required value={draft.day} onChange={e => change({ day: e.target.value })} />
        </div>
        {draft.context.quote && <blockquote>
          <span>{draft.context.quote}</span>
          <button type="button" aria-label="移除引用" onClick={() => change({ context: { ...draft.context, quote: undefined } })}><X size={16} /></button>
        </blockquote>}
        <textarea id="capture-words" ref={field} rows={4} aria-label="速记原话" value={draft.text}
          placeholder="比如，为什么这里要除以上一期？"
          onChange={e => change({ text: e.target.value })}
          onKeyDown={e => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229 && !e.repeat) {
              e.preventDefault()
              e.currentTarget.form?.requestSubmit()
            }
          }} />
        <QuickMath field="capture-words" disabled={busy || recording}/>
        {length > 10000 && <p role="alert">原话超过 10000 字，请分条保存。</p>}
        <MediaInput file={file} change={changeMedia} recording={recording} setRecording={setRecording} disabled={busy || loadingFile} />
        {volatileDrafts.has(key) || temporaryMedia(draft.mediaId)
          ? <p role="alert">浏览器仅能在此页面临时保留完整草稿，离开或刷新前请先保存。</p>
          : file && !loadingFile && <p>附件草稿可在此标签页刷新后恢复。关闭标签页前请先保存，或移除附件。</p>}
        {draft.mediaId && !loadingFile && !file && <button className="learn-link" type="button" onClick={() => changeMedia()}>移除附件</button>}
        <p>原话先存入收件箱，确认整理后才记入学习日志。</p>
        {error && <p role="alert">{error} 草稿已保留。</p>}
        {conflict && <div><a href={inboxUrl + '&capture=' + draft.id}>核对已存原话</a>
          <button type="button" className="learn-link" onClick={() => change({})}>保留内容另存一条</button></div>}
        <div className="capture-buttons">
          {origin.detail && <button type="button" className="learn-link" disabled={recording || loadingFile} onClick={() => {
            close()
            origin.detail?.(draft.context.position ?? undefined)
          }}>详细录入</button>}
          <button className="primary" disabled={!valid || conflict}><Check size={16} />{busy ? '正在保存…' : '保存速记'}</button>
        </div>
        <small>快捷键　⌘ / Ctrl + Shift + S 打开，⌘ / Ctrl + 回车保存</small>
      </fieldset>
    </form>
  </LearningDialog>
}
