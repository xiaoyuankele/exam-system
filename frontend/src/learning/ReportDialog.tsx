import { useState, type FormEvent } from 'react'
import { getAttempt, getStudyTime, getTask, type LearningConcept } from '../api'
import { outcomeText } from '../AnswerComparison'
import { optionLabels } from '../QuestionContent'
import { answerText, isCombination } from '../objective'
import { writtenNotes } from '../review/markdown'
import { duration, shiftDay } from '../studyTime'
import { LearningDialog } from './RecordDialog'
import { entryFields, localDay, modeNames, practiceUrl, sourceText, statistics, weekOf } from './summary'

const reports = { day: '学习笔记', week: '周报告', stage: '阶段报告' }

async function studyDuration(start: string, end: string) {
  let seconds = 0
  try {
    for (let monday = weekOf(start).start; monday <= end; monday = shiftDay(monday, 7)) {
      const week = await getStudyTime(monday)
      for (const entry of week.entries) {
        if (start <= entry.day && entry.day <= end && weekOf(entry.day).start === monday) seconds += entry.seconds
      }
    }
    return duration(seconds)
  } catch {
    return '备考时间读取失败，时长未知'
  }
}

function plainText(text: string) {
  return text.replace(/\[\[image:\d+\]\]/g, '〔图〕').replaceAll('\n', '\n  ')
}

async function answerNotes(practice: LearningConcept['practices'][number]) {
  if (!practice.attempt_id) return []
  const [details, task] = await Promise.allSettled([getAttempt(practice.attempt_id), getTask(practice.task_id)])
  if (details.status === 'rejected') return ['- 作答详情读取失败，可通过上方链接回看。']
  const attempt = details.value
  const question = task.status === 'fulfilled'
    ? task.value.task.questions.find(q => q.id === practice.question_id) : undefined
  const labels = optionLabels(question?.options ?? [])
  function option(id: string) {
    if (!question) return '选项 ID ' + id
    const kind = question.question_type
    const items = isCombination(kind) ? [...id] : [id]
    const text = items.map(value => question.options.find(choice => choice.id === value))
      .map(item => item ? plainText(item.text) || '图片选项' : '未记录')
    return answerText(kind, id, labels) + ' · ' + text.join('；')
  }
  const selected = attempt.answers[practice.question_id]
  const result = attempt.results.find(item => item.question_id === practice.question_id)
  const lines = ['']
  if (question) lines.push('- 题干　' + plainText(question.stem))
  if (result?.question_type === 'written' || question?.question_type === 'written') lines.push(...writtenNotes(selected, result))
  else {
    lines.push('- 我的选择　' + (selected === undefined ? '未答' : option(selected)))
    lines.push('- 参考答案　' + (result?.correct_option_id == null ? '未记录' : option(result.correct_option_id)))
  }
  for (const annotation of attempt.annotations) {
    if (annotation.question_id !== practice.question_id) continue
    const target = annotation.option_id === null ? '题干' : '选项 ' + (labels.get(annotation.option_id) ?? annotation.option_id)
    const quote = annotation.quote ? '「' + plainText(annotation.quote) + '」' : '整项'
    lines.push('- 本人标注　' + target + quote + (annotation.note ? '（' + plainText(annotation.note) + '）' : ''))
  }
  return lines
}

