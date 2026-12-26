import { useEffect, useRef } from 'react'
import type { Operation, Target } from '../api/trash'
import type { LearningRecord } from '../api'

export const binUrl='/learning?view=trash'
export const kinds={
  material:'课程与讲义', note:'课程笔记', example:'已收录例题',
  scratch:'演草纸', capture:'速记', record:'学习记录',
}
export const actions={trash:'移入回收站',restore:'恢复',purge:'永久删除'}
export const key=(t:Target)=>JSON.stringify([t.kind,t.id,t.day,t.source_id])
export const recordTarget=(r:LearningRecord):Target=>({kind:'record',id:r.id,day:r.day,source_id:r.source_id})
export type Choice={target:Target,title:string,detail?:string,disabled?:boolean}
export type Task={action:Operation['action'],choices:Choice[],select?:boolean,after?:()=>void}
export const changed='study-trash-changed'

export function announce(operation:Operation) {
  window.dispatchEvent(new CustomEvent(changed,{detail:operation}))
  if (typeof BroadcastChannel!=='undefined') {
    const channel=new BroadcastChannel(changed)
    channel.postMessage(operation)
    channel.close()
  }
}

export function useTrashChanges(onChange:(op:Operation,external:boolean)=>void) {
  const callback=useRef(onChange)
  callback.current=onChange
  useEffect(()=>{
    const receive=(e:Event)=>callback.current((e as CustomEvent<Operation>).detail,false)
    const channel=typeof BroadcastChannel==='undefined' ? null : new BroadcastChannel(changed)
    if(channel) channel.onmessage=e=>callback.current(e.data,true)
    window.addEventListener(changed,receive)
    return ()=>{channel?.close();window.removeEventListener(changed,receive)}
  },[])
}

export function draftWarning(targets:Target[]) {
  try {
    const keys=Object.keys(sessionStorage)
    const backups=Object.keys(localStorage).filter(k=>k.startsWith('exam.lesson-recovery:'))
    return targets.some(({kind,id})=>{
      if(kind==='capture') return keys.includes('exam.capture-edit:'+id)
      if(kind==='scratch') return keys.includes('exam.scratch-draft:'+id)
      if(kind==='example') return keys.some(k=>k.startsWith('exam.material-drafts:') &&
        JSON.parse(sessionStorage.getItem(k) ?? '[]').some((draft:{id:string})=>draft.id===id))
      if(kind==='note') return keys.some(k=>(k.startsWith('exam.course-note:') && k.endsWith(':'+id)) ||
        (k.startsWith('exam.note-image:') && k.includes(':'+id+':'))) || backups.some(k=>k.includes(':'+id+':'))
      if(kind!=='material') return false
      return [...keys,...backups].some(k=>k.includes('exam.course-note:'+encodeURIComponent(id)+':') ||
        k.startsWith('exam.note-image:'+encodeURIComponent(id)+':') || k==='exam.material-drafts:'+id ||
        k==='exam.subtitle:'+id || k==='exam.course-link:'+id ||
        (k.startsWith('exam.capture:') && JSON.parse(sessionStorage.getItem(k)??'null')?.context?.material_id===id))
    })
  } catch {return true}
}
