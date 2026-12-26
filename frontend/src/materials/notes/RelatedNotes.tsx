import { lazy, Suspense, useState } from 'react'
import { BookOpenText } from 'lucide-react'
import type { Ref } from '../../api/courseNotes'

const RelatedDialog = lazy(()=>import('./RelatedDialog'))

type Props = {kind:Exclude<Ref['kind'],'knowledge'>, id:string} | {kind:'knowledge', module:string, topic:string}

export function RelatedNotes(props:Props) {
  const [open,setOpen]=useState(false)
  const filter=props.kind==='knowledge' ? props : {kind:props.kind,ref_id:props.id}
  return <>
    <button className="related-notes" type="button" title="相关课程笔记" aria-label="相关课程笔记"
      aria-haspopup="dialog" onClick={()=>setOpen(true)}><BookOpenText size={17} aria-hidden/></button>
    {open && <Suspense fallback={<small role="status">正在查找课程笔记…</small>}>
      <RelatedDialog filter={filter} close={()=>setOpen(false)}/>
    </Suspense>}
  </>
}
