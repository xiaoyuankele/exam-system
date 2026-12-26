import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronLeft, ChevronRight, ListFilter, PenSquare, Plus, Search, X } from 'lucide-react'
import { getLearning, type KnowledgeMap, type KnowledgeTopic } from '../api'
import { RecordDialog } from '../learning/RecordDialog'
import { useCapture } from '../capture/CaptureProvider'
import { RecentCourse } from '../materials/Library'
import { RelatedNotes } from '../materials/notes/RelatedNotes'
import { errorMessage } from '../useRead'
import { Catalog, emptyFilters, filterTopics } from './Catalog'
import { useKnowledge } from './DueSummary'
import { CheckHistory, readDraft, SelfCheck } from './SelfCheck'
import { PracticeEvidence, PracticeLink, Sources, Tomorrow } from './StudyLinks'
import { Atlas, SearchResults } from './Atlas'
import { studyUrl, useKnowledgeRoute } from './useKnowledgeRoute'
import { groups, inGroup, mapUrl, topicKey, type Group } from './topics'
import '../learning/chapter.css'
import './knowledge.css'

export default function KnowledgeView() {
  const { state, retry, refresh } = useKnowledge()
  if (state.status === 'loading') return <p role="status">正在整理考点与自检记录…</p>
  if (state.status === 'error') return <section className="panel learn-panel">
    <p role="alert">{errorMessage(state.error)}</p>
    <button className="secondary" onClick={retry}>重试读取知识地图</button>
  </section>
  return <Workspace data={state.data} refresh={refresh} />
}

type EntryPointer = { day: string, sourceId: string, id: string }

