import { useRef, useState, type PointerEvent } from 'react'
import { Expand, Scan, SquareDashed } from 'lucide-react'
import type { PaperPage, PaperRegion, Task } from '../api'
import { paperLabel } from './paperLabel'

type ImageProps = {
  page: PaperPage
  task: Task
  currentId?: string
  readOnly: boolean
  busy: boolean
  stale: boolean
  onSave: (regions: PaperRegion[]) => Promise<boolean>
  onJump: (index: number) => void
  onEditing: (editing: boolean) => void
}

type Rect = Pick<PaperRegion, 'x' | 'y' | 'width' | 'height'>
function bounds(rect: Rect) {
  return { left: rect.x * 100 + '%', top: rect.y * 100 + '%', width: rect.width * 100 + '%', height: rect.height * 100 + '%' }
}

function point(event: PointerEvent<HTMLDivElement>) {
  const rect = event.currentTarget.getBoundingClientRect()
  const clamp = (n: number) => Math.max(0, Math.min(1, n))
  return { x: clamp((event.clientX - rect.left) / rect.width), y: clamp((event.clientY - rect.top) / rect.height) }
}

export function PaperImage({ page, task, currentId, readOnly, busy, stale, onSave, onJump, onEditing }: ImageProps) {
  const [target, setTarget] = useState(currentId ?? task.questions[0].id)
  const [edit, setEdit] = useState<{ index: number, revision: string } | null>(null)
  // Array positions belong to a specific revision. After a conflict, the draft
  // can be appended to the latest list, never written over a different region.
  const index = edit && edit.revision === page.revision ? edit.index : null
  const [region, setRegion] = useState<PaperRegion | null>(null)
  const [drawing, setDrawing] = useState(false)
  const [failed, setFailed] = useState(false)
  const anchor = useRef<{ id: number, x: number, y: number } | null>(null)

  function begin(rect: Rect) {
    onEditing(true)
    setRegion({ ...rect, question_id: target, note: region?.note ?? '' })
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const start = anchor.current
    if (!start || start.id !== event.pointerId) return
    const end = point(event)
    const x = Math.min(start.x, end.x)
    const y = Math.min(start.y, end.y)
    begin({ x, y, width: Math.max(start.x, end.x) - x, height: Math.max(start.y, end.y) - y })
  }

  function cancel() {
    setEdit(null)
    setRegion(null)
    setDrawing(false)
    anchor.current = null
    onEditing(false)
  }

  async function save() {
    if (!region || !region.width || !region.height || busy) return
    const updated = page.regions.slice()
    updated[index ?? updated.length] = region
    if (await onSave(updated)) cancel()
  }

  return <>
    <div className="photo-tools">
      <a href={page.url} target="_blank" rel="noreferrer"><Expand size={16} />查看原图</a>
      {!readOnly && <>
        <button disabled={busy || failed} aria-pressed={drawing} onClick={() => {
          setDrawing(!drawing)
          onEditing(!drawing || Boolean(region))
        }}><Scan size={16} />框选区域</button>
        <button disabled={busy} onClick={() => {
          setDrawing(false)
          begin({ x: 0, y: 0, width: 1, height: 1 })
        }}><SquareDashed size={16} />关联整页</button>
      </>}
    </div>
    {drawing && <p role="status">在照片上拖动，框出这道题的笔迹。</p>}
    {failed ? <p role="alert">原图读取失败，请刷新照片后重试。</p> :
      <div className={'paper-image' + (drawing ? ' drawing' : '')}
        onPointerDown={event => {
          if (!drawing || readOnly || busy || !event.isPrimary || event.button !== 0) return
          event.currentTarget.setPointerCapture(event.pointerId)
          anchor.current = { id: event.pointerId, ...point(event) }
        }} onPointerMove={move} onPointerUp={event => {
          if (event.pointerId !== anchor.current?.id) return
          move(event)
          anchor.current = null
          setDrawing(false)
        }} onPointerCancel={() => { anchor.current = null }}>
        <img src={page.url} alt={page.filename} draggable={false} onError={() => setFailed(true)} />
        {page.regions.map((item, i) => index !== i && <span className="paper-rect" style={bounds(item)} key={i}>
          <b>{i + 1}</b>
        </span>)}
        {region && <span className="paper-rect pending" style={bounds(region)} />}
      </div>}
    {!readOnly && <div className="region-form">
      <label>关联题号<select value={target} disabled={busy} onChange={event => {
        setTarget(event.target.value)
        if (region) setRegion({ ...region, question_id: event.target.value })
      }}>
        {task.questions.map((question, i) => <option key={question.id} value={question.id}>
          {paperLabel(task, i, true)}
        </option>)}
      </select></label>
      {region && <label>区域批注<textarea disabled={busy} rows={2} placeholder="写下这段笔迹对应的判断（可选）"
        value={region.note} onChange={e => setRegion({ ...region, note: e.target.value })} /></label>}
      {(drawing || region) && <div className="photo-tools">
        <button className="primary" disabled={busy || stale || drawing || !region?.width || !region.height} onClick={save}>保存区域</button>
        <button disabled={busy} onClick={cancel}>取消</button>
      </div>}
    </div>}
    {page.regions.map((item, i) => {
      const position = task.questions.findIndex(question => question.id === item.question_id)
      return <div className="region-row" key={i}>
        <div className="photo-tools">
          <b>区域 {i + 1}</b>
          <button disabled={busy || drawing || Boolean(region) || position < 0} onClick={() => onJump(position)}>
            查看{paperLabel(task, position)}</button>
          {!readOnly && <>
            <button disabled={busy || drawing || Boolean(region)} onClick={() => {
              setEdit({ index: i, revision: page.revision })
              setTarget(item.question_id)
              setRegion(item)
              onEditing(true)
            }}>编辑区域</button>
            <button disabled={busy || stale || drawing || Boolean(region)}
              onClick={() => onSave(page.regions.filter((_, j) => j !== i))}>移除关联</button>
          </>}
        </div>
        {item.note && <p>{item.note}</p>}
      </div>
    })}
  </>
}