async function markdown(topics: LearningConcept[], title: string, start: string, end: string, elapsed: string) {
  const lines = ['# ' + title, '', start === end ? start : start + ' 至 ' + end, '', '已记录学习时长 ' + elapsed]
  const inPeriod = (day: string) => start <= day && day <= end
  const period = topics.map(topic => ({
    ...topic,
    records: topic.records.filter(record => inPeriod(record.day)),
    practices: topic.practices.filter(p => p.submitted_at && inPeriod(localDay(p.submitted_at))),
  })).filter(topic => topic.records.length || topic.practices.length)
  const stats = statistics(period)
  const learned = period.filter(topic => topic.records.length)
  const retold = learned.filter(topic => topic.records.some(record => record.self_explanation.trim()))
  lines.push('', `本期接触 ${learned.length} 个概念，记录本人复述 ${retold.length} 个。独立新题答对 ${stats.correct} / ${stats.total}。`)
  for (const topic of period) {
    lines.push('', '## ' + topic.module + ' · ' + topic.concept)
    for (const record of topic.records) {
      lines.push('', '### ' + sourceText(record), '')
      for (const [key, label] of entryFields) {
        if (record[key]) lines.push('- ' + label + '　' + record[key].replaceAll('\n', '\n  '))
      }
      for (const ref of record.question_refs) lines.push('- ' + (ref.seen ? '已见例题' : '关联题目') + '　' + ref.paper + ' · ' + ref.qid)
    }
    if (topic.reflection) lines.push('', '当前补充复述　' + topic.reflection)
    for (const practice of topic.practices) {
      if (!practice.outcome || !practice.submitted_at) continue
      const url = window.location.origin + practiceUrl(practice.task_id, topic.id)
      lines.push('', localDay(practice.submitted_at) + ' · ' + outcomeText[practice.outcome] + ' · ' +
        modeNames[practice.mode] + ' · [回看作答与括注](' + url + ')')
      lines.push(...await answerNotes(practice))
    }
    lines.push('', '当前建议　' + topic.suggestion.reason)
    if (topic.defer_until) lines.push('推迟至 ' + topic.defer_until)
  }
  lines.push('', '## 接下来问 Codex', '')
  for (const topic of period) {
    const doubt = !topic.resolved && topic.records.find(record => record.unresolved)?.unresolved
    lines.push(doubt
      ? '- 关于「' + topic.concept + '」，我还没想通「' + doubt + '」。请先帮我找出卡住的步骤，再用一个反例检验。'
      : '- 请结合我对「' + topic.concept + '」的复述和作答，指出还需要验证的条件，先出一道新题让我独立判断。')
  }
  if (!period.length) lines.push('本期没有学习记录或已提交的概念练习。')
  return lines.join('\n') + '\n'
}

export function ReportDialog({ topics, day, today, onClose }: {
  topics: LearningConcept[], day: string, today: string, onClose: () => void
}) {
  const [kind, setKind] = useState<keyof typeof reports>('day')
  const [busy, setBusy] = useState(false)
  const [from, setFrom] = useState(() => topics.flatMap(topic => topic.records.map(record => record.day)).sort()[0] ?? day)
  const [to, setTo] = useState(today)
  const { start, end } = kind === 'week' ? weekOf(day)
    : kind === 'stage' ? { start: from, end: to } : { start: day, end: day }

  async function download(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    const elapsed = await studyDuration(start, end)
    const contents = await markdown(topics, reports[kind], start, end, elapsed)
    const url = URL.createObjectURL(new Blob([contents], { type: 'text/markdown;charset=utf-8' }))
    const link = document.createElement('a')
    link.download = reports[kind] + '-' + start + (start === end ? '' : '-' + end) + '.md'
    link.href = url
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    onClose()
  }
  return <LearningDialog title="导出 Markdown" busy={busy} onClose={onClose}>
    <form onSubmit={download}>
      <fieldset className="learn-form" disabled={busy}>
        <label>导出范围<select value={kind} onChange={e => setKind(e.target.value as keyof typeof reports)}>
          <option value="day">当天学习笔记</option>
          <option value="week">所在周报告</option>
          <option value="stage">自选阶段报告</option>
        </select></label>
        {kind === 'stage' ? <div className="learn-pair">
          <label>开始日期<input type="date" required value={from} max={to} onChange={event => setFrom(event.target.value)} /></label>
          <label>结束日期<input type="date" required value={to} min={from} max={today} onChange={event => setTo(event.target.value)} /></label>
        </div> : <p>{start === end ? day : start + ' 至 ' + end}</p>}
        <p>导出学习记录、已记时长、练习选项与括注，以及可继续向 Codex 提的问题。</p>
        <button className="primary">{busy ? '正在整理…' : '下载 Markdown'}</button>
      </fieldset>
    </form>
  </LearningDialog>
}
