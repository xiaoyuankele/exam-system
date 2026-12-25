import { useEffect, useRef, useState } from 'react'
import { QrCode } from 'lucide-react'
import { endTransfer, listSheets, startTransfer, type Batch, type Sheet, type Transfer } from '../api/scratch'
import { errorMessage } from '../useRead'
import { title } from './fields'

// Only the listing API is used on the computer. Never follow the phone upload URL.
async function readDay(day:string,signal?:AbortSignal) {
  const result:Sheet[]=[]
  do {
    const params=new URLSearchParams({start:day,end:day,offset:String(result.length),limit:'100'})
    const rows=await listSheets(params,signal)
    result.push(...rows.items)
    if (!rows.items.length || result.length>=rows.total) return result
  } while (true)
}

type Session = { info:Transfer, batch:Batch, before:Set<string> }

export function PhoneTransfer({batch,disabled,refresh,open,extract}: {
  batch:Batch, disabled:boolean, refresh:()=>void, open:(id:string)=>void, extract:(sheets:Sheet[])=>void
}) {
  const [session,setSession]=useState<Session>()
  const [received,setReceived]=useState<Sheet[]>([])
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [pollError,setPollError]=useState('')
  const current=useRef<Session | undefined>(undefined)
  const order=useRef(0)
  const onRefresh=useRef(refresh)
  onRefresh.current=refresh

  useEffect(()=>{
    function leave() {
      order.current++
      const id=current.current?.info.id
      current.current=undefined
      if (id) void endTransfer(id).catch(()=>{})
      setSession(undefined)
      setBusy(false)
    }
    window.addEventListener('pagehide',leave)
    return ()=>{window.removeEventListener('pagehide',leave);leave()}
  },[])

  useEffect(()=>{
    if (!session) return
    const controller=new AbortController()
    const {signal}=controller
    let timer:number
    let last=''
    async function poll(active:Session) {
      try {
        const rows=await readDay(active.batch.day,signal)
        if (signal.aborted || current.current!==active) return
        const added=rows.filter(item=>!active.before.has(item.id))
        const stamp=added.map(item=>item.id+'@'+item.revision).join(',')
        if (stamp!==last) {
          setReceived(added)
          onRefresh.current()
          last=stamp
        }
        setPollError('')
      } catch {
        if (!signal.aborted) setPollError('暂时无法核对新照片，正在重试。')
      }
      if (!signal.aborted) timer=window.setTimeout(()=>poll(active),2200)
    }
    void poll(session)
    const expiry=window.setTimeout(()=>{
      if (current.current!==session) return
      current.current=undefined
      setSession(undefined)
      setNotice('二维码已过期，已收录的照片仍可回看。')
      onRefresh.current()
    },Math.max(0,Date.parse(session.info.expires_at)-Date.now()))
    return ()=>{controller.abort();clearTimeout(timer);clearTimeout(expiry)}
  },[session])

  async function start() {
    if (busy || !batch.day) return
    const serial=++order.current
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const rows=await readDay(batch.day)
      if (serial!==order.current) return
      const info=await startTransfer(batch)
      if (serial!==order.current) {
        await endTransfer(info.id)
        return
      }
      const next={info,batch,before:new Set(rows.map(s=>s.id))}
      current.current=next
      setReceived([])
      setSession(next)
      onRefresh.current()
    } catch (e) {
      if (serial===order.current) setError(errorMessage(e))
    } finally { if (serial===order.current) setBusy(false) }
  }

  async function close() {
    if (!session || busy) return
    setBusy(true)
    setError('')
    try {
      await endTransfer(session.info.id)
      if (current.current===session) {
        current.current=undefined
        setSession(undefined)
        setNotice('传图已关闭。')
        onRefresh.current()
      }
    } catch (e) {setError(errorMessage(e))}
    finally {setBusy(false)}
  }

  return <div className="scratch-phone">
    {!session && <button className="secondary" onClick={start} disabled={busy || disabled || !batch.day}>
      <QrCode size={17}/>{busy?'正在开启…':'扫码传图'}</button>}
    {session && <section aria-label="手机传图" className="scratch-qr">
      <img alt="演草纸传图二维码" src={session.info.qr_url}/>
      <div>
        <h3>手机扫码上传</h3>
        <p>仅在可信的同一局域网使用，手机只能上传。{new Date(session.info.expires_at).toLocaleTimeString('zh-CN')} 失效。</p>
        <p>本码收录到　{[session.batch.day,session.batch.topic,session.batch.module,...session.batch.tags].filter(Boolean).join(' · ')}</p>
        <small>调整日期或主题后请更换二维码。同日重复照片不会新增。</small>
        <div className="learn-actions">
          <button className="secondary" disabled={busy} onClick={close}>关闭传图</button>
          <button className="learn-link" disabled={busy || disabled || !batch.day} onClick={start}>更换二维码</button>
        </div>
        {pollError && <p role="alert">{pollError}</p>}
      </div>
    </section>}
    {notice && <small role="status">{notice}</small>}
    {error && <p role="alert">{error} 可直接选择图片收录。</p>}
    {!!received.length && <div className="scratch-received">
      <strong>开启后当日新增 {received.length} 张</strong>
      {received.map((item,i)=><button key={item.id} className="learn-link" onClick={()=>open(item.id)}>
        第 {i+1} 张 · {title(item)}</button>)}
      <button className="secondary" disabled={disabled} onClick={()=>extract(received)}>连续提取新照片</button>
    </div>}
  </div>
}
