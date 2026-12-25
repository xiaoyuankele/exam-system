import { useEffect, useRef, useState } from 'react'
import { ImagePlus, X } from 'lucide-react'
import { uploadSheet, type Batch, type Sheet } from '../api/scratch'
import { encodeMedia } from '../capture/media'
import { errorMessage } from '../useRead'
import { batchFields } from './fields'
import { PhoneTransfer } from './Transfer'

interface Photo {
  id:string
  file:File
  state:'waiting'|'saving'|'failed'|'saved'|'existing'
  error?:string
  sheet?:Sheet
}
const states={waiting:'等待',saving:'收录中',failed:'失败',saved:'已收录',existing:'已有'}

function Preview({file}:{file:File}) {
  const [url,setUrl]=useState('')
  useEffect(()=>{
    if (file.size>15*1024*1024 || !['image/jpeg','image/png','image/webp'].includes(file.type)) return
    const preview=URL.createObjectURL(file)
    setUrl(preview)
    return ()=>URL.revokeObjectURL(preview)
  },[file])
  return url ? <img alt="" src={url}/> : null
}

export function Collector({day,setDay,refresh,open,extract,extracting}: {
  day:string, setDay:(day:string)=>void, refresh:()=>void, open:(id:string)=>void,
  extract:(items:Sheet[])=>void, extracting:boolean
}) {
  const [topic,setTopic]=useState('')
  const [module,setModule]=useState('')
  const [tags,setTags]=useState('')
  const [queue,setQueue]=useState<Photo[]>([])
  const [busy,setBusy]=useState(false)
  const [dragging,setDragging]=useState(false)
  const [notice,setNotice]=useState('')
  const [snapshot,setSnapshot]=useState<Batch>()
  const submitting=useRef(false)
  const batch=snapshot ?? batchFields(day,topic,module,tags)
  const submitted=!!snapshot
  const stored=queue.flatMap(q=>q.sheet?[q.sheet]:[])
  const failed=queue.filter(q=>q.state==='failed')

  function append(files:File[]) {
    if (submitting.current) return
    setQueue(old=>[...old,...files.map(file=>({id:crypto.randomUUID(),file,state:'waiting' as const}))])
    setNotice('')
  }
  useEffect(()=>{
    function drag(e:DragEvent) {
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      if (!document.querySelector('dialog[open]')) setDragging(true)
    }
    function leave(e:DragEvent) { if(!e.relatedTarget) setDragging(false) }
    function drop(e:DragEvent) {
      setDragging(false)
      const files=Array.from(e.dataTransfer?.files ?? [])
      if (!files.length) return
      e.preventDefault()
      if (document.querySelector('dialog[open]')) return
      if (submitted) setNotice('请先完成本批收录，再拖入其他图片。')
      else append(files)
    }
    function protect(e:BeforeUnloadEvent) {
      if (submitting.current) {e.preventDefault();e.returnValue=true}
    }
    window.addEventListener('dragover',drag)
    window.addEventListener('dragleave',leave)
    window.addEventListener('drop',drop)
    window.addEventListener('beforeunload',protect)
    return ()=>{
      window.removeEventListener('dragover',drag)
      window.removeEventListener('dragleave',leave)
      window.removeEventListener('drop',drop)
      window.removeEventListener('beforeunload',protect)
    }
  },[submitted])

  async function submit(rows:Photo[]) {
    if (!batch.day || submitting.current || !rows.length) return
    if (!snapshot) {
      // A failed row must be replayed with the original day and ID, even if
      // the user browses a different date or corrects an earlier sheet.
      setSnapshot(batch)
      setDay(batch.day)
    }
    submitting.current=true
    setBusy(true)
    function change(id:string,patch:Partial<Photo>) {
      setQueue(old=>old.map(entry=>entry.id===id ? {...entry,...patch} : entry))
    }
    for (const {id,file} of rows) {
      change(id,{state:'saving',error:''})
      try {
        if (!file.size || file.size>15*1024*1024 || !['image/jpeg','image/png','image/webp'].includes(file.type)) {
          change(id,{state:'failed',error:'请选择不超过 15 MiB 的 JPEG、PNG 或 WebP 图片。'})
          continue
        }
        const {data_base64}=await encodeMedia(file)
        const result=await uploadSheet({id,...batch,data_base64})
        change(id,{state:result.existing?'existing':'saved',sheet:result.item})
      } catch(e) {change(id,{state:'failed',error:errorMessage(e)})}
    }
    setBusy(false)
    submitting.current=false
    refresh()
  }

  return <section className={'scratch-collect panel'+(dragging?' dragging':'')} aria-label="快速收录">
    <div className="study-controls">
      <label>学习日期<input type="date" required disabled={submitted || busy} value={batch.day} onChange={e=>setDay(e.target.value)}/></label>
      <label className="grow">主题<input placeholder="选填，如增长率比较" disabled={submitted || busy} value={topic} onChange={e=>setTopic(e.target.value)}/></label>
      <label className="primary scratch-file"><ImagePlus size={17}/>选择图片
        <input type="file" multiple disabled={submitted || busy} accept="image/jpeg,image/png,image/webp" onChange={e=>{
          append(Array.from(e.target.files ?? []))
          e.target.value=''
        }}/>
      </label>
      <PhoneTransfer batch={batch} disabled={busy || extracting} refresh={refresh} open={open} extract={extract}/>
    </div>
    <div className="learn-row">
      <details className="scratch-optional"><summary>科目和标签</summary>
        <div className="learn-form learn-pair">
          <label>科目<input value={module} disabled={submitted || busy} placeholder="选填" onChange={e=>setModule(e.target.value)}/></label>
          <label>标签<input value={tags} disabled={submitted || busy} placeholder="用逗号或顿号分隔" onChange={e=>setTags(e.target.value)}/></label>
        </div>
      </details>
      <small>可多选或拖入图片 · 每张最多 15 MiB · 收录后按需提取</small>
    </div>
    {notice && <p role="status">{notice}</p>}
    {!!queue.length && <>
      <ol className="scratch-queue">
        {queue.map(({file,id,state,error,sheet},index)=><li key={id}>
          <Preview file={file}/>
          <div><strong>{index+1}. {file.name}</strong>{error && <small role="alert">{error}</small>}</div>
          <span>{states[state]}</span>
          {state==='waiting' && !busy && <button className="learn-link" aria-label={'移除第 '+(index+1)+' 张'}
            onClick={()=>setQueue(old=>old.filter(item=>item.id!==id))}><X size={18}/></button>}
          {state==='failed' && <button className="learn-link" disabled={busy} aria-label={'重试第 '+(index+1)+' 张'}
            onClick={()=>submit([queue[index]])}>重试</button>}
          {sheet && <button className="learn-link" disabled={busy} onClick={()=>open(sheet.id)}>查看</button>}
        </li>)}
      </ol>
      <div className="learn-row">
        <span role="status">{submitted ? '已处理 '+(stored.length+failed.length)+' / '+queue.length+' 张' : '待收录 '+queue.length+' 张'}</span>
        <div className="learn-actions">
          {!submitted && <button className="primary" disabled={!day || busy} onClick={()=>submit(queue)}>确认收录</button>}
          {!!failed.length && <button className="secondary" disabled={busy} onClick={()=>submit(failed)}>重试失败项</button>}
          {!!stored.length && <button className="primary" disabled={busy || extracting} onClick={()=>extract(stored)}>连续提取本批</button>}
          {submitted && <button className="learn-link" disabled={busy} onClick={()=>{setQueue([]);setSnapshot(undefined);setNotice('')}}>完成收录</button>}
        </div>
      </div>
      {submitted && <small>同日相同照片只收录一次，保留已有复盘。完成收录会清空本批清单。</small>}
    </>}
  </section>
}
