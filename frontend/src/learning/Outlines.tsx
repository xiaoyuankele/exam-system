import { useCallback, useState } from 'react'
import { FileUp, ListTree } from 'lucide-react'
import { ApiError, type OutlineDoc, type OutlinePreview } from '../api'
import { commitOutline, getOutlineDocument, listOutlines, previewOutline } from '../api/learningTools'
import { errorMessage, useRead } from '../useRead'
import { ReadError, outlineUrl } from './tools'
import { OutlineTree } from './OutlineTree'
import './outlines.css'

const kinds = { added:'新增', modified:'修改', moved:'移动', deleted:'删除', unchanged:'未变' }
const statusText = {
  new:'将建立第一版大纲', choose:'请选择已有文档或另建一份',
  update:'核对变更后再更新', duplicate:'相同版本已导入，无需重复确认',
  historical:'这是已知的历史版本，不会覆盖当前大纲',
}
const date = new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})

function duplicateNumbers(docs: Iterable<OutlineDoc>) {
  const numbers = new Map<string,string>()
  const groups = new Map<string,string[]>()
  for (const doc of docs) {
    const ids = groups.get(doc.title)
    if (ids) ids.push(doc.id)
    else groups.set(doc.title,[doc.id])
  }
  for (const ids of groups.values()) {
    if (ids.length < 2) continue
    const short = new Set(ids.map(id=>id.slice(-8))).size === ids.length
    for (const id of ids) numbers.set(id,' · 编号 ' + (short ? id.slice(-8) : id))
  }
  return numbers
}

function Differences({changes}: Pick<OutlinePreview, 'changes'>) {
  const [kind,setKind] = useState('')
  const [limit,setLimit] = useState(60)
  const rows = changes.filter(c => kind ? c.kind === kind : c.kind !== 'unchanged')
  const counts = new Map<string,number>()
  for (const change of changes) counts.set(change.kind, (counts.get(change.kind) ?? 0) + 1)
  return <div className="outline-diff">
    <div className="learn-actions" role="group" aria-label="按变更类型筛选">
      {(Object.keys(kinds) as (keyof typeof kinds)[]).map(name => <button key={name} className="secondary"
        aria-pressed={kind === name} disabled={!counts.has(name)}
        onClick={() => {setKind(kind === name ? '' : name);setLimit(60)}}>
        {kinds[name]} {counts.get(name) ?? 0}</button>)}
    </div>
    {rows.slice(0,limit).map((row,i) => {
      const compare = row.kind === 'modified' || row.kind === 'moved'
      const deleted = row.kind === 'deleted'
      return <article className={'change-' + row.kind} key={i}>
        <span>{kinds[row.kind]}</span>
        {compare && <div>
          <small>原内容{row.old_position != null && ' · 顺序 ' + row.old_position}</small>
          <strong>{row.old_title ?? row.title}</strong>
          <p>{row.old_path}</p>{row.old_note && <p>{row.old_note}</p>}
        </div>}
        <div>
          <small>{deleted ? '原内容' : '文件内容'}{row.position != null && ' · 顺序 ' + row.position}</small>
          <strong>{row.title}</strong>
          <p>{row.path}</p>{row.note && <p>{row.note}</p>}
        </div>
      </article>
    })}
    {rows.length > limit && <button className="learn-link" onClick={() => setLimit(limit+60)}>查看更多变更</button>}
  </div>
}

function Library({docs,numbers}: {docs: OutlineDoc[],numbers: Map<string,string>}) {
  if (!docs.length) return <section className="panel learn-panel learn-welcome">
    <h2>导入第一份大纲</h2>
    <p>从幕布导出 FreeMind（.mm）文件，选择后先核对层级、顺序与备注。</p>
    <p>下次导入可以对照修改、移动和删除的内容。确认前不会更改已有文档。</p>
  </section>
  return <section className="outline-library">
    <h2 className="chapter-title">我的大纲</h2>
    {docs.map(doc => <a href={outlineUrl(doc.id)} key={doc.id}>
      <ListTree aria-hidden size={21}/><strong>{doc.title}{numbers.get(doc.id)}</strong>
      <span>第 {doc.version} 版 · {doc.node_count} 个节点</span><small>{date.format(new Date(doc.updated_at))}</small>
    </a>)}
  </section>
}

function Reader({id,suffix}: {id: string,suffix?: string}) {
  const params = new URLSearchParams(location.search)
  const version = params.get('version')
  const node = params.get('node')
  const {state,retry,refresh} = useRead(useCallback((signal: AbortSignal) => getOutlineDocument(id,version,signal), [id,version]))
  if (state.status === 'error') return <ReadError error={state.error} retry={retry}/>
  if (state.status === 'loading') return <p role="status">正在打开大纲…</p>
  const { document:doc, versions, nodes } = state.data
  const latest = Math.max(...versions,doc.version)
  const historical = (version ? Number(version) : doc.version) < latest
  return <>
    <div className="learn-row">
      <h2 className="chapter-title">{doc.title}{suffix}</h2>
      <select aria-label="查看版本" value={version || doc.version} onChange={e =>
        location.assign(outlineUrl(id, Number(e.target.value) === latest ? undefined : Number(e.target.value)))}>
        {versions.map(v => <option key={v} value={v}>第 {v} 版{v === latest ? ' · 当前' : ''}</option>)}
      </select>
    </div>
    {historical && <p className="notice">历史版本，只读回看。 <a href={outlineUrl(id)}>打开当前版本</a></p>}
    <OutlineTree doc={doc} nodes={nodes} historical={historical} target={node} refresh={refresh}/>
  </>
}

