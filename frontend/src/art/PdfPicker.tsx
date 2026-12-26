import { useLayoutEffect, useRef, useState } from 'react'
import type { MaterialInfo } from '../api'
import PdfPage from '../materials/PdfPage'
import type { Cut } from './paint'
import './board.css'

export default function PdfPicker({material,position,finish,close}:{
  material:MaterialInfo,position:number,finish:(cut:Cut)=>void,close:()=>void
}) {
  const [page,setPage]=useState(Number.isInteger(position)&&position>0&&position<=material.segment_count?position:1)
  const [zoom,setZoom]=useState(1)
  const ref=useRef<HTMLDialogElement>(null)
  useLayoutEffect(()=>{
    const dialog=ref.current!
    dialog.showModal()
    return ()=>dialog.close()
  },[])
  return <dialog className="art-picker" aria-label="选择讲义截图" ref={ref}
    onCancel={e=>{e.preventDefault();close()}} onKeyDown={e=>e.stopPropagation()}>
    <header className="art-row"><h2>讲义截图</h2><button className="learn-link" onClick={close}>取消</button></header>
    <div className="reader-actions">
      <button disabled={page===1} onClick={()=>setPage(page-1)}>上一页</button>
      <input type="number" aria-label="截图页码" min={1} max={material.segment_count} key={page} defaultValue={page}
        onBlur={e=>{if(e.target.value && e.target.validity.valid)setPage(Number(e.target.value));else e.target.value=String(page)}}
        onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur()}}/>
      <span>/ {material.segment_count}</span>
      <button disabled={page===material.segment_count} onClick={()=>setPage(page+1)}>下一页</button>
      <button disabled={zoom<=1} onClick={()=>setZoom(zoom-.5)}>缩小</button>
      <button disabled={zoom>=3} onClick={()=>setZoom(zoom+.5)}>放大</button>
    </div>
    <PdfPage material={material} url={material.url} page={page} zoom={zoom} finish={finish}/>
  </dialog>
}
