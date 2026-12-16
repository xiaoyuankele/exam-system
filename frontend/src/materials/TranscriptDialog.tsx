import { useState, type FormEvent } from 'react'
import { ApiError, getMaterial, saveTranscript, type MaterialDetail } from '../api'
import { LearningDialog } from '../learning/RecordDialog'
import { errorMessage } from '../useRead'
import { transcriptText } from './format'

type Draft = { text: string, revision: number }

function initialDraft(key: string, detail: MaterialDetail): Draft {
  try {
    const draft = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (typeof draft?.text === 'string' && Number.isInteger(draft.revision)) return draft
  } catch {
    // Storage can be disabled. The server still holds the published version.
  }
  return { text: transcriptText(detail), revision: detail.material.transcript_revision }
}

export function TranscriptDialog({ detail, onClose, onSaved }: {
  detail: MaterialDetail, onClose: () => void, onSaved: () => void
}) {
  const { material } = detail
  const key = 'exam.subtitle:' + material.id
  const [draft, setDraft] = useState(() => initialDraft(key, detail))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [stale, setStale] = useState(draft.revision !== material.transcript_revision)
  const [latest, setLatest] = useState<MaterialDetail>()

  function change(next: Draft) {
    setDraft(next)
    try { sessionStorage.setItem(key, JSON.stringify(next)) } catch { /* Keep the editor usable in memory. */ }
  }

  function forget() {
    try { sessionStorage.removeItem(key) } catch { /* Storage is optional. */ }
  }

  async function importText(file: File) {
    setBusy(true)
    setError('')
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      change({ ...draft, text })
    } catch {
      setError('无法读取字幕。请使用 UTF-8 编码的 SRT、VTT 或 TXT 文件。')
    } finally {
      setBusy(false)
    }
  }

  async function compare() {
    setBusy(true)
    try {
      setLatest(await getMaterial(material.id))
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  function acceptVersion(keepDraft: boolean) {
    if (!latest) return
    change({ text: keepDraft ? draft.text : transcriptText(latest), revision: latest.material.transcript_revision })
    setLatest(undefined)
    setStale(false)
    setError('')
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy || stale || !draft.text.trim()) return
    setBusy(true)
    try {
      await saveTranscript(material.id, draft.text, draft.revision)
      forget()
      onSaved()
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) setStale(true)
      setError(errorMessage(cause))
      setBusy(false)
    }
  }

  return <LearningDialog title="字幕与校正" busy={busy} onClose={onClose}>
    <form onSubmit={save}>
      <fieldset className="learn-form" disabled={busy}>
        <label>导入字幕文件<input type="file" accept=".srt,.vtt,.txt" onChange={event => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void importText(file)
        }} /></label>
        <label>字幕手稿<textarea rows={9} value={draft.text} placeholder="粘贴 SRT、VTT，或每行写一段文字"
          onChange={event => change({ ...draft, text: event.target.value })} /></label>
        <p>纯文本按行阅读，不随播放跳转。校正已有字幕时保留片段起点，结束时间按下一段起点或末段约 3 秒补齐，可手动调整。</p>
        {stale && <div className="transcript-diff">
          <p role="alert">{error || '字幕已更新，手稿已保留。请先对照最新版本。'}</p>
          {!latest ? <button type="button" className="secondary" onClick={compare}>对照最新版本</button> : <>
            <h3>最新字幕 · 第 {latest.material.transcript_revision} 版</h3>
            <pre>{transcriptText(latest)}</pre>
            <button type="button" className="secondary" onClick={() => acceptVersion(true)}>保留手稿并基于新版校正</button>
            <button type="button" className="learn-link" onClick={() => acceptVersion(false)}>用新版替换手稿</button>
          </>}
        </div>}
        {!stale && error && <p role="alert" className="learn-error">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="learn-link" onClick={() => { forget(); onClose() }}>放弃手稿</button>
          <button className="primary" disabled={stale || !draft.text.trim()}>保存字幕</button>
        </div>
      </fieldset>
    </form>
  </LearningDialog>
}