export default function Outlines() {
  const library = useRead(listOutlines)
  const docs = library.state.status === 'ready' ? library.state.data.items : []
  const [file,setFile] = useState<File>()
  const [target,setTarget] = useState('')
  const [preview,setPreview] = useState<OutlinePreview>()
  const [error,setError] = useState('')
  const [stale,setStale] = useState(false)
  const [busy,setBusy] = useState(false)
  const id = new URLSearchParams(location.search).get('document')
  const choices = new Map([...docs,...(preview?.candidates ?? [])].map(doc => [doc.id,doc]))
  const numbers = duplicateNumbers(choices.values())

  function cancel() {
    setError('')
    setPreview(undefined)
    setFile(undefined)
    setTarget('')
  }

  async function load(next: File, into = '') {
    setError('')
    setPreview(undefined)
    setStale(false)
    setFile(next)
    setTarget(into)
    if (next.size > 5 * 1024 * 1024 || !next.size) {
      setError(!next.size ? '文件为空，请选择其他大纲。' : '文件超过 5 MiB，请拆分后重新选择。')
      setFile(undefined)
      return
    }
    setBusy(true)
    try {
      setPreview(await previewOutline(next,into))
    } catch (e) {
      setError(errorMessage(e))
    } finally {setBusy(false)}
  }

  async function commit() {
    if (busy || stale || !preview || !['new','update'].includes(preview.status)) return
    setBusy(true)
    setError('')
    try {
      const saved = await commitOutline(preview.id)
      location.assign(outlineUrl(saved.id))
    } catch (e) {
      setError(errorMessage(e))
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
        setStale(true)
        library.refresh()
      }
      setBusy(false)
    }
  }

  return <>
    <header className="learn-title chapter-heading chapter-bamboo">
      <h1>幕布大纲</h1>
      <label className="import-picker primary"><FileUp size={17}/>选择大纲文件
        <input type="file" disabled={busy} accept=".mm,.opml,.md,.markdown" onChange={e => {
          const next = e.target.files?.[0]
          e.target.value = ''
          if (next) void load(next)
        }}/>
      </label>
    </header>
    <div className="learn-row outline-intro">
      <span>FreeMind（.mm）、OPML、Markdown · 最大 5 MiB · 仅在本机读取</span>
      {id && !file && <a href={outlineUrl('')}>返回文档列表</a>}
    </div>
    {library.state.status === 'error' && <ReadError error={library.state.error} retry={library.retry}/>}
    {file && <section className="panel learn-panel outline-import" aria-label="导入预览">
      <div className="learn-row">
        <h2>{preview ? statusText[preview.status] : '核对大纲'}</h2>
        <button className="learn-link" disabled={busy} onClick={cancel}>取消预览</button>
      </div>
      <p>{file.name}{preview && ' · ' + preview.title}</p>
      <div className="study-controls">
        <label className="grow">导入目标
          <select value={target} disabled={busy} onChange={e => load(file,e.target.value)}>
            <option value="">先比对已有文档</option>
            {Array.from(choices.values(), doc => <option key={doc.id} value={doc.id}>
              {doc.title}{numbers.get(doc.id)} · 第 {doc.version} 版 · {doc.node_count} 节 · {date.format(new Date(doc.updated_at))}
            </option>)}
            <option value="new">另建文档</option>
          </select>
        </label>
        {(error || target) && <button className="secondary" disabled={busy} onClick={() => load(file,target)}>重新预览</button>}
      </div>
      {busy && <p role="status">{preview ? '正在保存版本…' : '正在比对文档…'}</p>}
      {error && <p role="alert" className="learn-error">{error}</p>}
      {preview && <>
        {preview.document_id && <p>已有文档　<a href={outlineUrl(preview.document_id)}>
          {choices.get(preview.document_id)?.title || preview.title}{numbers.get(preview.document_id)} · 第 {preview.base_version} 版</a></p>}
        {preview.issues.map((issue,i) => <p className="outline-warning" key={i}>{issue}</p>)}
        {['new','update'].includes(preview.status) && <div className="outline-commit">
          <span>仅更新大纲，保留已有学习记录。</span>
          <button className="primary" disabled={busy || stale} onClick={commit}>{preview.status === 'new' ? '确认导入' : '确认更新'}</button>
        </div>}
        {preview.changes.length > 0 && <Differences changes={preview.changes}/>}
      </>}
    </section>}
    {!file && <>
      {error && <p role="alert" className="learn-error">{error}</p>}
      {id ? <Reader id={id} suffix={numbers.get(id)}/> : library.state.status === 'ready' ? <Library docs={docs} numbers={numbers}/>
        : library.state.status === 'loading' && <p role="status">正在读取文档…</p>}
    </>}
  </>
}
