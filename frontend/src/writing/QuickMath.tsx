import { lazy, Suspense, useState } from 'react'
import './tools.css'

const MathBox=lazy(()=>import('./MathBox'))

export function QuickMath({field,disabled=false}:{field:string,disabled?:boolean}) {
  const [range,setRange]=useState<{el:HTMLTextAreaElement,start:number,end:number}>()
  function close() {
    setRange(undefined)
    requestAnimationFrame(()=>range?.el.focus({preventScroll:true}))
  }
  function insert(value:string,formula:boolean) {
    const el=range?.el
    if(!el || !el.isConnected || el.disabled || el.readOnly) return close()
    const text=formula?'$'+value+'$':value
    el.setRangeText(text,range.start,range.end,'end')
    el.dispatchEvent(new Event('input',{bubbles:true}))
    close()
  }
  return <>
    <button type="button" className="math-shortcut" disabled={disabled} aria-haspopup="dialog"
      aria-label="符号与公式" title="在光标处插入符号或公式" onClick={()=>{
        const el=document.getElementById(field)
        if (el instanceof HTMLTextAreaElement && !el.readOnly && !el.disabled)
          setRange({el,start:el.selectionStart,end:el.selectionEnd})
      }}>∑ 符号与公式</button>
    {range && <Suspense fallback={<small>正在打开…</small>}>
      <MathBox initial={range.el.value.slice(range.start,range.end)} close={close} insert={insert}/>
    </Suspense>}
  </>
}
