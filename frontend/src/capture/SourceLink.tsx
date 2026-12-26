import type { Capture, LearningConcept, MaterialInfo } from '../api'
import { mapUrl } from '../knowledge/topics'
import { conceptUrl, practiceUrl } from '../learning/summary'
import { locationText, materialUrl } from '../materials/format'
import { inboxUrl } from './CaptureProvider'

export function originalUrl(sourceId: string) {
  return sourceId?.startsWith('capture:') ? inboxUrl + '&capture=' + encodeURIComponent(sourceId.slice(8)) : null
}

export function SourceLink({ item, materials, concepts }: { item: Capture, materials: MaterialInfo[], concepts: LearningConcept[] }) {
  const c = item.context
  let name = c.title ?? c.concept ?? ''
  let href = ''
  switch (c.kind) {
    case 'material': {
      if (!c.material_id) break
      const info = materials.find(value => value.id === c.material_id)
      href = materialUrl(c.material_id, c.position ?? undefined)
      const snapshot = [c.module,c.title].filter(Boolean).join(' · ')
      const changed = info && ((c.title && info.title !== c.title) || (c.module && info.module !== c.module))
      name = (info?.title || name || '课程') + (c.position == null ? '' : ' · ' +
        (info ? locationText(info.kind, c.position) : '位置 ' + c.position))
      if(item.source_missing) return <span>{name} · 原资料暂不可用</span>
      return <><a href={href}>回到{name}</a>{changed && <span>记录时　{snapshot}</span>}</>
    }
    case 'plan':
      if (c.plan_item_id) href = '/plan?day=' + (item.source_plan_day ?? item.day) + '#item-' + encodeURIComponent(c.plan_item_id)
      break
    case 'knowledge':
      if (item.source_missing || (c.concept_id && !concepts.some(topic=>topic.id===c.concept_id)))
        return <span>{name || '原概念'} · 暂不可用</span>
      if (c.module && c.concept) href = mapUrl({ module: c.module, topic: c.concept }, undefined, c.concept_id ?? undefined)
      else if (c.concept_id) href = conceptUrl(c.concept_id)
      name = [c.module, c.concept].filter(Boolean).join(' · ')
      break
    case 'practice':
    case 'review':
      if (c.task_id) {
        href = c.concept_id ? practiceUrl(c.task_id, c.concept_id) : '/practice/' + encodeURIComponent(c.task_id)
        if (c.question_id) href += (c.concept_id ? '&' : '?') + 'question=' + encodeURIComponent(c.question_id)
      }
      name = (c.kind === 'practice' ? '练习' : '复盘') + ' · ' + name
      break
  }
  return href ? <a href={href}>回到{c.question_id ? '原题 · ' : ''}{name || '原处'}</a> : <span>{name || '手动速记'}</span>
}
