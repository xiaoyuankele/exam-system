import { useEffect, useRef, useState } from 'react'
import { createPractice, listBankQuestions, type BankQuestion } from './api'
import { BankImport } from './BankImport'
import { errorMessage, useRead } from './useRead'

function QuestionPicker({ questions }: { questions: BankQuestion[] }) {
  const [paper, setPaper] = useState('')
  const [selected, setSelected] = useState<string[]>([])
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

  function toggle(id: string) {
    setError('')
    setSelected(previous => previous.includes(id)
      ? previous.filter(chosen => chosen !== id)
      : [...previous, id])
  }

  async function startPractice() {
    if (creating.current || !chosen.length) return
    creating.current = true
    setBusy(true)
    setError('')
    try {
      const { task_id } = await createPractice(chosen)
      window.location.assign('/practice/' + encodeURIComponent(task_id))
    } catch (cause) {
      creating.current = false
      setBusy(false)
      setError(errorMessage(cause))
    }
  }

  if (!questions.length) return <p className="bank-empty">暂无入库题目。确认导入试卷后，可以在这里选题练习。</p>
  const hiddenSelected = activePaper ? questions.filter(q => q.paper !== activePaper && selected.includes(q.id)).length : 0
  return (
    <>
      <label className="bank-filter">
        试卷来源
        <select value={activePaper} disabled={busy} onChange={event => setPaper(event.target.value)}>
          <option value="">全部试卷</option>
          {Array.from(byPaper.keys(), name => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>
      <div className="bank-actions">
        <p>已选 <b>{chosen.length}</b> 题{hiddenSelected > 0 && <small>（含其他试卷 {hiddenSelected} 题）</small>}</p>
        {chosen.length > 0 && <button className="clear-selection" disabled={busy} onClick={() => {
          setSelected([])
          setError('')
        }}>清空选择</button>}
        <button className="primary" disabled={!chosen.length || busy} onClick={startPractice}>
          {busy ? '正在创建…' : '开始练习'}
        </button>
      </div>
      {error && <p className="submit-error" role="alert">创建练习失败。{error}</p>}
      {Array.from(byPaper, ([name, group]) => (!activePaper || name === activePaper) && (
        <fieldset key={name} className="bank-paper" disabled={busy}>
          <legend>{name}</legend>
          {group.map(question => (
            <label className="bank-row" key={question.id}>
              <input type="checkbox" checked={selected.includes(question.id)} onChange={() => toggle(question.id)} />
              <span>
                <span className="bank-question-meta">第 {question.number} 题 <small>qid {question.qid}</small></span>
                <span className="bank-stem">{question.stem}</span>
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
  return (
    <>
      <div className="bank-heading"><h1>题库</h1><a href="#bank-questions">前往选题练习 ↓</a></div>
      <BankImport onCommitted={refresh} />
      <section className="panel bank-library" id="bank-questions" aria-labelledby="bank-title">
        <h2 id="bank-title">选题练习</h2>
        {state.status === 'loading' && <p className="bank-empty" role="status">正在读取题目…</p>}
        {state.status === 'error' && <>
          <p className="submit-error" role="alert">读取题库失败。{errorMessage(state.error)}</p>
          <button className="secondary" onClick={retry}>重试读取题库</button>
        </>}
        {state.status === 'ready' && <QuestionPicker questions={state.data.questions} />}
      </section>
    </>
  )
}
