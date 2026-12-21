import { useEffect, useRef, useState } from 'react'
import { FilePlus2, X } from 'lucide-react'
import { uploadMaterial, type MaterialInfo } from '../api'
import { LearningDialog } from '../learning/RecordDialog'
import { errorMessage } from '../useRead'
import { fileSize, materialUrl, pdfDetails } from './format'
import { announceChange, subjects } from './metadata'
import { Subjects } from './MetadataDialog'

const states = { waiting:'等待', processing:'处理中', created:'新增成功', existing:'已有', failed:'失败' }
type Entry = {
  key:string, file:File, title:string, module:string, inferred:string, manual:boolean,
  state:keyof typeof states, result?:MaterialInfo, error?:string
}

function prepare(file: File): Entry {
  const title = file.name.replace(/\.[^.]+$/,'') || file.name
  const hints = subjects.filter(name=>title.includes(name))
  const inferred = hints.length===1 ? hints[0] : ''
  return {key:crypto.randomUUID(),file,title,module:inferred,inferred,manual:false,state:'waiting'}
}

function editable(item: Entry) {
  return item.state==='waiting' || item.state==='failed'
}

export default function ImportDialog({initial,materials,close}: {
  initial:File[], materials:MaterialInfo[], close:(notice?:string)=>void
}) {
  const [queue,setQueue] = useState(()=>initial.map(prepare))
  const [busy,setBusy] = useState(false)
  const [uniform,setUniform] = useState('')
  const [replace,setReplace] = useState(false)
  const active = useRef(false)
  const multiple = queue.length>1
  const count = (state: Entry['state'])=>queue.filter(item=>item.state===state).length
  const waiting=count('waiting')
  const created=count('created')
  const existing=count('existing')
  const failed=count('failed')
  const summary = '新增 '+created+' 份 · 已有 '+existing+' 份 · 失败 '+failed+' 份'

  function append(files:File[]) {
    if (!active.current) setQueue(previous=>[...previous,...files.map(prepare)])
  }
  useEffect(()=>{
    function drop(e:DragEvent) {
      const files=Array.from(e.dataTransfer?.files ?? [])
      if (!files.length) return
      e.preventDefault()
      append(files)
    }
    function prevent(e:BeforeUnloadEvent) {
      if (active.current) { e.preventDefault(); e.returnValue=true }
    }
    window.addEventListener('drop',drop)
    window.addEventListener('beforeunload',prevent)
    return ()=>{
      window.removeEventListener('drop',drop)
      window.removeEventListener('beforeunload',prevent)
    }
  },[])

  function change(key:string,patch: Partial<Entry>) {
    setQueue(old=>old.map(row=>row.key===key ? {...row,...patch} : row))
  }

  function applyModule() {
    setQueue(old=>old.map(item=>editable(item) && (replace || !item.manual)
      ? {...item,module:uniform.trim(),inferred:''} : item))
    setReplace(false)
  }

  async function upload(part:Entry[]) {
    if (active.current || !part.length || !part.every(editable)) return
    active.current=true
    setBusy(true)
    const pending = new Set(part.map(i=>i.key))
    setQueue(old=>old.map(i=>pending.has(i.key) ? {...i,state:'waiting',error:undefined} : i))
    const known = new Set(materials.map(m=>m.id))
    let success = false
    // Sequential writes keep same-content attribution in the order the user reviewed.
    for (const item of part) {
      change(item.key,{state:'processing'})
      try {
        const result=await uploadMaterial(item.file,item.title,item.module)
        const state=result.import_status ?? (known.has(result.id)?'existing':'created')
        known.add(result.id)
        success=true
        change(item.key,{state,result})
        if (!multiple) close('《'+result.title+'》'+(state==='existing'?'已在资料库，已保留原信息、进度和书签。':'导入成功。'))
      } catch (cause) {
        change(item.key,{state:'failed',error:errorMessage(cause)})
      }
    }
    if (success) announceChange()
    setBusy(false)
    active.current=false
  }

  return <LearningDialog title="导入资料" busy={busy} onClose={()=>close(created || existing ? summary : undefined)}>
    <Subjects modules={materials.map(m=>m.module)}/>
    <fieldset disabled={busy} className="learn-form material-import">
      <label className="material-upload">
        <FilePlus2 size={18}/>选择本地资料
        <input type="file" multiple accept=".pdf,.txt,.md,.mp4,.webm,.m4a,.mp3,.wav"
          onChange={e=>{append(Array.from(e.target.files ?? []));e.target.value=''}}/>
      </label>
      <small>支持多选或拖入 PDF、TXT、Markdown、MP4、WebM、M4A、MP3 和 WAV。相同内容沿用原资料、进度和书签。</small>
      {multiple && queue.some(editable) && <div className="import-module">
        <label>统一科目<input list="material-subjects" value={uniform} onChange={e=>setUniform(e.target.value)}
          placeholder="留空设为未分类"/></label>
        <button type="button" className="secondary" onClick={applyModule}>应用科目</button>
        {queue.some(item=>editable(item)&&item.manual) && <label className="learn-check">
          <input type="checkbox" checked={replace} onChange={e=>setReplace(e.target.checked)}/>同时更改单独设置的科目</label>}
      </div>}
      {queue.length>0 && <ol className="import-queue">
        {queue.map((item,i)=><li key={item.key}>
          <div className="import-heading">
            <strong title={item.file.name}>{i+1}. {item.file.name}{!item.result && <small>{fileSize(item.file.size)}</small>}</strong>
            <span className={'import-state '+item.state}>{states[item.state]}</span>
            {editable(item) && <button className="learn-link" aria-label="移除" title="从清单移除"
              onClick={()=>setQueue(old=>old.filter(entry=>entry.key!==item.key))}><X size={17}/></button>}
          </div>
          {item.result
            ? <a href={materialUrl(item.result.id)} target="_blank" rel="noreferrer">
              {item.result.title} · {item.result.module}{pdfDetails(item.result)}
            </a>
            : <>
              <div className="learn-pair">
                <label>资料标题<input value={item.title} placeholder="留空沿用文件名" onChange={e=>change(item.key,{title:e.target.value})}/></label>
                <label>科目<input list="material-subjects" placeholder="未分类" value={item.module}
                  onChange={e=>change(item.key,{module:e.target.value,manual:true})}/></label>
              </div>
              {item.inferred && !item.manual && <small>文件名建议「{item.inferred}」
                <button className="learn-link" onClick={()=>change(item.key,{module:'',manual:true})}>改为未分类</button></small>}
              {item.error && <div className="learn-row">
                <p className="learn-error" role="alert">{item.error}</p>
                {multiple && <button className="secondary" onClick={()=>upload([item])}>重试</button>}
              </div>}
            </>}
        </li>)}
      </ol>}
      <div className="import-progress">
        {multiple && <div role="status"><strong>已完成 {created+existing+failed} / {queue.length}</strong>
          <small>{busy ? '按清单顺序处理，请保持窗口打开。' : summary}</small></div>}
        {!multiple && busy && <span role="status">正在上传和解析，请保持窗口打开…</span>}
        <div className="learn-actions">
          {multiple && !busy && !!failed && <button className="secondary" onClick={()=>upload(queue.filter(item=>item.state==='failed'))}>只重试失败项</button>}
          {(!queue.length || waiting>0 || (!multiple && failed>0) || busy) && <button className="primary" disabled={!queue.length}
            onClick={()=>upload(multiple ? queue.filter(item=>item.state==='waiting') : queue)}>
            {busy?'导入中…':'确认导入'}</button>}
          {(multiple || created+existing>0) && !busy && !waiting && <button className="primary" onClick={()=>close(summary)}>完成</button>}
        </div>
      </div>
    </fieldset>
  </LearningDialog>
}
