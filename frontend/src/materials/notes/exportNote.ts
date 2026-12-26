import {requestResponse, type MaterialInfo} from '../../api'
import {imageUrl, type Note} from '../../api/courseNotes'
import {getDrawing,type Drawing} from '../../api/artworks'
import {materialUrl,locationText} from '../format'
import {content,fields,identity,kinds,payload,refKey,sections,sourceUrl} from './notes'

const href=(url:string)=>new URL(url,location.origin).href.replaceAll(')','%29')
const safe=(s:string)=>s.replace(/[\\`*_{}\[\]<>]/g,'\\$&')
export const sheetImage=(id:string)=>'/api/scratch/'+encodeURIComponent(id)+'/image'

// Escape image directives and actual HTML markup, not mathematical comparisons.
function portableText(text:string) {
  return text.replace(/!\[/g,'\\![')
    .replace(/<(?=\/?[a-z][\w:-]*(?:\s[^<>]*)?\/?>|!--|!doctype|\?)/gi,'&lt;')
    .replace(/\]\(\s*(?:javascript|data|file|vbscript):/gi,s=>'\\'+s)
}

function markdown(note:Note,material:MaterialInfo,files:Map<string,string>,drawings:Map<string,Drawing>) {
  const lines=['# '+safe(note.title),'',note.day+' · 第 '+note.revision+' 版','',
    '['+safe(note.material_title)+' · '+locationText(material.kind,note.position)+']('+href(materialUrl(note.material_id,note.position))+')']
  const src=(url:string)=>files.get(url) ?? href(url)
  const refs=new Map(note.refs.map(r=>[refKey(r),r]))
  if(note.blocks?.length) {
    lines.push('','## 课程总结')
    for(const b of note.blocks) {
      lines.push('')
      switch(b.kind) {
        case 'drawing': {
          const drawing=drawings.get(b.asset_id!)!
          lines.push('!['+(safe(b.text)||'画稿')+']('+src(drawing.preview_url)+')')
          if(drawing.original_url)lines.push('[未标注原图]('+src(drawing.original_url)+')')
          if(drawing.source)lines.push(drawing.source_url?'[讲义第 '+drawing.source.page+' 页]('+href(drawing.source_url)+')':'原页暂不可用')
          break
        }
        case 'image': lines.push('!['+(safe(b.text)||'笔记图片')+']('+src(imageUrl(note.material_id,note.id,b.asset_id!))+')');break
        case 'formula': lines.push('$$',b.text,'$$');break
        case 'flow': {
          const fence='`'.repeat(Math.max(3,...(b.text.match(/`+/g)??[]).map(m=>m.length+1)))
          lines.push(fence+'flow',b.text,fence); break
        }
        case 'reference': {
          const s=refs.get(refKey(b.ref!))
          const url=s && sourceUrl(s)
          if(s && url) {
            lines.push('['+safe(s.label)+']('+href(url)+')')
            if (s.kind==='scratch') lines.push('![演草纸]('+src(sheetImage(s.id))+')')
          } else lines.push(safe(s?.label ?? '引用')+'（来源已失效）')
          if(b.text) lines.push('',safe(b.text))
          break
        }
        case 'markdown':
        case 'table': lines.push(portableText(b.text));break
        default: lines.push(safe(b.text))
      }
    }
  } else if(note.summary.trim()) lines.push('','## 课程总结','',safe(note.summary))
  for(const key of fields) if(note[key].trim()) lines.push('','## '+sections[key],'',safe(note[key]))
  if(note.refs.length) lines.push('','## 引用来源','')
  for(const ref of note.refs) {
    const url=sourceUrl(ref)
    const label=safe(ref.label)
    const file=ref.kind==='scratch' && files.get(sheetImage(ref.id))
    lines.push('- '+kinds[ref.kind]+' · '+(url?'['+label+']('+href(url)+')':label+'（来源已失效）')+(file?' · [原图]('+file+')':''))
  }
  return lines.join('\n')+'\n'
}

async function archive(note:Note,material:MaterialInfo,drawings:Map<string,Drawing>) {
  const {strToU8,zipSync}=await import('fflate')
  const files=new Map<string,string>()
  const entries:Record<string,Uint8Array<ArrayBufferLike>>={}
  async function add(url:string,folder:string,id:string) {
    if(files.has(url)) return
    if(!/^[\w-]+$/.test(id)) throw new Error('无效的图片标识')
    const res=await requestResponse(url,{redirect:'error'})
    const ext=new Map([['image/png','png'],['image/jpeg','jpg'],['image/webp','webp']]).get(res.headers.get('Content-Type')?.split(';')[0] || '')
    if(!ext) throw new Error('无效的图片类型')
    const name=folder+'/'+id+'.'+ext
    files.set(url,name)
    entries[name]=new Uint8Array(await res.arrayBuffer())
  }
  for(const b of note.blocks ?? []) if(b.kind==='image' && b.asset_id)
    await add(imageUrl(note.material_id,note.id,b.asset_id),'images',b.asset_id)
  for(const d of drawings.values()){
    await add(d.preview_url,'drawings',d.id)
    if(d.original_url)await add(d.original_url,'drawings',d.id+'-original')
  }
  for(const ref of note.refs) if(ref.kind==='scratch' && sourceUrl(ref))
    await add(sheetImage(ref.id),'scratch',ref.id)
  const {base_revision,...body}=payload(content(note),note.revision)
  const data={...body,id:note.id,revision:base_revision,material_id:note.material_id,material_title:note.material_title,
    refs:note.refs.map(s=>({...identity(s),label:s.label,url:sourceUrl(s),position:s.position,missing:s.missing})),
    assets:Object.fromEntries(files),drawings:[...drawings.values()]}
  entries['note.json']=strToU8(JSON.stringify(data,null,2))
  entries['note.md']=strToU8(markdown(note,material,files,drawings))
  return new Blob([new Uint8Array(zipSync(entries,{level:0}))],{type:'application/zip'})
}

export async function exportNote(note:Note,material:MaterialInfo,offline:boolean) {
  const drawings=new Map<string,Drawing>()
  for(const b of note.blocks??[]) if(b.kind==='drawing' && b.asset_id && !drawings.has(b.asset_id)){
    drawings.set(b.asset_id,await getDrawing(b.asset_id,{kind:'note',material_id:material.id,id:note.id}))
  }
  const blob=offline ? await archive(note,material,drawings) : new Blob([markdown(note,material,new Map(),drawings)],{type:'text/markdown;charset=utf-8'})
  const link=document.createElement('a')
  const url=URL.createObjectURL(blob)
  link.href=url
  link.download=note.title.replace(/[/\\:*?"<>|]/g,'-').slice(0,80)+(offline?'-离线包.zip':'-课程总结.md')
  link.click()
  setTimeout(()=>URL.revokeObjectURL(url),1000)
}
