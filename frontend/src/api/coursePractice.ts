import { request, writeJson } from './index'
import type { components } from './schema'
import type { Saved } from './materialQuestions'

type S=components['schemas']
export type Example=S['CourseExample']
export type Selection=S['CourseSelection']
export type Publication=S['CoursePublish']
export type Exposure=S['CourseExposure']['exposure']
export type Match=S['CourseMatch']
const base='/api/course-practice'
const path=(item:Saved)=>'/api/materials/'+encodeURIComponent(item.material_id)+'/questions/'+encodeURIComponent(item.id)

export function getMatches(item:Saved,signal:AbortSignal) {
  return request<S['CourseMatches']>(path(item)+'/matches',{signal})
}
export function publish(item:Saved,input:Publication) {
  return writeJson<S['CoursePublished']>(path(item)+'/publish','POST',input)
}
export function examples(signal:AbortSignal) {
  return request<S['CourseExamples']>(base+'/examples',{signal})
}
export function setExposure(item:Saved,exposure:Exposure) {
  return writeJson<Saved>(base+'/exposures/'+encodeURIComponent(item.id),'PUT',{
    base_revision:item.revision,exposure,
  } satisfies S['CourseExposure'])
}
export function createSet(id:string,items:Selection[]) {
  return writeJson<S['CourseSetResult']>(base+'/sets/'+encodeURIComponent(id),'PUT',{items} satisfies S['CourseSet'])
}
export function courseStats(signal:AbortSignal,task?:string) {
  return request<S['CourseStats']>(base+'/stats'+(task?'?task_id='+encodeURIComponent(task):''),{signal})
}
