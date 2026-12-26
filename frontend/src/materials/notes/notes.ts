import type { Block, Input, Note, Ref, Source } from '../../api/courseNotes'
import type { MaterialInfo } from '../../api'
import { localDay } from '../../learning/summary'
import { isMedia, limitPosition, locationText, materialUrl } from '../format'
import { resumePosition } from '../useReaderState'

export const kinds = {capture:'课段速记',bookmark:'书签',example:'已收录例题',scratch:'演草纸',knowledge:'知识地图'}
export const sections = {theory:'核心理论',techniques:'解题技巧',pitfalls:'易错点',questions:'未解决问题',reflection:'个人思考',next_step:'下一步'}
export const fields = Object.keys(sections) as (keyof typeof sections)[]
type Values = Omit<Input,'blocks'|'refs'|'base_revision'|'position'> & {position:string,refs:Source[],blocks:Block[]}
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
    position:String(position),summary:'',theory:'',techniques:'',pitfalls:'',questions:'',reflection:'',next_step:'',refs:[],blocks:[],
  }
}
export function content(note:Note):Content {
  const {title,day,position,summary,theory,techniques,pitfalls,questions,reflection,next_step,refs}=note
  return {title,day,position:String(position),summary,theory,techniques,pitfalls,questions,reflection,next_step,refs,blocks:note.blocks ?? []}
}
export const identity=({kind,id,module,topic}:Ref):Ref=>({kind,id,module,topic})
export function summaryFor(blocks:Block[]) {
  return blocks.map(b=>b.text).filter(Boolean).join('\n\n')
}
export function makeBlock(kind:Block['kind'],text=''):Block {
  return {id:crypto.randomUUID(),kind,text,asset_id:null,ref:null}
}
export function payload(value:Content,revision=0):Input {
  const {title,day,position,summary,theory,techniques,pitfalls,questions,reflection,next_step,refs}=value
  const blocks=(value.blocks ?? []).map(({id,kind,text,asset_id,ref})=>({id,kind,text,asset_id,ref:ref && identity(ref)}))
  return {title,day,position:Number(position),summary:blocks.length ? summaryFor(blocks) : summary,
    theory,techniques,pitfalls,questions,reflection,next_step,refs:refs.map(identity),blocks,base_revision:revision}
}

export function same(a:Note,b:Content) {
  return !!b.position && JSON.stringify(payload(content(a)))===JSON.stringify(payload(b))
}
export function hasText(v:Content) {
  return !!(v.summary.trim() || fields.some(key=>v[key].trim()) || v.refs.length || v.blocks.some(b=>b.kind==='image'||b.kind==='drawing'))
}
export function problem(m:MaterialInfo,v:Content) {
  if (!v.title.trim() || !v.day) return '请填写标题和日期。'
  const n=Number(v.position)
  if (!v.position || !Number.isFinite(n) || (!isMedia(m) && !Number.isInteger(n)) || limitPosition(m,n)!==n)
    return '请填写资料范围内的有效位置。'
  if (v.blocks.some(b=>b.ref && !v.refs.some(r=>refKey(r)===refKey(b.ref!)))) return '请保留正文正在使用的引用。'
  return hasText(v) ? '' : '请先写下内容或添加引用。'
}

// A first conversion creates fresh IDs in each window. Locate inserted blocks
// relative to the original plain text, not relative to the other window's IDs.
function alignInsertions(original:string,mine:Block[],theirs:Block[]) {
  const segments=new Map<number,Block>()
  const extras=new Map<number,Block[]>()
  for (const list of [mine,theirs]) {
    let offset=0
    for (const b of list) {
      if (b.kind==='plain') {
        if(!original.startsWith(b.text,offset)) return null
        if(!segments.has(offset)) segments.set(offset,b)
        offset+=b.text.length
      } else {
        const group=extras.get(offset)
        if(group) group.push(b)
        else extras.set(offset,[b])
      }
    }
    if(offset!==original.length) return null
  }
  const cuts=[...new Set([0,...segments.keys(),...extras.keys(),original.length])].sort((a,b)=>a-b)
  const result:Block[]=[]
  for(const [i,at] of cuts.entries()) {
    result.push(...(extras.get(at) ?? []))
    if(at<original.length) result.push({...segments.get(at)!,text:original.slice(at,cuts[i+1])})
  }
  return result
}

