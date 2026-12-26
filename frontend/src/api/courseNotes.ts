import { request, writeJson } from './index'
import type { components } from './schema'

type S = components['schemas']
export type Note = S['CourseNote']
export type Source = S['NoteSource']
export type Ref = S['NoteRef']
export type Input = S['CourseNoteInput']
export type Block = S['NoteBlock']
export type Filter = Partial<Pick<Ref,'kind'|'module'|'topic'>> & {material_id?: string, ref_id?: string}

const root = (id: string) => '/api/materials/' + encodeURIComponent(id)
const path = (mid: string,id: string) => root(mid) + '/notes/' + encodeURIComponent(id)
export function listNotes(query:string,signal:AbortSignal) {
  return request<S['CourseNoteList']>('/api/course-notes?'+query,{signal})
}
export function listSources(mid:string,query:string,signal:AbortSignal) {
  return request<S['NoteSourceList']>(root(mid)+'/note-sources?'+query,{signal})
}
export function getNote(mid:string,id:string,signal?:AbortSignal) {
  return request<Note>(path(mid,id),{signal})
}
export function historyOf(mid:string,id:string,signal:AbortSignal) {
  return request<S['CourseNoteHistory']>(path(mid,id)+'/history',{signal})
}
export function putNote(mid:string,id:string,input:Input) {
  return writeJson<Note>(path(mid,id),'PUT',input)
}

export function uploadImage(mid:string,id:string,data:S['NoteImageInput']) {
  return writeJson<S['NoteImage']>(path(mid,id)+'/images','POST',data)
}

export function imageUrl(mid:string,id:string,asset:string) {
  return path(mid,id)+'/images/'+encodeURIComponent(asset)
}
