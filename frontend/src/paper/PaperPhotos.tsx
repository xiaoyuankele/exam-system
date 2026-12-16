import { useEffect, useRef, useState } from 'react'
import { Camera, QrCode, RefreshCw, ScanText, Trash2, Upload } from 'lucide-react'
import {
  ApiError, deletePage, getPages, recognizePage, saveRegions, uploadPage,
  type Answers, type PaperPage, type PaperRecognition, type Task,
} from '../api'
import { optionLabels } from '../QuestionContent'
import { answerText, normalizeAnswer } from '../objective'
import { errorMessage } from '../useRead'
import { PaperImage } from './PaperImage'
import { paperLabel } from './paperLabel'
import { useTransfer } from './useTransfer'

type PhotosProps = {
  task: Task
  answers: Answers
  currentId?: string
  preferredPage?: string
  readOnly: boolean
  onSelect: (id: string, answer: string) => void
  onJump: (index: number) => void
  onLocked?: () => void
  onBlocked: (blocked: boolean) => void
  onPages?: (pages: PaperPage[]) => void
}

function Candidates({ result, task, answers, onSelect }: Pick<PhotosProps,'task' | 'answers' | 'onSelect'> & { result: PaperRecognition }) {
  return <section className="paper-candidates" aria-label="识别候选">
    <h3>核对识别结果</h3>
    <p>对照原图逐项确认。已填涂的答案会保留，其他题请手动核对。</p>
    <pre>{result.text || '未识别到文字，请手动核对。'}</pre>
    {result.candidates.map(({ question_id, option_id }) => {
      const index = task.questions.findIndex(q => q.id === question_id)
      const question = task.questions[index]
      if (!question || question.question_type === 'written' || result.candidates.filter(c => c.question_id === question_id).length !== 1) return null
      const choice = normalizeAnswer(question, option_id)
      if (!choice || (question.question_type === 'multiple' && choice.length < 2)) return null
      const letter = answerText(question.question_type, choice, optionLabels(question.options))
      const label = paperLabel(task, index) + ' ' + letter
      return Object.hasOwn(answers, question_id)
        ? <p key={question_id}>{label} · 已填涂，保留现有选择</p>
        : <button key={question_id} className="secondary" onClick={() => onSelect(question_id, choice)}>确认填入{label}</button>
    })}
  </section>
}

