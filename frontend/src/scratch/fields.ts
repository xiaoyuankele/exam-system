import type { Batch, Sheet } from '../api/scratch'
import { localDay } from '../learning/summary'

export const today = () => localDay(new Date().toISOString())
export const statuses = {pending:'未提取',ready:'已提取',failed:'提取失败'}
export const parseTags = (text: string) =>
  [...new Set(text.split(/[,，、;；\n]/).map(s=>s.trim()).filter(Boolean))]

export function batchFields(day:string,topic:string,module:string,tags:string):Batch {
  return {day,topic:topic.trim(),module:module.trim(),tags:parseTags(tags)}
}

export function title(sheet: Sheet) {
  return sheet.topic || sheet.module || '未命名演草纸'
}

export function label(sheet: Sheet) {
  return [sheet.day,sheet.module,sheet.topic,...sheet.tags.map(tag=>'#'+tag)].filter(Boolean).join(' · ')
}
