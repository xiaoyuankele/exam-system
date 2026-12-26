import { useCallback, useEffect, useRef, useState } from 'react'
import { getPages, type Answers, type Attempt, type PaperPage, type Task } from './api'
import { WrittenEditor, WrittenResult } from './WrittenAnswer'
import { MaterialBlock, optionLabels } from './QuestionContent'
import { answerText, isChosen, isCombination, typeNames } from './objective'
import { AnnotationField, type AnnotationControls } from './AnnotationField'
import { AnswerComparison, outcomeText } from './AnswerComparison'
import { DecisionPanel, OptionMarks } from './DecisionPanel'
import type { DecisionSession } from './decisions'
import { MockCountdown, MockCredit } from './MockExam'
import { PaperSheet } from './paper/PaperSheet'
import { PaperPhotos } from './paper/PaperPhotos'
import { kinds } from './performance'
import { ReviewBar } from './review/ReviewBar'
import { CourseStats } from './course/Contact'
import { ReviewDetail } from './review/ReviewDetail'
import { questionLabel } from './review/markdown'
import { useCapture } from './capture/CaptureProvider'
import { useReview } from './review/useReview'
import './exam.css'
import { ArrowLeft, ArrowRight, BookOpenText, Grid2X2, Maximize2, Minimize2, Type } from 'lucide-react'

type PracticeProps = {
  task: Task
  answers: Answers
  attempt: Attempt | null
  busy: boolean
  submissionError: string | null
  notice?: string
  annotationControls?: AnnotationControls
  decisions?: DecisionSession
  expiresAt?: number
  onLocked?: () => void
  onSelect: (questionId: string, optionId: string | null) => void
  onSubmit: () => void
}

type StatusProps = {
  kind: 'loading' | 'empty' | 'error'
  message?: string
  onRetry?: () => void
}

const reviewFilters = [
  { value: 'all', label: '全部' },
  { value: 'wrong', label: '只看错题' },
  { value: 'unanswered', label: '只看未答' },
  { value: 'written', label: '主观题' },
] as const

const statusTitles = { loading: '正在加载', empty: '今日暂无任务', error: '暂时无法读取' }

export function StatusView({ kind, message, onRetry }: StatusProps) {
  return (
      <section className="status-panel panel" role={kind === 'error' ? 'alert' : 'status'}>
        <BookOpenText size={42} strokeWidth={1.4} aria-hidden="true" />
        <h1>{statusTitles[kind]}</h1>
        {message && <p>{message}</p>}
        {onRetry && <button className="primary" onClick={onRetry}>{kind === 'empty' ? '重新查看' : '重试'}</button>}
      </section>
  )
}

function Arrow({ back = false }: { back?: boolean }) {
  return back ? <ArrowLeft size={16} aria-hidden /> : <ArrowRight size={16} aria-hidden />
}

type PaperTab = 'sheet' | 'questions' | 'photos'
const tabs: { id: PaperTab, label: string }[] = [
  { id: 'sheet', label: '快速填涂' }, { id: 'questions', label: '逐题作答' }, { id: 'photos', label: '答卷照片' },
]

