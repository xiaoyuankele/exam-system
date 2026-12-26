import { lazy, Suspense } from 'react'
import { imageUrl, type Block, type Source } from '../api/courseNotes'
import { refKey, sourceUrl, kinds } from '../materials/notes/notes'
import { sheetImage } from '../materials/notes/exportNote'
import Table from './Table'
import { Scroll } from './Scroll'
import { NoteDrawing } from '../art/Drawings'
import './writing.css'

export const Markdown=lazy(()=>import('./Markdown'))
const Flow=lazy(()=>import('./Flow'))
const Formula=lazy(()=>import('./MathBox').then(m=>({default:m.Formula})))
export type Owner={mid:string,id:string,refs:Source[]}

export function BlockView({block:b,owner,change}:{block:Block,owner:Owner,change?:(text:string)=>void}) {
  const ref=b.ref && owner.refs.find(r=>refKey(r)===refKey(b.ref!))
  const url=ref && sourceUrl(ref)
  if(b.kind==='drawing' && b.asset_id) return <NoteDrawing mid={owner.mid} note={owner.id} asset={b.asset_id} label={change?undefined:b.text}/>
  if (b.kind==='image' && b.asset_id) {
    const src=imageUrl(owner.mid,owner.id,b.asset_id)
    return <figure><a className="original-image" href={src} target="_blank" rel="noreferrer">
      <img src={src} alt={b.text || '笔记图片'}/><span>查看原图 ↗</span></a>
      {!change && b.text && <figcaption>{b.text}</figcaption>}</figure>
  }
  if(b.kind==='reference') return <div className="write-reference">
    {ref && <small>{kinds[ref.kind]}</small>}
    {ref && url ? <>
      <a href={url} target="_blank" rel="noreferrer">{ref.label}</a>
      {ref.kind==='scratch' && <a className="original-image" href={sheetImage(ref.id)} target="_blank" rel="noreferrer">
        <img src={sheetImage(ref.id)} alt={'演草纸原图 · '+ref.label}/><span>查看原图 ↗</span></a>}
    </> : <strong>{ref?.label} · 来源已失效</strong>}
    {!change && b.text && <p>{b.text}</p>}
  </div>
  return <Suspense fallback={<small>正在排版…</small>}>
    {b.kind==='plain' ? <p className="write-original">{b.text}</p>
      : b.kind==='markdown' ? <Scroll label="Markdown 预览"><Markdown text={b.text}/></Scroll>
      : b.kind==='formula' ? <Scroll label="公式预览"><Formula text={b.text}/></Scroll>
      : b.kind==='table' ? <Table text={b.text} change={change}/>
      : <Flow text={b.text} change={change}/>}
  </Suspense>
}

export function DocumentView({blocks,owner}:{blocks:Block[],owner:Owner}) {
  return <div className="write-document">{blocks.map(b=><section key={b.id}>
    <BlockView owner={owner} block={b}/>
  </section>)}</div>
}
