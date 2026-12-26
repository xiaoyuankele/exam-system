import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Search, X } from 'lucide-react'
import { searchWorkspace, type SearchScope, type SearchGroup } from './api'
import { errorMessage } from './useRead'
import { useTrashChanges } from './trash/lifecycle'
import './search.css'

const scopes: Record<SearchScope, string> = {
  all: '全部内容', knowledge: '概念与自检', material: '课程与讲义', question: '题库', review: '作答复盘', plan: '备考计划',
}

function internal(path: string) {
  if (!/^\/(?:knowledge|learning|bank|materials|practice|plan)(?:[/?#]|$)/.test(path) || path.includes('\\')) return false
  try { return new URL(path, location.origin).origin === location.origin } catch { return false }
}

export function WorkspaceSearch({ close }: { close: (target?: HTMLElement) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [text, setText] = useState('')
  const [composing, setComposing] = useState(false)
  const [scope, setScope] = useState<SearchScope>('all')
  const [groups, setGroups] = useState<SearchGroup[]>()
  const [active, setActive] = useState(0)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  useTrashChanges(()=>setRetry(n=>n+1))
  const query = text.trim()
  const tooLong = [...query].length > 80
  const results = groups?.flatMap(group => group.results) ?? []
  const moreGroups = scope === 'all' ? groups?.filter(group => group.total > group.results.length) : undefined
  function changeScope(next: SearchScope) {
    setScope(next)
    input.current?.focus()
  }
  function navigate(path: string) {
    const url = new URL(path, location.origin)
    if (url.pathname === location.pathname && url.search === location.search && url.hash) {
      const target = document.getElementById(url.hash.slice(1))
      if (target) {
        close(target)
        location.hash = url.hash
      } else {
        history.replaceState(null, '', url)
        location.reload()
      }
      return
    }
    location.assign(url)
  }
  useEffect(() => {
    dialog.current?.showModal()
    input.current?.focus()
  }, [])
  useEffect(() => {
    setGroups(undefined)
    setActive(0)
    setError('')
    if (!query || tooLong || composing) return
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      try {
        const data = await searchWorkspace(query, scope, controller.signal)
        if (!controller.signal.aborted) setGroups(data.groups.map(group => ({
          ...group, results: group.results.filter(result => internal(result.url)),
        })).filter(group => group.results.length))
      } catch (cause) {
        if (!controller.signal.aborted) setError(errorMessage(cause))
      }
    }, 180)
    return () => { clearTimeout(timer); controller.abort() }
  }, [query, scope, composing, retry, tooLong])

  useEffect(() => {
    dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active, groups])

  let index = -1
  return <dialog ref={dialog} className="workspace-search" aria-labelledby="search-heading"
    onCancel={event => { event.preventDefault(); close() }}>
    <header><h2 id="search-heading">查找</h2>
      <button type="button" aria-label="关闭查找" onClick={() => close()}><X size={18} /></button></header>
    <div className="search-controls">
      <label><Search size={17}/>
        <input ref={input} role="combobox" aria-expanded={results.length > 0} aria-controls="search-matches"
          aria-activedescendant={results[active] ? 'hit-' + active : undefined} aria-label="查找内容"
          placeholder="输入课堂原话、题号或判断理由" autoComplete="off" value={text}
          onChange={e => setText(e.target.value)}
          onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
          onKeyDown={e => {
            if (composing || e.nativeEvent.isComposing || e.keyCode === 229 || !results.length) return
            if (e.key === 'Enter') {
              e.preventDefault()
              navigate(results[active].url)
            } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault()
              setActive(value => (value + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length)
            }
          }} />
      </label>
      {text && <button type="button" className="learn-link" aria-label="清空查找" onClick={() => {
        setText('')
        input.current?.focus()
      }}>清空</button>}
      <select aria-label="查找范围" value={scope} onChange={e => changeScope(e.target.value as SearchScope)}>
        {Object.entries(scopes).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </div>
    {moreGroups && moreGroups.length > 0 && <div className="search-shortcuts" role="group" aria-label="快捷筛选">
      {moreGroups.map(group => <button type="button" key={group.scope} onClick={() => changeScope(group.scope)}>
        仅查{scopes[group.scope]}（{group.total}）
      </button>)}
    </div>}
    {!query ? <p>可查概念、课段、题库、已交卷的个人记录和计划。</p>
      : tooLong ? <p role="alert">请输入 1 至 80 个字符。</p>
      : error ? <p role="alert">{error} <button className="learn-link" onClick={() => {
        setRetry(retry + 1)
        input.current?.focus()
      }}>重试查找</button></p>
      : !groups ? <p role="status">{composing ? '正在输入…' : '正在查找…'}</p>
      : !results.length && <p role="status">没有找到匹配内容。试试减少关键词或调整范围。</p>}
    <div id="search-matches" role="listbox" aria-label="查找结果" hidden={!results.length}>
      {groups?.map(group => <div key={group.scope} role="group" aria-label={scopes[group.scope]}>
        <div className="search-group">{scopes[group.scope]} · {group.total} 条
          {group.total > group.results.length && <small>仅展示前 {group.results.length} 条</small>}
        </div>
        {group.results.map(hit => {
          const position = ++index
          return <a role="option" key={position} id={'hit-' + position} href={hit.url}
            onClick={e => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
              e.preventDefault()
              navigate(hit.url)
            }}
            tabIndex={-1} aria-selected={position === active}>
            <strong>{hit.title}<ArrowUpRight size={15} /></strong>
            <span>{hit.snippet}</span>
          </a>
        })}
      </div>)}
    </div>
    <footer>↑ ↓ 选择　回车打开　Esc 关闭</footer>
  </dialog>
}
