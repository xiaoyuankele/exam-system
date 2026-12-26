import { useEffect, useRef, useState, type RefObject } from 'react'
import { point, png, message, type Cut } from './paint'

type Props={surface:RefObject<HTMLCanvasElement|null>,mid:string,page:number,finish:(c:Cut)=>void,close:()=>void}
export default function Crop({surface,mid,page,finish,close}:Props) {
  const start=useRef<{id:number,p:number[]}|undefined>(undefined)
  const [box,setBox]=useState<number[]>()
  const [error,setError]=useState('')
  const overlay=useRef<HTMLDivElement>(null)
  const canvas=surface.current!
  const live=useRef(true)
  useEffect(()=>{
    overlay.current?.focus({preventScroll:true})
    return ()=>{live.current=false}
  },[])
  function region(a:number[],b:number[]) {
    return [Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.abs(b[0]-a[0]),Math.abs(b[1]-a[1])]
  }
  async function select([x,y,width,height]:number[]) {
    if(width<3 || height<3) {setError('请拖动选取要截取的区域。');return}
    if(width>8192 || height>8192 || width*height>16000000){setError('选区过大，请缩小范围。');return}
    const crop=document.createElement('canvas')
    crop.width=width;crop.height=height
    crop.getContext('2d')!.drawImage(canvas,x,y,width,height,0,0,width,height)
    const source={material_id:mid,page,x:x/canvas.width,y:y/canvas.height,width:width/canvas.width,height:height/canvas.height}
    try {
      const blob=await png(crop)
      if(live.current)finish({blob,source})
    }catch(e){if(live.current)setError(message(e))}
  }
  return <div ref={overlay} className="art-overlay" tabIndex={0} role="region" aria-label="框选截图范围，按 Enter 截取阅读区可见部分，Esc 取消"
    onKeyDown={e=>{
      if(e.key==='Escape'){e.preventDefault();close()}
      if(e.key==='Enter'){
        e.preventDefault()
        const r=canvas.closest('.pdf-scroll')!.getBoundingClientRect()
        void select(region(point(canvas,r.left,r.top),point(canvas,r.right,r.bottom)))
      }
    }}
    onPointerDown={e=>{
      if(e.button || !e.isPrimary)return
      e.currentTarget.setPointerCapture(e.pointerId)
      start.current={id:e.pointerId,p:point(canvas,e.clientX,e.clientY)}
      setError('');setBox(undefined)
    }}
    onPointerMove={e=>{if(start.current?.id===e.pointerId)setBox(region(start.current.p,point(canvas,e.clientX,e.clientY)))}}
    onPointerCancel={()=>{start.current=undefined;setBox(undefined)}}
    onPointerUp={e=>{
      if(start.current?.id!==e.pointerId)return
      const area=region(start.current.p,point(canvas,e.clientX,e.clientY))
      start.current=undefined;setBox(area)
      void select(area)
    }}>
    {box && <div style={{left:box[0]/canvas.width*100+'%',top:box[1]/canvas.height*100+'%',
      width:box[2]/canvas.width*100+'%',height:box[3]/canvas.height*100+'%'}}/>}
    {error && <span role="alert">{error}</span>}
  </div>
}
