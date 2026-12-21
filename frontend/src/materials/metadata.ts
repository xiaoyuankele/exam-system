import { useEffect, useRef } from 'react'
import type { MaterialInfo } from '../api'

export const subjects = ['政治理论','常识判断','言语理解与表达','数量关系','判断推理','资料分析','申论']

export function extraInfo(item: MaterialInfo) {
  return [item.course,item.teacher,item.chapter,...(item.tags ?? []).map(tag=>'#'+tag)].filter(Boolean).join(' · ')
}

// Metadata and transcription have independent revisions. A late response
// may update one without being allowed to roll the other back.
export function withMetadata(current: MaterialInfo, update: MaterialInfo) {
  if ((update.metadata_revision ?? 0) <= (current.metadata_revision ?? 0)) return current
  const {title,module,course,teacher,chapter,tags,metadata_revision} = update
  return {...current,title,module,course,teacher,chapter,tags,metadata_revision}
}

let channel: BroadcastChannel | undefined
let listeners = 0
export function announceChange() {
  channel?.postMessage('refresh')
}

export function useMaterialChanges(refresh: () => void) {
  const handler = useRef(refresh)
  handler.current = refresh
  useEffect(()=>{
    function read() { handler.current() }
    function restore(event: PageTransitionEvent) { if (event.persisted) read() }
    if (!channel && typeof BroadcastChannel !== 'undefined') channel = new BroadcastChannel('study-material-changes')
    listeners++
    channel?.addEventListener('message',read)
    window.addEventListener('focus',read)
    window.addEventListener('pageshow',restore)
    return ()=>{
      channel?.removeEventListener('message',read)
      if (--listeners===0) {
        channel?.close()
        channel=undefined
      }
      window.removeEventListener('focus',read)
      window.removeEventListener('pageshow',restore)
    }
  },[])
}
