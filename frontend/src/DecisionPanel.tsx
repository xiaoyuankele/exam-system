import { useState } from 'react'
import { ChevronDown, CircleHelp, Clock3, PenLine, X } from 'lucide-react'
import type { Decision, QuestionResult } from './api'
import type { DecisionSession } from './decisions'
import { duration } from './studyTime'
import { QuickMath } from './writing/QuickMath'
import { modeNames } from './learning/summary'
import { answerText, type QuestionType } from './objective'
import './decisions.css'

export function OptionMarks({ decision, session, id, label, disabled, checked }: {
  decision: Decision, session: DecisionSession, id: string, label: string, disabled: boolean, checked: boolean
}) {
  return <div className="option-marks">
    <button type="button" aria-label={'排除 ' + label} title="排除此项" aria-pressed={decision.excluded.includes(id)}
      disabled={disabled || checked} onClick={() => session.mark(decision.question_id, id, 'excluded')}>
      <X size={15} /><span>排除</span></button>
    <button type="button" aria-label={'待定 ' + label} title="标为待定" aria-pressed={decision.uncertain.includes(id)}
      disabled={disabled} onClick={() => session.mark(decision.question_id, id, 'uncertain')}>
      <CircleHelp size={15} /><span>待定</span></button>
  </div>
}

const confidenceOptions = ['independent', 'assisted', 'guess'] as const

export function DecisionPanel({ decision, session, labels, result, disabled, type }: {
  type: QuestionType
  decision?: Decision, session?: DecisionSession, labels: ReadonlyMap<string, string>, result?: QuestionResult, disabled: boolean
}) {
  const [open, setOpen] = useState(Boolean(decision?.note))
  const labelFor = (id: string) => labels.get(id) ?? '未知'
  const trail = decision?.choices.map(value => answerText(type, value, labels)).join(' → ')
  const seconds = decision?.seconds
  const time = seconds == null ? session ? '0 秒' : '未知' : duration(seconds)
  const mode = result?.mode ?? decision?.confidence ?? 'unknown'
  return <section className="decision-panel" aria-label="作答记录">
    <div className="decision-line">
      {session && decision
        ? <button type="button" className="decision-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
            <PenLine size={16} />作答思路<ChevronDown size={15} />
          </button>
        : <strong>作答记录</strong>}
      {trail && <span className="choice-trail">{trail}</span>}
      <span><Clock3 size={14} />用时 {time}</span>
    </div>
    {session && decision ? <>
      <div className="decision-modes" role="group" aria-label="本题作答方式">
        {confidenceOptions.map(value => <button type="button" key={value} disabled={disabled}
          aria-pressed={decision.confidence === value} onClick={() => session.change(decision.question_id, {
            confidence: decision.confidence === value ? 'unknown' : value,
          })}>{modeNames[value]}</button>)}
        <small>{session.saving ? '正在保存…' : decision.confidence === 'unknown' ? '可选' : '再次点击可取消'}</small>
      </div>
      {open && <textarea id="decision-note" rows={3} aria-label="整题思路" placeholder="记录判断依据、犹豫点或改选原因"
        value={decision.note} disabled={disabled} onChange={e => session.change(decision.question_id, { note: e.target.value })} />}
      {open && <QuickMath field="decision-note" disabled={disabled}/>}
    </> : <>
      <div className="decision-evidence">
        <span>{mode === 'unknown' ? '方式未确认' : modeNames[mode]}</span>
        {decision && decision.confidence !== 'unknown' && decision.confidence !== mode &&
          <span>当时标记为{modeNames[decision.confidence]}</span>}
        {Boolean(decision?.excluded.length) && <span>排除 {decision?.excluded.map(labelFor).join('、')}</span>}
        {Boolean(decision?.uncertain.length) && <span>待定 {decision?.uncertain.map(labelFor).join('、')}</span>}
      </div>
      {decision?.note && <p>{decision.note}</p>}
      {result?.module && <small>{[result.module, result.category, result.topic].filter((v,i,all) => all.indexOf(v) === i).join(' / ')}</small>}
    </>}
  </section>
}
