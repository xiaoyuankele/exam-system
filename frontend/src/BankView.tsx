import { Fragment, useEffect, useRef, useState } from 'react'
import { materialUrl } from './materials/format'
import { useMaterialChanges } from './materials/metadata'
import { useTrashChanges } from './trash/lifecycle'
import { CheckCheck, FilePlus2, LibraryBig, Play, Search, X } from 'lucide-react'
import { createPractice, listBankQuestions, type BankQuestion, type TaskKind } from './api'
import { OpenPractices } from './OpenPractices'
import { ClassificationDialog, ClassificationFilters, emptyClassification, levels, matchesPath } from './Classification'
import { typeNames } from './objective'
import { BankImport } from './BankImport'
import { errorMessage, useRead } from './useRead'

const pageSize = 150

function QuestionPicker({ questions, reload }: { questions: BankQuestion[], reload: () => void }) {
  const [paper, setPaper] = useState('')
  const [path, setPath] = useState(() => {
    const params = new URLSearchParams(location.search)
    return { module: params.get('module') || '', category: params.get('category') || '', topic: params.get('topic') || '' }
  })
  const [classifying, setClassifying] = useState(false)
  const [notice, setNotice] = useState('')
  const [query, setQuery] = useState('')
  const [type, setType] = useState('')
  const [target, setTarget] = useState(() => new URLSearchParams(location.search).get('question'))
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<string[]>([])
  const [kind, setKind] = useState<TaskKind>('practice')
  const [minutes, setMinutes] = useState('120')
  const invalidTime = kind === 'mock' && (!Number.isInteger(Number(minutes)) || Number(minutes) < 1 || Number(minutes) > 300)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const creating = useRef(false)

  useEffect(() => {
    // Back navigation can restore the page exactly as it was during window.location.assign.
    function resume(event: PageTransitionEvent) {
      if (event.persisted) {
        creating.current = false
        setBusy(false)
      }
    }
    window.addEventListener('pageshow', resume)
    return () => window.removeEventListener('pageshow', resume)
  }, [])

  const byPaper = new Map<string, BankQuestion[]>()
  for (const question of questions) {
    const group = byPaper.get(question.paper)
    if (group) group.push(question)
    else byPaper.set(question.paper, [question])
  }
  const activePaper = byPaper.has(paper) ? paper : ''
  const available = new Set(questions.map(question => question.id))
  const picked = new Set(selected)
  const chosen = selected.filter(id => available.has(id))
  const words = query.toLowerCase().trim().split(/\s+/)
  const fromPaper = questions.filter(q => !activePaper || q.paper === activePaper)
  const visible = fromPaper.filter(q => (!type || (q.question_type ?? 'single') === type) && matchesPath(q, path)
    && words.every(word => [q.paper, q.stem, q.qid, q.module, q.category, q.topic, String(q.number)]
      .some(value => value?.toLowerCase().includes(word))))
  const visibleIds = new Set(visible.map(question => question.id))
  const allSelected = visible.length > 0 && visible.every(question => picked.has(question.id))

  const pages = Math.max(1, Math.ceil(visible.length / pageSize))
  const targetIndex = target ? visible.findIndex(q => q.id === target) : -1
  const current = targetIndex < 0 ? Math.min(page, pages) : Math.floor(targetIndex / pageSize) + 1
  const start = (current - 1) * pageSize
  const shown = new Map<string, BankQuestion[]>()
  for (const question of visible.slice(start, start + pageSize)) {
    const group = shown.get(question.paper) ?? []
    group.push(question)
    shown.set(question.paper, group)
  }

  useEffect(() => {
    if (targetIndex < 0) return
    const row = document.getElementById('bank-target')
    row?.querySelector('input')?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: 'center' })
  }, [targetIndex])

  function move(next = 1) {
    setPage(next)
    if (target) {
      setTarget(null)
      history.replaceState(null, '', '/bank')
    }
  }

  function changePage(value: number) {
    move(value)
    document.getElementById('bank-results')?.scrollIntoView({ block: 'start' })
  }

  function toggleVisible() {
    setError('')
    setSelected(previous => allSelected
      ? previous.filter(id => !visibleIds.has(id))
      : Array.from(new Set([...previous, ...visibleIds])))
  }

  function toggle(id: string) {
    setError('')
    setSelected(previous => previous.includes(id)
      ? previous.filter(chosen => chosen !== id)
      : [...previous, id])
  }

  async function startPractice(ids: string[]) {
    if (creating.current || !ids.length || invalidTime) return
    creating.current = true
    setBusy(true)
    setError('')
    try {
      const { task_id } = await createPractice(ids, kind, Number(minutes))
      window.location.assign('/practice/' + encodeURIComponent(task_id))
    } catch (cause) {
      creating.current = false
      setBusy(false)
      setError(errorMessage(cause))
    }
  }

  if (!questions.length) return <p className="bank-empty">暂无入库题目。确认导入试卷后，可以在这里选题练习。</p>
  const hiddenSelected = chosen.filter(id => !visibleIds.has(id)).length
  return (
    <>
      <div className="bank-tools">
      <label className="catalog-search"><Search size={18} />
        <input type="search" value={query} aria-label="搜索题库" placeholder="搜索题干、卷名、题号或 qid"
          onChange={event => { move(); setQuery(event.target.value) }} />
      </label>
      <label className="bank-filter">
        试卷来源
        <select value={activePaper} disabled={busy} onChange={event => {
          move()
          setPaper(event.target.value)
          setPath(emptyClassification)
        }}>
          <option value="">全部试卷</option>
          {Array.from(byPaper.keys(), name => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>
      <label className="bank-filter">题型
        <select aria-label="筛选题型" value={type} onChange={e => { move(); setType(e.target.value) }}>
          <option value="">全部题型</option>
          {Object.entries(typeNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      </div>
      <ClassificationFilters questions={fromPaper} path={path} onChange={value => { move(); setPath(value) }} />
      <section className="practice-modes" aria-label="练习方式">
        <div className="switch-group" role="group" aria-label="选择练习方式">
          {(['practice', 'mock', 'paper'] as const).map(mode => <button key={mode} type="button" disabled={busy}
            aria-pressed={mode === kind} onClick={() => { setKind(mode); setError('') }}>
            {{ practice: '普通练习', mock: '限时模考', paper: '纸卷' }[mode]}
          </button>)}
        </div>
        {kind === 'mock' && <>
          <label>模考时长（分钟）<input type="number" min={1} max={300} step={1} value={minutes}
            required disabled={busy} onChange={e => setMinutes(e.target.value)} /></label>
          <p>{invalidTime ? '请填写 1 至 300 之间的整数。' : '创建后立即计时。到期按服务器已保存的答案收卷，离开页面也会计时。'}</p>
        </>}
        {kind === 'paper' && <p>按原题号快速填涂，也可以上传答卷照片，核对后交卷。</p>}
      </section>
      {notice && <p className="notice" role="status">{notice}</p>}
      {target && targetIndex < 0 && <p role="status" className="notice">在当前题库中未找到指定题目。</p>}
      <div id="bank-results" />
      <div className="bank-actions">
        <button className="batch-toggle" disabled={busy || !visible.length} onClick={toggleVisible}>
          <CheckCheck size={17} />{allSelected ? '取消全选' : '全选筛选结果'}</button>
        <p>已选 <b>{chosen.length}</b> 题{hiddenSelected > 0 && <small>（含筛选外 {hiddenSelected} 题）</small>}</p>
        {chosen.length > 0 && <button className="clear-selection" disabled={busy} onClick={() => {
          setSelected([])
          setError('')
        }}><X size={14} />清空选择</button>}
        <button className="secondary" disabled={!chosen.length || busy} onClick={() => setClassifying(true)}>批量分类</button>
        <button className="primary" disabled={!chosen.length || busy || invalidTime} onClick={() => startPractice(chosen)}>
          {busy ? '正在创建…' : '开始练习'}
        </button>
      </div>
      {classifying && <ClassificationDialog selected={questions.filter(q => picked.has(q.id))}
        onClose={() => setClassifying(false)} onSaved={() => {
          setNotice('已更新 ' + chosen.length + ' 道题的分类。')
          setClassifying(false)
          setSelected([])
          setPath(emptyClassification)
          move()
          setType('')
          setQuery('')
          reload()
        }} />}
      {error && <p className="submit-error" role="alert">创建练习失败。{error}</p>}
      {!visible.length && <p className="bank-empty">没有匹配的题目。<button className="learn-link" onClick={() => {
        move()
        setType('')
        setQuery('')
        setPaper('')
        setPath(emptyClassification)
      }}>清除筛选</button></p>}
      {pages > 1 && <nav className="bank-pages" aria-label="题库分页">
        <span>第 {start + 1}–{Math.min(start + pageSize, visible.length)} 题，共 {visible.length} 题</span>
        <button className="secondary" disabled={current === 1} onClick={() => changePage(current - 1)}>上一页</button>
        <select aria-label="题库页码" value={current} onChange={e => changePage(Number(e.target.value))}>
          {Array.from({ length: pages }, (_, i) => <option key={i} value={i + 1}>{i + 1} / {pages}</option>)}
        </select>
        <button className="secondary" disabled={current === pages} onClick={() => changePage(current + 1)}>下一页</button>
      </nav>}
      {Array.from(shown, ([name, group]) => (
        <fieldset key={name} className="bank-paper" disabled={busy}>
          <legend><span>{name}<small>共 {byPaper.get(name)!.length} 题</small></span>
            <button type="button" className="secondary" disabled={busy || invalidTime}
              onClick={() => startPractice([...byPaper.get(name)!].sort((a,b) => a.number - b.number).map(q => q.id))}>
              <Play size={15} />整卷开练</button>
          </legend>
          {group.map(question => <Fragment key={question.id}>
            <label className="bank-row" id={target === question.id ? 'bank-target' : undefined}>
              <input type="checkbox" checked={picked.has(question.id)} onChange={() => toggle(question.id)} />
              <span>
                <span className="bank-question-meta">第 {question.number} 题 · {typeNames[question.question_type ?? 'single']} <small>qid {question.qid}</small></span>
                <span className="bank-stem">{question.stem}</span>
                <small className="bank-tags">{Array.from(new Set(levels.map(key => question[key] || '未分类'))).join(' / ')}</small>
              </span>
            </label>
            {!!question.sources?.length && <div className="bank-sources">
              <span>讲义出处</span>
              {question.sources.map(source=><a key={source.id} href={materialUrl(source.material_id,source.page)}>
                {source.material_title} · 第 {source.page} 页
              </a>)}
            </div>}
          </Fragment>)}
        </fieldset>
      ))}
      {pages > 1 && <nav className="bank-pages" aria-label="列表底部翻页">
        <span>第 {current} / {pages} 页</span>
        <button className="secondary" aria-label="回到上一页" disabled={current === 1} onClick={() => changePage(current - 1)}>上一页</button>
        <button className="secondary" aria-label="前往下一页" disabled={current === pages} onClick={() => changePage(current + 1)}>下一页</button>
      </nav>}
    </>
  )
}

export function BankView() {
  const { state, retry, refresh } = useRead(listBankQuestions)
  useMaterialChanges(refresh)
  useTrashChanges(({items})=>{if(items.some(t=>t.kind==='material'||t.kind==='example'))refresh()})
  const [importing, setImporting] = useState(() => new URLSearchParams(location.search).get('module') === '资料分析')
  return (
    <>
      <div className="bank-heading"><h1>题库</h1>
        <a href="/course-practice">讲义专项</a>
        <button className="secondary" aria-expanded={importing} onClick={() => setImporting(!importing)}>
          <FilePlus2 size={17} />{importing ? '收起导入' : '导入试卷'}</button>
      </div>
      <BankImport active={importing} empty={state.status === 'ready' && !state.data.questions.length}
        expand={() => setImporting(true)} onCommitted={refresh} />
      <OpenPractices />
      <section className="panel bank-library" id="bank-questions" aria-labelledby="bank-title">
        <h2 id="bank-title"><LibraryBig size={21} />选题练习
          {state.status === 'ready' && <small>{new Set(state.data.questions.map(q => q.paper)).size} 份试卷 · {state.data.questions.length} 道题</small>}
        </h2>
        {state.status === 'loading' && <p className="bank-empty" role="status">正在读取题目…</p>}
        {state.status === 'error' && <>
          <p className="submit-error" role="alert">读取题库失败。{errorMessage(state.error)}</p>
          <button className="secondary" onClick={retry}>重试读取题库</button>
        </>}
        {state.status === 'ready' && <QuestionPicker questions={state.data.questions} reload={refresh} />}
      </section>
    </>
  )
}
