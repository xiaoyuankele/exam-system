import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState,
  type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { Palette } from 'lucide-react'
import { getDrawing, listDrawings, removeDrawing, type Owner, type Summary } from '../api/artworks'
import { useTrashChanges } from '../trash/lifecycle'
import { errorMessage, useRead } from '../useRead'
import type { BoardProps } from './Board'
import './drawings.css'

const Board=lazy(()=>import('./Board'))
type Active={token:symbol,props:BoardProps,detached?:boolean}
const Manager=createContext<Dispatch<SetStateAction<Active|undefined>>>(()=>{})

// A host can vanish during a background read, a recycle operation or a
// network failure. The editable scene must outlive that particular row.
export function BoardHost({children}:{children:ReactNode}) {
  const [active,setActive]=useState<Active>()
  return <Manager.Provider value={setActive}>
    {children}
    {active && <Suspense fallback={<p role="status">正在打开画板…</p>}>
      <Board {...active.props} unavailable={active.detached || active.props.unavailable} close={()=>{
        setActive(undefined)
        if(!active.detached)active.props.close()
      }} saved={(item,link)=>{
        setActive(undefined)
        if(!active.detached)active.props.saved(item,link)
      }}/>
    </Suspense>}
  </Manager.Provider>
}
export function OpenBoard(props:BoardProps) {
  const setActive=useContext(Manager)
  const token=useRef(Symbol()).current
  useLayoutEffect(()=>{setActive({token,props})},[props,token,setActive])
  useLayoutEffect(()=>()=>setActive(current=>current?.token===token?{...current,detached:true}:current),[token,setActive])
  return null
}
function useUpdates(refresh:()=>void) {
  useEffect(()=>{
    window.addEventListener('focus',refresh)
    window.addEventListener('artwork-saved',refresh)
    return ()=>{window.removeEventListener('focus',refresh);window.removeEventListener('artwork-saved',refresh)}
  },[refresh])
  useTrashChanges(()=>refresh())
}
export function Preview({item,label}:{item:Summary,label?:string}) {
  return <figure className="art-preview">
    <a href={item.preview_url} target="_blank" rel="noreferrer">
      <img loading="lazy" key={item.revision} src={item.preview_url} alt={label||'画稿预览'}/>
    </a>
    {label && <figcaption>{label}</figcaption>}
    <div className="art-links">
      <a href={item.preview_url} download="画稿.png">下载画稿</a>
      {item.original_url && <a href={item.original_url} target="_blank" rel="noreferrer">查看原图</a>}
      {item.source && (item.source_url?<a href={item.source_url} target="_blank" rel="noreferrer">回到第 {item.source.page} 页</a>
        :<small>第 {item.source.page} 页 · 原资料暂不可用</small>)}
    </div>
  </figure>
}
export function NoteDrawing({mid,note,asset,label}:{mid:string,note:string,asset:string,label?:string}) {
  const {state,retry,refresh}=useRead(useCallback((signal:AbortSignal)=>
    getDrawing(asset,{kind:'note',id:note,material_id:mid},signal),[asset,note,mid]))
  useUpdates(refresh)
  if(state.status==='error')return <p role="alert">{errorMessage(state.error)} <button onClick={retry}>重新读取画稿</button></p>
  return state.status==='ready' && state.data.id===asset?<Preview item={state.data} label={label}/>:<small>正在读取画稿…</small>
}

export function Gallery({owner,image,expanded=true}:{owner:Owner,image?:string,expanded?:boolean}) {
  const [open,setOpen]=useState(expanded)
  const {kind,id,question_id}=owner
  return <section className="art-gallery" aria-label="画稿与标注">
    <button className="learn-link" type="button" aria-expanded={open} onClick={()=>setOpen(!open)}><Palette size={16}/>画稿与标注</button>
    {open && <Group key={JSON.stringify([kind,id,question_id])} owner={owner} image={image}/>}
  </section>
}

function Group({owner,image}:{owner:Owner,image?:string}) {
  const {kind,id,question_id}=owner
  const {state,refresh,retry}=useRead(useCallback((signal:AbortSignal)=>listDrawings({kind,id,question_id},signal),[kind,id,question_id]))
  useUpdates(refresh)
  const [editor,setEditor]=useState<{asset?:string,image?:string}>()
  const [removing,setRemoving]=useState<Summary>()
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  async function remove() {
    if(!removing || busy)return
    setBusy(true);setError('')
    try {await removeDrawing(removing)}
    catch(e){setError(errorMessage(e))}
    finally {setBusy(false);setRemoving(undefined);refresh()}
  }
  return <>
    <div className="art-links">
      <button type="button" className="secondary" disabled={busy || state.status!=='ready'} onClick={()=>setEditor({})}>新建画稿</button>
      {image && <button type="button" className="secondary" onClick={()=>setEditor({image})}>标注原图</button>}
    </div>
    {error && <p role="alert">{error}</p>}
    {state.status==='error' && <p role="alert">{errorMessage(state.error)} <button type="button" onClick={retry}>重读画稿</button></p>}
    {state.status==='ready' && state.data.map(item=><div className="art-item" key={item.id}>
      <Preview item={item}/>
      <div className="art-links">
        <button type="button" className="secondary" disabled={busy} onClick={()=>setEditor({asset:item.id})}>编辑画稿</button>
        {removing?.id===item.id?<><span>移除后无法恢复。</span>
          <button type="button" className="learn-link" disabled={busy} onClick={()=>setRemoving(undefined)}>取消</button>
          <button type="button" className="learn-link" disabled={busy} onClick={remove}>确认移除画稿</button></>:
          <button type="button" className="learn-link" disabled={busy} onClick={()=>setRemoving(item)}>移除画稿</button>}
      </div>
    </div>)}
    {editor && <OpenBoard owner={owner} {...editor} close={()=>setEditor(undefined)} saved={()=>{
      setEditor(undefined);setRemoving(undefined);setError('');refresh()
    }}/>}
  </>
}
