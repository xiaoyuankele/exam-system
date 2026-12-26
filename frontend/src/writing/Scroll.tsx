import { useEffect, useRef, useState, type ReactNode } from 'react'

export function Scroll({label,children}:{label:string,children:ReactNode}) {
  const region=useRef<HTMLDivElement>(null)
  const [wide,setWide]=useState(false)
  useEffect(()=>{
    const el=region.current!
    const check=()=>setWide(el.scrollWidth>el.clientWidth+1)
    const observer=new ResizeObserver(check)
    observer.observe(el)
    for (const child of el.children) observer.observe(child)
    check()
    document.fonts.addEventListener('loadingdone',check)
    return ()=>{observer.disconnect();document.fonts.removeEventListener('loadingdone',check)}
  },[children])
  return <>
    {wide && <small className="scroll-hint">↔ 左右滑动查看完整内容</small>}
    <div className="write-scroll" role="region" aria-label={label} ref={region} tabIndex={wide?0:undefined}>{children}</div>
  </>
}
