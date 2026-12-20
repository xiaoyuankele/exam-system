import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, ListFilter, Plus, X } from 'lucide-react'
import { getLearning, type KnowledgeMap, type KnowledgeTopic } from '../api'
import { RecordDialog } from '../learning/RecordDialog'
import { useCapture } from '../capture/CaptureProvider'
import { RecentCourse } from '../materials/Library'
import { errorMessage } from '../useRead'
import { Catalog, emptyFilters, filterTopics } from './Catalog'
import { useKnowledge } from './DueSummary'
import { CheckHistory, readDraft, SelfCheck } from './SelfCheck'
import { PracticeEvidence, PracticeLink, Sources, Tomorrow } from './StudyLinks'
import { due, groups, inGroup, mapUrl, topicKey, type Group } from './topics'
import '../learning/chapter.css'
import './knowledge.css'

export function KnowledgeView() {
  const { state, retry, refresh } = useKnowledge()
  if (state.status === 'loading') return <p role="status">正在整理考点与自检记录…</p>
  if (state.status === 'error') return <section className="panel learn-panel">
    <p role="alert">{errorMessage(state.error)}</p>
    <button className="secondary" onClick={retry}>重试读取知识地图</button>
  </section>
  return <Workspace data={state.data} refresh={refresh} />
}

function initialItem({ topics, today }: KnowledgeMap, params: URLSearchParams) {
  const target = topics.find(t => t.concept_ids.includes(params.get('concept') || ''))
    ?? topics.find(t => t.module === params.get('module') && t.topic === params.get('topic'))
  const view = params.get('view')
  if (!target && view && Object.hasOwn(groups, view)) return topics.find(t => inGroup(t, view as Group, today))
  return target ?? topics.find(t => due(t, today)) ?? topics.find(t => t.open_task_id)
    ?? topics.find(t => t.reasons.length > 0) ?? topics[0]
}

type EntryPointer = { day: string, sourceId: string, id: string }

function Workspace({ data, refresh }: { data: KnowledgeMap, refresh: () => void }) {
  const { today, topics } = data
  const params = new URLSearchParams(location.search)
  const [key, setKey] = useState(() => {
    const initial = initialItem(data, params)
    return initial ? topicKey(initial) : ''
  })
  const [group, setGroup] = useState<Group>(() => Object.hasOwn(groups, params.get('view') || '') ? params.get('view') as Group : 'all')
  const [visible, setVisible] = useState(false)
  const [filters, setFilters] = useState(emptyFilters)
  const [custom, setCustom] = useState(false)
  const [locating, setLocating] = useState(false)
  const [pending, setPending] = useState<EntryPointer>()
  const [notice, setNotice] = useState('')
  const title = useRef<HTMLHeadingElement>(null)
  const builtin = topics.filter(t => t.builtin)
  const learned = builtin.filter(t => t.learned).length
  const items = topics.filter(item => inGroup(item, group, today))
  const conceptId = params.get('concept')
  const linked = conceptId && topics.find(t => t.concept_ids.includes(conceptId))
  const selected = linked || topics.find(t => topicKey(t) === key) || items[0]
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
  const task = params.get('task')
  const count = (name: Group) => topics.filter(t => inGroup(t, name, today)).length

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
      setGroup('all')
      setFilters(emptyFilters)
      setVisible(false)
      history.replaceState(null, '', '/knowledge?concept=' + encodeURIComponent(id))
      setNotice('已保存学习记录并定位到对应考点。')
      refresh()
    } catch {
      setNotice('速记已保存，暂时无法定位对应考点。')
      setPending(pointer)
    } finally {
      setLocating(false)
    }
  }

  function choose(item: KnowledgeTopic, view = group) {
    const changed = item !== selected
    setNotice(changed && selected && readDraft(selected) ? '已保留「' + selected.topic + '」的草稿，切回考点可继续。' : '')
    setVisible(false)
    setKey(topicKey(item))
    const url = new URL(mapUrl(item), location.origin)
    if (view !== 'all') url.searchParams.set('view', view)
    history.replaceState(null, '', url)
    requestAnimationFrame(() => {
      title.current?.focus({ preventScroll: true })
      if (title.current && title.current.getBoundingClientRect().top < 0) title.current.scrollIntoView({ block: 'start' })
    })
  }

  function selectGroup(view: Group) {
    setGroup(view)
    setFilters(emptyFilters)
    const first = topics.find(t => inGroup(t, view, today))
    if (first) choose(selected && inGroup(selected, view, today) ? selected : first, view)
    else {
      history.replaceState(null, '', '/knowledge?view=' + view)
      setKey('')
      setNotice('')
    }
  }

  useEffect(() => {
    if (!visible) return
    function close(event: KeyboardEvent) {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) setVisible(false)
    }
    document.addEventListener('keydown', close)
    return () => document.removeEventListener('keydown', close)
  }, [visible])

  return <div className="knowledge">
    <header className="km-top chapter-heading">
      <h1>知识地图</h1>
      <div className="km-coverage">
        <span>参考目录 · 已学 {learned} / {builtin.length} 个考点</span>
        <progress max={builtin.length || 1} value={learned} aria-label="参考目录已学考点" />
        <small>已学按笔记、复述或课程书签统计，自检和练习另计。</small>
      </div>
      <button className="secondary" disabled={locating} onClick={() => setCustom(true)}><Plus size={16} />自定义考点</button>
    </header>
    <div className="km-groups" role="group" aria-label="复习范围">
      {(Object.keys(groups) as Group[]).map(name =>
        <button key={name} aria-pressed={name === group} onClick={() => selectGroup(name)}>{groups[name]} <span>{count(name)}</span></button>)}
    </div>
    {(notice || pending) && <p className="km-notice" role="status">{notice}
      {pending && <button className="learn-link" onClick={() => locateEntry(pending)}>重新定位已保存的考点</button>}</p>}
    {items.length > 0 && <button className="km-choose secondary" aria-expanded={visible} onClick={() => setVisible(!visible)}>
      {visible ? <X size={16} /> : <ListFilter size={16} />}{visible ? '收起目录' : '搜索和选择考点'}
    </button>}
    {selected ?
      <div className="km-layout">
        <Catalog key={group} items={items} results={results} filters={filters} onFilter={setFilters}
          current={selected} today={today} group={group} choose={choose} visible={visible} />
        <div className="km-detail">
          <article className="panel km-sheet">
            <div className="km-row km-breadcrumbs">
              <span>{selected.module}　/　{selected.category}</span>
              <button className="learn-link" data-capture onClick={() => openCapture()}>考点速记</button>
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
            <PracticeLink key={'practice' + identity} item={selected} />
            <Tomorrow key={today} item={selected} today={today} />
            <Sources item={selected} />
          </article>
          <div className="resume-links"><RecentCourse /></div>
        </div>
      </div>
      : <section className="panel km-empty">
          <h2>{topics.length ? '目前没有' + groups[group] + '的考点' : '从一条笔记开始'}</h2>
          <p>你可以从参考目录选一道题试试，或把学习中遇到的疑问记成自定义考点。</p>
          {topics.length > 0 && <button className="secondary" onClick={() => selectGroup('all')}>浏览全部考点</button>}
        </section>}
    {custom && <RecordDialog quick custom day={today} onClose={() => setCustom(false)} onSaved={(day, _message, archive, ids) =>
      void locateEntry({ day, sourceId: archive.source_id, id: archive.entries[0].id }, ids?.[archive.entries[0].id])} />}
  </div>
}
