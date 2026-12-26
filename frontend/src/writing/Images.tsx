import { useEffect, useRef, useState } from 'react'
import { uploadImage } from '../api/courseNotes'
import { cleanupMedia, encodeMedia, forgetMedia, keepMedia, loadMedia, temporaryMedia } from '../capture/media'
import { errorMessage } from '../useRead'

export type Slot={id:string,offset:number,raw:string,start?:number}
type Pending={id:string,mediaId:string,slot:Slot,name:string,error?:string}
const types=['image/png','image/jpeg','image/webp']

export const imagePrefix=(mid:string,note:string)=>'exam.note-image:'+encodeURIComponent(mid)+':'+note+':'
export function awaitingImages(mid:string,note:string) {
  try {return Object.keys(sessionStorage).some(key=>key.startsWith(imagePrefix(mid,note)))}
  catch {return false}
}

function restore(prefix:string):Pending[] {
  try { return Object.keys(sessionStorage).filter(k=>k.startsWith(prefix)).map(k=>
    JSON.parse(sessionStorage.getItem(k)!)) }
  catch {return []}
}

export function useImages(mid:string,note:string,insert:(asset:string,slot:Slot,blockId:string)=>void) {
  const prefix=imagePrefix(mid,note)
  const [items,setItems]=useState<Pending[]>(()=>restore(prefix))
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [temporary,setTemporary]=useState(false)
  const active=useRef(false)
  const mounted=useRef(true)
  useEffect(()=>{
    mounted.current=true
    void cleanupMedia()
    return ()=>{mounted.current=false}
  },[])
  useEffect(()=>{
    if (!busy && (!temporary || !items.length)) return
    function warn(e:BeforeUnloadEvent) {e.preventDefault();e.returnValue=true}
    window.addEventListener('beforeunload',warn)
    return ()=>window.removeEventListener('beforeunload',warn)
  },[busy,temporary,items.length])

  function remove(item:Pending) {
    try { sessionStorage.removeItem(prefix+item.id) } catch { /* Nothing persisted. */ }
    void forgetMedia(item.mediaId)
    setItems(old=>old.filter(row=>row.id!==item.id))
  }
  async function send(item:Pending,file?:Blob) {
    try {
      if (file) {
        await keepMedia(item.mediaId,file)
        try { sessionStorage.setItem(prefix+item.id,JSON.stringify(item)) }
        catch {setTemporary(true)}
        if (temporaryMedia(item.mediaId)) setTemporary(true)
      }
      if (!mounted.current) return
      const raw=file ?? await loadMedia(item.mediaId)
      if (!raw) throw new Error()
      const {data_base64}=await encodeMedia(raw)
      const result=await uploadImage(mid,note,{id:item.id,data_base64})
      if (!mounted.current) return
      insert(result.id,item.slot,item.id)
      remove(item)
    } catch (e) {
      setItems(old=>old.map(i=>i.id===item.id?{...i,error:errorMessage(e)}:i))
    }
  }
  async function add(files:File[],slot:Slot) {
    if(active.current || !files.length) return
    const accepted=files.filter(file=>types.includes(file.type) && file.size>0 && file.size<=15*1024**2)
    setError(accepted.length<files.length?'未插入不支持的文件。请选择不超过 15 MiB 的 JPEG、PNG 或 WebP 图片。':'')
    active.current=true
    setBusy(true)
    let anchor=slot
    for (const f of accepted) {
      const id=crypto.randomUUID()
      const item={id,mediaId:Date.now()+'-'+id,slot:anchor,name:f.name}
      setItems(old=>[...old,item])
      await send(item,f)
      anchor={id,offset:0,raw:''}
    }
    active.current=false
    setBusy(false)
  }
  async function retry(item:Pending) {
    if(active.current) return
    active.current=true
    setBusy(true)
    await send(item)
    active.current=false
    setBusy(false)
  }
  return {busy,add,hasPending:!!items.length,progress:<>
    {error && <p role="alert">{error}</p>}
    {!!items.length && <div className="write-uploads">
      {temporary && <small>图片仅当前页面可用，离开前请先完成上传。</small>}
      {items.map(item=><div key={item.id}>
        <span>{item.name} · {item.error || (busy?'正在插入…':'待上传')}</span>
        {!busy && <>
          <button type="button" onClick={()=>retry(item)}>重试上传</button>
          <button type="button" onClick={()=>remove(item)}>放弃上传</button>
        </>}
      </div>)}
    </div>}
  </>}
}