export function needsBodyChoice(old:Note|null,mine:Content,remote:Note) {
  if(!old || old.blocks?.length || !old.summary) return false
  const theirs=remote.blocks ?? []
  if(!mine.blocks.length && !theirs.length) return false
  if(!mine.blocks.length && mine.summary===old.summary) return false
  if(!theirs.length && remote.summary===old.summary) return false
  return !alignInsertions(old.summary,mine.blocks,theirs)
}

// Merge by stable IDs. In a conflict the user chooses which overlapping edits
// to keep. An addition in the other tab must not silently disappear.
function combine(original:Content,mine:Content,next:Content) {
  const old=new Map(original.blocks.map(b=>[b.id,b]))
  const theirs=new Map(next.blocks.map(b=>[b.id,b]))
  const local=new Map(mine.blocks.map(b=>[b.id,b]))
  const changed=(a:unknown,b:unknown)=>JSON.stringify(a)!==JSON.stringify(b)
  if (!changed(mine.blocks,original.blocks) && mine.summary===original.summary) return
  if (!changed(next.blocks,original.blocks) && next.summary===original.summary) {
    next.blocks=mine.blocks
    next.summary=mine.summary
    return
  }
  if (!mine.blocks.length && !next.blocks.length) { next.summary=mine.summary;return }
  if(!old.size && original.summary) {
    const aligned=alignInsertions(original.summary,mine.blocks,next.blocks)
    next.blocks=aligned ?? mine.blocks
    next.summary=aligned ? summaryFor(aligned) : mine.summary
    return
  }
  const order=changed([...old.keys()],[...local.keys()]) ? local : theirs
  const blocks:Block[]=[]
  for (const id of new Set([...order.keys(),...local.keys(),...theirs.keys()])) {
    const before=old.get(id), a=local.get(id), b=theirs.get(id)
    if (a && b) blocks.push(changed(before,a) ? a : b)
    else if (a && changed(before,a)) blocks.push(a)
    else if (b && changed(before,b)) blocks.push(b)
  }
  if (!mine.blocks.length && mine.summary) blocks.unshift(makeBlock('plain',mine.summary))
  if (!next.blocks.length && next.summary) blocks.push(makeBlock('plain',next.summary))
  next.blocks=blocks
  next.summary=summaryFor(blocks)
}

export function merge(old:Note|null, mine:Content, remote:Note):Content {
  if (!old) return mine
  const original=content(old)
  const next=content(remote)
  combine(original,mine,next)
  for(const field of ['title','day','position',...fields] as const)
    if (mine[field]!==original[field]) next[field]=mine[field]
  const kept=new Set(mine.refs.map(refKey))
  const known=new Set(original.refs.map(refKey))
  const fresh=new Set(remote.refs.map(refKey))
  next.refs=next.refs.filter(r=>!known.has(refKey(r)) || kept.has(refKey(r)))
    .concat(mine.refs.filter(r=>!fresh.has(refKey(r)) && !known.has(refKey(r))))
  for(const b of next.blocks) {
    if (!b.ref || next.refs.some(r=>refKey(r)===refKey(b.ref!))) continue
    const source=[...remote.refs,...mine.refs].find(r=>refKey(r)===refKey(b.ref!))
    if(source) next.refs.push(source)
  }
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
      entry.value.blocks ??= []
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
    if (entry?.value && Array.isArray(entry.value.refs) && typeof entry.value.summary==='string') {
      entry.value.blocks ??= []
      return entry
    }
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
