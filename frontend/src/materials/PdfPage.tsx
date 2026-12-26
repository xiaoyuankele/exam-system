import { useEffect, useRef, useState } from 'react'
import Crop from '../art/Crop'
import { Scan } from 'lucide-react'
import { OpenBoard } from '../art/Drawings'
import type { MaterialInfo } from '../api'
import type { Cut } from '../art/paint'
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist'
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

GlobalWorkerOptions.workerSrc = worker
const resources = import.meta.env.DEV ? '/node_modules/pdfjs-dist/' : '/pdfjs/'

export default function PdfPage({ url, page, zoom, material, finish, example }: {
  url:string, page:number, zoom:number, material:MaterialInfo, finish?:(c:Cut)=>void, example?:string
}) {
  const container = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [pdf, setPdf] = useState<PDFDocumentProxy>()
  const [width, setWidth] = useState(0)
  const [error, setError] = useState(false)
  const [rendered, setRendered] = useState('')
  const [reload, setReload] = useState(0)
  const [selecting,setSelecting]=useState('')
  const [cut,setCut]=useState<Cut>()
  const [link,setLink]=useState('')
  const key=[page,zoom,width,reload].join(':')
  const ready=!error && rendered===key
  const picking=ready && selecting===key

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)))
    observer.observe(container.current!)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    let active = true
    setError(false)
    setPdf(undefined)
    const request = getDocument({
      url, cMapUrl: resources + 'cmaps/', cMapPacked: true, standardFontDataUrl: resources + 'standard_fonts/',
      wasmUrl: resources + 'wasm/', iccUrl: resources + 'iccs/', isEvalSupported: false,
    })
    request.promise.then(document => { if (active) setPdf(document) }, () => { if (active) setError(true) })
    return () => {
      active = false
      void request.destroy()
    }
  }, [url, reload])

  useEffect(() => {
    if (!pdf || !width || !canvas.current) return
    const surface = canvas.current
    let active = true
    let render: RenderTask | undefined
    setError(false)
    async function paint(document: PDFDocumentProxy) {
      const sheet = await document.getPage(page)
      if (!active) return
      const scale = width * zoom / sheet.getViewport({ scale: 1 }).width
      const view = sheet.getViewport({ scale })
      const ratio = Math.min(window.devicePixelRatio || 1, 2.5, Math.sqrt(12000000 / (view.width * view.height)))
      surface.width = Math.ceil(view.width * ratio)
      surface.height = Math.ceil(view.height * ratio)
      surface.style.width = view.width + 'px'
      render = sheet.render({ canvas: surface, viewport: view, transform: [ratio, 0, 0, ratio, 0, 0] })
      await render.promise
      if (active) setRendered(key)
    }
    void paint(pdf).catch(() => { if (active) setError(true) })
    return () => {
      active = false
      render?.cancel()
    }
  }, [page, pdf, width, zoom,key])

  useEffect(() => { container.current?.scrollTo(0, 0);setLink('') }, [page])
  useEffect(()=>{setSelecting('')},[key])

  return <>
    <div className="art-crop-actions">
      <button type="button" className="learn-link" disabled={!ready} aria-pressed={picking}
        onClick={()=>{setLink('');setSelecting(picking?'':key)}}><Scan size={16}/>{picking?'取消框选':'截取本页'}</button>
      {picking && <small>拖动框选，或按 Enter 截取阅读区。</small>}
      {link && <a href={link} target="_blank" rel="noreferrer">查看已保存的截图 ↗</a>}
    </div>
    <div className="pdf-scroll" ref={container} role="region" tabIndex={0} aria-label="PDF 原页阅读区">
    {error ? <div role="alert" className="reader-message">这一页未能显示，可打开原件查看。
      <button className="secondary" onClick={() => setReload(value => value + 1)}>重试渲染</button></div>
      : !ready && <p role="status">正在排版第 {page} 页…</p>}
      <div className="art-paper">
        <canvas aria-label={'PDF 第 ' + page + ' 页'} ref={canvas} hidden={!ready}/>
        {picking && <Crop surface={canvas} page={page} mid={material.id}
          close={()=>setSelecting('')} finish={value=>{setSelecting('');(finish ?? setCut)(value)}}/>}
      </div>
    </div>
    {cut && <OpenBoard cut={cut} material={material} example={example} close={()=>setCut(undefined)}
      saved={(item,url)=>{setCut(undefined);setLink(url||'')
        window.dispatchEvent(new CustomEvent('artwork-saved',{detail:item.owner}))}}/>}
  </>
}
