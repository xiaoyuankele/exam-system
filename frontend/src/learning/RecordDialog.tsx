import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ApiError, commitLearning, getLearningInbox, previewLearning, type LearningEntry, type LearningPreview } from '../api'
import { errorMessage } from '../useRead'
import { entryFields } from './summary'

export function LearningDialog({ title, busy, onClose, children }: {
  title: string, busy: boolean, onClose: () => void, children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  return (
    <dialog className="confirm-dialog learning-dialog" aria-label={title} ref={ref}
      onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
      <div className="learn-row">
        <h2>{title}</h2>
        <button type="button" className="learn-link" disabled={busy} onClick={onClose}>关闭</button>
      </div>
      {children}
    </dialog>
  )
}

export function EntryContent({ entry }: { entry: LearningEntry }) {
  return <dl className="learn-fields">
    {entryFields.map(([key, label]) => entry[key] && (
      <div key={key}><dt>{label}</dt><dd>{entry[key]}</dd></div>
    ))}
    {entry.question_refs?.map((ref, index) => (
      <div key={index}><dt>{ref.seen === false ? '待练题' : '已见例题'}</dt><dd>{ref.paper} · {ref.qid}</dd></div>
    ))}
  </dl>
}

const statuses = { new: '新增', duplicate: '重复', revised: '修订' }

function ArchivePreview({ preview }: { preview: LearningPreview }) {
  return <>
    <p>{preview.archive.day} · {preview.archive.source} · 共 {preview.items.length} 条</p>
    {preview.issues.map((issue, index) => <p className="learn-error" role="alert" key={index}>{issue}</p>)}
    {preview.items.map((item, index) => {
      const entry = preview.archive.entries[index]
      return <div key={index} className="preview-entry">
        <small>条目标识 {entry.id}</small>
        {Boolean(entry.aliases?.length) && <small>别名　{entry.aliases?.join('、')}</small>}
        {item.matched_concept && <p>将并入「{item.matched_concept}」</p>}
        <details open={preview.items.length === 1}>
          <summary>{statuses[item.status]} · {entry.module} / {entry.concept}</summary>
          {entry.location && <p>{entry.location}</p>}
          <EntryContent entry={entry} />
        </details>
        {item.issues.map((issue, i) => <p key={i} className="learn-error">{issue}</p>)}
      </div>
    })}
  </>
}

export function RecordDialog({ quick, day, onClose, onSaved, origin, custom }: {
  custom?: boolean
  quick: boolean, day: string, onClose: () => void
  onSaved: (day: string, message: string, archive: LearningPreview['archive'], ids?: Record<string, string>) => void
  origin?: { materialId: string, title: string, module: string, location: string }
}) {
  const [id] = useState(() => crypto.randomUUID())
  const [text, setText] = useState('')
  const [preview, setPreview] = useState<LearningPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [expired, setExpired] = useState(false)
  const [inbox, setInbox] = useState<Awaited<ReturnType<typeof getLearningInbox>> | null>(null)

  async function readInbox() {
    setBusy(true)
    setError('')
    try {
      setInbox(await getLearningInbox())
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  async function chooseFile(file: File) {
    setBusy(true)
    setError('')
    try {
      setText(await file.text())
    } catch {
      setText('')
      setError('文件读取失败，请重新选择 JSON 文件。')
    } finally {
      setBusy(false)
    }
  }

  async function process(archive: unknown) {
    if (busy) return
    setBusy(true)
    setError('')
    let batch = preview
    try {
      if (!batch) {
        batch = await previewLearning(archive)
        setPreview(batch)
        if (!quick || batch.issues.length || batch.items.some(item => item.issues.length)) return
      }
      const result = await commitLearning(batch.id)
      onSaved(batch.archive.day, `新增 ${result.added} 条，跳过 ${result.skipped} 条，修订 ${result.revised} 条。`, batch.archive, result.concept_ids)
    } catch (cause) {
      if (batch && cause instanceof ApiError && [404, 409].includes(cause.status)) setExpired(true)
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (preview) return void process(preview.archive)
    if (!quick) {
      try {
        void process(JSON.parse(text))
      } catch {
        setError('JSON 格式有误，请检查后再预览。')
      }
      return
    }
    const { day, source, ...entry } = Object.fromEntries(new FormData(event.currentTarget))
    if (!entryFields.some(([key]) => String(entry[key] ?? '').trim())) {
      setError('请写下一个疑问、一句复述或其他学习内容。')
      return
    }
    const sourceId = origin ? 'material-' + origin.materialId : 'quick-' + id
    void process({ version: 1, day, source_id: sourceId, source: String(source).trim() || '手动速记', entries: [{ ...entry, id }] })
  }

  return <LearningDialog title={preview ? '导入预览' : custom ? '自定义考点' : quick ? '写速记' : '导入归档'} busy={busy} onClose={onClose}>
    <form onSubmit={submit}>
      <fieldset className="learn-form" hidden={Boolean(preview)} disabled={busy || Boolean(preview)}>
        {quick ? <>
          {custom && <p>用一条学习速记添加考点。写下疑问或自己的解释。同模块里已有的名称或别名会沿用原概念。</p>}
          <div className="learn-pair">
            <label>日期<input required name="day" type="date" defaultValue={day} /></label>
            <label>模块<input required name="module" defaultValue={origin?.module} placeholder="例如资料分析" /></label>
          </div>
          <label>{custom ? '考点名称' : '概念'}<input required name="concept" placeholder="例如增长率的比较基准" /></label>
          <label>待解疑问<textarea name="unresolved" rows={2} placeholder="哪一步还说不清？" /></label>
          <label>本人复述<textarea name="self_explanation" rows={2} placeholder="用自己的话写一句" /></label>
          <details open={Boolean(origin)}>
            <summary>补充出处、原问题和讲解</summary>
            <label>出处<input name="source" defaultValue={origin?.title} placeholder="手动速记" /></label>
            <label>课段或页码<input name="location" defaultValue={origin?.location} /></label>
            <label>原问题<textarea name="question" /></label>
            <label>讲解<textarea name="explanation" /></label>
            <label>已讲例子<textarea name="example" /></label>
            <label>下一步<input name="next_step" /></label>
          </details>
        </> : <>
          <p>读取 Codex 整理的本地归档，或选择文件、粘贴 v1 JSON。预览后再确认入库。</p>
          <button className="secondary" type="button" onClick={readInbox}>读取本地归档</button>
          {inbox && <div className="inbox-files">
            {!inbox.files.length && <p>没有待导入的本地归档。</p>}
            {inbox.issues.map((issue, i) => <p key={i} className="learn-error">{issue}</p>)}
            {inbox.files.map(({ name, archive }) => <button type="button" key={name} onClick={() => {
              setText(JSON.stringify(archive, null, 2))
              void process(archive)
            }}>
              {archive.day} · {archive.source} · {archive.entries.length} 条<small>{name}</small>
            </button>)}
          </div>}
          <label>选择 JSON 文件<input type="file" accept=".json,application/json" onChange={event => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void chooseFile(file)
          }} /></label>
          <label>粘贴 JSON<textarea required value={text} rows={7} onChange={event => setText(event.target.value)} /></label>
        </>}
      </fieldset>
      {preview && <ArchivePreview preview={preview} />}
      {error && <p className="learn-error" role="alert">{error}</p>}
      <div className="dialog-actions">
        {preview && <button type="button" className="secondary" disabled={busy} onClick={() => {
          setPreview(null)
          setExpired(false)
          setError('')
        }}>返回修改</button>}
        <button className="primary" disabled={busy || expired || Boolean(preview && (preview.issues.length || !preview.items.length))}>
          {busy ? '正在处理…' : preview ? '确认导入' : custom ? '保存考点' : quick ? '保存速记' : '预览导入'}
        </button>
      </div>
    </form>
  </LearningDialog>
}
