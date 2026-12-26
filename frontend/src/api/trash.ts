import type { components } from './schema'
import { request, writeJson } from './index'

type S = components['schemas']
export type Target = S['TrashTarget']
export type Preview = S['TrashPreview']
export type Item = S['TrashItem']
export type Operation = S['TrashRequest']
export type Action = Operation['action']

export function getTrash(signal?:AbortSignal) {
  return request<S['TrashList']>('/api/trash',{signal})
}

export function previewTrash(request:Operation) {
  return writeJson<Preview>('/api/trash/preview','POST',request)
}

export function applyTrash(request:Operation,token:string,confirmed:boolean) {
  const body={...request,token,...(request.action==='purge' && confirmed ? {confirm_permanent:true} : {})}
  return writeJson<S['TrashResult']>('/api/trash/apply','POST',body)
}
