import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { ApiError } from '../api'
import { getMatches, publish, type Match, type Publication } from '../api/coursePractice'
import { listDrawings } from '../api/artworks'
import type { Saved } from '../api/materialQuestions'
import { LearningDialog } from '../learning/RecordDialog'
import { errorMessage, useRead } from '../useRead'
import { levelNames, levels } from '../Classification'
import { letters } from '../materials/questions/drafts'
import { courseUrl, MarkContact, Status } from './Contact'
import './link.css'

export const duplicateTip='若同页两题依赖的图或材料不同，请在新题题干补充可辨认的材料条件后重新收录。'
type Props={item:Saved,module:string,disabled:boolean,link:(id:string)=>Promise<void>,update:(item:Saved,message:string)=>void}
type Modal={item:Saved,close:()=>void}

function Original({item}:{item:Saved}){
  return <div className="match-original"><small>讲义原题 · 第 {item.page} 页</small>
    <strong>{item.candidate.stem}</strong>
    {item.candidate.options.map(opt=><span key={opt.id}>{opt.id}　{opt.text}</span>)}
  </div>
}
// Align only numeric slots with a common text template. A different count
// or context is ambiguous and is left to the original side-by-side check.
function numberChanges(item:Saved,match:Match) {
  const pattern=/[+−-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?[%‰]?/g
  const differences:string[]=[]
  function compare(a:string,b:string,where:string) {
    const patternOf=(s:string)=>s.replace(pattern,'□').replace(/\s/g,'')
    if(patternOf(a)!==patternOf(b))return
    const left=a.match(pattern)??[],right=b.match(pattern)??[]
    if(left.length!==right.length)return
    const value=(s:string)=>s.replaceAll(',','').replace('−','-')
    for(const [i,n] of left.entries()){
      if(value(n)!==value(right[i]))differences.push(where+'讲义 '+n+' ↔ 候选 '+right[i])
    }
  }
  compare(item.candidate.stem,match.question.stem,'')
  for(const opt of item.candidate.options){
    const other=match.options.find(v=>v.id===opt.id)
    if(other)compare(opt.text,other.text,'选项 '+opt.id+' · ')
  }
  return differences
}
function Matches({item,close,link,changed}:Modal & Pick<Props,'link'> & {changed:boolean}) {
  const load=useCallback((signal:AbortSignal)=>getMatches(item,signal),[item.id,item.revision])
  const {state,retry}=useRead(load)
  const [picked,setPicked]=useState('')
  const [sure,setSure]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const data=state.status==='ready' && state.data.revision===item.revision?state.data:null
  const choice=data?.items.find(m=>m.question.id===picked)
  async function submit(){
    if(!choice || !sure || busy)return
    setBusy(true)
    try {await link(choice.question.id);close()}
    catch(e){setError(errorMessage(e));setBusy(false);setSure(false)}
  }
  return <LearningDialog title="匹配题库" busy={busy} onClose={close}>
    <div className="match-dialog">
      {changed && <p role="status">例题版本已变化。已重新匹配，请重新核对候选。</p>}
      <p>相似度只用于排序。请核对数字、限定条件、选项和顺序，并对照原件核实材料与图示。改编题请单独补录，不沿用原题答案。</p>
      <Original item={item}/>
      {state.status==='loading'?<p role="status">正在本机匹配…</p>:<>
        {state.status==='error'?<p role="alert">{errorMessage(state.error)}</p>:
          !data?<p role="alert">例题版本已变化，不能关联旧候选。请刷新例题清单后重新核对。</p>:
          !data.items.length?<p>没有可信候选。可手动查找题库，或核对后补录入库。</p>:
          <fieldset disabled={busy} aria-label="题库候选">{data.items.map(m=>{
            const q=m.question
            return <label key={q.id} className="match-row">
              <input type="radio" name="match" checked={picked===q.id} onChange={()=>{setPicked(q.id);setError('');setSure(false)}}/>
              <span>
                <b>{q.paper} · 第 {q.number} 题{m.year && !q.paper.includes(String(m.year))?' · '+m.year+' 年':''}</b>
                <small>{m.relation==='exact'?'同题候选':'可能改编'} · 相似度 {m.score}</small>
                <span>{q.stem}</span>
                {m.options.map(o=><span key={o.id}>{o.id}　{o.text}</span>)}
                <em>{m.reasons.join(' · ')}</em>
              </span>
            </label>
          })}</fieldset>}
        <button className="learn-link" disabled={busy} onClick={()=>{setPicked('');setSure(false);setError('');retry()}}>重新匹配</button>
      </>}
      {!!data?.items.length && <>
        {choice?.relation==='similar' && <p className="match-delta" role="status">
          <strong>可能改编 · 第 {choice.question.number} 题</strong>
          {numberChanges(item,choice).map((diff,index)=><b key={index}>{diff}</b>)}
          <span>{choice.reasons.join(' · ')}</span>
          如数字、条件、材料或选项有实质差异，返回补录。仅识别或排版差异才确认同题。
        </p>}
        <label className="match-check"><input type="checkbox" disabled={busy||!choice} checked={sure} onChange={e=>setSure(e.target.checked)}/>
          {choice?.relation==='similar'?'我已核实仅有识别或排版差异，确认是同一道题。':'我已核对条件、数字、选项顺序和所需材料图示，确认是同一道题。'}</label>
        {error && <p role="alert">{error} {duplicateTip}</p>}
        <button className="primary" disabled={!sure||!choice||busy||picked===item.question_id} onClick={submit}>确认关联</button>
      </>}
    </div>
  </LearningDialog>
}

type Fields=Pick<Publication,'answer'|'explanation'|'module'|'category'|'topic'> & {passage:string,figure_id:string}
const draftKey=(item:Saved)=>'exam.publish:'+item.id
function restore(item:Saved,module:string):Fields {
  try {
    const entry=JSON.parse(sessionStorage.getItem(draftKey(item))??'null')
    if(entry?.fields)return entry.revision===item.revision ? entry.fields : {...entry.fields,answer:'',figure_id:''}
  }catch{ /* Storage may be unavailable. */ }
  return {answer:'',explanation:'',module,category:'',topic:'',passage:'',figure_id:''}
}

function Publish({item,module,close,update}:Modal & Pick<Props,'update'|'module'>) {
  const {state,retry}=useRead(useCallback((signal:AbortSignal)=>listDrawings({kind:'example',id:item.id},signal),[item.id]))
  const [values,setValues]=useState(()=>restore(item,module))
  const [confirmed,setConfirmed]=useState(false)
  const [error,setError]=useState('')
  const [temporary,setTemporary]=useState(false)
  const [busy,setBusy]=useState(false)
  const [loaded,setLoaded]=useState('')
  const [notice,setNotice]=useState('')
  const lock=useRef(false)
  const images=state.status==='ready'?state.data.filter(d=>d.original_url && (!d.source ||
    d.source.material_id===item.material_id && d.source.page===item.page)):[]
  const figure=images.find(d=>d.id===values.figure_id)
  const complete=item.candidate.stem.trim() && letters.every(k=>item.candidate.options.some(o=>o.id===k && o.text.trim()))
  const valid=complete && confirmed && values.explanation.trim() && letters.includes(values.answer) &&
    (!item.candidate.needs_figure && !values.figure_id || figure && loaded===figure.id)
  useLayoutEffect(()=>{
    try{
      const entry=JSON.parse(sessionStorage.getItem(draftKey(item))??'null')
      if(entry && entry.revision!==item.revision)setNotice('已恢复较早版本的补录手稿。请按当前题干重新核对答案、配图、材料和解析。'+
        (entry.fields?.answer?'旧版选择为 '+entry.fields.answer+'，本版需重新选择。':''))
    }catch{setTemporary(true)}
  },[item])
  function change(fields:Partial<Fields>) {
    const next={...values,...fields}
    setValues(next);setError('');setConfirmed(false)
    try {sessionStorage.setItem(draftKey(item),JSON.stringify({fields:next,revision:item.revision}))}
    catch{setTemporary(true)}
  }
  async function submit() {
    if(!valid || lock.current)return
    lock.current=true;setBusy(true);setError('')
    try {
      const result=await publish(item,{...values,answer:values.answer,explanation:values.explanation.trim(),
        passage:values.passage.trim()||null,figure_id:figure?.id??null,confirmed:true,base_revision:item.revision})
      if(result.item.id!==item.id || result.item.material_id!==item.material_id || result.item.question_id!==result.question_id)
        throw new ApiError(409,'入库结果不符，请刷新清单。')
      try{sessionStorage.removeItem(draftKey(item))}catch{ /* Saved on server. */ }
      update(result.item,result.existing?'已核对此次补录，未重复入库。':'已加入个人讲义题库。本题按已接触记录。')
      close()
    }catch(e){setError(errorMessage(e));setBusy(false);lock.current=false}
  }
  return <LearningDialog title="补录入库" busy={busy} onClose={close}>
    <div className="match-dialog">
      <p>仅补录客观单选。人工补答案后本题算已知，不作为独立新题。修改题干和选项请先返回例题保存。</p>
      <Original item={item}/>
      {!complete && <p role="alert">请先补齐题干及 A 至 D 四个选项并保存。</p>}
      {notice && <p role="status">{notice}</p>}
      <fieldset className="learn-form" disabled={busy}>
        <label>正确选项<select aria-label="正确选项" value={values.answer} onChange={e=>change({answer:e.target.value})}>
          <option value="">请选择</option>{item.candidate.options.filter(o=>o.text.trim()).map(o=>
            <option value={o.id} key={o.id}>{o.id} · {o.text}</option>)}
        </select></label>
        <label>本人核对的解析<textarea aria-label="本人核对的解析" rows={3} value={values.explanation} onChange={e=>change({explanation:e.target.value})}/></label>
        <div className="match-class">{levels.map(k=><label key={k}>{levelNames[k]}
          <input value={values[k]} onChange={e=>change({[k]:e.target.value})} placeholder="未分类"/></label>)}</div>
        <label>材料文字<textarea aria-label="材料文字" rows={3} value={values.passage} onChange={e=>change({passage:e.target.value})} placeholder="本题依赖的原始材料，不能含答案或解析"/></label>
        <section className="match-images">
          <strong>选择本题未批注的原图{item.candidate.needs_figure?'（必选）':'（可选）'}</strong>
          {state.status==='error'?<p role="alert">{errorMessage(state.error)}</p>:state.status==='loading'?<small>正在读取原图…</small>:
            !images.length?<p>未找到原图。请用「截取本页」关联到本例题，再回来补录。只有笔迹的画稿不能作题图。</p>:
            images.map((d,index)=><label key={d.id} className="match-check">
              <input type="radio" name="figure" value={d.id} checked={values.figure_id===d.id} onChange={()=>change({figure_id:d.id})}/>
              原图 {index+1}{d.source?' · 第 '+d.source.page+' 页':' · 导入底图'}</label>)}
          {figure && <img src={figure.original_url!} alt="本题未批注原图" key={figure.id}
            onLoad={()=>setLoaded(figure.id)} onError={()=>{setLoaded('');setError('原图加载失败，请重新核对。')}}/>}
          {values.figure_id && !figure && state.status==='ready' && <p role="alert">原图已不可用，请重新选择。</p>}
          <div className="learn-actions">
            {values.figure_id && <button type="button" className="learn-link" onClick={()=>change({figure_id:''})}>取消配图</button>}
            <button type="button" className="learn-link" onClick={()=>{setConfirmed(false);setLoaded('');retry()}}>刷新原图</button>
          </div>
        </section>
        <label className="match-check"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>
          我已核实正确选项与解析。题干、选项和所需材料图示都完整，题面与配图不含答案或讲解。</label>
      </fieldset>
      {error && <p role="alert">{error} {duplicateTip} 补录手稿已保留。</p>}
      <small>{temporary?'当前窗口无法暂存，关闭前请先复制手稿。':'未提交内容暂存在本标签页，关闭后可重新打开核对。'}</small>
      <button type="button" className="primary" disabled={busy||!valid} onClick={submit}>确认补录入库</button>
    </div>
  </LearningDialog>
}

export default function LinkExample({item,module,disabled,link,update}:Props) {
  const [dialog,setDialog]=useState<{mode:'match'|'publish',revision:number}>()
  const trigger=useRef<HTMLButtonElement|null>(null)
  const success=useRef(false)
  function open(mode:'match'|'publish',button:HTMLButtonElement){
    trigger.current=button
    success.current=false
    setDialog({mode,revision:item.revision})
  }
  useLayoutEffect(()=>{
    if(dialog || !trigger.current)return
    const result=document.getElementById('example-updated')
    const focus=success.current && result?result:trigger.current
    trigger.current=null
    focus.focus({preventScroll:true})
    focus.scrollIntoView({block:'nearest'})
  },[dialog])
  const close=()=>setDialog(undefined)
  const version=JSON.stringify([item.id,item.revision,item.question_id])
  return <div className="course-options">
    <div className="learn-row">
      <Status item={item}/>
      <MarkContact item={item} disabled={disabled} update={next=>update(next,'听讲状态已更新。')}/>
      <a href={courseUrl(item.material_id)}>讲义专项</a>
    </div>
    <div className="learn-actions">
      <button className="secondary" disabled={disabled} onClick={e=>open('match',e.currentTarget)}>匹配题库</button>
      {!item.question_id && <button className="secondary" disabled={disabled} onClick={e=>open('publish',e.currentTarget)}>补录入库</button>}
    </div>
    {disabled && <small>请先保存或撤销当前修改，再操作已收录例题。</small>}
    {dialog?.mode==='match' && <Matches key={version} item={item} close={close}
      link={async id=>{await link(id);success.current=true}} changed={dialog.revision!==item.revision}/>}
    {dialog?.mode==='publish' && (item.question_id?
      <LearningDialog title="补录入库" busy={false} onClose={close}><p>此例题已关联题库，原补录手稿已保留。请重新核对。</p></LearningDialog>:
      <Publish key={version} item={item} module={module} close={close} update={(next,msg)=>{success.current=true;update(next,msg)}}/>)}
  </div>
}