export function PracticeView({ task, answers, attempt: initial, busy: submitting, submissionError, notice, annotationControls, decisions,
  expiresAt, onLocked, onSelect, onSubmit }: PracticeProps) {
  const review = useReview(initial)
  const { attempt } = review
  const kind = attempt?.kind ?? task.kind ?? 'practice'
  const writtenTotal = task.questions.filter(q => q.question_type === 'written').length
  const pureWriting = writtenTotal === task.questions.length
  const [photoId, setPhotoId] = useState<string>()
  const [paper, setPaper] = useState<string[]>([])
  const [photoError, setPhotoError] = useState(false)
  const requested = new URLSearchParams(location.search).get('question')
  const [tab, setTab] = useState<PaperTab>(kind === 'paper' && !attempt && !requested ? 'sheet' : 'questions')
  const [blocked, setBlocked] = useState(false)
  const pageKey = 'exam.question:' + task.id
  const [page, setPage] = useState(() => {
    if (attempt || requested) {
      return Math.max(0, task.questions.findIndex(question => question.id === requested))
    }
    try {
      const saved = sessionStorage.getItem(pageKey)
      return Math.max(0, task.questions.findIndex(question => question.id === saved))
    } catch {
      return 0
    }
  })
  const [large, setLarge] = useState(false)
  const [reading, setReading] = useState(false)
  const [filter, setFilter] = useState<typeof reviewFilters[number]['value']>('all')
  const heading = useRef<HTMLHeadingElement>(null)
  const numbers = useRef<HTMLElement>(null)
  const focusQuestion = useRef(false)
  const navigating = useRef(false)
  const [leaving, setLeaving] = useState(false)
  const busy = submitting || leaving
  const confirmDialog = useRef<HTMLDialogElement>(null)
  const total = task.questions.length
  const resultById = new Map(attempt?.results?.map(result => [result.question_id, result]))
  const visible = task.questions.map((_, i) => i).filter(i => {
    const q = task.questions[i]
    if (filter === 'written') return q.question_type === 'written'
    return filter === 'all' || resultById.get(q.id)?.outcome === filter
  })
  const position = Math.min(page, visible.length - 1)
  const index = visible[position]
  const question = task.questions[index]
  const type = question?.question_type ?? 'single'
  const multi = isCombination(type)
  const written = type === 'written'
  const labels = optionLabels(question?.options ?? [])
  const result = question && resultById.get(question.id)
  const item = question && attempt?.review?.items.find(entry => entry.question_id === question.id)
  const counts = { correct: 0, wrong: 0, unanswered: 0 }
  for (const item of resultById.values()) {
    if (item.question_type !== 'written' && item.outcome !== 'written') counts[item.outcome] += 1
  }
  const paperIds = new Set(attempt ? attempt.results.filter(r => r.has_paper_answer).map(r => r.question_id) : paper)
  const hasAnswer = (id: string) => Object.hasOwn(answers, id) || paperIds.has(id)
  const answered = task.questions.filter(q => hasAnswer(q.id)).length
  const unanswered = total - answered
  const finished = attempt !== null
  const issue = decisions?.error
  const decision = question && (decisions?.get(question.id) ?? attempt?.decisions?.find(item => item.question_id === question.id))
  const readOnly = busy || finished || Boolean(issue?.stale && issue.id === question?.id)
  const notes = attempt?.annotations ?? annotationControls?.items ?? []
  const editingQuestion = annotationControls?.editor?.question_id
  const openCapture = useCapture(() => {
    const current = tab === 'questions' && question ? question : undefined
    return {
      label: current ? task.title + ' · ' + questionLabel(current, index) : task.title,
      context: { kind: finished ? 'review' : 'practice', task_id: task.id, title: task.title, question_id: current?.id,
        quote: current && editingQuestion === current.id ? annotationControls?.editor?.quote || undefined : undefined },
    }
  })
  const notesReady = !annotationControls || annotationControls.ready
  const canSubmit = !busy && !blocked && !issue && notesReady && !annotationControls?.busy && !annotationControls?.error

  const syncPages = useCallback((pages: PaperPage[]) => {
    const ids = new Set(pages.flatMap(p => p.regions.map(r => r.question_id)))
    setPaper(task.questions.filter(q => q.question_type === 'written' && ids.has(q.id)).map(q => q.id))
    setPhotoError(false)
  }, [task])

  useEffect(() => {
    if (kind !== 'paper' || !writtenTotal || finished || tab === 'photos') return
    const controller = new AbortController()
    getPages(task.id, controller.signal).then(({ pages }) => {
      if (controller.signal.aborted) return
      syncPages(pages)
    }).catch(() => { if (!controller.signal.aborted) setPhotoError(true) })
    return () => controller.abort()
  }, [kind, writtenTotal, finished, tab, task, syncPages])

  useEffect(() => {
    if (decisions && question && tab === 'questions') return decisions.visit(question.id)
  }, [decisions, question, tab])

  useEffect(() => {
    if ((!finished && !requested) || !question) return
    const url = new URL(location.href)
    if (url.searchParams.get('question') === question.id) return
    url.searchParams.set('question', question.id)
    history.replaceState(null, '', url)
  }, [finished, question, requested])

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (tab !== 'questions' || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || busy || document.querySelector('dialog[open]')) return
      if (event.target instanceof Element && event.target.closest(
        'input:not(.option-control input), textarea, select, [contenteditable], .annotation-editor, .math-shortcut, [role="textbox"]')) return
      const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
      // Consume horizontal keys even at an edge. A focused radio otherwise
      // interprets them as a new choice before we can turn the page.
      if (step) event.preventDefault()
      if (event.repeat || navigating.current) return
      if (step) {
        if (position + step >= 0 && position + step < visible.length) void goToPage(position + step)
        return
      }
      if (!written && !readOnly && !blocked && !issue && !annotationControls?.error && !editingQuestion && question && /^[a-z]$/i.test(event.key)) {
        const option = question.options.find(o => labels.get(o.id) === event.key.toUpperCase())
        if (option) {
          event.preventDefault()
          onSelect(question.id, option.id)
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  useEffect(() => {
    if (editingQuestion) {
      const restored = task.questions.findIndex(item => item.id === editingQuestion)
      if (restored >= 0) {
        setPage(restored)
        setTab('questions')
      }
    }
  }, [editingQuestion, task.questions])

  useEffect(() => {
    try {
      if (finished) sessionStorage.removeItem(pageKey)
      else if (question) sessionStorage.setItem(pageKey, question.id)
    } catch {
      // Storage is optional for in-page navigation.
    }
    const list = numbers.current
    const current = list?.querySelector<HTMLElement>('[aria-current]')
    if (current && list) {
      const offset = current.getBoundingClientRect().top - list.getBoundingClientRect().top
      if (offset < 0 || offset + current.offsetHeight > list.clientHeight) {
        list.scrollTop += offset - list.clientHeight / 2
      }
    }
  }, [question, finished, pageKey, filter])

  useEffect(() => {
    if (focusQuestion.current) {
      heading.current?.focus({ preventScroll: true })
      heading.current?.scrollIntoView({ block: 'start' })
      focusQuestion.current = false
    }
  }, [index, tab])

  async function leaveQuestion(proceed: () => void) {
    if (navigating.current || busy || blocked) return
    navigating.current = true
    setLeaving(true)
    try {
      if (annotationControls?.editor && !await annotationControls.flush()) return
      if (decisions && !await decisions.leave()) return
      proceed()
    } finally {
      navigating.current = false
      setLeaving(false)
    }
  }

  function switchTab(next: PaperTab) {
    if (busy || blocked || next === tab) return
    setPhotoId(undefined)
    if (tab === 'questions') void leaveQuestion(() => setTab(next))
    else setTab(next)
  }

  function jump(index: number) {
    if (blocked || busy) return
    focusQuestion.current = true
    setFilter('all')
    setPage(index)
    setTab('questions')
  }

  function jumpReview(index: number) {
    if (blocked || busy) return
    setFilter('all')
    setPage(index)
    setTab('questions')
    requestAnimationFrame(() => {
      const panel = document.getElementById('review-evidence')
      panel?.focus({ preventScroll: true })
      panel?.scrollIntoView({ block: 'start' })
    })
  }

  async function goToPage(next: number) {
    if (tab !== 'questions') {
      jump(visible[next])
      return
    }
    if (next === position) {
      heading.current?.focus()
      return
    }
    await leaveQuestion(() => {
      focusQuestion.current = true
      setPage(next)
    })
  }

  if (!total) return <StatusView kind="empty" message="这次练习还没有题目。" />

  const selected = question && Object.hasOwn(answers, question.id) ? answers[question.id] : undefined
  const questionState = written ? hasAnswer(question?.id) ? '已写' : '未写' : selected === undefined ? '未答' : '已答'
  const questionNotes = notes.filter(note => note.question_id === question?.id)

  return (
    <>
      <div className="task-heading">
        <div>
          <h1>{task.title}</h1>
          <div className="task-meta">
            <span className={'task-state' + (finished ? ' done' : '')}>{finished ? '已交卷' : '作答中'}</span>
            <span>{kinds[kind]}</span><span>共 {total} 题</span>
          </div>
        </div>
        {tab === 'questions' && <div className="reading-tools">
          {question && <button className="secondary" data-capture disabled={busy || blocked} onClick={() => openCapture()}>本题速记</button>}
          <button className="secondary" aria-pressed={large} onClick={() => setLarge(!large)}><Type size={17} />大字</button>
          <button className="secondary" aria-pressed={reading} onClick={() => setReading(!reading)}>
            {reading ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            {reading ? '显示答题卡' : '专注阅读'}
          </button>
        </div>}
      </div>
      {expiresAt !== undefined && !finished && <MockCountdown expiresAt={expiresAt} saving={Boolean(decisions?.saving)} recovering={decisions?.recovering ?? 0}
        issue={Boolean(issue || annotationControls?.error)} />}
      {kind === 'mock' && attempt && <MockCredit attempt={attempt} />}
      {attempt && task.is_course_practice && <>
        <a className="learn-back" href="/course-practice">返回讲义专项</a>
        <CourseStats task={task.id}/>
      </>}
      {kind === 'paper' && <div className="switch-group paper-tabs" role="group" aria-label="纸卷视图">
        {tabs.map(({ id, label }) => <button type="button" key={id} aria-pressed={tab === id}
          disabled={busy || blocked} onClick={() => switchTab(id)}>{label}</button>)}
      </div>}
      {notice && <p className="notice" role="status">{notice}</p>}
      {photoError && tab !== 'photos' && <p role="alert" className="notice">未能核对纸面作答。请打开「答卷照片」刷新后核对关联区域。</p>}
      {finished && <ReviewBar session={review} task={task} jump={jumpReview} />}
      {issue && decisions && <div role="alert" className="decision-error">
        <p>第 {task.questions.findIndex(q => q.id === issue.id) + 1} 题 · {issue.message}</p>
        {issue.stale && <p>载入后将采用最新作答，请先复制需要保留的本地文字。{decisions.get(issue.id).note}</p>}
        <button type="button" className="secondary" disabled={decisions.saving} onClick={() =>
          issue.stale ? decisions.reload(issue.id) : decisions.flush(issue.id)}>
          {issue.stale ? '载入最新记录' : '重试保存思路'}</button>
      </div>}
      <div className={'practice-grid' + (large ? ' large-text' : '') + (reading ? ' reading' : '')}>
        {tab === 'sheet' ? <PaperSheet task={task} answers={answers} paperIds={paperIds} readOnly={busy || finished || Boolean(issue?.stale)}
          onSelect={onSelect} onClear={id => onSelect(id, null)} onJump={jump} />
          : tab === 'photos' ? <PaperPhotos task={task} answers={answers} currentId={question?.id} preferredPage={photoId}
            onPages={writtenTotal && !finished ? syncPages : undefined}
            readOnly={finished || busy} onSelect={onSelect} onJump={jump} onLocked={onLocked} onBlocked={setBlocked} />
          : question ? <section className="panel question-panel" aria-labelledby="question-number">
          <div className="question-meta">
            <h2 id="question-number" tabIndex={-1} ref={heading}>
              <span className="question-bookmark" aria-hidden="true" />第 <b>{String(index + 1).padStart(2, '0')}</b> 题
              <span className="question-type">{typeNames[type]}</span>
            </h2>
            {result && !written
              ? <span className={'question-state outcome-' + result.outcome}>{outcomeText[result.outcome]}</span>
              : <span className={'question-state' + (hasAnswer(question.id) ? ' answered' : '')}>{questionState}</span>}
          </div>
          {!finished && <>
            {leaving ? <p className="annotation-hint" role="status">正在保存当前题，请等题目切换后再作答。</p>
              : !written && <p className="annotation-hint">按选项字母作答，← → 翻题。拖选题干或选项文字可标记、写括注。</p>}
            {type === 'judgment' && <p className="answer-rule">A 表示正确，B 表示错误。</p>}
            {multi && <div className="combination">
              <p>{type === 'multiple' ? '可选多项' : '可选一项或多项'}，与参考选项完全一致得 1 分，少选或错选不得分。</p>
              <strong aria-live="polite">{selected ? '已选 ' + answerText(type, selected, labels) : '尚未选择'}</strong>
              <button className="learn-link" disabled={readOnly || !selected} onClick={() => onSelect(question.id, null)}>清空本题</button>
            </div>}
          </>}
          {questionNotes.length > 0 && <p className="annotation-count" role="status">本题已保存 {questionNotes.length} 处标注</p>}
          {annotationControls?.loading && <p className="annotation-count" role="status">正在读取标注…</p>}
          {annotationControls?.error && !notesReady && (
            <div className="note-load-error">
              <p role="alert">{annotationControls.error}</p>
              <button className="secondary" onClick={annotationControls.retryLoad}>重新读取标注</button>
            </div>
          )}
          {question.number != null && <div className="source-number">原卷第 {question.number} 题</div>}
          {question.material && <MaterialBlock key={question.material.id} material={question.material} />}
          <AnnotationField questionId={question.id} text={question.stem} images={question.images}
            annotations={questionNotes} controls={annotationControls} disabled={readOnly} />
          {written ? (attempt ? <WrittenResult key={question.id} question={question} result={result} session={review} value={selected ?? ''}
            viewPhoto={id => { setPhotoId(id); setTab('photos') }} />
            : <WrittenEditor key={question.id} question={question} value={selected ?? ''} disabled={readOnly}
                onChange={text => onSelect(question.id, text)} paper={paperIds.has(question.id)} saving={Boolean(decisions?.saving)} />)
          : <><fieldset className="option-list" aria-labelledby="question-stem" disabled={readOnly}>
            {question.options.map(option => {
              const checked = isChosen(type, selected, option.id)
              const reference = result && isChosen(type, result.correct_option_id, option.id)
              const letter = labels.get(option.id)
              return (
                <div key={option.id} className={'option' + (checked ? ' selected' : '') + (checked && result && !reference ? ' selected-wrong' : '')}
                  data-excluded={decision?.excluded.includes(option.id) || undefined}
                  data-uncertain={decision?.uncertain.includes(option.id) || undefined}
                  onClick={event => {
                    if (readOnly || !(event.target instanceof Element)) return
                    if (event.target.closest('button, label, input, textarea, .annotation-editor, [data-annotation-mark], [data-annotation-note]')) return
                    if (window.getSelection()?.isCollapsed === false) return
                    onSelect(question.id, option.id)
                  }}>
                  <label className="option-control">
                    <input type={multi ? 'checkbox' : 'radio'} name={question.id} value={option.id} checked={checked}
                      aria-label={option.text.replace(/\[\[image:\d+\]\]/g, '〔图〕').trim() || '选项 ' + letter}
                      onChange={() => onSelect(question.id, option.id)} />
                    <span aria-hidden="true" className="option-letter">{letter}</span>
                  </label>
                  <div className="option-main">
                    <AnnotationField questionId={question.id} optionId={option.id} optionLetter={letter}
                      text={option.text} images={option.images} annotations={questionNotes}
                      controls={annotationControls} disabled={readOnly} />
                  </div>
                  {multi && result && (checked || reference)
                    ? <small className={'combination-result' + (reference && checked ? '' : ' mismatch')}>
                        {checked ? reference ? '选对' : '错选' : '漏选'}</small>
                    : checked && result?.outcome !== 'wrong' && <span className="tick" aria-hidden="true" />}
                  {decisions && decision && <OptionMarks session={decisions} decision={decision} checked={checked}
                    id={option.id} label={letter ?? option.id} disabled={readOnly} />}
                </div>
              )
            })}
          </fieldset>
          <DecisionPanel key={question.id} session={decisions} decision={decision} type={type} result={result} labels={labels} disabled={readOnly} />
          {result && <AnswerComparison labels={labels} selected={selected} result={result} type={type} />}
          </>}
          {item && attempt && <ReviewDetail key={'review:' + item.question_id} attemptId={attempt.id} item={item} result={result}
            label={questionLabel(question, index)} update={review.update} reload={review.reload} />}
          <nav className="pager" aria-label="翻题">
            <button className="secondary" disabled={busy || position === 0} onClick={() => void goToPage(position - 1)}><Arrow back />上一题</button>
            <a className="mobile-card-link" href="#answer-card" onClick={() => setReading(false)}>答题卡</a>
            <span className="page-count">{position + 1} / {visible.length}</span>
            <button className="secondary" disabled={busy || position === visible.length - 1} onClick={() => void goToPage(position + 1)}>下一题<Arrow /></button>
          </nav>
        </section> : <section className="panel question-panel" role="status">
          <p>{filter === 'wrong' ? '本次练习没有错题。' : '本次练习没有未答题。'}</p>
        </section>}
        <aside id="answer-card" className="panel answer-card" aria-labelledby="card-heading">
          {attempt && (
            <section className="score-block" aria-labelledby="score-heading">
              <h2 id="score-heading">{pureWriting ? '主观题作答' : '本次成绩'}</h2>
              {!pureWriting && <><small>{writtenTotal ? '客观题练习分' : '练习分'}</small>
              <p className="score"><strong>{attempt.score}</strong><span> / {attempt.max_score} 分</span></p></>}
              {!pureWriting && resultById.size > 0 && <p className="review-counts">
                <span>答对 {counts.correct}</span><span>答错 {counts.wrong}</span><span>未答 {counts.unanswered}</span>
              </p>}
              {writtenTotal > 0 && <p className="written-counts">主观题已写 {attempt.written_count} / {writtenTotal} 题 · 待自评 {attempt.written_pending} 题</p>}
            </section>
          )}
          <div className="card-body">
            <div className="card-header">
              <h2 id="card-heading">答题卡</h2>
              <Grid2X2 size={18} aria-hidden />
            </div>
            {resultById.size > 0
              ? <div className="review-filters" role="group" aria-label="筛选题目">
                {reviewFilters.filter(f => f.value === 'written' ? writtenTotal && !pureWriting : f.value !== 'wrong' || !pureWriting).map(({ value, label }) => (
                  <button key={value} type="button" aria-pressed={filter === value} onClick={() => {
                    setFilter(value)
                    setPage(0)
                  }}>{pureWriting && value === 'unanswered' ? '只看未写' : label}</button>
                ))}
              </div>
              : <>
                <div className="progress-label"><span>作答进度</span><span><strong>{answered}</strong> / {total}</span></div>
                <progress value={answered} max={total} aria-label="作答进度" />
              </>}
            <nav ref={numbers} className="number-grid" aria-label="题号导航">
              {visible.map((i, inFilter) => {
                const q = task.questions[i]
                const outcome = resultById.get(q.id)?.outcome
                const answered = hasAnswer(q.id)
                const state = q.question_type === 'written' ? answered ? '已写' : '未写'
                  : outcome ? outcomeText[outcome] : answered ? '已答' : '未答'
                return (
                  <button key={q.id} aria-current={i === index ? 'step' : undefined}
                    aria-label={'第 ' + (i + 1) + ' 题，' + state}
                    className={'number' + (outcome ? ' outcome-' + outcome : answered ? ' filled' : '')}
                    disabled={busy || blocked} onClick={() => void goToPage(inFilter)}>{String(i + 1).padStart(2, '0')}</button>
                )
              })}
            </nav>
            {resultById.size === 0 && <div className="card-legend">
              <span><i className="filled-key" />已答 {answered}</span><span><i />未答 {unanswered}</span>
              {!finished && unanswered > 0 && <button className="jump-missed" disabled={busy} onClick={() => {
                const missing = task.questions.findIndex(q => !hasAnswer(q.id))
                void goToPage(missing)
              }}>定位未答</button>}
            </div>}
            {!finished && (
              <div className="submit-area">
                {submissionError && <p role="alert" className="submit-error">{submissionError}</p>}
                <button className="primary" disabled={!canSubmit} onClick={() => submissionError ? onSubmit() : confirmDialog.current?.showModal()}>
                  {submitting ? '正在交卷…' : submissionError ? '重试交卷' : '正式交卷'}{!busy && <Arrow />}
                </button>
              </div>
            )}
          </div>
        </aside>
      </div>
      {!finished && (
        <dialog ref={confirmDialog} className="confirm-dialog" aria-labelledby="confirm-title" aria-describedby="confirm-note">
          <h2 id="confirm-title">确认提交本次作答？</h2>
          <p id="confirm-note">{unanswered ? '还有 ' + unanswered + ' 题未答。' + (writtenTotal ? '' : '未答题按 0 分计。') : '已完成全部 ' + total + ' 道题。'}
            {writtenTotal > 0 && '主观题单独自评。'}交卷后无法修改答案。</p>
          <div className="dialog-actions">
            <button className="secondary" autoFocus onClick={() => confirmDialog.current?.close()}>继续作答</button>
            <button className="primary" onClick={() => { confirmDialog.current?.close(); onSubmit() }}>确认交卷</button>
          </div>
        </dialog>
      )}
    </>
  )
}
