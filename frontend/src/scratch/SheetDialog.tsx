import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { ExternalLink, Minus, Plus, ScanText } from 'lucide-react'
import { ApiError } from '../api'
import { extractSheet, getSheet, patchSheet, type Changes, type Sheet } from '../api/scratch'
import { errorMessage, useRead } from '../useRead'
import { LearningDialog } from '../learning/RecordDialog'
import { ReadError } from '../learning/tools'
import { label, parseTags, statuses } from './fields'
import { LinkField } from './Links'
import { TrashButton } from '../trash/Controls'
import { useTrashChanges } from '../trash/lifecycle'
import { QuickMath } from '../writing/QuickMath'
import { RelatedNotes } from '../materials/notes/RelatedNotes'

type Props={
  id:string, close:()=>void, updated:(sheet:Sheet,moved?:boolean)=>void,
  recent?:Sheet, running:boolean
}

function form(item:Sheet) {
  const {day,topic,module,tags,note,next_step,corrected_text,reviewed,question_id,concept_id}=item
  return {day,topic,module,tags:tags.join('，'),note,next_step,corrected_text,reviewed,question_id,concept_id}
}
type Fields=ReturnType<typeof form>
type Draft={revision:number,changes:Partial<Fields>}
const memory=new Map<string,Draft>()
const key=(id:string)=>'exam.scratch-draft:'+id

function restore(item:Sheet):Draft {
  const current=memory.get(item.id)
  if (current) return current
  try {
    const draft=JSON.parse(sessionStorage.getItem(key(item.id))??'null')
    if (draft && Number.isInteger(draft.revision) && draft.changes) return draft
  } catch { /* The editor can work with in-memory drafts. */ }
  return {revision:item.revision,changes:{}}
}

