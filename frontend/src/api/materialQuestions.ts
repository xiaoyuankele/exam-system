import { request, writeJson } from './index'
import type { components } from './schema'

type Schema = components['schemas']
export type Status = Schema['AIStatus']
export type Candidate = Schema['Candidate']
export type Saved = Schema['SavedQuestion']
export type Extraction = Schema['ExtractionInput']
export type Result = Schema['ExtractionResult']

const path = (id:string) => '/api/materials/' + encodeURIComponent(id) + '/questions'

export function getStatus(signal?:AbortSignal) {
  return request<Status>('/api/ai/status',{signal})
}

export function extract(id:string,input:Extraction) {
  return writeJson<Result>(path(id)+'/extract','POST',input)
}

export function listExamples(id:string,signal?:AbortSignal) {
  return request<Schema['SavedQuestionList']>(path(id),{signal})
}

export function confirmExample(id:string,input:Schema['QuestionConfirmation']) {
  return writeJson<Schema['SavedQuestionResult']>(path(id),'POST',input)
}

export function patchExample(id:string,item:string,input:Schema['SavedQuestionPatch']) {
  return writeJson<Saved>(path(id)+'/'+encodeURIComponent(item),'PATCH',input)
}
