import type { components } from './schema'
import { ApiError, request, requestResponse, writeJson } from './index'

type S=components['schemas']
export type Owner=S['ArtworkOwner']
export type Source=S['ArtworkSource']
export type Summary=S['ArtworkSummary']
export type Drawing=S['Artwork']
export type Scene=S['ArtworkScene']
export type Stroke=S['ArtworkStroke']
export type Input=S['ArtworkInput']
const path=(id:string)=>'/api/artworks/'+encodeURIComponent(id)
const sameOwner=(a:Owner,b:Owner)=>a.kind===b.kind && a.id===b.id &&
  (a.question_id??null)===(b.question_id??null) && (!b.material_id || a.material_id===b.material_id)

// Only use local canonical asset endpoints. Source links also require the
// server's explicit permission (the PDF may have been recycled).
function verify<T extends Summary>(item:T,owner:Owner,id:string) {
  const base=path(id)
  if(!sameOwner(item.owner,owner) || item.id!==id || item.preview_url!==base+'/preview' ||
    item.original_url && item.original_url!==base+'/original') throw new ApiError(409,'画稿归属或图片地址不符。')
  const src=item.source
  if(item.source_url && (!src || item.source_url!=='/materials/'+encodeURIComponent(src.material_id)+'?position='+src.page))
    throw new ApiError(409,'请核对画稿的原页来源。')
  return item
}
export async function getDrawing(id:string,owner:Owner,signal?:AbortSignal) {
  return verify(await request<Drawing>(path(id),{signal}),owner,id)
}
export async function listDrawings(owner:Owner,signal?:AbortSignal) {
  const params=new URLSearchParams({kind:owner.kind,id:owner.id})
  if(owner.question_id)params.set('question_id',owner.question_id)
  const {items}=await request<S['ArtworkList']>('/api/artworks?'+params,{signal})
  return items.map(item=>verify(item,owner,item.id))
}
export async function saveDrawing(id:string,body:Input) {
  return verify(await writeJson<Summary>(path(id),'PUT',body),body.owner,id)
}
export async function removeDrawing(item:Summary) {
  await requestResponse(path(item.id)+'?base_revision='+item.revision,{method:'DELETE'})
}
