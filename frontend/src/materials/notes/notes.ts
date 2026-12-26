import type { Input, Note, Ref, Source } from '../../api/courseNotes'
import type { MaterialInfo } from '../../api'
import { localDay } from '../../learning/summary'
import { isMedia, limitPosition, locationText, materialUrl } from '../format'
import { resumePosition } from '../useReaderState'

export const kinds = {capture:'课段速记',bookmark:'书签',example:'已收录例题',scratch:'演草纸',knowledge:'知识地图'}
export const sections = {theory:'核心理论',techniques:'解题技巧',pitfalls:'易错点',questions:'未解决问题',reflection:'个人思考',next_step:'下一步'}
export const fields = Object.keys(sections) as (keyof typeof sections)[]
type Values = Omit<Input,'refs'|'base_revision'|'position'> & {position:string,refs:Source[]}
export type Content = Values
export type Draft = {base: Note|null, value:Content, sent?:Input}

export function noteUrl(mid:string,id='list') {
  return materialUrl(mid)+'?note='+encodeURIComponent(id)
}
export function refKey(r:Ref) {
  return JSON.stringify([r.kind,r.id,r.module,r.topic])
}
export function sourceUrl(source:Source) {
  if (source.missing || !/^\/(learning|materials|knowledge)([/?#]|$)/.test(source.url) || source.url.includes('\\')) return null
  return source.url
}
export function empty(material:MaterialInfo):Content {
  const at=new URLSearchParams(location.search).get('at')
  const position=limitPosition(material,at ? Number(at) : resumePosition(material))
  return {
    title:material.title+' · '+locationText(material.kind,position),day:localDay(new Date().toISOString()),
    position:String(position),summary:'',theory:'',techniques:'',pitfalls:'',questions:'',reflection:'',next_step:'',refs:[],
  }
}
export function content(note:Note):Content {
  const {title,day,position,summary,theory,techniques,pitfalls,questions,reflection,next_step,refs}=note
  return {title,day,position:String(position),summary,theory,techniques,pitfalls,questions,reflection,next_step,refs}
}
export function payload(value:Content,revision=0):Input {
  return {...value,position:Number(value.position),base_revision:revision,
    refs:value.refs.map(({kind,id,module,topic})=>({kind,id,module,topic}))}
}

export function same(a:Note,b:Content) {
  return !!b.position && JSON.stringify(payload(content(a)))===JSON.stringify(payload(b))
}
export function hasText(v:Content) {
  return !!(v.summary.trim() || fields.some(key=>v[key].trim()) || v.refs.length)
}
export function problem(m:MaterialInfo,v:Content) {
  if (!v.title.trim() || !v.day) return '请填写标题和日期。'
  const n=Number(v.position)
  if (!v.position || !Number.isFinite(n) || (!isMedia(m) && !Number.isInteger(n)) || limitPosition(m,n)!==n)
    return '请填写资料范围内的有效位置。'
  return hasText(v) ? '' : '请先写下内容或添加引用。'
}

// Acknowledging the old request must not replace newer typing.
export function merge(old:Note|null, mine:Content, remote:Note):Content {
  if (!old) return mine
  const original=content(old)
  const next=content(remote)
  for(const field of ['title','day','position','summary',...fields] as const)
    if (mine[field]!==original[field]) next[field]=mine[field]
  const kept=new Set(mine.refs.map(refKey))
  const known=new Set(original.refs.map(refKey))
  const fresh=new Set(remote.refs.map(refKey))
  next.refs=next.refs.filter(r=>!known.has(refKey(r)) || kept.has(refKey(r)))
    .concat(mine.refs.filter(r=>!fresh.has(refKey(r)) && !known.has(refKey(r))))
  return next
}

const prefix=(mid:string)=>'exam.course-note:'+encodeURIComponent(mid)+':'
const cache=new Map<string,Draft>()
const recovery='exam.lesson-recovery:'
const recoveryKey=(mid:string,id:string,token:string)=>recovery+prefix(mid)+id+':'+token

// Keep only unacknowledged pages. Each tab owns a separate recovery slot, so
// a later save in another window cannot discard this window's local changes.
export function protectDraft(mid:string,id:string,draft:Draft) {
  const pointer=recovery+prefix(mid)+id
  try {
    const token=sessionStorage.getItem(pointer) ?? crypto.randomUUID()
    localStorage.setItem(recoveryKey(mid,id,token),JSON.stringify(draft))
    sessionStorage.setItem(pointer,token)
    return true
  } catch {return false}
}

export function recoverDraft(mid:string,id:string,token:string) {
  if (readDraft(mid,id)) return
  try {
    const entry=JSON.parse(localStorage.getItem(recoveryKey(mid,id,token))??'null')
    if (entry?.value && Array.isArray(entry.value.refs)) {
      sessionStorage.setItem(recovery+prefix(mid)+id,token)
      writeDraft(mid,id,entry)
    }
  } catch { /* Leave the recovery slot intact if tab storage is unavailable. */ }
}
export function writeDraft(mid:string,id:string,draft?:Draft) {
  const key=prefix(mid)+id
  if(draft) cache.set(key,draft)
  else cache.delete(key)
  try {
    if(draft) sessionStorage.setItem(key,JSON.stringify(draft))
    else {
      sessionStorage.removeItem(key)
      const token=sessionStorage.getItem(recovery+key)
      if(token) {
        localStorage.removeItem(recoveryKey(mid,id,token))
        sessionStorage.removeItem(recovery+key)
      }
    }
    return true
  } catch { return false }
}
export function readDraft(mid:string,id:string):Draft|undefined {
  const key=prefix(mid)+id
  if (cache.has(key)) return cache.get(key)
  try {
    const entry=JSON.parse(sessionStorage.getItem(key)??'null')
    if (entry?.value && Array.isArray(entry.value.refs) && typeof entry.value.summary==='string') return entry
  } catch { /* Continue without tab storage. */ }
}
export function savedDrafts(mid:string) {
  const keys=new Set(cache.keys())
  try { for (const key of Object.keys(sessionStorage)) keys.add(key) } catch { /* Memory only */ }
  const drafts:{id:string,value:Content,token?:string}[]=[...keys].filter(k=>k.startsWith(prefix(mid))).flatMap(key=>{
    const id=key.slice(prefix(mid).length)
    const d=readDraft(mid,id)
    return d ? [{id,value:d.value}] : []
  })
  const active=new Set(drafts.map(d=>d.id))
  const start=recovery+prefix(mid)
  try {
    for (const key of Object.keys(localStorage)) {
      if(!key.startsWith(start)) continue
      const [id,token]=key.slice(start.length).split(':')
      if (!token || active.has(id)) continue
      const draft=JSON.parse(localStorage.getItem(key)??'null')
      if (draft?.value) drafts.push({id,token,value:draft.value})
    }
  } catch { /* The tab's own drafts are still available. */ }
  return drafts
}

export function exportNote(note:Note,material:MaterialInfo) {
  const safe=(s:string)=>s.replace(/[\\`*_{}\[\]<>]/g,'\\$&')
  const href=(url:string)=>new URL(url,location.origin).href.replaceAll(')','%29')
  const lines=['# '+safe(note.title),'',note.day+' · 第 '+note.revision+' 版','',
    '['+safe(note.material_title)+' · '+locationText(material.kind,note.position)+']('+href(materialUrl(note.material_id,note.position))+')']
  for (const key of ['summary',...fields] as const) {
    if (note[key].trim()) lines.push('','## '+(key==='summary'?'课程总结':sections[key]),'',safe(note[key]))
  }
  if (note.refs.length) lines.push('','## 引用来源','')
  for (const ref of note.refs) {
    const url=sourceUrl(ref)
    const label=safe(ref.label)
    lines.push('- '+kinds[ref.kind]+' · '+(url?'['+label+']('+href(url)+')':label+'（来源已失效）'))
  }
  const link=document.createElement('a')
  const url=URL.createObjectURL(new Blob([lines.join('\n')+'\n'],{type:'text/markdown;charset=utf-8'}))
  link.href=url
  link.download=note.title.replace(/[/\\:*?"<>|]/g,'-').slice(0,80)+'-课程总结.md'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(url),1000)
}
