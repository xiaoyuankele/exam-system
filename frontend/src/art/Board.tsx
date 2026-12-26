import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { ArrowUpRight, Circle, Copy, Download, Eraser, Hand, Highlighter, Minus, Pencil, Redo2, Square, Type, Undo2 } from 'lucide-react'
import { ApiError, type MaterialInfo } from '../api'
import { getDrawing, saveDrawing, type Owner, type Stroke, type Summary } from '../api/artworks'
import { binary, download, empty, message, paint, picture, point, raster, sceneFor, validate, type Cut, type Seed } from './paint'
import Destination, {type Target} from './Destination'
import { recover, uncertain, type Receipt } from './retry'
import './board.css'

export type BoardProps={
  owner?:Owner, asset?:string, image?:string, cut?:Cut, material?:MaterialInfo, example?:string,
  unavailable?:boolean,verify?:(append:boolean,item?:Summary)=>Promise<void>,
  close:()=>void, saved:(item:Summary,link?:string)=>void
}
const tools={pen:['画笔',Pencil],eraser:['橡皮',Eraser],line:['直线',Minus],arrow:['箭头',ArrowUpRight],
  rect:['矩形',Square],ellipse:['椭圆',Circle],highlight:['荧光',Highlighter],text:['文字',Type],move:['移动',Hand]} as const
type Tool=keyof typeof tools
const colors=['#292b28','#ab3924','#326958','#315d98','#e9b343']
const penColor=colors[1]

async function open({asset,owner,image,cut}:BoardProps):Promise<Seed> {
  const prior=owner && asset ? await getDrawing(asset,owner) : undefined
  const source=prior?.source ?? cut?.source
  const original=prior?.original_url || cut?.blob || image
  const base=original ? await picture(original) : undefined
  return {prior,source,original:base,scene:prior?.scene ?? (base?sceneFor(base):empty())}
}

export default function Board(props:BoardProps) {
  const dialog=useRef<HTMLDialogElement>(null)
  const [seed,setSeed]=useState<Seed>()
  const [error,setError]=useState('')
  const [attempt,retry]=useState(0)
  const cancel=useRef<()=>void>(props.close)
  useLayoutEffect(()=>{
    const modal=dialog.current!
    modal.showModal()
    return ()=>modal.close()
  },[])
  useEffect(()=>{
    let live=true
    open(props).then(v=>{if(live)setSeed(v);else v.original?.image.close()},e=>{if(live)setError(message(e))})
    return ()=>{live=false}
  },[attempt])
  return <dialog ref={dialog} aria-label="手绘画板" className="art-board" onCancel={e=>{
    e.preventDefault();if(e.target===e.currentTarget)cancel.current()
  }} onKeyDown={e=>e.stopPropagation()} onDrop={e=>e.stopPropagation()}>
    {seed?<Studio {...props} initial={seed} cancel={cancel}/>:<div className="art-row">
      {error?<><span role="alert">{error}</span><button className="secondary" onClick={()=>{setError('');retry(n=>n+1)}}>重试载入</button></>:<p>正在打开画板…</p>}
      <button className="learn-link" onClick={props.close}>关闭画板</button></div>}
  </dialog>
}

