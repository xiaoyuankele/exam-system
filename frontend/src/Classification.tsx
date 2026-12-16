import { useState } from 'react'
import { classifyQuestions, getOutline, type BankQuestion, type Classification } from './api'
import { TimeDialog } from './TimeForms'
import { errorMessage, useRead } from './useRead'

export const levels = ['module', 'category', 'topic'] as const
export const levelNames = { module: '模块', category: '分类', topic: '考点' }
export const emptyClassification = { module: '', category: '', topic: '' }

function replaceLevel(path: Classification, level: keyof Classification, value: string) {
  if (level === 'module') return { module: value, category: '', topic: '' }
  if (level === 'category') return { ...path, category: value, topic: '' }
  return { ...path, topic: value }
}

export function matchesPath(item: Classification, path: Classification) {
  return levels.every(level => !path[level] || (item[level] || '未分类') === path[level])
}

export function ClassificationFilters({ questions, path, onChange }: {
  questions: BankQuestion[], path: Classification, onChange: (path: Classification) => void
}) {
  return <div className="classification-fields">
    {levels.map(level => {
      const parents = replaceLevel(path, level, '')
      const choices = questions.filter(q => matchesPath(q, parents)).map(q => q[level] || '未分类')
      return <label key={level}>{levelNames[level]}
        <select aria-label={'筛选' + levelNames[level]} value={path[level]}
          onChange={e => onChange(replaceLevel(path, level, e.target.value))}>
          <option value="">全部{levelNames[level]}</option>
          {Array.from(new Set(choices), choice => <option key={choice}>{choice}</option>)}
        </select>
      </label>
    })}
  </div>
}

export function ClassificationDialog({ selected, onClose, onSaved }: {
  selected: BankQuestion[], onClose: () => void, onSaved: () => void
}) {
  const { state, retry } = useRead(getOutline)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [path, setPath] = useState(() => {
    const shared = { ...emptyClassification }
    for (const key of levels) {
      const first = selected[0][key] || '未分类'
      if (!selected.every(q => (q[key] || '未分类') === first)) break
      shared[key] = first
    }
    return shared
  })
  const groups = state.status === 'ready' ? state.data.groups : []
  const suggestions = {
    module: groups.map(g => g.module),
    category: groups.filter(g => g.module === path.module).map(g => g.category),
    topic: groups.filter(g => g.module === path.module && g.category === path.category).flatMap(g => g.topics),
  }

  async function save() {
    setBusy(true)
    setError(null)
    try {
      await classifyQuestions({ question_ids: selected.map(q => q.id), ...path })
      onSaved()
    } catch (cause) {
      setError(errorMessage(cause))
      setBusy(false)
    }
  }

  return <TimeDialog title="批量分类" saveLabel="保存分类" busy={busy} error={error} onClose={onClose} onSubmit={save}>
    <p className="time-form-context">为所选 {selected.length} 道题统一设置主分类。可以从目录中选取或自行填写。历史统计会同步更新。</p>
    {state.status === 'error' && <button className="secondary" type="button" onClick={retry}>重试读取目录</button>}
    {levels.map(level => <label key={level} className="time-form-field">{levelNames[level]}
      <input list={'options-' + level} required pattern=".*\S.*" value={path[level]} placeholder="可填写未分类"
        onChange={e => setPath(replaceLevel(path, level, e.target.value))} />
      <datalist id={'options-' + level}>
        {Array.from(new Set([...suggestions[level], '未分类']), choice => <option value={choice} key={choice} />)}
      </datalist>
    </label>)}
  </TimeDialog>
}
