import { useEffect, useRef, useState } from 'react'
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
    setSearch(location.search)
    resetRef.current()
    requestAnimationFrame(()=>{
      const target = location.search ? title.current : document.getElementById(trigger.current)
      const heading = document.querySelector<HTMLElement>('.knowledge h1')
      const focus = target ?? heading
      focus?.focus({preventScroll:true})
    })
  }

  useEffect(()=>{
    window.addEventListener('popstate',restore)
    return ()=>window.removeEventListener('popstate',restore)
  },[])

  function navigate(path: string) {
    if (route.overview) {
      trigger.current = document.activeElement?.id || 'km-search'
      history.pushState({fromAtlas:true},'',path)
    } else history.replaceState(history.state,'',path)
    setSearch(location.search)
    requestAnimationFrame(()=>{
      const heading = title.current
      heading?.focus({preventScroll:true})
      if (route.overview) window.scrollTo(0,0)
      else if (heading && heading.getBoundingClientRect().top<0) heading.scrollIntoView({block:'start'})
    })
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
