import { useEffect, useRef, useState } from 'react'
import { CheckCheck, FilePlus2, LibraryBig, Play, Search, X } from 'lucide-react'
import { createPractice, listBankQuestions, type BankQuestion, type TaskKind } from './api'
import { OpenPractices } from './OpenPractices'
import { ClassificationDialog, ClassificationFilters, emptyClassification, levels, matchesPath } from './Classification'
import { BankImport } from './BankImport'
import { errorMessage, useRead } from './useRead'

function QuestionPicker({ questions, reload }: { questions: BankQuestion[], reload: () => void }) {
  const [paper, setPaper] = useState('')
  const [path, setPath] = useState(() => {
    const params = new URLSearchParams(location.search)
    return { module: params.get('module') || '', category: params.get('category') || '', topic: params.get('topic') || '' }
  })
  const [classifying, setClassifying] = useState(false)
  const [notice, setNotice] = useState('')
  const [query, setQuery] = useState('')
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
  const chosen = selected.filter(id => available.has(id))
  const words = query.toLowerCase().trim().split(/\s+/)
  const fromPaper = questions.filter(q => !activePaper || q.paper === activePaper)
  const visible = fromPaper.filter(q => matchesPath(q, path)
    && words.every(word => [q.paper, q.stem, q.qid, q.module, q.category, q.topic, String(q.number)]
      .some(value => value?.toLowerCase().includes(word))))
  const visibleIds = new Set(visible.map(question => question.id))
  const allSelected = visible.length > 0 && visible.every(question => selected.includes(question.id))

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
          onChange={event => setQuery(event.target.value)} />
      </label>
      <label className="bank-filter">
        试卷来源
        <select value={activePaper} disabled={busy} onChange={event => {
          setPaper(event.target.value)
          setPath(emptyClassification)
        }}>
          <option value="">全部试卷</option>
          {Array.from(byPaper.keys(), name => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>
      </div>
      <ClassificationFilters questions={fromPaper} path={path} onChange={setPath} />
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
      {classifying && <ClassificationDialog selected={questions.filter(q => chosen.includes(q.id))}
        onClose={() => setClassifying(false)} onSaved={() => {
          setNotice('已更新 ' + chosen.length + ' 道题的分类。')
          setClassifying(false)
          setSelected([])
          setPath(emptyClassification)
          setQuery('')
          reload()
        }} />}
      {error && <p className="submit-error" role="alert">创建练习失败。{error}</p>}
      {!visible.length && <p className="bank-empty">没有匹配的题目。<button className="learn-link" onClick={() => {
        setQuery('')
        setPaper('')
        setPath(emptyClassification)
      }}>清除筛选</button></p>}
      {Array.from(byPaper, ([name, group]) => group.some(q => visibleIds.has(q.id)) && (
        <fieldset key={name} className="bank-paper" disabled={busy}>
          <legend><span>{name}<small>共 {group.length} 题</small></span>
            <button type="button" className="secondary" disabled={busy || invalidTime}
              onClick={() => startPractice([...group].sort((a,b) => a.number - b.number).map(q => q.id))}>
              <Play size={15} />整卷开练</button>
          </legend>
          {group.filter(q => visibleIds.has(q.id)).map(question => (
            <label className="bank-row" key={question.id}>
              <input type="checkbox" checked={selected.includes(question.id)} onChange={() => toggle(question.id)} />
              <span>
                <span className="bank-question-meta">第 {question.number} 题 <small>qid {question.qid}</small></span>
                <span className="bank-stem">{question.stem}</span>
                <small className="bank-tags">{Array.from(new Set(levels.map(key => question[key] || '未分类'))).join(' / ')}</small>
              </span>
            </label>
          ))}
        </fieldset>
      ))}
    </>
  )
}

export function BankView() {
  const { state, retry, refresh } = useRead(listBankQuestions)
  const [importing, setImporting] = useState(false)
  return (
    <>
      <div className="bank-heading"><h1>题库</h1>
        <button className="secondary" aria-expanded={importing} onClick={() => setImporting(!importing)}>
          <FilePlus2 size={17} />{importing ? '收起导入' : '导入试卷'}</button>
      </div>
      <div hidden={!importing}><BankImport onCommitted={refresh} /></div>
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
