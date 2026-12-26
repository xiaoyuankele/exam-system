import { lazy, Suspense, useRef, useState, type RefObject } from 'react'
import { ArrowDown, ArrowUp, Copy, GripVertical, PencilLine, Plus, Trash2 } from 'lucide-react'
import { imageUrl, type Block, type Source } from '../api/courseNotes'
import type { MaterialInfo } from '../api'
import { OpenBoard } from '../art/Drawings'
import type { useWriter } from '../materials/notes/useWriter'
import { identity, makeBlock, refKey, type Content } from '../materials/notes/notes'
import { SourcePicker } from '../materials/notes/Sources'
import { BlockView, DocumentView } from './BlockView'
import { blankTable } from './Table'
import { useImages, type Slot } from './Images'

const MathBox=lazy(()=>import('./MathBox'))
const PdfPicker=lazy(()=>import('../art/PdfPicker'))
const flow='读题 --> 判断条件\n判断条件 -->|是| 代入\n判断条件 -->|否| 重新列式'
const marks={标题:['## ',''],加粗:['**','**'],斜体:['*','*'],列表:['- ',''],引用:['> ','']}
const names={plain:'文本',markdown:'Markdown',formula:'独立公式',table:'表格',image:'图片',flow:'流程图',
  drawing:'手绘画板',pdf:'讲义截图',scratch:'演草纸',knowledge:'知识考点'}
type Command=keyof typeof names
type Edit=(patch:Partial<Content>|((v:Content)=>Partial<Content>))=>void
const textBlock=(b:Block)=>b.kind==='plain'||b.kind==='markdown'
const labels={plain:'文本原稿',markdown:'Markdown 源码',formula:'LaTeX 原稿',image:'图片说明',drawing:'画稿说明',reference:'引用旁注'}
const blank:Slot={id:'',offset:-1,raw:''}

// Only the block that contains the caret is split. Everything else retains its ID.
function place(v:Content,slot:Slot,add:Block[]) {
  const list=v.blocks.length?[...v.blocks]:v.summary?[makeBlock('plain',v.summary)]:[]
  const index=slot.id?list.findIndex(b=>b.id===slot.id):list.length-1
  const b=list[index]
  if(!b) return [...list,...add]
  if(textBlock(b) && b.text===slot.raw && slot.offset>=0) {
    const before=b.text.slice(0,slot.offset)
    const after=b.text.slice(slot.offset)
    const parts=[...add]
    if(before) parts.unshift({...b,text:before})
    if(after) parts.push({...b,id:before?crypto.randomUUID():b.id,text:after})
    list.splice(index,1,...parts)
  } else list.splice(index+1,0,...add)
  return list
}

interface Props {material:MaterialInfo,id:string,value:Content,edit:Edit,summary:RefObject<HTMLTextAreaElement|null>,studio:ReturnType<typeof useWriter>['studio']}