function Studio(props:BoardProps & {initial:Seed,cancel:React.MutableRefObject<()=>void>}) {
  const {initial,owner,material,cut,close,saved}=props
  const [base,setBase]=useState(initial.original)
  const [scene,setScene]=useState(initial.scene)
  const [redo,setRedo]=useState<Stroke[]>([])
  const [tool,setTool]=useState<Tool>('pen')
  const [ink,setInk]=useState(penColor)
  const [size,setSize]=useState(5)
  const [text,setText]=useState('')
  const [zoom,setZoom]=useState(1)
  const [busy,setBusy]=useState(false)
  const [discard,setDiscard]=useState(false)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [conflict,setConflict]=useState<Target>()
  const [changed,setChanged]=useState(false)
  const unavailable=useRef(false)
  unavailable.current=!!props.unavailable
  const canvas=useRef<HTMLCanvasElement>(null)
  const active=useRef<{id:number,stroke:Stroke}|null>(null)
  const pan=useRef<{id:number,left:number,top:number}|null>(null)
  const pending=useRef(false)
  const submissions=useRef(new Map<string,{id:string,scene:string}>())
  const receipts=useRef(new Map<string,Receipt>())
  const textBox=useRef<HTMLInputElement>(null)
  const {strokes,width,height}=scene
  const dirty=scene!==initial.scene || !!cut || !!props.image || !!text
  const seed={...initial,scene,original:base}
  const emptyBoard=!base && !strokes.length
  props.cancel.current=()=>{if(!pending.current)dirty?setDiscard(true):close()}
  useEffect(()=>{
    if(!dirty && !busy)return
    function protect(e:BeforeUnloadEvent){e.preventDefault();e.returnValue=true}
    window.addEventListener('beforeunload',protect)
    return ()=>window.removeEventListener('beforeunload',protect)
  },[dirty,busy])
  useEffect(()=>()=>base?.image.close(),[base])
  useLayoutEffect(()=>{paint(canvas.current!,scene,base)},[base,scene])
  function change(next:Stroke[]) {
    setScene({...scene,strokes:next})
    setNotice('')
    setError('')
    setDiscard(false)
  }
  function step(back:boolean) {
    if(busy || active.current || !(back?strokes:redo).length)return
    if(back) {setRedo([...redo,strokes.at(-1)!]);change(strokes.slice(0,-1))}
    else {change([...strokes,redo.at(-1)!]);setRedo(redo.slice(0,-1))}
  }
  function start(e:PointerEvent<HTMLCanvasElement>) {
    if(busy || discard || active.current || !e.isPrimary || e.button!==0)return
    if(tool==='move'){
      if(e.pointerType==='touch')return
      const view=e.currentTarget.parentElement!
      e.currentTarget.setPointerCapture(e.pointerId)
      pan.current={id:e.pointerId,left:e.clientX+view.scrollLeft,top:e.clientY+view.scrollTop}
      return
    }
    if(tool==='text' && !text.trim()){textBox.current?.focus();setError('请先输入文字，再点画布放置。');return}
    if([...text].length>2000 && tool==='text'){setError('一处文字最多 2000 字。');return}
    const points=point(e.currentTarget,e.clientX,e.clientY)
    const scale=width/e.currentTarget.getBoundingClientRect().width
    const screen=tool==='text'?Math.max(12,size*3.6):tool==='eraser'||tool==='highlight'?size*3:Math.max(.8,size*.56)
    const weight=Math.min(256,Math.max(.25,Math.round(screen*scale*10)/10))
    const stroke:Stroke={tool,points,color:ink,size:weight}
    if(tool==='text')stroke.text=text
    else if(['line','arrow','rect','ellipse'].includes(tool))points.push(...points)
    active.current={id:e.pointerId,stroke}
    e.currentTarget.setPointerCapture(e.pointerId)
    paint(e.currentTarget,{...scene,strokes:[...strokes,stroke]},base)
  }
  function trace(e:PointerEvent<HTMLCanvasElement>,finish=false) {
    if(pan.current?.id===e.pointerId){
      e.currentTarget.parentElement!.scrollTo(pan.current.left-e.clientX,pan.current.top-e.clientY)
      if(finish)pan.current=null
      return
    }
    const current=active.current
    if(!current || current.id!==e.pointerId)return
    const s=current.stroke
    const [x,y]=point(e.currentTarget,e.clientX,e.clientY)
    const p=s.points
    if(['line','arrow','rect','ellipse'].includes(s.tool))s.points=[p[0],p[1],x,y]
    else if(s.tool!=='text' && (x!==p.at(-2)||y!==p.at(-1)))p.push(x,y)
    if(!finish){paint(e.currentTarget,{...scene,strokes:[...strokes,s]},base);return}
    active.current=null
    if(s.tool==='text')setText('')
    change([...strokes,s])
    setRedo([])
  }
  async function run(action:()=>Promise<void>) {
    if(pending.current || active.current)return
    setError('');setNotice('');setDiscard(false)
    pending.current=true;setBusy(true)
    try {await action()} catch(e){setError(message(e))}
    finally {pending.current=false;setBusy(false)}
  }
  function background(blob:Blob) {
    if(!emptyBoard || initial.prior)return
    void run(async()=>{
      const bg=await picture(blob)
      setBase(bg);setScene(sceneFor(bg));setRedo([])
    })
  }
  function copy() {
    void run(async()=>{
      if(!navigator.clipboard?.write || typeof ClipboardItem==='undefined')throw new Error('当前浏览器不能直接复制图片，请下载 PNG。')
      await navigator.clipboard.write([new ClipboardItem({'image/png':raster(seed)})])
      setNotice('已复制图片。')
    })
  }
  function save(target:Target,asNew=false,append=false) {
    void run(async()=>{
      if(text.trim())throw new Error('文字尚未放置，请先点画布放置或清空文字。')
      validate(scene)
      let update=!asNew && target.owner.kind!=='note'?initial.prior:undefined
      const slot=JSON.stringify(target.owner)
      async function verify(item?:Summary) {
        if(unavailable.current)throw new Error('原记录暂不可用。请先下载 PNG。')
        try {await props.verify?.(append,item)}catch(e){
          if(e instanceof ApiError && e.code==='drawing_conflict')setChanged(true)
          throw e
        }
      }
      await verify()
      const preview_base64=await binary(await raster(seed))
      await target.prepare?.()
      let result:Summary
      try {
        const sent=receipts.current.get(slot)
        if(sent)update=await recover(sent)
        const previous=submissions.current.get(slot)
        const raw=JSON.stringify(scene)
        const key=update?.id ?? (previous?.scene===raw?previous.id:crypto.randomUUID())
        submissions.current.set(slot,{id:key,scene:raw})
        const original_base64=!update && base?await binary(base.blob):undefined
        if(unavailable.current)throw new Error('原记录暂不可用，请先下载 PNG。')
        const body={owner:update?.owner ?? target.owner,base_revision:update?.revision ?? 0,scene,
          source:update?undefined:initial.source,original_base64,preview_base64}
        if(target.owner.kind!=='note')receipts.current.set(slot,{id:key,body,prior:update})
        result=await saveDrawing(key,body)
        receipts.current.delete(slot)
      } catch(e) {
        if(!uncertain(e) && e instanceof ApiError && e.status!==404)receipts.current.delete(slot)
        if(e instanceof ApiError && e.status===409){
          setConflict(target)
          submissions.current.delete(slot)
        }
        throw e
      }
      await verify(result)
      const url=await target.attach?.(result)
      saved(result,url)
    })
  }
  return <div className="art-studio" onKeyDown={e=>{
    if((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==='s'){
      e.preventDefault()
      if(owner && !emptyBoard && !discard && !busy && !changed && !conflict && !e.nativeEvent.isComposing && !e.repeat)save({owner})
      return
    }
    if(e.nativeEvent.isComposing || (e.target as Element).closest('input,textarea,select'))return
    if((e.ctrlKey || e.metaKey) && ['z','y'].includes(e.key.toLowerCase())){
      e.preventDefault();step(e.key.toLowerCase()==='z'&&!e.shiftKey)
    }
  }} onPaste={e=>{
    const file=e.clipboardData.files[0]
    if(file) {e.preventDefault();e.stopPropagation();background(file)}
  }}>
    <header className="art-row"><h2>{cut?'讲义截图 · 第 '+cut.source.page+' 页':'手绘画板'}</h2>
      <button type="button" className="learn-link" disabled={busy} onClick={()=>props.cancel.current()}>关闭画板</button></header>
    <fieldset disabled={busy || discard} className="art-tools">
      <div className="art-row">{(Object.keys(tools) as Tool[]).map(k=>{
        const [label,Icon]=tools[k]
        return <button key={k} type="button" aria-pressed={tool===k} onClick={()=>{
          if(k==='highlight')setInk(colors[4])
          else if(tool==='highlight')setInk(penColor)
          setTool(k)
        }}><Icon size={17}/>{label}</button>
      })}
      <button type="button" disabled={!strokes.length} onClick={()=>step(true)}><Undo2 size={16}/>撤销</button>
      <button type="button" disabled={!redo.length} onClick={()=>step(false)}><Redo2 size={16}/>重做</button></div>
      <div className="art-row">
        {colors.map(color=><button type="button" className="art-color" style={{color}} key={color} aria-label={'颜色 '+color}
          aria-pressed={ink===color} onClick={()=>setInk(color)}/>)}
        <input type="color" aria-label="自定颜色" value={ink} onChange={e=>setInk(e.target.value)}/>
        <label>粗细 <input type="range" min={1} max={36} value={size} onChange={e=>setSize(+e.target.value)}/>{size}</label>
        <span className="art-zoom">
          <button type="button" disabled={zoom<=.5} aria-label="缩小画布" onClick={()=>setZoom(zoom-.5)}>−</button>
          <button type="button" aria-label="还原画布" onClick={()=>setZoom(1)}>{zoom*100}%</button>
          <button type="button" disabled={zoom>=4} aria-label="放大画布" onClick={()=>setZoom(zoom+.5)}>＋</button>
        </span>
        {emptyBoard && !initial.prior && <label className="art-file">导入底图<input type="file" aria-label="导入底图"
          accept="image/png,image/jpeg,image/webp" onChange={e=>{const f=e.target.files?.[0];if(f)background(f);e.target.value=''}}/></label>}
      </div>
      {(tool==='text' || !!text) && <input type="text" ref={textBox} aria-label="画板文字" placeholder="写好文字，点画布放置" value={text} onChange={e=>setText(e.target.value)}/>}
    </fieldset>
    <div className="art-sheet" role="region" tabIndex={0} aria-label="画布区域" onDragOver={e=>e.preventDefault()}
      onDrop={e=>{e.preventDefault();const f=e.dataTransfer.files[0];if(f)background(f)}}>
      <canvas ref={canvas} width={width} height={height} aria-label="画板" style={{width:zoom*100+'%',touchAction:tool==='move'?'auto':'none',cursor:tool==='move'?'grab':'crosshair'}}
        onPointerDown={start} onPointerMove={e=>trace(e)} onPointerUp={e=>trace(e,true)}
        onPointerCancel={e=>{active.current=null;pan.current=null;paint(e.currentTarget,scene,base)}}/>
    </div>
    <footer>
      {props.unavailable && <p role="alert">原记录暂不可用，画稿仍保留在此窗口。请先下载 PNG。</p>}
      {error && <p role="alert">{error} 草稿仍在画板中。</p>}
      {notice && <p role="status">{notice}</p>}
      {discard && <div className="art-row"><span>未保存的画稿将丢失。</span>
        <button type="button" className="secondary" autoFocus onClick={()=>setDiscard(false)}>继续绘制</button>
        <button type="button" className="learn-link" onClick={close}>放弃画稿</button></div>}
      <div className="art-save" hidden={discard}>
        <div className="art-row">
          <small>{width} × {height} · {strokes.length} 笔</small>
          <button type="button" className="learn-link" disabled={busy} onClick={copy}><Copy size={15}/>复制图片</button>
          <button type="button" className="learn-link" disabled={busy} onClick={()=>run(async()=>download(await raster(seed),'画稿.png'))}><Download size={15}/>下载 PNG</button>
          {owner && <button type="button" className="primary" disabled={busy || emptyBoard || !!conflict || changed || props.unavailable} onClick={()=>save({owner})}>{busy?'正在保存…':'保存画稿'}</button>}
          {owner && changed && <button type="button" className="secondary" disabled={busy || props.unavailable} onClick={()=>save({owner},true,true)}>另插为新块</button>}
          {conflict && !changed && <button type="button" className="secondary" disabled={busy || props.unavailable} onClick={()=>save(conflict,true)}>另存为新画稿</button>}
        </div>
        {!owner && material && cut && <Destination material={material} source={cut.source} example={props.example} disabled={busy || !!conflict || !!props.unavailable} save={save}/>}
      </div>
    </footer>
  </div>
}
