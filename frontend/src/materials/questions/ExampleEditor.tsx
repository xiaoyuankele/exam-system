import { useState } from 'react'
import { ApiError, listBankQuestions } from '../../api'
import type { Candidate, Saved } from '../../api/materialQuestions'
import { errorMessage, useRead } from '../../useRead'
import { letters, rebase, sameCandidate, updateOption, type Draft } from './drafts'
import { RelatedNotes } from '../notes/RelatedNotes'
import LinkExample, {duplicateTip} from '../../course/LinkExample'

function BankPicker({id, choose}: {id:string|null,choose:(id:string,label:string)=>void}) {
  const {state,retry}=useRead(listBankQuestions)
  const [query,setQuery]=useState('')
  const words=query.trim().toLowerCase().split(/\s+/)
  if (state.status==='loading') return <p role="status">正在读取题库…</p>
  if (state.status==='error') return <p role="alert">{errorMessage(state.error)} <button type="button" onClick={retry}>重试读取题库</button></p>
  const matches=state.data.questions.filter(item=>words.every(word=>
    [item.paper,item.qid,item.stem,item.module,item.topic,'第'+item.number+'题'].some(value=>value?.toLowerCase().includes(word))))
  return <div className="example-picker">
    <label>查找题库题目<input type="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="试卷、题号、考点或题干"/></label>
    <small>{!matches.length?'未找到匹配题目，可先仅保存到讲义。':matches.length>40?'仅列前 40 道，输入关键词可缩小范围。':'仅建立来源关联，不更改题目和成绩。'}</small>
    <div>{matches.slice(0,40).map(item=><button type="button" key={item.id} aria-pressed={item.id===id}
      onClick={()=>choose(item.id,item.paper+' · 第 '+item.number+' 题')}>
      <strong>{item.paper} · 第 {item.number} 题</strong>　{item.qid}<span>{item.stem}</span>
    </button>)}</div>
  </div>
}

function Version({item}:{item:Saved}) {
  return <div className="example-version">
    <strong>已收录的第 {item.revision} 版</strong>
    <p>{item.candidate.stem}</p>
    {item.candidate.options.map(o=><p key={o.id}>{o.id}　{o.text}</p>)}
    <p>{item.candidate.source_label}　{item.candidate.source_number}</p>
    <p>{item.candidate.evidence}</p>
    {item.question_id ? <a href={'/bank?question='+encodeURIComponent(item.question_id)} target="_blank" rel="noreferrer">核对已关联题目</a> : '待关联'}
  </div>
}

