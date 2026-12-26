import { useLayoutEffect, useRef } from 'react'
import type { Filter } from '../../api/courseNotes'
import { NoteList } from './NoteList'

export default function RelatedDialog({filter,close}:{filter:Filter,close:()=>void}) {
  const ref=useRef<HTMLDialogElement>(null)
  useLayoutEffect(()=>{
    const dialog=ref.current!
    dialog.showModal()
    return ()=>dialog.close()
  },[])
  return <dialog className="confirm-dialog learning-dialog lesson-related" aria-label="相关课程笔记" ref={ref}
    onCancel={e=>{e.preventDefault();e.stopPropagation();close()}}>
    <div className="learn-row"><h2>相关课程笔记</h2><button className="learn-link" onClick={close}>关闭</button></div>
    <NoteList filter={filter} related/>
  </dialog>
}