function Workspace({ data, refresh }: { data: KnowledgeMap, refresh: () => void }) {
  const { today, topics } = data
  const [visible, setVisible] = useState(false)
  const [filters, setFilters] = useState(emptyFilters)
  const [custom, setCustom] = useState(false)
  const [locating, setLocating] = useState(false)
  const [pending, setPending] = useState<EntryPointer>()
  const [notice, setNotice] = useState('')
  const searchBox = useRef<HTMLInputElement>(null)
  const beforeSave = useRef<KnowledgeMap>(undefined)
  const { overview,missing,scope,group,range,items,selected,task,title,navigate,back } = useKnowledgeRoute(data,()=>{
    setVisible(false)
    setFilters(emptyFilters)
    setNotice('')
  })
  const builtins = range.filter(t=>t.builtin)
  const reference = builtins.length ? builtins : topics.filter(t=>t.builtin)
  const learned = reference.filter(t=>t.learned).length
  const identity = selected && topicKey(selected)
  const openCapture = useCapture(() => selected ? {
    context: { kind: 'knowledge', module: selected.module, concept: selected.topic,
      concept_id: selected.concept_ids.length === 1 ? selected.concept_ids[0] : undefined },
    day: today, label: selected.module + ' · ' + selected.topic,
  } : undefined)
  const results = filterTopics(items, filters)
  const index = results.findIndex(t => t === selected)
  const next = results[index + 1]
  const previous = results[index - 1]
  const count = (name: Group) => range.filter(t => inGroup(t, name, today)).length

  async function locateEntry(pointer: EntryPointer, mappedId?: string) {
    setCustom(false)
    setLocating(true)
    setPending(undefined)
    setNotice('速记已保存，正在定位考点…')
    try {
      let id = mappedId
      if (!id) {
        const { concepts } = await getLearning()
        id = concepts.find(c => c.records.some(r =>
          r.day === pointer.day && r.source_id === pointer.sourceId && r.id === pointer.id))?.id
      }
      if (!id) throw new Error('未找到已保存的速记')
      setFilters(emptyFilters)
      setVisible(false)
      beforeSave.current = data
      navigate('/knowledge?concept=' + encodeURIComponent(id))
      setNotice('已保存学习记录并定位到对应考点。')
      refresh()
    } catch {
      setNotice('速记已保存，暂时无法定位对应考点。')
      setPending(pointer)
    } finally {
      setLocating(false)
    }
  }

  function enter(item: KnowledgeTopic) {
    setFilters(emptyFilters)
    navigate(mapUrl(item))
  }

  function choose(item?: KnowledgeTopic, view = group) {
    setNotice(item !== selected && selected && readDraft(selected) ? '已保留「' + selected.topic + '」的草稿，切回考点可继续。' : '')
    setVisible(false)
    navigate(studyUrl(item,scope,view))
  }

  function selectGroup(view: Group) {
    setFilters(emptyFilters)
    const first = range.find(t=>inGroup(t,view,today))
    choose(selected && inGroup(selected,view,today) ? selected : first,view)
  }

  function clearSearch() {
    setFilters({...filters,query:''})
    searchBox.current?.focus()
  }

  useEffect(() => {
    if (!visible) return
    function close(event: KeyboardEvent) {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) setVisible(false)
    }
    document.addEventListener('keydown', close)
    return () => document.removeEventListener('keydown', close)
  }, [visible])

  const searchField = <label className="catalog-search"><Search size={17} />
    <input id="km-search" ref={searchBox} aria-label="搜索考点" type="search" value={filters.query}
      placeholder={scope ? '搜索本模块考点' : '搜索模块、分类或考点'}
      onChange={e=>{setFilters({...filters,query:e.target.value});if (!overview) setVisible(true)}}
      onKeyDown={e=>{
        if (e.nativeEvent.isComposing || e.keyCode===229) return
        if (e.key==='Escape') { e.preventDefault();clearSearch();return }
        if (e.key==='ArrowDown' && filters.query.trim()) {
          e.preventDefault()
          document.querySelector<HTMLButtonElement>(overview?'#atlas-matches button':'.km-list button')?.focus()
        }
        if (e.key==='Enter' && results[0] && (!overview || filters.query.trim())) {
          e.preventDefault()
          if (!overview) choose(results[0])
          else if (results.filter(t=>t.topic === results[0].topic).length>1)
            document.querySelector<HTMLButtonElement>('#atlas-matches button')?.focus()
          else enter(results[0])
        }
      }}/>
  </label>

  return <div className={'knowledge '+(overview?'atlas':'km-focus')}>
    <header className="km-top chapter-heading">
      {overview ? <h1 tabIndex={-1}>知识地图</h1> : <div className="km-location">
        <button className="km-return" onClick={back}><ArrowLeft size={17}/>返回知识全景</button>
        <h1 tabIndex={-1}>{scope || '知识地图'}</h1>
      </div>}
      <div className="km-coverage">
        <span>{scope && builtins.length ? '本模块' : '参考目录'} · 已学 {learned} / {reference.length} 个考点</span>
        <progress max={reference.length || 1} value={learned} aria-label="参考目录已学考点" />
        {!overview && <small>按笔记、复述或书签统计，自检和练习另计。</small>}
      </div>
      {overview && searchField}
      <button className="secondary" disabled={locating} onClick={() => setCustom(true)}><Plus size={16} />自定义考点</button>
    </header>
    <div className="km-groups" role="group" aria-label="复习范围">
      {(Object.keys(groups) as Group[]).map(name =>
        <button key={name} id={'km-group-'+name} aria-pressed={name === group} onClick={() => selectGroup(name)}>{groups[name]} <span>{count(name)}</span></button>)}
      {!overview && !missing && items.length>0 && searchField}
    </div>
    {(notice || pending) && <p className="km-notice" role="status">{notice}
      {pending && <button className="learn-link" onClick={() => locateEntry(pending)}>重新定位已保存的考点</button>}</p>}
    {overview ? filters.query.trim() ? <SearchResults results={results} choose={enter} clear={clearSearch}/>
      : <Atlas topics={topics} today={today} choose={enter}/> : <>
    {selected && items.length > 0 && <button className="km-choose secondary" aria-expanded={visible} onClick={() => setVisible(!visible)}>
      {visible ? <X size={16} /> : <ListFilter size={16} />}{visible ? '收起目录' : '搜索和选择考点'}
    </button>}
    {selected ?
      <div className="km-layout">
        <Catalog key={group} items={items} results={results} filters={filters} onFilter={setFilters}
          scoped={!!scope} current={selected} today={today} group={group} choose={choose} visible={visible} />
        <div className="km-detail">
          <article className="panel km-sheet">
            <div className="km-row km-breadcrumbs">
              <span>{selected.module}　/　{selected.category}</span>
              <button className="learn-link" data-capture onClick={() => openCapture()}><PenSquare size={16}/>考点速记</button>
              <RelatedNotes kind="knowledge" key={identity} module={selected.module} topic={selected.topic}/>
              <div className="km-arrows">
                <button aria-label="上一考点" disabled={!previous} onClick={() => choose(previous)}><ChevronLeft size={16} /><span>上一个</span></button>
                <button aria-label="下一考点" disabled={!next} onClick={() => choose(next)}><span>下一个</span><ChevronRight size={16} /></button>
              </div>
            </div>
            <h2 ref={title} tabIndex={-1}>{selected.topic}</h2>
            <p className="km-evidence">
              {selected.learned ? '已学' : '未记笔记'} · {selected.retold ? '已复述' : '待复述'} · {selected.history.length ? '自检 ' + selected.history.length + ' 次' : '未自检'}
              {selected.due_day && ' · 复习日 ' + selected.due_day}
            </p>
            {!!selected.reasons.length && <p className="km-reasons">待巩固　{selected.reasons.join(' · ')}</p>}
            {!!selected.concept_ids.length && <PracticeEvidence key={'attempt' + identity} item={selected} task={task} refresh={refresh} />}
            <SelfCheck key={identity} item={selected} today={today} refresh={refresh} next={next && (() => choose(next))} />
            <CheckHistory item={selected} />
            <div className="km-next">
              <PracticeLink key={'practice' + identity} item={selected} />
              <Tomorrow key={today} item={selected} today={today} />
            </div>
            <Sources item={selected} />
          </article>
          <div className="resume-links"><RecentCourse /></div>
        </div>
      </div>
      : missing ? beforeSave.current === data ? <p role="status">正在定位已保存的考点…</p>
        : <section className="panel km-empty">
          <h2>未找到这个考点</h2>
          <p>原链接中的考点可能已改名或移除。请返回知识全景搜索，或重新选择考点。</p>
          {scope && range.length>0 && <button className="secondary" onClick={() => selectGroup('all')}>浏览本模块</button>}
        </section>
      : <section className="panel km-empty">
          <h2>{topics.length ? '目前没有' + groups[group] + '的考点' : '从一条笔记开始'}</h2>
          <p>你可以从参考目录选一道题试试，或把学习中遇到的疑问记成自定义考点。</p>
          {topics.length > 0 && <button className="secondary" onClick={() => selectGroup('all')}>浏览全部考点</button>}
        </section>}
    </>}
    {custom && <RecordDialog quick custom day={today} onClose={() => setCustom(false)} onSaved={(day, _message, archive, ids) =>
      void locateEntry({ day, sourceId: archive.source_id, id: archive.entries[0].id }, ids?.[archive.entries[0].id])} />}
  </div>
}