export default function ExampleEditor({draft,saved,locked,edit,discard,save,reload,module,updated}: {
  module:string,updated:(item:Saved,message:string)=>void
  draft:Draft, saved?:Saved, locked:boolean, edit:(draft:Draft)=>void, discard:()=>void,
  save:(draft:Draft)=>Promise<void>, reload:()=>Promise<Saved[]>
}) {
  const [picker,setPicker]=useState(false)
  const [question,setQuestion]=useState('')
  const [conflict,setConflict]=useState(false)
  const [latest,setLatest]=useState<Saved>()
  const [error,setError]=useState('')
  const [reading,setReading]=useState(false)
  const [confirmDiscard,setConfirmDiscard]=useState(false)
  const {candidate:c,base,question_id:id}=draft
  const stale=conflict || !!(base && saved && base.revision!==saved.revision)
  const changed=!base || !sameCandidate(c,base.candidate) || id!==base.question_id
  function update(candidate:Candidate) {
    setError('')
    setConfirmDiscard(false)
    edit({...draft,candidate})
  }
  async function submit() {
    setError('')
    try {
      await save(draft)
      setPicker(false)
    } catch (cause) {
      setError(errorMessage(cause)+(cause instanceof ApiError && cause.status===409?' '+duplicateTip:''))
      if (cause instanceof ApiError && cause.status===409) {
        if (base && cause.code!=='source_conflict' && cause.code!=='stale_question') setConflict(true)
        else { setPicker(false);void reload().catch(()=>{}) }
      }
    }
  }
  async function read() {
    setReading(true)
    try {
      const entry=(await reload()).find(row=>row.id===draft.id)
      if (!entry) throw new ApiError(404,'未找到这条收录记录，请保留手稿后重新打开。')
      setLatest(entry)
    } catch (cause) {setError(errorMessage(cause))}
    finally {setReading(false)}
  }

  return <section className="example-check" aria-label="核对例题">
    <div className="learn-row">
      <h3>核对例题 · 第 {draft.page} 页</h3>
      {base && <RelatedNotes kind="example" id={base.id}/>}
      <small>{base ? (changed?'修改待保存':'已收录') : '待确认'} · {id?'已选题库题目':'待关联'}</small>
    </div>
    {(c.needs_figure || c.warnings.length>0) && <p className="example-warnings">
      {c.needs_figure && '请对照 PDF 原页核对图表。'}{c.warnings.join(' · ')}</p>}
    {base && <LinkExample item={base} module={module} disabled={changed || stale || locked}
      link={async question_id=>{await save({...draft,question_id});setPicker(false);setQuestion('')}}
      update={(item,message)=>{updated(item,message);setQuestion('');setPicker(false)}}/>}
    <fieldset className="learn-form" disabled={locked || stale}>
      <label>题干<textarea aria-label="题干" rows={4} value={c.stem} onChange={e=>update({...c,stem:e.target.value})}/></label>
      <div className="example-options">{letters.map(letter=><label key={letter}>
        <span>{letter}</span><textarea rows={2} aria-label={'选项 '+letter} placeholder="原页没有可留空"
          value={c.options.find(o=>o.id===letter)?.text ?? ''} onChange={e=>update(updateOption(c,letter,e.target.value))}/>
      </label>)}</div>
      <div className="learn-pair">
        <label>题源卷别<input value={c.source_label} placeholder="按原页标注填写" onChange={e=>update({...c,source_label:e.target.value})}/></label>
        <label>印刷题号<input value={c.source_number} placeholder="无明确题号可留空" onChange={e=>update({...c,source_number:e.target.value})}/></label>
      </div>
      <small>只记原页明确标出的考试卷别和题号。讲义内的例题序号不作为考试题号。</small>
      <label>原文依据<textarea aria-label="原文依据" rows={2} value={c.evidence} placeholder="对照原页保留可核实的原文片段" onChange={e=>update({...c,evidence:e.target.value})}/></label>
      <label className="learn-check"><input type="checkbox" checked={c.needs_figure}
        onChange={e=>update({...c,needs_figure:e.target.checked})}/>需要对照图表</label>
      <div className="learn-actions">
        {id && <a href={'/bank?question='+encodeURIComponent(id)} target="_blank" rel="noreferrer">{question || '查看题库原题'}</a>}
        <button type="button" className="secondary" aria-expanded={picker} onClick={()=>setPicker(!picker)}>
          {picker?'收起题库':id?'更换关联':'关联题库'}</button>
        {id && <button type="button" className="learn-link" onClick={()=>{
          setQuestion('');setPicker(false);edit({...draft,question_id:null})
        }}>解除关联</button>}
      </div>
      {picker && <BankPicker id={id} choose={(value,label)=>{
        setQuestion(label)
        edit({...draft,question_id:value})
        setPicker(false)
      }}/>}
    </fieldset>
    {error && <p role="alert">{error} 手稿已保留。</p>}
    {stale && <div className="example-conflict">
      <p>这条记录已变化，请先核对最新版。</p>
      {!latest ? <button className="secondary" disabled={reading} onClick={read}>读取最新版</button>
        : <>
          <Version item={latest}/>
          <div className="learn-actions">
            <button className="secondary" onClick={()=>{
              edit(rebase(draft,latest));setConflict(false);setLatest(undefined);setError('');setQuestion('')
            }}>保留我的修改</button>
            <button className="learn-link" onClick={()=>{discard();setConflict(false);setLatest(undefined);setError('');setQuestion('')}}>采用最新版</button>
          </div>
        </>}
    </div>}
    <div className="example-save">
      <small>仅保存到讲义。不会创建计分题目或作答记录。</small>
      <div className="learn-row">
        {changed && !stale && (confirmDiscard ? <div className="learn-actions">
          <button className="learn-link" disabled={locked} onClick={()=>{setConfirmDiscard(false);setQuestion('');discard()}}>确认放弃</button>
          <button className="learn-link" onClick={()=>setConfirmDiscard(false)}>取消</button>
        </div> : <button className="learn-link" disabled={locked} onClick={()=>setConfirmDiscard(true)}>{base?'撤销修改':'放弃草稿'}</button>)}
        <button className="primary" disabled={locked || stale || !changed || !c.stem.trim()} onClick={submit}>{base?'保存修改':'确认收录'}</button>
      </div>
    </div>
  </section>
}