function Editor({initial,updated,recent,saving,setSaving,running,close}:Props & {
  initial:Sheet, saving:boolean, setSaving:(v:boolean)=>void
}) {
  const [item,setItem]=useState(initial)
  const [draft,setDraft]=useState(()=>restore(initial))
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [conflict,setConflict]=useState(false)
  const [temporary,setTemporary]=useState(false)
  const [extracting,setExtracting]=useState(false)
  const [zoom,setZoom]=useState(1)
  const original=form(item)
  const values={...original,...draft.changes}
  const dirty=Object.keys(draft.changes).length>0
  const stale=dirty && item.revision!==draft.revision
  const locked=conflict || stale
  const busy=extracting || running || saving
  useLayoutEffect(()=>{
    if (dirty) memory.set(item.id,draft)
    else memory.delete(item.id)
    try {
      if (dirty) sessionStorage.setItem(key(item.id),JSON.stringify(draft))
      else sessionStorage.removeItem(key(item.id))
      setTemporary(false)
    } catch { setTemporary(dirty) }
  },[item.id,draft,dirty])

  useEffect(()=>{
    if (!recent || recent.revision<=item.revision) return
    // The batch OCR request only changes machine fields. Carry edits forward
    // only if the version it read was also the one this editor opened.
    if (recent.revision===item.revision+1 && !stale && !conflict) {
      setDraft(old=>({...old,revision:recent.revision}))
    }
    setItem(recent)
  },[recent,item.revision,stale,conflict])

  function change<K extends keyof Fields>(field:K,value:Fields[K]) {
    const changes={...draft.changes}
    if (value===original[field]) delete changes[field]
    else changes[field]=value
    setDraft({revision:item.revision,changes})
    setError('')
    setNotice('')
  }
  function bind(field: keyof Omit<Fields,'reviewed'|'question_id'|'concept_id'>) {
    return {value:values[field],onChange:(e:React.ChangeEvent<HTMLInputElement|HTMLTextAreaElement>)=>change(field,e.target.value)}
  }
  async function readLatest() {
    try {
      const latest=await getSheet(item.id)
      setItem(latest)
      setConflict(false)
      updated(latest)
    } catch(e) {setError(errorMessage(e))}
  }
  async function failed(e:unknown) {
    setError(errorMessage(e))
    if (e instanceof ApiError && e.status===409 && e.code!=='duplicate_sheet') {
      setConflict(true)
      await readLatest()
    }
  }
  async function save() {
    if (!dirty || busy || locked || !values.day) return
    const {tags,...others}=draft.changes
    const patch:Changes=tags===undefined ? others : {...others,tags:parseTags(tags)}
    setSaving(true)
    setError('')
    try {
      const next=await patchSheet(item.id,item.revision,patch)
      setDraft({revision:next.revision,changes:{}})
      setItem(next)
      setNotice('已保存演草纸修改。')
      updated(next,next.day!==item.day)
    } catch(e) {await failed(e)}
    finally {setSaving(false)}
  }
  async function extract() {
    if (locked || busy) return
    setExtracting(true)
    setError('')
    setNotice('')
    try {
      const next=await extractSheet(item)
      setItem(next)
      setDraft(old=>({...old,revision:next.revision}))
      updated(next)
    } catch(e) {await failed(e)}
    finally {setExtracting(false)}
  }
  function reconcile(keep:boolean) {
    setDraft({revision:item.revision,changes:keep ? draft.changes : {}})
    setNotice(keep?'修改已保留，请核对后再保存。':'已采用最新版。')
    setError('')
  }

  return <div className="scratch-desk">
    <section className="scratch-source" aria-label="原图核对">
      <div className="reader-actions">
        <button type="button" disabled={zoom<=1} onClick={()=>setZoom(zoom-.5)} aria-label="缩小原图"><Minus/></button>
        <button type="button" onClick={()=>setZoom(1)} aria-label="还原缩放">{zoom*100}%</button>
        <button type="button" disabled={zoom>=4} onClick={()=>setZoom(zoom+.5)} aria-label="放大原图"><Plus/></button>
        <RelatedNotes kind="scratch" id={item.id}/>
        <a href={item.image_url} target="_blank" rel="noreferrer">打开原图 <ExternalLink size={14}/></a>
      </div>
      <div className="scratch-image" tabIndex={0} role="region" aria-label="演草纸原图">
        <img alt={label(item)+' 演草纸原图'} src={item.image_url} style={{width:zoom*100+'%'}}/>
      </div>
    </section>
    <div className="scratch-work">
      <section className="scratch-ocr">
        <div className="learn-row">
          <h3>识别原稿</h3>
          <button className="secondary" disabled={busy || locked} onClick={extract}><ScanText size={16}/>
            {extracting?'正在提取…':item.ocr_status==='ready'?'重新提取':item.ocr_status==='failed'?'重试提取':'本机提取'}</button>
        </div>
        <small>请对照原图核对运算符、分数线和手写数字，尤其留意「÷」和「−」。</small>
        <p className="scratch-raw">{item.ocr_text || (item.ocr_status==='pending'?'尚未提取，可直接手录。':statuses[item.ocr_status])}</p>
        {item.ocr_status==='failed' && item.ocr_notice && <p className="scratch-warn">{item.ocr_notice}</p>}
      </section>
      <fieldset className="learn-form" disabled={saving || locked}>
        <label>校对文字<textarea id="sheet-correction" aria-label="校对文字" rows={3} placeholder="核对算式、修正结果或直接手录" {...bind('corrected_text')}/></label>
        <QuickMath field="sheet-correction"/>
        {item.ocr_text && !values.corrected_text && <button type="button" className="learn-link" onClick={()=>change('corrected_text',item.ocr_text)}>复制识别稿到校对栏</button>}
        <div className="learn-pair">
          <label>卡点<textarea aria-label="卡点" rows={3} {...bind('note')}/></label>
          <label>下一步<textarea aria-label="下一步" rows={3} {...bind('next_step')}/></label>
        </div>
        <div className="learn-pair">
          <label>学习日期<input type="date" required {...bind('day')}/></label>
          <label>主题<input {...bind('topic')}/></label>
          <label>科目<input {...bind('module')}/></label>
          <label>标签<input {...bind('tags')} placeholder="用逗号分隔"/></label>
        </div>
        <LinkField kind="question" saved={item.question_id} value={values.question_id} change={id=>change('question_id',id)}/>
        <LinkField kind="concept" saved={item.concept_id} value={values.concept_id} change={id=>change('concept_id',id)}/>
        <label className="learn-check"><input type="checkbox" checked={values.reviewed}
          onChange={e=>change('reviewed',e.target.checked)}/>已复盘</label>
      </fieldset>
      {error && <p role="alert" className="learn-error">{error}</p>}
      {conflict && <button className="secondary" onClick={readLatest}>读取最新版</button>}
      {stale && !conflict && <section className="scratch-conflict">
        <h3>请核对最新版</h3>
        <p>{label(item)} · {item.reviewed?'已复盘':'待复盘'}</p>
        <p>校对文字　{item.corrected_text || '未填写'}</p>
        <p>卡点　{item.note || '未填写'}</p>
        <p>下一步　{item.next_step || '未填写'}</p>
        <div className="learn-actions">
          <button disabled={busy} className="secondary" onClick={()=>reconcile(true)}>保留我的修改</button>
          <button disabled={busy} className="learn-link" onClick={()=>reconcile(false)}>采用新版</button>
        </div>
      </section>}
      <div className="scratch-save">
        <small role="status">{temporary?'仅能在当前页面暂存，请在刷新前保存。':notice || (dirty?'草稿暂存在本标签页。':'识别不会自动标记复盘。')}</small>
        <TrashButton target={{kind:'scratch',id:item.id}} disabled={dirty || busy || locked} after={close}/>
        <button className="primary" disabled={busy || !dirty || locked || !values.day} onClick={save}>保存修改</button>
      </div>
    </div>
  </div>
}

export function SheetDialog(props:Props) {
  const {state,retry}=useRead(useCallback((signal:AbortSignal)=>getSheet(props.id,signal),[props.id]))
  useTrashChanges(({items},external)=>{if(external && items.some(t=>t.kind==='scratch' && t.id===props.id))retry()})
  const [saving,setSaving]=useState(false)
  return <LearningDialog title="演草纸复盘" busy={saving} onClose={props.close}>
    {state.status==='loading' && <p role="status">正在打开原图…</p>}
    {state.status==='error' && <ReadError error={state.error} retry={retry}/>}
    {state.status==='ready' && <Editor initial={state.data} {...props} saving={saving} setSaving={setSaving}/>}
  </LearningDialog>
}
