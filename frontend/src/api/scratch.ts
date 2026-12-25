import { request, requestResponse, writeJson } from './index'
import type { components } from './schema'

type Schema = components['schemas']
export type Sheet = Schema['Sheet']
export type SheetList = Schema['ScratchList']
export type Batch = Required<Schema['ScratchBatch']>
export type Transfer = Schema['ScratchTransfer']
// The server supplies defaults only for omitted fields. A patch must not reset them.
export type Changes = Partial<Omit<Schema['ScratchPatch'],'base_revision'>>
export type Filters = Record<'start'|'end'|'q'|'topic'|'module'|'reviewed',string>

const base = '/api/scratch'
const path = (id: string) => base + '/' + encodeURIComponent(id)

export function uploadSheet(body: Schema['ScratchUpload']) {
  return writeJson<Schema['ScratchResult']>(base,'POST',body)
}

export function listSheets(filters: URLSearchParams, signal?: AbortSignal) {
  return request<SheetList>(base + '?' + filters, {signal})
}

export function getSheet(id: string, signal?: AbortSignal) {
  return request<Sheet>(path(id),{signal})
}

export function patchSheet(id: string, revision: number, changes: Changes) {
  return writeJson<Sheet>(path(id),'PATCH',{...changes,base_revision:revision})
}

export function extractSheet(item: Sheet) {
  return writeJson<Sheet>(path(item.id) + '/extract','POST',{base_revision:item.revision} satisfies Schema['ScratchRevision'])
}

export function startTransfer(batch: Batch) {
  return writeJson<Transfer>(base + '/transfer','POST',batch)
}

export async function endTransfer(id: string) {
  await requestResponse(base + '/transfer/' + encodeURIComponent(id),{method:'DELETE',keepalive:true})
}

export async function downloadSheets(filters: URLSearchParams) {
  const result = await request<Schema['ScratchExport']>(base+'/export?'+filters,{})
  const url = URL.createObjectURL(new Blob([JSON.stringify(result,null,2)],{type:'application/json;charset=utf-8'}))
  const link = document.createElement('a')
  link.href = url
  link.download = ['演草纸',filters.get('start'),filters.get('end')].filter(Boolean).join('-')+'.json'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(url),1000)
  return result.total
}