export function PaperPhotos({ task, currentId, preferredPage, answers, readOnly, onSelect, onJump, onLocked, onBlocked, onPages }: PhotosProps) {
  const [pages, setPages] = useState<PaperPage[]>([])
  const [selected, setSelected] = useState('')
  const [result, setResult] = useState<PaperRecognition | null>(null)
  const { transfer, start, stop } = useTransfer(task.id)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [pending, setPending] = useState<{ file: File, id: string } | null>(null)
  const [revision, setRevision] = useState(0)
  const [stale, setStale] = useState(false)
  const [merged, setMerged] = useState(false)
  const page = pages.find(row => row.id === selected) ?? pages[0]
  const locked = busy || editing
  useEffect(() => {
    if (!busy && !error) onPages?.(pages)
  }, [busy, error, pages, onPages])
  const inFlight = useRef(false)
  useEffect(() => {
    onBlocked(locked || Boolean(pending))
    return () => onBlocked(false)
  }, [locked, pending, onBlocked])

  useEffect(() => {
    const controller = new AbortController()
    getPages(task.id, controller.signal).then(response => {
      if (controller.signal.aborted) return
      setPages(response.pages)
      setSelected(preferredPage ?? response.pages.find(item => item.regions.some(r => r.question_id === currentId))?.id ?? '')
    }).catch(cause => {
      if (!controller.signal.aborted) setError(errorMessage(cause))
    }).finally(() => {
      if (!controller.signal.aborted) setBusy(false)
    })
    return () => controller.abort()
  }, [task.id, currentId, preferredPage])

  async function run(action: () => Promise<void>) {
    if (inFlight.current) return false
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      await action()
      return true
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'stale_page') {
        setStale(true)
        setMerged(false)
        setConfirmDelete(false)
      }
      if (cause instanceof ApiError && cause.code === 'paper_locked') onLocked?.()
      else setError(errorMessage(cause))
      return false
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  function selectPage(id: string) {
    setStale(false)
    setMerged(false)
    setSelected(id)
    setConfirmDelete(false)
    setResult(null)
    setError('')
  }

  async function loadLatest() {
    const { pages: latest } = await getPages(task.id)
    if (!latest.some(item => item.id === page.id)) {
      setError('另一页面已经删除原图。请复制需要保留的批注，再取消编辑并刷新照片。')
      return
    }
    // Keep PaperImage mounted so the local draft survives the server refresh.
    setPages(latest)
    setSelected(page.id)
    setStale(false)
    setMerged(editing)
  }

  function upload(file: File, id: string = crypto.randomUUID()) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 15 * 1024 * 1024) {
      setError('请选择不超过 15 MiB 的 JPEG、PNG 或 WebP 照片。')
      return
    }
    setPending({ file, id })
    void run(async () => {
      const saved = await uploadPage(task.id, id, file)
      setPages(current => [...current.filter(row => row.id !== saved.id), saved])
      selectPage(saved.id)
      setPending(null)
    })
  }

  function refreshPhotos() {
    void run(async () => {
      const response = await getPages(task.id)
      const added = response.pages.find(item => !pages.some(row => row.id === item.id))
      setPages(response.pages)
      selectPage(added?.id ?? page?.id ?? '')
      setRevision(value => value + 1)
      if (response.pages.some(item => item.id === pending?.id)) setPending(null)
    })
  }

  return <section className="panel paper-panel" aria-label="答卷原稿">
    <div className="photo-tools">
      {!readOnly && <>
        {['选择照片', '拍照'].map((label, i) => <label key={label} className="secondary import-picker">
          {i ? <Camera size={16} /> : <Upload size={16} />}{label}
          <input type="file" aria-label={label} accept="image/jpeg,image/png,image/webp"
            capture={i ? 'environment' : undefined} disabled={locked || Boolean(pending)} onChange={event => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) upload(file)
            }} />
        </label>)}
        {!transfer && <button disabled={locked} onClick={() => run(start)}>
          <QrCode size={16} />开启手机传图</button>}
      </>}
      <button disabled={locked} onClick={refreshPhotos}><RefreshCw size={16} />刷新照片</button>
    </div>
    {!readOnly && <p>支持 JPEG、PNG、WebP，单张最多 15 MiB。交卷后只能查看原稿。</p>}
    {transfer && !readOnly && <section className="phone-transfer">
      <img src={transfer.qr_url} alt="手机传图二维码" />
      <div>
        <strong>用同一网络下的手机扫码上传</strong>
        <p>仅限当前纸卷，{new Date(transfer.expires_at).toLocaleTimeString('zh-CN')} 失效。上传后请点「刷新照片」。离开照片页会关闭传图。</p>
        <button className="secondary" disabled={busy} onClick={() => run(stop)}>停止传图</button>
      </div>
    </section>}
    {busy && <p role="status">正在处理答卷…</p>}
    {error && <p role="alert" className="submit-error">{error}</p>}
    {stale && <div className="photo-tools">
      <button disabled={busy} onClick={() => run(loadLatest)}>载入最新区域</button>
      {editing && <p>框选和批注草稿已保留。核对最新内容后，可另存为新区域。</p>}
    </div>}
    {editing && merged && <p role="status">已载入最新区域。保存会追加当前草稿，取消则放弃草稿。</p>}
    {pending && !busy && <div className="photo-tools">
      <button onClick={() => upload(pending.file, pending.id)}>重试上传</button>
      <button onClick={() => { setPending(null); setError('') }}>放弃本次上传</button>
    </div>}
    {!page && !busy && <p>本次纸卷还没有照片。</p>}
    {page && <>
      <label className="paper-dropdown">答卷页
        <select value={page.id} disabled={locked} onChange={event => selectPage(event.target.value)}>
          {pages.map((row, i) => <option key={row.id} value={row.id}>{i + 1} · {row.filename}（{row.regions.length} 处）</option>)}
        </select>
      </label>
      <PaperImage key={page.id + ':' + revision} page={page} task={task} currentId={currentId}
        readOnly={readOnly} busy={busy} stale={stale} onEditing={value => {
          setEditing(value)
          if (!value) setMerged(false)
        }} onJump={onJump} onSave={regions => run(async () => {
          const updated = await saveRegions(task.id, page, regions)
          setPages(current => current.map(row => row.id === page.id ? updated : row))
        })} />
      {!readOnly && <>
        <div className="photo-tools">
          <button disabled={locked} onClick={() => run(async () => {
            setResult(null)
            setResult(await recognizePage(task.id, page.id))
          })}><ScanText size={16} />本地识别</button>
          <button className="delete-photo" disabled={locked || stale} onClick={() => setConfirmDelete(true)}><Trash2 size={16} />删除照片</button>
        </div>
        {confirmDelete && <div className="photo-tools"><p>删除本页和所有关联区域？</p>
          <button disabled={locked} onClick={() => run(async () => {
            await deletePage(task.id, page)
            setPages(current => current.filter(row => row.id !== page.id))
            selectPage('')
          })}>确认删除</button>
          <button onClick={() => setConfirmDelete(false)}>取消</button>
        </div>}
        {result && <Candidates result={result} task={task} answers={answers} onSelect={onSelect} />}
      </>}
    </>}
  </section>
}