export default function Composer({material,id,value,edit,summary,studio}:Props) {
  const mid=material.id
  const {drawing,draw:setDrawing}=studio
  const [pdf,setPdf]=useState(false)
  const {blocks,refs}=value
  const owner={mid,id,refs}
  const [menu,setMenu]=useState(false)
  const [slash,setSlash]=useState<{key:string,text:string}>()
  const [preview,setPreview]=useState(false)
  const [active,setActive]=useState('')
  const [remove,setRemove]=useState('')
  const [embed,setEmbed]=useState<'scratch'|'knowledge'>()
  const [math,setMath]=useState<'inline'|'block'|'replace'|'symbols'>()
  const file=useRef<HTMLInputElement>(null)
  const cursor=useRef({...blank})
  const drag=useRef('')
  const insertion=useRef<Slot>(blank)
  const selected=blocks.find(b=>b.id===active)
  const [selection,setSelection]=useState('')
  const images=useImages(mid,id,(asset,where,key)=>{
    const b={...makeBlock('image'),id:key,asset_id:asset}
    edit(v=>({blocks:place(v,where,[b])}))
    activate(key)
  })

  function activate(key:string,at?:number) {
    setRemove('')
    setSlash(undefined)
    setMenu(false)
    setSelection('')
    setActive(key)
    cursor.current={...blank,id:key}
    requestAnimationFrame(()=>{
      const node=document.getElementById('block-'+key)
      const target=node?.querySelector<HTMLTextAreaElement>('textarea')
      if (target) {
        target.focus({preventScroll:true})
        if(at!==undefined) target.setSelectionRange(at,at)
      }
      if(node && (node.getBoundingClientRect().top<60 || node.getBoundingClientRect().top>innerHeight*.75))
        node.scrollIntoView({block:'center'})
    })
  }
  function update(key:string,text:string) {
    if(!key) edit({summary:text})
    else edit(v=>({blocks:v.blocks.map(b=>b.id===key?{...b,text}:b)}))
  }
  function remember(el:HTMLTextAreaElement,key:string) {
    cursor.current={id:key,offset:el.selectionEnd,start:el.selectionStart,raw:el.value}
    setSelection(el.value.slice(el.selectionStart,el.selectionEnd))
    setActive(key)
  }
  function bindings(key:string) {
    return {
      onFocus:(e:React.FocusEvent<HTMLTextAreaElement>)=>remember(e.currentTarget,key),
      onSelect:(e:React.SyntheticEvent<HTMLTextAreaElement>)=>{
        const el=e.currentTarget
        if(slash?.key===key && el.value===slash.text) return
        if(cursor.current.raw!==el.value || cursor.current.offset!==el.selectionEnd || cursor.current.start!==el.selectionStart) remember(el,key)
      },
      onBlur:(e:React.FocusEvent<HTMLTextAreaElement>)=>{
        if (!slash) remember(e.currentTarget,key)
      },
      onChange:(e:React.ChangeEvent<HTMLTextAreaElement>)=>{
        const el=e.currentTarget
        const pos=el.selectionStart
        const native=e.nativeEvent as InputEvent
        const command=!native.isComposing && native.data==='/' && /(^|\n)[ \t]*\/$/.test(el.value.slice(0,pos)) &&
          (!el.value[pos] || el.value[pos]==='\n')
        setMenu(command)
        // The transient slash stays in the textarea only. Typing on commits
        // the literal slash, while choosing a tool consumes the command.
        if(command) {
          setSlash({key,text:el.value})
          cursor.current={id:key,start:pos-1,offset:pos-1,raw:el.value.slice(0,pos-1)+el.value.slice(pos)}
          setSelection('')
          return
        }
        setSlash(undefined)
        remember(el,key)
        update(key,el.value)
      },
    }
  }
  function applyText(prefix:string,suffix='',inline=false,style=false) {
    const where=cursor.current
    const current=blocks.find(b=>b.id===where.id)
    const raw=current?.text ?? value.summary
    const at=where.raw===raw && where.offset>=0?where.offset:raw.length
    const start=where.raw===raw ? where.start ?? at : at
    const before=raw.slice(0,start)
    const toMarkdown=inline && (!current || current.kind==='plain')
    const literal=(s:string)=>toMarkdown?s.replace(/([\\*_`$#\[\]~>])/g,'\\$1'):s
    const next=literal(before)+prefix+(style?raw.slice(start,at):'')+suffix
    const text=next+literal(raw.slice(at))
    if(inline && (!current || current.kind==='plain')) {
      const b=current?{...current,kind:'markdown' as const,text}:makeBlock('markdown',text)
      edit({blocks:current?blocks.map(t=>t===current?b:t):[b]})
      activate(b.id,next.length)
    } else {
      update(current?.id || '',text)
      if(current) activate(current.id,next.length)
      else requestAnimationFrame(()=>{
        summary.current?.focus()
        summary.current?.setSelectionRange(next.length,next.length)
      })
    }
  }
  function add(entries:Block[],sources:Source[]=[]) {
    const slot=insertion.current
    edit(v=>({blocks:place(v,slot,entries),
      refs:[...v.refs,...sources.filter(s=>!v.refs.some(r=>refKey(r)===refKey(s)))]}))
    activate(entries[0].id)
  }
  function command(name:Command) {
    insertion.current={...cursor.current}
    setSlash(undefined)
    setMenu(false)
    if(name==='image') file.current?.click()
    else if(name==='drawing') setDrawing({})
    else if(name==='pdf') setPdf(true)
    else if(name==='scratch'||name==='knowledge') setEmbed(name)
    else if(name==='formula') setMath('block')
    else add([makeBlock(name,name==='table'?blankTable:name==='flow'?flow:'')])
  }
  function move(key:string,to:number) {
    const next=[...blocks]
    const index=next.findIndex(b=>b.id===key)
    if(index<0 || to<0 || to>=next.length || index===to) return
    next.splice(to,0,next.splice(index,1)[0])
    edit({blocks:next})
    activate(key)
  }
  function selectMath(type:'symbols'|'inline'|'replace') {
    setSlash(undefined)
    setMenu(false)
    setMath(type)
  }
  function upload(files:File[],slot:Slot) {
    setSlash(undefined)
    setMenu(false)
    setPreview(false)
    void images.add(files,slot)
  }
  return <div className="composer"
    onKeyDown={e=>{if(e.key==='Escape' && !e.nativeEvent.isComposing){setMenu(false);setSlash(undefined)}}}
    onPaste={e=>{
      if((e.target as HTMLElement).closest('dialog'))return
      const files=Array.from(e.clipboardData.files)
      if(files.length){e.preventDefault();upload(files,{...cursor.current})}
    }}
    onDragOver={e=>{if(e.dataTransfer.types.includes('Files') || drag.current)e.preventDefault()}}
    onDrop={e=>{
      const files=Array.from(e.dataTransfer.files)
      if(files.length) {
        e.preventDefault()
        const target=(e.target as HTMLElement).closest<HTMLElement>('[data-block]')
        upload(files,target?{...blank,id:target.dataset.block!}:{...cursor.current})
      }
    }}>
    <div className="write-toolbar">
      <strong>总结正文</strong>
      {!preview && <>
        <button type="button" aria-expanded={menu} onClick={()=>{setMenu(!menu);setSlash(undefined)}}><Plus size={15}/>插入内容</button>
        {(!blocks.length || (selected && textBlock(selected))) && <>
          <button type="button" onClick={()=>selectMath('symbols')}>符号与公式</button>
          <button type="button" onClick={()=>selectMath('inline')}>行内公式</button>
        </>}
      </>}
      {!!blocks.length && <button type="button" onClick={()=>{setMenu(false);setPreview(!preview)}}>{preview?'继续编辑':'预览全文'}</button>}
    </div>
    <input hidden type="file" multiple ref={file} aria-label="选择笔记图片" accept="image/png,image/jpeg,image/webp"
      onChange={e=>{upload(Array.from(e.target.files ?? []),insertion.current);e.target.value=''}}/>
    {menu && <div className="write-menu" role="group" aria-label="插入内容">
      {(Object.keys(names) as Command[]).map(k=>k==='pdf' && material.kind!=='pdf'?null:<button key={k} type="button" onClick={()=>command(k)}>{names[k]}</button>)}
      <small>插在光标处或当前段之后。可直接粘贴或拖入图片。</small>
    </div>}
    {images.progress}
    {!blocks.length ? <div className="lesson-summary">
      <textarea aria-label="总结正文" ref={summary} rows={10} placeholder="这节课最值得留下的是什么？空行输入 / 可插入图文。"
        value={slash?.key===''?slash.text:value.summary} {...bindings('')}/>
    </div> : preview ? <DocumentView blocks={blocks} owner={owner}/> :
      blocks.map((b,index)=><section key={b.id} id={'block-'+b.id} data-block={b.id} className={'write-block'+(active===b.id?' active':'')}
        aria-label={'第 '+(index+1)+' 块'}
        onKeyDown={e=>{
          if(!e.altKey || e.nativeEvent.isComposing || !['ArrowUp','ArrowDown'].includes(e.key))return
          e.preventDefault()
          move(b.id,index+(e.key==='ArrowDown'?1:-1))
        }}
        onDragOver={e=>{if(drag.current){e.preventDefault();e.currentTarget.classList.add('drag-over')}}}
        onDragLeave={e=>e.currentTarget.classList.remove('drag-over')}
        onDrop={e=>{
          e.currentTarget.classList.remove('drag-over')
          if(!drag.current)return
          e.preventDefault()
          move(drag.current,index);drag.current=''
        }}>
        {(b.kind==='image'||b.kind==='drawing') && <button className="learn-link" type="button" onClick={()=>setDrawing({block:b})}>
          {b.kind==='image'?'标注图片':'编辑画稿'}</button>}
        {active!==b.id ? <div className="block-read">
          <button type="button" className="block-open" aria-label={'编辑第 '+(index+1)+' 块'} onClick={()=>activate(b.id)}>
            <PencilLine size={14}/>编辑</button>
          <BlockView block={b} owner={owner}/>
        </div> : <>
        <div className="block-head">
          <span>{index+1}　{b.kind==='reference'?'正文引用':names[b.kind]}</span>
          <div className="block-tools">
            <button type="button" onClick={()=>{setActive('');cursor.current=blank;setMenu(false);setSlash(undefined)}}>收起</button>
            <span className="block-grip" title="拖动排序" draggable onDragStart={e=>{
              drag.current=b.id
              e.dataTransfer.effectAllowed='move'
              e.dataTransfer.setData('text/plain',b.id)
            }} onDragEnd={()=>{drag.current=''}}><GripVertical size={17}/></span>
            <button type="button" aria-label="上移" title="上移 · Alt + ↑" disabled={!index} onClick={()=>move(b.id,index-1)}><ArrowUp size={16}/></button>
            <button type="button" aria-label="下移" title="下移 · Alt + ↓" disabled={index===blocks.length-1} onClick={()=>move(b.id,index+1)}><ArrowDown size={16}/></button>
            <button type="button" aria-label="复制块" title="复制块" onClick={()=>{
              const copy={...b,id:crypto.randomUUID()}
              edit({blocks:[...blocks.slice(0,index+1),copy,...blocks.slice(index+1)]});activate(copy.id)
            }}><Copy size={16}/></button>
            <button type="button" aria-label="删除块" title="删除块" onClick={()=>setRemove(b.id)}><Trash2 size={16}/></button>
          </div>
        </div>
        {remove===b.id && <div className="write-actions">
          <button type="button" onClick={()=>{setRemove('');setActive('');cursor.current=blank;edit({blocks:blocks.filter(row=>row.id!==b.id),summary:''})}}>确认删除</button>
          <button type="button" onClick={()=>setRemove('')}>取消</button></div>}
        {b.kind==='markdown' && <div className="write-actions">
          {(Object.keys(marks) as (keyof typeof marks)[]).map(k=><button type="button" key={k} onClick={()=>applyText(marks[k][0],marks[k][1],false,true)}>{k}</button>)}
          <button type="button" onClick={()=>selectMath('inline')}>插入行内公式</button>
        </div>}
        {b.kind==='plain' && <div className="write-actions">
          <button type="button" onClick={()=>edit({blocks:blocks.map(t=>t===b?{...b,kind:'markdown'}:t)})}>按 Markdown 排版</button>
        </div>}
        {b.kind==='formula' && <button type="button" className="learn-link" onClick={()=>selectMath('replace')}>用模板改公式</button>}
        {b.kind!=='table' && b.kind!=='flow' && <textarea aria-label={labels[b.kind]} rows={b.kind==='markdown'?4:2}
          value={slash?.key===b.id?slash.text:b.text} placeholder={labels[b.kind]} {...bindings(b.id)}/>}
        {b.kind!=='plain' && <BlockView block={b} owner={owner} change={text=>update(b.id,text)}/>}
        </>}
      </section>)}
    {pdf && <Suspense fallback={<p role="status">正在载入讲义…</p>}><PdfPicker material={material}
      position={Number(value.position)} finish={cut=>{setPdf(false);setDrawing({cut})}} close={()=>setPdf(false)}/></Suspense>}
    {drawing && <OpenBoard owner={{kind:'note',id,material_id:mid}} cut={drawing.cut}
      asset={drawing.block?.kind==='drawing'?drawing.block.asset_id!:undefined}
      image={drawing.block?.kind==='image'?imageUrl(mid,id,drawing.block.asset_id!):undefined}
      unavailable={studio.unavailable} close={()=>setDrawing(undefined)} saved={()=>setDrawing(undefined)}
      verify={(append,item)=>studio.protectDrawing(append,item?()=>{
        const old=drawing.block
        if(append){
          const fresh={...makeBlock('drawing',old?.text),asset_id:item.id}
          edit(v=>({blocks:place(v,blank,[fresh])}))
          activate(fresh.id)
        }
        else if(old)edit(v=>({blocks:v.blocks.map(b=>b.id===old.id && b.asset_id===old.asset_id?{...b,kind:'drawing',asset_id:item.id}:b)}))
        else add([{...makeBlock('drawing'),asset_id:item.id}])
      }:undefined)}/>}
    {math && <Suspense fallback={<small>正在打开公式工具…</small>}><MathBox
      initial={math==='replace'?selected?.text:selection} formula={math!=='symbols'} close={()=>setMath(undefined)}
      insert={(s,isFormula)=>{
        if(math==='block') add([makeBlock('formula',s)])
        else if(math==='replace' && selected) update(selected.id,s)
        else applyText(isFormula?'$'+s+'$':s,'',isFormula)
        setMath(undefined)
      }}/></Suspense>}
    {embed && <SourcePicker mid={mid} refs={[]} embed={embed} close={()=>setEmbed(undefined)} apply={sources=>{
      if(sources.length) add(sources.map(s=>({...makeBlock('reference'),ref:identity(s)})),sources)
      setEmbed(undefined)
    }}/>}
  </div>
}
