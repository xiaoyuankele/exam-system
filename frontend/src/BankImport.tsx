import { useRef, useState } from 'react'
import { BookOpenCheck, Download, Upload } from 'lucide-react'
import { commitImport, previewImport, previewSample, type ImportPreview } from './api'
import { IllustratedText, MaterialBlock, optionLabels } from './QuestionContent'
import { answerText, typeNames } from './objective'
import { errorMessage } from './useRead'
import './bank-import.css'

type PreviewQuestion = ImportPreview['questions'][number]
type Receipt = Awaited<ReturnType<typeof commitImport>>
type Source = File | 'starter' | 'mixed'

type ImportState =
  | { step: 'empty' }
  | { step: 'uploading'; filename: string }
  | { step: 'upload-failed'; file: Source; message: string }
  | { step: 'ready' | 'saving'; preview: ImportPreview }
  | { step: 'save-failed'; preview: ImportPreview; message: string }
  | { step: 'complete'; paper: string; receipt: Receipt }

const statusNames: Record<PreviewQuestion['status'], string> = {
  new: '新题', duplicate: '重复', revised: '修订',
}

function PreviewQuestions({ preview }: { preview: ImportPreview }) {
  const [index, setIndex] = useState(0)
  const [revealed, setRevealed] = useState(false)
  function move(next: number) {
    setRevealed(false)
    setIndex(next)
  }
  const question = preview.questions[index]
  if (!question) return <p className="import-note">题包中没有可预览的题目。</p>
  const labels = optionLabels(question.options)
  const written = question.question_type === 'written'

  return (
    <details className="import-details" open onToggle={e => { if (!e.currentTarget.open) setRevealed(false) }}>
      <summary>核对题目（共 {preview.questions.length} 题）</summary>
      <div className="import-paging">
        <label>
          <span>预览题目</span>
          <select value={index} onChange={event => move(Number(event.target.value))}>
            {preview.questions.map((q, i) => (
              <option key={i} value={i}>第 {q.number} 题 · {statusNames[q.status]}</option>
            ))}
          </select>
        </label>
        <div className="import-page-buttons">
          <button type="button" className="secondary" aria-label="上一道预览题" disabled={index === 0} onClick={() => move(index - 1)}>上一题</button>
          <button type="button" className="secondary" aria-label="下一道预览题" disabled={index === preview.questions.length - 1} onClick={() => move(index + 1)}>下一题</button>
        </div>
      </div>
      <article className="import-question" key={index}>
        <header className="import-question-head">
          <h4>第 {question.number} 题</h4>
          <span>{typeNames[question.question_type ?? 'single']}</span>
          {question.word_limit && <span>建议 {question.word_limit} 字以内</span>}
          {question.self_max_score && <span>自评满分 {question.self_max_score} 分</span>}
          <span className={'import-status import-' + question.status}>{statusNames[question.status]}</span>
          <span className="import-qid">qid {question.qid}</span>
        </header>
        <p className="import-classification">{[question.module, question.category, question.topic].filter(Boolean).join(' / ') || '未分类'}</p>
        {question.material && <MaterialBlock material={question.material} />}
        <p className="import-stem"><IllustratedText text={question.stem} images={question.images} /></p>
        {!written && <ul className="import-options" aria-label="选项">
          {question.options.map(option => (
            <li key={option.id}>
              <b>{labels.get(option.id)}</b>
              <div><IllustratedText text={option.text} images={option.images} /></div>
            </li>
          ))}
        </ul>}
        <button className="secondary reveal-solution" aria-expanded={revealed} onClick={() => setRevealed(!revealed)}>
          {revealed ? '收起答案与解析' : '查看答案与解析'}
        </button>
        {revealed && <div className="import-solution">
          {written ? <><h5>参考答案</h5><p className="import-explanation">{question.reference_answer || '未提供参考答案，可自主练笔。'}</p></>
            : <p className="import-answer"><b>答案</b><span>{answerText(question.question_type, question.answer, labels)}</span></p>}
          <h5>{written ? '分点依据' : '解析'}</h5>
          <div className="import-explanation">
            {question.explanation || question.explanation_images.length
              ? <IllustratedText text={question.explanation} images={question.explanation_images} />
              : '未提供解析。'}
          </div>
        </div>}
      </article>
    </details>
  )
}

export function BankImport({ active, empty, expand, onCommitted }: {
  active: boolean, empty: boolean, expand: () => void, onCommitted: () => void
}) {
  const [state, setState] = useState<ImportState>({ step: 'empty' })
  const pending = useRef(false)
  const busy = state.step === 'uploading' || state.step === 'saving'
  const preview = 'preview' in state ? state.preview : null

  async function upload(file: Source) {
    if (pending.current) return
    expand()
    pending.current = true
    setState({ step: 'uploading', filename: typeof file !== 'string' ? file.name : file === 'starter' ? '资料分析原创专项' : '社区阅读混合练习' })
    try {
      const result = await (typeof file === 'string' ? previewSample(file) : previewImport(file))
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

  if (!active && !empty) return null
  const SampleHeading = active ? 'h3' : 'h2'
  const starter = <div className="bank-samples">
    <div className="bank-starter">
      <BookOpenCheck size={25} />
      <div><SampleHeading>资料分析 · 原创专项</SampleHeading><p>6 份材料 · 24 道题 · 8 个考点，每个考点可练 3 次。</p></div>
      <button type="button" className="secondary" disabled={busy} onClick={() => upload('starter')}>预览原创专项</button>
      <a href="/api/bank/starter.md" download><Download size={15} />下载 Markdown 模板</a>
    </div>
    <div className="bank-starter">
      <BookOpenCheck size={25} />
      <div><SampleHeading>社区阅读 · 混合练习</SampleHeading><p>4 道客观题 · 2 道主观题，练习概括问题和提出建议。</p></div>
      <button type="button" className="secondary" disabled={busy} onClick={() => upload('mixed')}>预览混合练习</button>
      <a href="/api/bank/mixed.md" download><Download size={15} />下载混合练习样卷</a>
    </div>
  </div>
  if (!active) return starter
  return (
    <section className="panel bank-import" aria-labelledby="bank-import-title">
      <div className="import-header">
        <div>
          <h2 id="bank-import-title">导入试卷</h2>
          <p className="import-note">选择 UTF-8 Markdown 文稿。带配图的试卷请把文稿和图片打成 ZIP 题包。</p>
        </div>
        <label className={'secondary import-picker' + (busy ? ' is-busy' : '')}>
          <Upload size={16} />选择 MD 或 ZIP
          <input type="file" accept=".md,.markdown,.zip,text/markdown,application/zip" disabled={busy} onChange={event => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void upload(file)
          }} />
        </label>
      </div>
      {starter}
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
              <p className="import-note">{preview.questions.length} 题
                {Object.entries(statusNames).map(([status, label]) => ' · ' + label + ' ' + preview.questions.filter(q => q.status === status).length + ' 题')}
              </p>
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
