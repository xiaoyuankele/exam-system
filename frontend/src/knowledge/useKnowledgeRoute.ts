import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { KnowledgeMap, KnowledgeTopic } from '../api'
import { groups, inGroup, mapUrl, type Group } from './topics'

function readLocation({topics,today}: KnowledgeMap, search: string) {
  const params = new URLSearchParams(search)
  const view = params.get('view')
  const hasView = view && Object.hasOwn(groups,view)
  const group: Group = hasView ? view as Group : 'all'
  const module = params.get('module') || ''
  const topic = params.get('topic')
  const concept = params.get('concept')
  const check = params.get('check')
  const task = params.get('task')
  const target = (concept && topics.find(t=>t.concept_ids.includes(concept)))
    || (check && topics.find(t=>t.history.some(entry=>entry.id===check)))
    || topics.find(t=>t.module===module && t.topic===topic)
    || (task && topic===null ? topics.find(t=>t.open_task_id===task) : undefined)
  const explicit = topic!==null || !!(concept || check || task)
  const overview = !(explicit || module || hasView)
  // A cross-module review also carries the current question's module in its URL.
  const scope = hasView && params.get('scope')!=='module' ? '' : target?.module || module
  const range = scope ? topics.filter(t=>t.module===scope) : topics
  const items = range.filter(t=>inGroup(t,group,today))
  const missing = !target && (explicit || (!!scope && !range.length))
  const selected = overview || missing ? undefined : target || items[0]
  const pin = !target && selected ? studyUrl(selected,scope,group) : undefined
  return { overview, missing, group, scope, range, items, selected, task, pin }
}

export function studyUrl(item: KnowledgeTopic | undefined, scope: string, group: Group) {
  const url = new URL(item ? mapUrl(item) : '/knowledge',location.origin)
  if (!item && scope) url.searchParams.set('module',scope)
  if (!scope || group!=='all') url.searchParams.set('view',group)
  if (scope && group!=='all') url.searchParams.set('scope','module')
  return url.pathname + url.search
}

export function useKnowledgeRoute(data: KnowledgeMap, reset: () => void) {
  const [search,setSearch] = useState(location.search)
  const title = useRef<HTMLHeadingElement>(null)
  const trigger = useRef('')
  const focusRequest = useRef<{from:Element|null,top:boolean,restore:boolean}|null>(null)
  const route = readLocation(data,search)
  const resetRef = useRef(reset)
  resetRef.current = reset

  // After a rating the current topic may no longer be due. Keep its identity
  // separate from the live list until the learner chooses the next one.
  useEffect(()=>{
    if (!route.pin || location.search !== search) return
    history.replaceState(history.state,'',route.pin)
    setSearch(location.search)
  },[route.pin,search])

  function restore() {
    focusRequest.current={from:document.activeElement,top:false,restore:true}
    setSearch(location.search)
    resetRef.current()
  }

  // Resolve against the committed DOM. A later animation frame can steal the
  // first ArrowDown from someone who has already resumed searching.
  useLayoutEffect(()=>{
    const request=focusRequest.current
    if (!request || location.search!==search) return
    focusRequest.current=null
    if(document.activeElement!==document.body && document.activeElement!==request.from) return
    const target=route.overview ? document.getElementById(trigger.current) : title.current
    const focus=target ?? document.querySelector<HTMLElement>('.knowledge h1')
    focus?.focus({preventScroll:true})
    if(request.top) window.scrollTo(0,0)
    else if (!request.restore && focus && focus.getBoundingClientRect().top<0) focus.scrollIntoView({block:'start'})
  })

  useEffect(()=>{
    window.addEventListener('popstate',restore)
    return ()=>window.removeEventListener('popstate',restore)
  },[])

  function navigate(path: string) {
    if (route.overview) {
      trigger.current = document.activeElement?.id || 'km-search'
      history.pushState({fromAtlas:true},'',path)
    } else history.replaceState(history.state,'',path)
    focusRequest.current={from:document.activeElement,top:route.overview,restore:false}
    setSearch(location.search)
  }

  function back() {
    if (history.state?.fromAtlas) history.back()
    else {
      history.replaceState(null,'','/knowledge')
      restore()
      window.scrollTo(0,0)
    }
  }
  return {...route,title,navigate,back}
}
