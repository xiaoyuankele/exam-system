import { useState } from 'react'
import type { Answers, Task } from '../api'
import { optionLabels } from '../QuestionContent'
import { paperLabel } from './paperLabel'
import { answerText, isChosen, isCombination, typeNames } from '../objective'

type SheetProps = {
  task: Task
  answers: Answers
  readOnly: boolean
  onSelect: (questionId: string, optionId: string) => void
  onClear: (questionId: string) => void
  onJump: (index: number) => void
}

export function PaperSheet({ task, answers, readOnly, onSelect, onClear, onJump }: SheetProps) {
  const [missing, setMissing] = useState(false)
  const [editing, setEditing] = useState('')
  const unanswered = task.questions.filter(question => !Object.hasOwn(answers, question.id)).length
  return <section className="panel paper-panel" aria-label="原卷快速填涂">
    <div className="sheet-summary">
      <strong>原卷题号 · 还有 {unanswered} 题未答</strong>
      <label><input type="checkbox" checked={missing} onChange={e => { setEditing(''); setMissing(e.target.checked) }} />只看漏答</label>
    </div>
    <p>点击题号查看原题，按选项字母填涂。</p>
    {task.questions.some(q => isCombination(q.question_type)) &&
      <p>多选与不定项可逐项点选，再点撤回。所选组合完全一致得 1 分，少选或错选不得分。</p>}
    {missing && !unanswered && <p role="status">全部题目已填涂。</p>}
    <div className="bubble-list">
      {task.questions.map((question, index) => {
        const selected = answers[question.id]
        const kind = question.question_type ?? 'single'
        const multi = isCombination(kind)
        if (missing && selected !== undefined && editing !== question.id) return null
        const label = paperLabel(task, index)
        const labels = optionLabels(question.options)
        return <div key={question.id} className="bubble-row">
          <button className="bubble-number" aria-label={'查看' + label} onClick={() => onJump(index)}>
            {label}<small>{typeNames[kind]}{multi && selected ? ' · ' + answerText(kind, selected, labels) : ''}
              {kind === 'judgment' && ' · A 对 B 错'}</small>
          </button>
          <div className="bubbles">
            {question.options.map(option => <button key={option.id} aria-pressed={isChosen(kind, selected, option.id)}
              aria-label={label + '选 ' + labels.get(option.id)} disabled={readOnly}
              onClick={() => {
                setEditing(multi ? question.id : '')
                onSelect(question.id, option.id)
              }}>{labels.get(option.id)}</button>)}
          </div>
          {!readOnly && <button className="bubble-clear" aria-label={'清除' + label}
            disabled={selected === undefined} onClick={() => onClear(question.id)}>清除</button>}
        </div>
      })}
    </div>
  </section>
}
