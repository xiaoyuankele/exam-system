import { useRef, useState } from 'react'
import { commitImport, previewImport, type ImportPreview } from './api'
import { IllustratedText, MaterialBlock, optionLabels } from './QuestionContent'
import { errorMessage } from './useRead'
import './bank-import.css'

type PreviewQuestion = ImportPreview['questions'][number]
type Receipt = Awaited<ReturnType<typeof commitImport>>

type ImportState =
  | { step: 'empty' }
  | { step: 'uploading'; filename: string }
  | { step: 'upload-failed'; file: File; message: string }
  | { step: 'ready' | 'saving'; preview: ImportPreview }
  | { step: 'save-failed'; preview: ImportPreview; message: string }
  | { step: 'complete'; paper: string; receipt: Receipt }

const statusNames: Record<PreviewQuestion['status'], string> = {
  new: '新题', duplicate: '重复', revised: '修订',
}

function PreviewQuestions({ preview }: { preview: ImportPreview }) {
  const [index, setIndex] = useState(0)
  const question = preview.questions[index]
  if (!question) return <p className="import-note">题包中没有可预览的题目。</p>
  const labels = optionLabels(question.options)

  return (
    <details className="import-details" open>
      <summary>核对题目（共 {preview.questions.length} 题）</summary>
      <div className="import-paging">
        <label>
          <span>预览题目</span>
          <select value={index} onChange={event => setIndex(Number(event.target.value))}>
            {preview.questions.map((q, i) => (
              <option key={i} value={i}>第 {q.number} 题 · {statusNames[q.status]}</option>
            ))}
          </select>
        </label>
        <div className="import-page-buttons">
          <button type="button" className="secondary" aria-label="上一道预览题" disabled={index === 0} onClick={() => setIndex(index - 1)}>上一题</button>
          <button type="button" className="secondary" aria-label="下一道预览题" disabled={index === preview.questions.length - 1} onClick={() => setIndex(index + 1)}>下一题</button>
        </div>
      </div>
      <article className="import-question" key={index}>
        <header className="import-question-head">
          <h4>第 {question.number} 题</h4>
          <span className={'import-status import-' + question.status}>{statusNames[question.status]}</span>
          <span className="import-qid">qid {question.qid}</span>
        </header>
        {question.material && <MaterialBlock material={question.material} />}
        <p className="import-stem"><IllustratedText text={question.stem} images={question.images} /></p>
        <ul className="import-options" aria-label="选项">
          {question.options.map(option => (
            <li key={option.id}>
              <b>{labels.get(option.id)}</b>
              <div><IllustratedText text={option.text} images={option.images} /></div>
            </li>
          ))}
        </ul>
        <div className="import-solution">
          <p className="import-answer"><b>答案</b><span>{labels.get(question.answer) ?? question.answer}</span></p>
          <h5>解析</h5>
          <div className="import-explanation">
            {question.explanation || question.explanation_images.length
              ? <IllustratedText text={question.explanation} images={question.explanation_images} />
              : '未提供解析。'}
          </div>
        </div>
      </article>
    </details>
  )
}

export function BankImport({ onCommitted }: { onCommitted: () => void }) {
  const [state, setState] = useState<ImportState>({ step: 'empty' })
  const pending = useRef(false)
  const busy = state.step === 'uploading' || state.step === 'saving'
  const preview = 'preview' in state ? state.preview : null

  async function upload(file: File) {
    if (pending.current) return
    pending.current = true
    setState({ step: 'uploading', filename: file.name })
    try {
      const result = await previewImport(file)
      setState({ step: 'ready', preview: result })
    } catch (error) {
      setState({ step: 'upload-failed', file, message: errorMessage(error) })
    } finally {
      pending.current = false
    }
  }

  async function confirm() {
    if (!preview || preview.issues.length || !preview.questions.length || pending.current) return
    pending.current = true
    setState({ step: 'saving', preview })
    try {
      const receipt = await commitImport(preview.id)
      setState({ step: 'complete', paper: preview.paper, receipt })
    } catch (error) {
      setState({ step: 'save-failed', preview, message: errorMessage(error) })
      return
    } finally {
      pending.current = false
    }
    onCommitted()
  }

  return (
    <section className="panel bank-import" aria-labelledby="bank-import-title">
      <div className="import-header">
        <div>
          <h2 id="bank-import-title">导入试卷</h2>
          <p className="import-note">选择包含 Markdown 试卷和配图的 ZIP 题包，预览后确认入库。</p>
        </div>
        <label className={'secondary import-picker' + (busy ? ' is-busy' : '')}>
          选择 ZIP 题包
          <input type="file" accept=".zip,application/zip" disabled={busy} onChange={event => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void upload(file)
          }} />
        </label>
      </div>
      {state.step === 'uploading' && <p role="status" className="import-progress">正在读取 {state.filename}…</p>}
      {state.step === 'upload-failed' && (
        <div className="import-error">
          <p role="alert">题包预览失败。{state.message}</p>
          <button type="button" className="secondary" onClick={() => void upload(state.file)}>重试预览</button>
        </div>
      )}
      {preview && (
        <section className="import-preview" aria-labelledby="import-preview-title">
          <div className="import-summary">
            <div>
              <h3 id="import-preview-title">导入预览</h3>
              <p className="import-source"><span>来源试卷</span>{preview.paper}</p>
            </div>
            <button type="button" className="primary" disabled={busy || !!preview.issues.length || !preview.questions.length} onClick={() => void confirm()}>
              {state.step === 'saving' ? '正在入库…' : state.step === 'save-failed' ? '重试入库' : '确认入库'}
            </button>
          </div>
          {state.step === 'save-failed' && <p className="import-error" role="alert">入库失败。{state.message}</p>}
          {preview.issues.length > 0 && (
            <div className="import-issues" role="alert">
              <strong>请修正以下问题后重新选择题包</strong>
              <ul>{preview.issues.map((issue, i) => <li key={i}>{issue}</li>)}</ul>
            </div>
          )}
          <PreviewQuestions key={preview.id} preview={preview} />
        </section>
      )}
      {state.step === 'complete' && (
        <div className="import-receipt" role="status">
          <p><strong>入库完成</strong><span>{state.paper}</span></p>
          <div><span>新增 {state.receipt.added} 题</span><span>跳过 {state.receipt.skipped} 题</span><span>修订 {state.receipt.revised} 题</span></div>
        </div>
      )}
    </section>
  )
}
