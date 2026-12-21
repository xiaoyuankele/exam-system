import { useState, type FormEvent } from 'react'
import { ApiError, getMaterials, patchMaterial, patchModules, type MaterialInfo, type MaterialPatch } from '../api'
import { LearningDialog } from '../learning/RecordDialog'
import { errorMessage } from '../useRead'
import { announceChange, extraInfo, subjects } from './metadata'
import { pdfDetails } from './format'

const optional = { course:'课程', teacher:'老师', chapter:'章节', tags:'标签' }
const keys = ['title','module','course','teacher','chapter','tags'] as const
type Form = Record<typeof keys[number],string>

function fields(item: MaterialInfo): Form {
  return {title:item.title,module:item.module,course:item.course ?? '',teacher:item.teacher ?? '',
    chapter:item.chapter ?? '',tags:(item.tags ?? []).join('，')}
}

function changed(draft: Form, original: MaterialInfo) {
  const before = fields(original)
  const patch: Omit<MaterialPatch,'base_revision'> = {}
  for (const key of keys) {
    if (draft[key] === before[key]) continue
    if (key==='tags') {
      const tags = [...new Set(draft.tags.split(/[,，、;；\n]/).map(s=>s.trim()).filter(Boolean))]
      if (JSON.stringify(tags)!==JSON.stringify(original.tags ?? [])) patch.tags=tags
    } else if (draft[key].trim() !== before[key]) patch[key]=draft[key].trim()
  }
  return patch
}

export function Subjects({modules}: {modules: string[]}) {
  return <datalist id="material-subjects">
    {[...new Set([...subjects,...modules,'未分类'])].map(name=><option key={name} value={name}/>)}
  </datalist>
}

export default function MetadataDialog({items, batch=false, modules, close, saved}: {
  items: MaterialInfo[], batch?: boolean, modules:string[], close:(current:MaterialInfo[])=>void, saved:(items: MaterialInfo[])=>void
}) {
  const [base,setBase] = useState(items)
  const [draft,setDraft] = useState(()=>({...fields(items[0]),module:batch?'':items[0].module}))
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [conflict,setConflict] = useState(false)
  const [latest,setLatest] = useState<MaterialInfo[]>()
  const patch = changed(draft,base[0])
  const valid = batch ? !!draft.module.trim() : draft.title.trim() && Object.keys(patch).length>0
  const bind = (key: keyof Form)=>({
    value:draft[key],onChange:(e:React.ChangeEvent<HTMLInputElement>)=>setDraft({...draft,[key]:e.target.value}),
  })

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!valid || busy || conflict) return
    setBusy(true)
    setError('')
    try {
      const result = batch
        ? (await patchModules({items:base.map(m=>({id:m.id,base_revision:m.metadata_revision ?? 0})),module:draft.module.trim()})).materials
        : [await patchMaterial(base[0].id,{base_revision:base[0].metadata_revision ?? 0,...patch})]
      saved(result)
      announceChange()
    } catch (cause) {
      setError(errorMessage(cause))
      setConflict(cause instanceof ApiError && cause.status===409)
      setBusy(false)
    }
  }

  async function compare() {
    setBusy(true)
    try {
      // Reading a document itself changes the recent-course order. The list is read-only.
      const {materials} = await getMaterials()
      const current = new Map(materials.map(m=>[m.id,m]))
      if (base.some(m=>!current.has(m.id))) {
        setError('部分资料已不存在，请关闭窗口并重新选择。')
        return
      }
      setLatest(base.map(m=>current.get(m.id)!))
      setError('')
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }

  function reconcile(keep: boolean) {
    if (!latest) return
    if (!batch) {
      const next = fields(latest[0])
      // Only carry deliberate edits forward. Unedited fields belong to the newer version.
      if (keep) for (const key of keys) if (key in patch) next[key] = draft[key]
      setDraft(next)
    } else if (!keep) setDraft({...draft,module:''})
    setBase(latest)
    setLatest(undefined)
    setConflict(false)
  }

  return <LearningDialog title={batch?'批量改科目':'编辑资料'} busy={busy} onClose={()=>close(latest ?? base)}>
    <Subjects modules={modules}/>
    {batch ? <>
      <p>将更改以下 {base.length} 份资料的科目，标题、阅读位置和历史笔记保持原样。</p>
      <ul className="metadata-scope" tabIndex={0} aria-label="选中的资料">{base.map(item=><li key={item.id}>{item.title} · {item.module}
        <small>{item.filename}{pdfDetails(item)}</small></li>)}</ul>
    </> : <p>原文件　{base[0].filename}{pdfDetails(base[0])}</p>}
    <form onSubmit={save}>
      <fieldset className="learn-form" disabled={busy || conflict}>
        {!batch && <label>资料标题<input required {...bind('title')}/></label>}
        <label>科目<input list="material-subjects" required={batch} placeholder={batch?'输入新科目或选择未分类':'留空归入未分类'} {...bind('module')}/></label>
        {!batch && <details className="metadata-more">
          <summary>更多信息</summary>
          {(Object.keys(optional) as (keyof typeof optional)[]).map(key=><label key={key}>{optional[key]}
            <input {...bind(key)} placeholder={key==='tags'?'多个标签用逗号或顿号分隔':'选填'}/></label>)}
        </details>}
        <button className="primary" disabled={!valid}>{busy ? '处理中…' : '保存修改'}</button>
      </fieldset>
    </form>
    {error && <p role="alert" className="learn-error">{error} 已保留本次输入。</p>}
    {conflict && !latest && <button className="secondary" disabled={busy} onClick={compare}>读取最新资料</button>}
    {latest && <section className="metadata-conflict">
      <h3>当前已保存的信息</h3>
      <ul className="metadata-scope" tabIndex={0} aria-label="最新资料">{latest.map(m=><li key={m.id}>{m.title} · {m.module}
        <small>{m.filename}{pdfDetails(m)}</small><small>{extraInfo(m)}</small></li>)}</ul>
      <p>保留修改后，请再核对一次。只有点击「保存修改」才会更新。</p>
      <div className="learn-actions">
        <button className="secondary" onClick={()=>reconcile(true)}>保留我的修改</button>
        <button className="learn-link" onClick={()=>reconcile(false)}>采用新版信息</button>
      </div>
    </section>}
  </LearningDialog>
}
