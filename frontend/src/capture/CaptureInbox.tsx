import { useCallback, useEffect, useState } from 'react'
import { ArrowLeft, PenLine, Search } from 'lucide-react'
import {
  analyzeCapture, attachmentUrl, getCapture, getLearning, getMaterials, listCaptures, resolveCaptures, type Capture,
} from '../api'
import { errorMessage, useRead } from '../useRead'
import { conceptUrl } from '../learning/summary'
import { inboxUrl, useCapture } from './CaptureProvider'
import ResolveDialog, { kinds } from './ResolveDialog'
import { SourceLink } from './SourceLink'
import { BatchTrash, TrashButton } from '../trash/Controls'
import { Gallery } from '../art/Drawings'
import { useTrashChanges } from '../trash/lifecycle'
import { useMaterialChanges } from '../materials/metadata'
import { RelatedNotes } from '../materials/notes/RelatedNotes'
import './inbox.css'

const statuses = { pending:'待整理', filed:'已整理', skipped:'已跳过', '':'全部' }
type Filter = keyof typeof statuses
const created = new Intl.DateTimeFormat('zh-CN',{ hour:'2-digit', minute:'2-digit', hourCycle:'h23' })

export default function CaptureInbox() {
  const focus = new URLSearchParams(location.search).get('capture')
  const [status,setStatus] = useState<Filter>('pending')
  const [day,setDay] = useState('')
  const [query,setQuery] = useState('')
  const [q,setQ] = useState('')
  const [selected,setSelected] = useState<string[]>([])
  const [review,setReview] = useState<Capture[]>()
  const [busy,setBusy] = useState('')
  const [notice,setNotice] = useState('')
  const [error,setError] = useState('')
  const [failedAnalysis,setFailedAnalysis] = useState('')
  const [expanded,setExpanded] = useState<string[]>(focus ? [focus] : [])
  const [limit,setLimit] = useState(24)
  const load = useCallback(async (signal: AbortSignal) => focus
    ? {items:[await getCapture(focus,signal)]} : listCaptures({status,day,q},signal),[focus,status,day,q])
  const {state,retry,refresh} = useRead(load)
  const learning = useRead(getLearning)
  const materials = useRead(getMaterials)
  useMaterialChanges(materials.refresh)
  useTrashChanges(({items})=>{
    if(items.some(t=>t.kind==='capture' || t.kind==='material' || t.kind==='record')) {
      setSelected([])
      refresh()
    }
    if(items.some(t=>t.kind==='material')) materials.refresh()
    if(items.some(t=>t.kind==='record')) learning.refresh()
  })
  const concepts = learning.state.status === 'ready' ? learning.state.data.concepts : []
  const library = materials.state.status === 'ready' ? materials.state.data.materials : []
  const rows = state.status === 'ready' ? state.data.items : []
  const chosen = rows.filter(item => selected.includes(item.id) && item.status === 'pending')
  const open = useCapture(() => ({
    context:{kind:'manual'}, saved: () => {
      if (focus) return
      setStatus('pending')
      setDay('')
      setQuery('')
      refresh()
    },
  }))

  useEffect(() => {
    const timer = window.setTimeout(() => setQ(query.trim()), 200)
    return () => clearTimeout(timer)
  }, [query])
  useEffect(() => {
    function restore(event: PageTransitionEvent) { if (event.persisted) revisit() }
    function revisit() { if (!busy && !review) {refresh(); learning.refresh()} }
    window.addEventListener('pageshow', restore)
    window.addEventListener('focus', revisit)
    return () => {
      window.removeEventListener('pageshow', restore)
      window.removeEventListener('focus', revisit)
    }
  }, [refresh, learning.refresh, busy, review])

  function clear() {
    setSelected([])
    setError('')
    setNotice('')
    setLimit(24)
  }

  function complete(items: Capture[]) {
    setReview(undefined)
    setSelected([])
    setNotice('已整理 ' + items.length + ' 条，原话和出处已保留。')
    refresh()
    learning.refresh()
  }

  async function act(item: Capture, action: 'skip'|'restore'|'analyze') {
    if (busy) return
    setBusy(item.id)
    setNotice('')
    setError('')
    try {
      if (action === 'analyze') {
        const updated = await analyzeCapture(item)
        setFailedAnalysis('')
        setNotice(updated.notice || '本机分析完成，请核对建议后再整理。')
        setExpanded(old => [...old, item.id])
      } else {
        await resolveCaptures([{id:item.id,version:item.version,action}])
        setNotice(action === 'restore' ? '已恢复到待整理。' : '已跳过，随时可恢复。')
        setSelected(old => old.filter(id => id !== item.id))
      }
      retry()
    } catch (cause) {
      if (action === 'analyze') setFailedAnalysis(item.id)
      setError(errorMessage(cause))
    } finally {
      setBusy('')
    }
  }

  return <div className="learning capture-inbox">
    <a className="learn-back" href={focus ? inboxUrl : '/learning'}><ArrowLeft size={15} />{focus ? '返回速记收件箱' : '返回学习中心'}</a>
    <header className="learn-title chapter-heading">
      <h1>速记收件箱</h1>
      <button className="primary" data-capture onClick={() => open()}><PenLine size={16} />写速记</button>
    </header>
    {!focus && <>
      <div className="review-tabs" role="group" aria-label="速记状态">
        {(Object.keys(statuses) as Filter[]).map(value => <button key={value} disabled={Boolean(busy)}
          aria-pressed={value === status} onClick={() => {clear();setStatus(value);retry()}}>{statuses[value]}</button>)}
      </div>
      <div className="capture-filters">
        <label className="catalog-search"><Search size={17} />
          <input type="search" aria-label="搜索速记" placeholder="搜索原话或识别文字" value={query} disabled={Boolean(busy)}
            onChange={e => {clear();setQuery(e.target.value)}} /></label>
        <input type="date" aria-label="速记日期" value={day} disabled={Boolean(busy)}
          onChange={e => {clear();setDay(e.target.value);retry()}} />
        {(day || query) && <button className="learn-link" onClick={() => {clear();setDay('');setQuery('');setQ('')}}>清空筛选</button>}
      </div>
    </>}
    {notice && <p role="status" className="notice">{notice}</p>}
    {error && <p role="alert" className="learn-error">{error} <button className="learn-link" onClick={() => {clear();retry()}}>刷新核对</button></p>}
    {state.status === 'loading' && <p role="status">正在读取速记…</p>}
    {state.status === 'error' && <p role="alert">{errorMessage(state.error)} <button className="learn-link" onClick={retry}>重试读取</button></p>}
    {state.status === 'ready' && !rows.length && <section className="capture-empty panel">
      <h2>{q || day ? '没有匹配的速记' : status ? '这里还没有' + statuses[status] + '的速记' : '这里还没有速记'}</h2>
      <p>{q || day ? '换个日期或关键词试试。' : '遇到疑问时，点「写速记」留下原话。确认整理后才会写进学习日志。'}</p>
    </section>}
    {!focus && rows.length > 0 && <div className="capture-batch">
      <span>共 {rows.length} 条{chosen.length ? ' · 已选 ' + chosen.length + ' 条' : ''}</span>
      <BatchTrash selected={!!chosen.length} disabled={!!busy || query.trim()!==q}
        choices={(chosen.length?chosen:rows.slice(0,limit)).map(item=>({target:{kind:'capture',id:item.id},
          title:item.text || item.extracted_text || (item.attachment_kind==='audio'?'录音速记':'截图速记'),
          detail:item.day+' · '+created.format(new Date(item.created_at))+' · '+statuses[item.status]}))}/>
      {chosen.length > 0 && <>
        <button className="learn-link" onClick={() => setSelected([])}>取消选择</button>
        <button className="primary" disabled={Boolean(busy)} onClick={() => setReview(chosen)}>批量整理 {chosen.length} 条</button>
      </>}
    </div>}
    {rows.slice(0,limit).map(item => {
      const pending = item.status === 'pending'
      const checked = selected.includes(item.id)
      const show = expanded.includes(item.id)
      return <article key={item.id} className="capture-card" aria-label={'速记 ' + item.day + ' ' + created.format(new Date(item.created_at))}>
        <header>
          {!focus && pending && <input type="checkbox" checked={checked} disabled={Boolean(busy)}
            aria-label={'选择速记 ' + (item.text.slice(0,36) || item.id)}
            onChange={() => setSelected(checked ? selected.filter(id => id !== item.id) : [...selected,item.id])} />}
          <time dateTime={item.created_at}>{item.day} · {created.format(new Date(item.created_at))}</time>
          <SourceLink item={item} materials={library} concepts={concepts}/>
          {item.context.kind==='material' && <RelatedNotes kind="capture" id={item.id}/>}
          <small>{statuses[item.status]}</small>
          <TrashButton compact target={{kind:'capture',id:item.id}} disabled={!!busy} after={focus?()=>location.replace(inboxUrl):undefined}/>
        </header>
        {item.text && <p className="capture-raw">{item.text}</p>}
        {item.context.quote && <blockquote>引用　{item.context.quote}</blockquote>}
        {item.attachment_kind && <div className="capture-attachment">
          {item.attachment_kind === 'audio' ? <audio controls preload="none" src={attachmentUrl(item.id)} aria-label="原始录音" />
            : <a href={attachmentUrl(item.id)} target="_blank" rel="noreferrer"><img loading="lazy" src={attachmentUrl(item.id)} alt="原始截图" /></a>}
        </div>}
        {item.extracted_text && <details open={show || undefined}><summary>识别文字</summary>
          <p className="capture-raw">{item.extracted_text}</p></details>}
        {item.duplicate_of && <p className="capture-warning">可能重复。<a href={inboxUrl + '&capture=' + encodeURIComponent(item.duplicate_of)}>核对先前原话</a></p>}
        {pending && item.notice && <p>{item.notice}</p>}
        {pending && item.suggestions.length > 0 && <div className="capture-hints">
          {item.suggestions.slice(0,show ? undefined : 2).map((hint,i) =>
            <p key={i}><b>{hint.origin === 'rule' ? '规则建议' : '本机建议'}</b> {hint.module || '待定模块'} · {hint.concept || '待定概念'} · {kinds[hint.kind]}　{hint.reason}</p>)}
          {!show && item.suggestions.length > 2 && <button className="learn-link"
            onClick={() => setExpanded([...expanded,item.id])}>展开全部 {item.suggestions.length} 项</button>}
        </div>}
        {item.status === 'filed' && <>
          <section className="filed-entries" aria-label="本人确认结果">
            <h2>本人确认</h2>
            {item.filed_entries?.map((entry,index) => <div key={index}>
              <strong>{entry.module} / {entry.concept} · {kinds[entry.kind]}</strong>
              <p>{entry.content}</p>
            </div>)}
          </section>
          {item.suggestions.length > 0 && <details><summary>原始建议</summary>
            {item.suggestions.map((hint,i) => <p key={i}>{hint.origin === 'rule' ? '规则' : '本机'} · {hint.module} / {hint.concept} · {kinds[hint.kind]}　{hint.content}</p>)}
          </details>}
        </>}
        <Gallery owner={{kind:'capture',id:item.id}} expanded={!!focus}
          image={item.attachment_kind==='image'?attachmentUrl(item.id):undefined}/>
        <footer>
          {item.status === 'filed' ? item.concept_ids.map(id => {
            const topic = concepts.find(c=>c.id===id)
            return topic && <a href={conceptUrl(id)+'&day='+item.day} key={id}>查看概念 · {topic.concept}</a>
          }) : item.status === 'skipped' ? <button className="secondary" disabled={Boolean(busy)} onClick={() => act(item,'restore')}>恢复</button>
            : <>
              <button className="learn-link" disabled={Boolean(busy)} onClick={() => act(item,'skip')}>跳过</button>
              <button className="secondary" disabled={Boolean(busy)} onClick={() => act(item,'analyze')}>
                {busy === item.id ? '处理中…' : item.notice || failedAnalysis === item.id ? '重试分析' : '本机分析'}</button>
              <button className="primary" disabled={Boolean(busy)} onClick={() => setReview([item])}>整理</button>
            </>}
        </footer>
      </article>
    })}
    {rows.length > limit && <button className="secondary" onClick={() => setLimit(limit+24)}>加载更多速记</button>}
    {review && <ResolveDialog items={review} concepts={concepts} close={() => {setReview(undefined);refresh()}} complete={complete} />}
  </div>
}
