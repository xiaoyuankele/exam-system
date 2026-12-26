import { useLayoutEffect, useRef, useState } from 'react'
import { mathMarkup } from './math'
import './tools.css'

const symbols=Array.from('＋−×÷＝≠≈±≤≥＜＞∶％‰°²³√π∞∑△∠∥⊥∩∪∈∉∅⇒⇔→←↑↓∴∵αβγθ')
const templates = {
  分数: {labels:['分子','分母'],render:(a:string,b:string)=>'\\frac{'+a+'}{'+b+'}'},
  根号: {labels:['被开方数'],render:(a:string)=>'\\sqrt{'+a+'}'},
  上标: {labels:['底数','指数'],render:(a:string,b:string)=>'{'+a+'}^{'+b+'}'},
  下标: {labels:['主体','下标值'],render:(a:string,b:string)=>'{'+a+'}_{'+b+'}'},
}
type Template=keyof typeof templates

export function Formula({text,inline=false}:{text:string,inline?:boolean}) {
  try {
    const html=mathMarkup(text,!inline)
    return <span className="math-render" dangerouslySetInnerHTML={{__html:html}}/>
  } catch {
    return <span className="write-warning">公式暂无法排版，请核对 LaTeX 原稿。</span>
  }
}

export default function MathBox({initial='',formula=false,close,insert}:{
  initial?:string,formula?:boolean,close:()=>void,insert:(value:string,isFormula:boolean)=>void
}) {
  const modal=useRef<HTMLDialogElement>(null)
  const input=useRef<HTMLTextAreaElement>(null)
  const [tex,setTex]=useState(initial)
  const [mode,setMode]=useState(formula)
  const [template,setTemplate]=useState<Template>()
  const [values,setValues]=useState<string[]>([])
  useLayoutEffect(()=>{
    const d=modal.current!
    d.showModal()
    return ()=>d.close()
  },[])
  function select(t:Template) {
    setMode(true)
    setTemplate(t)
    const [a,b]=[initial || 'a','b']
    setValues([a,b])
    setTex(templates[t].render(a,b))
  }
  function symbol(s:string) {
    if (!mode) {insert(s,false);return}
    const el=input.current!
    const position=el.selectionStart
    setTemplate(undefined)
    setTex(tex.slice(0,position)+s+tex.slice(el.selectionEnd))
    requestAnimationFrame(()=>{el.focus();el.setSelectionRange(position+1,position+1)})
  }
  return <dialog ref={modal} className="math-box" aria-label="符号与公式" onKeyDown={e=>e.stopPropagation()}
    onCancel={e=>{e.preventDefault();e.stopPropagation();close()}}>
    <div className="math-head"><strong>{mode?'公式编辑':'常用符号'}</strong>
      <button type="button" className="learn-link" onClick={close}>关闭</button></div>
    <div className="math-symbols">
      {symbols.map(s=><button key={s} type="button" title={s} onClick={()=>symbol(s)}>{s}</button>)}
    </div>
    <div className="math-templates">
      {(Object.keys(templates) as Template[]).map(t=><button type="button" key={t} aria-pressed={template===t} onClick={()=>select(t)}>{t}</button>)}
      <button type="button" onClick={()=>{setMode(true);setTemplate(undefined)}}>LaTeX</button>
    </div>
    {mode && <>
      {template && <div className="math-parts">{templates[template].labels.map((label,i)=>
        <label key={label}>{label}<input value={values[i]} onFocus={e=>e.target.select()} onChange={e=>{
          const next=[...values];next[i]=e.target.value
          setValues(next); setTex(templates[template].render(next[0],next[1]))
        }}/></label>)}</div>}
      <label>LaTeX 公式<textarea aria-label="LaTeX 公式" placeholder="例如 \frac{a}{b}" ref={input} rows={2} value={tex}
        onChange={e=>{setTemplate(undefined);setTex(e.target.value)}}/></label>
      <div className="math-preview">{tex ? <Formula text={tex}/> : '输入公式后预览'}</div>
      <button type="button" className="primary" disabled={!tex.trim()} onClick={()=>insert(tex,true)}>插入公式</button>
    </>}
  </dialog>
}
