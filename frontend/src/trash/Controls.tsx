import { createContext, lazy, Suspense, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Trash2, X } from 'lucide-react'
import { createPortal } from 'react-dom'
import type { Operation, Target } from '../api/trash'
import { actions, announce, binUrl, type Choice, type Task } from './lifecycle'
import './trash.css'

const Dialog=lazy(()=>import('./TrashDialog'))
const Launch=createContext<(task:Task)=>void>(()=>{})
const Notice=createContext<ReactNode>(null)
export function TrashNotice() {return useContext(Notice)}
const receiptKey='exam.trash-receipt'
type Receipt=Operation & {time:number}

function previous():Receipt|undefined {
  try {
    const raw=sessionStorage.getItem(receiptKey)
    if(raw) {
      sessionStorage.removeItem(receiptKey)
      const saved=JSON.parse(raw)
      if(Date.now()-saved.time<20000) return saved
    }
  } catch { /* Receipts are optional. */ }
}

export function TrashProvider({children}:{children:ReactNode}) {
  const [task,setTask]=useState<Task>()
  const [receipt,setReceipt]=useState<Receipt|undefined>(previous)
  const toast=useRef<HTMLDivElement>(null)
  const [host,setHost]=useState<HTMLElement>(document.body)
  function clear() {
    try {sessionStorage.removeItem(receiptKey)} catch { /* Private browsing. */ }
    setReceipt(undefined)
  }
  useEffect(()=>{
    if(!receipt) return
    const timeout=setTimeout(clear,Math.max(0,receipt.time+20000-Date.now()))
    if(toast.current?.hasAttribute('popover'))toast.current.showPopover?.()
    const closed=()=>setHost(document.body)
    host.addEventListener('close',closed)
    // The native dialog may return focus to a row that disappears when the
    // refreshed list arrives. Respect any later navigation or user input.
    const watch=new MutationObserver(recover)
    function recover() {
      if(document.activeElement!==document.body)return
      watch.disconnect()
      if(document.hasFocus() && !document.hidden) toast.current?.focus({preventScroll:true})
    }
    const stop=()=>watch.disconnect()
    watch.observe(document.body,{subtree:true,childList:true})
    const events=['focusin','pointerdown','keydown','blur']
    events.forEach(name=>window.addEventListener(name,stop))
    recover()
    return ()=>{
      watch.disconnect()
      events.forEach(name=>window.removeEventListener(name,stop))
      clearTimeout(timeout)
      host.removeEventListener('close',closed)
    }
  },[receipt,host])
  function start(next:Task) {
    if (task || !next.choices.length) return
    clear()
    setTask(next)
  }
  function done(op:Operation) {
    const message={...op,time:Date.now()}
    // Only a redirect needs the receipt in the next document. Other screens
    // must not keep replaying an old undo action when navigating.
    if(task?.after) {
      try {sessionStorage.setItem(receiptKey,JSON.stringify(message))} catch { /* Keep the in-page receipt. */ }
    }
    // Native dialogs make everything outside them inert, even a top-layer popover.
    setHost(task?.after ? document.body : document.querySelector<HTMLDialogElement>('dialog[open]:not(.trash-dialog)') ?? document.body)
    setTask(undefined)
    setReceipt(message)
    announce(op)
    task?.after?.()
  }
  const inline=location.pathname==='/learning' && new URLSearchParams(location.search).get('view')==='trash'
  const notice=receipt && <div popover={inline?undefined:'manual'} ref={toast} tabIndex={-1}
    className={inline?'trash-toast trash-inline':'trash-toast'} role="status">
      <span>已{actions[receipt.action]} {receipt.items.length} 项</span>
      {receipt.action==='trash' && <>
        <button onClick={()=>start({action:'restore',choices:receipt.items.map(target=>({target,title:''}))})}>撤销本次</button>
        {!inline && <a href={binUrl} onClick={clear}>去回收站</a>}
      </>}
      <button aria-label="关闭操作提示" onClick={clear}><X size={16}/></button>
    </div>
  return <Launch.Provider value={start}>
    <Notice.Provider value={inline?notice:null}>{children}</Notice.Provider>
    {task && <Suspense fallback={<p className="trash-toast" role="status">正在打开操作窗口…</p>}>
      <Dialog task={task} close={()=>setTask(undefined)} done={done}/>
    </Suspense>}
    {!inline && notice && createPortal(notice,host)}
  </Launch.Provider>
}

export function TrashButton({target,disabled,after,compact=false}:{
  target:Target,disabled?:boolean,after?:()=>void,compact?:boolean
}) {
  const start=useContext(Launch)
  return <button type="button" className="trash-entry" disabled={disabled} aria-label="移入回收站"
    title={disabled?'请先完成当前编辑或操作':'移入回收站'} aria-haspopup="dialog"
    onClick={()=>start({action:'trash',choices:[{target,title:''}],after})}>
    <Trash2 size={15}/>{!compact && <span>移入回收站</span>}
  </button>
}

export function BatchTrash({choices,disabled=false,after,selected=false}:{
  choices:Choice[],disabled?:boolean,after?:()=>void,selected?:boolean
}) {
  const start=useContext(Launch)
  return <button type="button" className="trash-entry" disabled={disabled || !choices.length}
    aria-haspopup="dialog" onClick={()=>start({action:'trash',select:!selected,choices,after})}>
    <Trash2 size={15}/>{selected?'移入回收站':'批量移入回收站'}</button>
}

export function useTrashAction() {return useContext(Launch)}
