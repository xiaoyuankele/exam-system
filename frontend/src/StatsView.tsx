import { lazy, Suspense, useCallback, useState, type ReactNode } from 'react'
import { ArrowUpRight, ChevronRight, ChartNoAxesCombined, Layers3, ListFilter } from 'lucide-react'
import { getPerformance, retryAttempt, type PerformanceRow } from './api'
import { outcomeText } from './AnswerComparison'
import { typeNames } from './objective'
import { levels, levelNames } from './Classification'
import { groupBy, kinds, modes, originalUrl, summarize } from './performance'
import { duration } from './studyTime'
import { errorMessage, useRead } from './useRead'
import { CourseStats } from './course/Contact'
import './learning/chapter.css'
import './stats.css'

const WeeklyReport = lazy(() => import('./WeekReport'))

function PerformanceData({ children }: { children: (rows: PerformanceRow[]) => ReactNode }) {
  const [range, setRange] = useState({ start: '', end: '' })
  const load = useCallback((signal: AbortSignal) => getPerformance(range.start, range.end, signal), [range])
  const { state, retry } = useRead(load)
  const [kind, setKind] = useState('')
  const [mode, setMode] = useState('')
  const [type, setType] = useState('')
  const [error, setError] = useState('')
  const rows = state.status === 'ready' ? state.data.rows.filter(row =>
    (!kind || row.kind === kind) && (!mode || row.mode === mode)
    && (!type || (row.question_type ?? 'single') === type)) : []
  return <>
    <form className="report-filters" onSubmit={event => {
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      const start = String(form.get('start'))
      const end = String(form.get('end'))
      if (start && end && start > end) {
        setError('开始日期应早于或等于结束日期。')
        return
      }
      setError('')
      setRange({ start, end })
      retry()
    }}>
      <label>开始日期<input name="start" type="date" /></label>
      <label>结束日期<input name="end" type="date" /></label>
      <label>卷型<select value={kind} onChange={event => setKind(event.target.value)}>
        <option value="">全部卷型</option>
        {Object.entries(kinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>作答方式<select value={mode} onChange={event => setMode(event.target.value)}>
        <option value="">全部方式</option>
        {Object.entries(modes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>题型<select aria-label="筛选题型" value={type} onChange={event => setType(event.target.value)}>
        <option value="">全部题型</option>
        {Object.entries(typeNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <button className="primary"><ListFilter size={16} />查询</button>
    </form>
    {error && <p role="alert" className="submit-error">{error}</p>}
    {state.status === 'loading' && <p role="status">正在读取作答数据…</p>}
    {state.status === 'error' && <div className="panel report-block">
      <p role="alert">{errorMessage(state.error)}</p><button className="secondary" onClick={retry}>重试</button>
    </div>}
    {state.status === 'ready' && children(rows)}
  </>
}

function EvidenceLink({ row }: { row: PerformanceRow }) {
  return <a className="evidence-link" href={originalUrl(row)}>
    <span>{row.stem} <ArrowUpRight size={15} /></span>
    <small>{row.day} · {row.title} · 第 {row.position} 题{row.number !== null && '（原卷 ' + row.number + '）'}</small>
    <small>{typeNames[row.question_type ?? 'single']} · {[row.module, row.category, row.topic].join(' / ')} · <span>{row.question_type === 'written'
      ? row.outcome === 'written' ? '已写' : '未写' : outcomeText[row.outcome] + ' · ' + modes[row.mode]}</span>
      {row.changed && ' · 有改选'} · 用时{row.seconds === null ? '未知' : duration(row.seconds)}</small>
  </a>
}

function Summary({ rows }: { rows: PerformanceRow[] }) {
  const totals = summarize(rows)
  return <section className="stats-summary panel" aria-label="练习概览">
    <div><span>练习分</span><strong>{totals.earned} / {totals.points}</strong></div>
    <div><span>答对 / 题量</span><strong>{totals.correct} / {totals.total}</strong></div>
    <div><span>正确率</span><strong>{totals.accuracy}</strong></div>
    <div><span>已记录用时</span><strong>{totals.elapsed}</strong>
      {totals.unknown > 0 && <small>{totals.unknown} 题未知</small>}</div>
  </section>
}

function Breakdown({ rows, trail, setTrail }: {
  rows: PerformanceRow[], trail: string[], setTrail: (path: string[]) => void
}) {
  const [limit, setLimit] = useState(30)
  const [dayLimit, setDayLimit] = useState(14)
  const filtered = rows.filter(row => trail.every((label, index) => row[levels[index]] === label))
  const level = levels[trail.length]
  const dates = Array.from(groupBy(filtered, 'day')).sort(([a], [b]) => b.localeCompare(a))
  const byMode = groupBy(filtered, 'mode')
  const topics = new Map<string, PerformanceRow[]>()
  for (const row of filtered) {
    const key = JSON.stringify([row.module, row.category, row.topic])
    const group = topics.get(key)
    if (group) group.push(row)
    else topics.set(key, [row])
  }
  const weak = Array.from(topics.values()).map(group => ({
    path: levels.map(key => group[0][key]),
    misses: group.filter(row => row.outcome !== 'correct').length, total: group.length,
  })).filter(group => group.misses > 0).sort((a,b) => b.misses - a.misses).slice(0, 4)
  function drill(path: string[]) {
    setTrail(path)
    setLimit(30)
  }
  if (!rows.length && !trail.length) return <section className="panel report-block">
    <h2>暂无符合条件的正式作答</h2>
    <p>调整日期和筛选条件，或完成一次练习后再来查看。</p><a href="/bank">进入题库</a>
  </section>
  return <>
    <Summary rows={filtered} />
    <section className="panel report-block" aria-label="分层统计">
      <header><h2><Layers3 size={20} />分层统计</h2>
        <nav aria-label="统计层级">
          <button onClick={() => drill([])}>全部模块</button>
          {trail.map((label, i) => <button key={i} onClick={() => drill(trail.slice(0, i + 1))}><ChevronRight size={14} />{label}</button>)}
        </nav>
      </header>
      {level ? <div className="result-table">
        <div className="result-head"><span>{levelNames[level]}</span><span>练习分</span><span>答对 / 题量</span><span>正确率</span><span>已记用时</span></div>
        {Array.from(groupBy(filtered, level), ([label, group]) => {
          const totals = summarize(group)
          return <div key={label}>
            <button onClick={() => drill([...trail, label])}>{label}<ChevronRight size={15} /></button>
            <span data-label="练习分">{totals.earned} / {totals.points}</span>
            <span data-label="答对 / 题量">{totals.correct} / {totals.total}</span>
            <span data-label="正确率">{totals.accuracy}</span>
            <span data-label="已记用时">{totals.elapsed}{totals.unknown > 0 && totals.unknown < totals.total && <small> · {totals.unknown} 题未知</small>}</span>
          </div>
        })}
      </div> : <a href={'/bank?' + new URLSearchParams({ module: trail[0], category: trail[1], topic: trail[2] })}>
        从题库选练「{trail[2]}」</a>}
      {!filtered.length && <p>当前层级没有匹配记录，可返回上级。</p>}
    </section>
    <div className="report-grid">
      <section className="panel report-block">
        <h2><ChartNoAxesCombined size={20} />每日正确率</h2>
        <div className="trend-list">
          {dates.slice(0, dayLimit).map(([day, group]) => {
            const totals = summarize(group)
            return <div className="trend-line" key={day}>
              <time dateTime={day}>{day}</time>
              <progress aria-label={day + ' 正确率'} max={totals.total} value={totals.correct} />
              <span>{totals.accuracy}（{totals.correct}/{totals.total}）</span>
            </div>
          })}
          {dates.length > dayLimit && <button className="learn-link" onClick={() => setDayLimit(dayLimit + 30)}>查看更早日期</button>}
        </div>
      </section>
      <section className="panel report-block">
        <h2>按作答方式</h2>
        {Object.entries(modes).map(([mode, label]) => {
          const totals = summarize(byMode.get(mode) ?? [])
          return <div className="mode-count" key={mode}><span>{label}</span>
            <span>答对 {totals.correct} / {totals.total} 题</span><strong>{totals.accuracy}</strong>
          </div>
        })}
      </section>
    </div>
    {weak.length > 0 && <section className="panel report-block">
      <h2>待巩固考点</h2><p>按当前范围内答错和未答的题量排序。</p>
      {weak.map(({path, misses, total}) => <button className="weak-link" key={JSON.stringify(path)} onClick={() => drill(path)}>
        <span>{path.join(' / ')}</span><span>{misses} / {total} 题待巩固 <ChevronRight size={15} /></span>
      </button>)}
    </section>}
    <section className="panel report-block">
      <h2>原题与作答</h2>
      {filtered.slice(0, limit).map(row => <EvidenceLink key={row.attempt_id + row.question_id} row={row} />)}
      {filtered.length > limit && <button className="secondary" onClick={() => setLimit(limit + 30)}>显示更多</button>}
    </section>
  </>
}

export function StatsView() {
  const [trail, setTrail] = useState<string[]>([])
  const view = new URLSearchParams(location.search).get('view')
  const weekly = view==='week'
  const course = view==='course'
  return <div className="stats-page">
    <header className="chapter-heading report-heading"><h1>学习统计</h1></header>
    <nav className="report-tabs" aria-label="统计视图">
      <a href="/stats" aria-current={!weekly && !course ? 'page' : undefined}>作答统计</a>
      <a href="/stats?view=week" aria-current={weekly ? 'page' : undefined}>每周回顾</a>
      <a href="/stats?view=course" aria-current={course?'page':undefined}>听讲与独立新题</a>
    </nav>
    {course ? <><CourseStats/><a className="learn-back" href="/course-practice">去讲义专项练习</a></> :
      weekly ? <Suspense fallback={<p role="status">正在加载周回顾…</p>}><WeeklyReport /></Suspense> : <PerformanceData>{rows => {
      const practice = rows.filter(row => row.question_type !== 'written')
      const written = rows.filter(row => row.question_type === 'written')
      return <>
        {written.length > 0 && <WritingSummary rows={written} />}
        {(practice.length > 0 || !written.length) && <Breakdown rows={practice} trail={trail} setTrail={setTrail} />}
      </>
    }}</PerformanceData>}
  </div>
}

function WritingSummary({ rows }: { rows: PerformanceRow[] }) {
  const [limit, setLimit] = useState(5)
  const count = rows.filter(row => row.outcome === 'written').length
  return <section className="panel report-block" aria-label="主观练笔">
    <header><h2>主观练笔</h2><span>已写 {count} / {rows.length} 题 · 未写 {rows.length - count} 题</span></header>
    <p>含已关联的纸面作答，按题记录，分数由本人自评。</p>
    {rows.slice(0, limit).map(row => <EvidenceLink key={row.attempt_id + row.question_id} row={row} />)}
    {rows.length > limit && <button className="secondary" onClick={() => setLimit(limit + 20)}>更多练笔</button>}
  </section>
}

function PracticeAgain({ rows }: { rows: PerformanceRow[] }) {
  const [selected, setSelected] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const ids = rows.filter(row => selected.includes(row.question_id)).map(row => row.question_id)
  async function start() {
    if (!ids.length || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await retryAttempt(rows[0].attempt_id, ids)
      location.assign('/practice/' + encodeURIComponent(result.task_id))
    } catch (cause) {
      setError(errorMessage(cause))
      setBusy(false)
    }
  }
  return <section className="panel report-block">
    <header><h2>{rows[0].title}</h2><span>{rows[0].day}</span></header>
    {rows.map(row => <div className="retry-row" key={row.question_id}>
      <input type="checkbox" aria-label={'选择第 ' + row.position + ' 题'} checked={ids.includes(row.question_id)} disabled={busy}
        onChange={event => setSelected(event.target.checked ? [...ids, row.question_id] : ids.filter(id => id !== row.question_id))} />
      <EvidenceLink row={row} />
    </div>)}
    {error && <p className="submit-error" role="alert">{error}</p>}
    <div className="retry-actions">
      <button className="secondary" disabled={busy} onClick={() => setSelected(ids.length === rows.length ? [] : rows.map(row => row.question_id))}>
        {ids.length === rows.length ? '取消全选' : '全选本次'}</button>
      <button className="primary" disabled={!ids.length || busy} onClick={start}>{busy ? '正在创建…' : '重练所选'}</button>
    </div>
  </section>
}

export function MistakeBook() {
  const [tab, setTab] = useState('wrong')
  return <div className="stats-page">
    <div className="review-filters" role="group" aria-label="回查类型">
      {Object.entries({ wrong: '错题', unanswered: '未答', guess: '猜答', written: '主观练笔' }).map(([value, label]) =>
        <button key={value} aria-pressed={value === tab} onClick={() => setTab(value)}>{label}</button>)}
    </div>
    <PerformanceData>{rows => {
      const groups = groupBy(rows.filter(row => row.question_type === 'written' ? tab === 'written'
        : tab === 'guess' ? row.mode === 'guess' : row.outcome === tab), 'attempt_id')
      return groups.size
        ? Array.from(groups, ([id, items]) => <PracticeAgain key={tab + id} rows={items} />)
        : <p className="panel report-block">当前条件下没有匹配的题目。</p>
    }}</PerformanceData>
  </div>
}
