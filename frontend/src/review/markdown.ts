import type { Attempt, Question, QuestionResult, Task } from '../api'
import { outcomeText } from '../AnswerComparison'
import { optionLabels } from '../QuestionContent'
import { answerText, typeNames } from '../objective'
import { modeNames } from '../learning/summary'
import { duration } from '../studyTime'

function plain(text: string, images: Question['images'] = []) {
  const seen = new Set<number>()
  const alt = (i: number) => '〔' + (images[i]?.alt || '图见原题') + '〕'
  const body = text.replace(/\[\[image:(\d+)\]\]/g, (_, n) => {
    const i = Number(n) - 1
    seen.add(i)
    return alt(i)
  })
  return body + images.map((_, i) => seen.has(i) ? '' : alt(i)).join('')
}

export function questionLabel(question: Question, index: number) {
  return '第 ' + (index + 1) + ' 题' + (question.number == null ? '' : ' · 原卷第 ' + question.number + ' 题')
}

export function writtenNotes(answer: string | undefined, result?: QuestionResult) {
  const notes = ['**我的定稿**', '', answer?.trim() ? answer : result?.has_paper_answer ? '仅有纸面作答，请回到原稿查看。' : '未写']
  if (!result) return notes
  if (result.has_paper_answer && answer) notes.push('', '另附纸面作答，见关联原图。')
  notes.push('', '**参考答案**', '', result.reference_answer || '未提供参考答案。')
  if (result.explanation || result.explanation_images?.length) {
    notes.push('', '**分点依据**', '', plain(result.explanation, result.explanation_images))
  }
  const assessment = result.self_assessment
  if (assessment) {
    notes.push('', '**本人自评**　' + (assessment.score == null ? '仅反思' : assessment.score + ' 分') +
      ' · 第 ' + assessment.version + ' 版 · ' + new Date(assessment.assessed_at).toLocaleString('zh-CN'))
    if (assessment.reflection) notes.push('', '**自评反思**', '', assessment.reflection)
  } else if (result.outcome === 'written') notes.push('', '待本人自评。')
  return notes
}

export function exportReview(task: Task, attempt: Attempt) {
  const review = attempt.review
  const lines = ['# ' + task.title + ' · 作答复盘', '', review?.summary ?? '作答定稿与本人自评', '',
    review ? '复盘来源　规则整理' + (review.source === 'local' ? '，含本机模型从候选中筛选的追问' : '') : '',
    '仅含已保存的文字记录，图像请回到原作答查看。', '']
  const materials = new Set<string>()
  const reports = new Map(review?.items.map(row => [row.question_id, row]))
  const results = new Map(attempt.results?.map(row => [row.question_id, row]))
  const decisions = new Map(attempt.decisions?.map(row => [row.question_id, row]))
  task.questions.forEach((question, index) => {
    const id = question.id
    const result = results.get(id)
    const saved = decisions.get(id)
    const item = reports.get(id)
    const labels = optionLabels(question.options)
    const kind = question.question_type ?? result?.question_type ?? 'single'
    const label = (value: string) => answerText(kind, value, labels)
    const url = location.origin + '/practice/' + encodeURIComponent(task.id) + '?question=' + encodeURIComponent(id)
    lines.push('## [' + questionLabel(question, index) + '](' + url + ') · ' + typeNames[kind], '')
    const material = question.material
    if (material && !materials.has(material.id)) {
      materials.add(material.id)
      lines.push('**共享材料**　' + plain(material.text, material.images), '')
    }
    lines.push(plain(question.stem, question.images), '')
    for (const option of question.options) lines.push('- ' + labels.get(option.id) + '　' + plain(option.text, option.images))
    const choice = attempt.answers[id]
    if (kind === 'written') {
      lines.push(...writtenNotes(choice, result))
    } else {
      lines.push('', '**我的选择**　' + (choice == null ? '未答' : label(choice)))
      if (result?.correct_option_id != null) {
        lines.push('**参考答案**　' + label(result.correct_option_id) + ' · ' + outcomeText[result.outcome])
        if (result.module) lines.push('**考点**　' + [result.module, result.category, result.topic].filter(Boolean).join(' / '))
        lines.push('', '**题源解析**　' + (plain(result.explanation, result.explanation_images) || '暂无题源解析。'))
      } else lines.push('未取得这道题的参考答案与解析。')
      lines.push('', '**当前作答方式**　' + modeNames[result?.mode ?? saved?.confidence ?? 'unknown'])
    }
    if (saved && kind !== 'written') {
      lines.push('**作答时标记**　' + modeNames[saved.confidence] + ' · 用时 ' + (saved.seconds == null ? '未知' : duration(saved.seconds)))
      if (saved.choices.length) lines.push('**选择经过**　' + saved.choices.map(label).join(' → '))
      if (saved.excluded.length) lines.push('**排除**　' + saved.excluded.map(label).join('、'))
      if (saved.uncertain.length) lines.push('**待定**　' + saved.uncertain.map(label).join('、'))
      if (saved.note) lines.push('**原判断**　' + saved.note)
    }
    for (const note of attempt.annotations ?? []) {
      if (note.question_id === id) lines.push('**本人括注**　' + (note.option_id ? label(note.option_id) + ' ' : '')
        + (plain(note.quote) || '整项') + '（' + note.note + '）')
    }
    if (item) {
      lines.push('', '**定稿证据**', ...item.evidence.map(text => '- ' + text), '', '**规则追问**　' + item.prompt)
      if (item.ai_prompt) lines.push('', '**本机精选追问**　' + item.ai_prompt)
      if (kind !== 'written') lines.push('', '**我的错因**　' + (item.cause || '未填写'), '**我的反思**　' + (item.reflection || '未填写'))
      lines.push('', '**下一步**　' + item.suggestion)
      if (item.plan_item_id) {
        const status = item.plan_status === 'cancelled' ? '已取消' : item.plan_status === 'done' ? '已完成' : '已采纳到计划'
        lines.push('', '**复习计划**　' + status + (item.plan_day ? ' · ' + item.plan_day : ''))
      }
    }
    lines.push('')
  })
  lines.push('## 继续向 Codex 提问', '', '请按我的原判断与题源解析，找出第一处分歧。先问我一道辨析题，等我回答后再讲解。', '')
  const text = lines.join('\n').replaceAll('<', '&lt;').replaceAll('![', '\\![')
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }))
  const link = document.createElement('a')
  link.download = task.title.replace(/[/\\:*?"<>|]/g, '-').slice(0, 64) + '-作答复盘.md'
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
