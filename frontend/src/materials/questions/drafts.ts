import type { Candidate, Saved } from '../../api/materialQuestions'

export type Draft = Pick<Saved,'id'|'page'|'candidate'|'question_id'> & {
  base?: Saved
  original?: Candidate
}

export function newDraft(page:number, original?:Candidate): Draft {
  const candidate = original ?? {stem:'',options:[],source_label:'',source_number:'',evidence:'',warnings:[],needs_figure:false}
  return {id:crypto.randomUUID(),page,candidate,question_id:null,original}
}

export const letters = ['A','B','C','D']
export function updateOption(c:Candidate,id:string,text:string) {
  const options = c.options.filter(o=>o.id!==id)
  options.push({id,text})
  return {...c,options:options.sort((a,b)=>a.id.localeCompare(b.id))}
}

export function sameCandidate(a:Candidate,b:Candidate) {
  return a.stem===b.stem && a.source_number===b.source_number && a.source_label===b.source_label &&
    a.evidence===b.evidence && a.needs_figure===b.needs_figure && JSON.stringify(a.warnings)===JSON.stringify(b.warnings) &&
    letters.every(id=>(a.options.find(o=>o.id===id)?.text ?? '')===(b.options.find(o=>o.id===id)?.text ?? ''))
}

// Reapply only fields the user actually touched, including individual option labels.
export function rebase(draft:Draft, latest:Saved): Draft {
  const old=draft.base!
  const mine=draft.candidate
  let candidate={...latest.candidate}
  for(const field of ['stem','source_label','source_number','evidence'] as const) {
    if(mine[field]!==old.candidate[field]) candidate[field]=mine[field]
  }
  if(mine.needs_figure!==old.candidate.needs_figure) candidate.needs_figure=mine.needs_figure
  for(const {id,text} of mine.options) {
    if(text!==old.candidate.options.find(o=>o.id===id)?.text) candidate=updateOption(candidate,id,text)
  }
  return {...draft,candidate,base:latest,question_id:draft.question_id===old.question_id ? latest.question_id : draft.question_id}
}

const volatile = new Map<string,Draft[]>()
const key = (id:string)=>'exam.material-drafts:'+id

export function readDrafts(id:string):Draft[] {
  const local=volatile.get(id)
  if(local) return local
  try {
    const saved=JSON.parse(sessionStorage.getItem(key(id)) ?? '[]')
    if(Array.isArray(saved)) return saved.filter(d=>d?.id && Number.isInteger(d.page) && d.candidate?.options)
  } catch { /* The editor can still be used in memory. */ }
  return []
}

export function keepDrafts(id:string,drafts:Draft[]) {
  try {
    if(drafts.length) sessionStorage.setItem(key(id),JSON.stringify(drafts))
    else sessionStorage.removeItem(key(id))
    volatile.delete(id)
    return true
  } catch {
    volatile.set(id,drafts)
    return false
  }
}
