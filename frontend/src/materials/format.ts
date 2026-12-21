import { getLearning, type LearningRecord, type MaterialDetail, type MaterialInfo, type MaterialSegment } from '../api'
import { conceptUrl, entryFields, sourceText } from '../learning/summary'

export const formats = { pdf: 'PDF 讲义', text: '文稿', video: '视频课', audio: '音频课' }
export const sources = { original: '原件文本', machine: '机器转写 · 待核对', manual: '本人字幕' }
export const isMedia = (info: MaterialInfo) => info.kind === 'audio' || info.kind === 'video'

export function materialUrl(id: string, position?: number) {
  return '/materials/' + encodeURIComponent(id) + (position === undefined ? '' : '?position=' + position)
}

export function fileSize(bytes: number) {
  if (!Number.isFinite(bytes)) return ''
  if (bytes < 1024) return bytes + ' B'
  const unit = bytes >= 1024 ** 2 ? 2 : 1
  return Number((bytes / 1024 ** unit).toFixed(2)) + (unit === 2 ? ' MiB' : ' KiB')
}

export function pdfDetails(item: MaterialInfo) {
  return item.kind === 'pdf' ? ' · ' + [item.segment_count + ' 页',fileSize(item.size)].filter(Boolean).join(' · ') : ''
}

export function clock(seconds: number, precise = false) {
  const ms = Math.round(seconds * 1000)
  const parts = [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
  const base = parts.map(value => String(value).padStart(2, '0')).join(':')
  return precise ? base + '.' + String(ms % 1000).padStart(3, '0') : base
}

export function locationText(kind: MaterialInfo['kind'], position: number) {
  if (kind === 'pdf') return '第 ' + position + ' 页'
  if (kind === 'text') return '第 ' + position + ' 段'
  return clock(position, position % 1 !== 0)
}

export function limitPosition(info: MaterialInfo, value: number) {
  const position = Number.isFinite(value) ? value : info.position
  if (isMedia(info)) return Math.min(info.duration_seconds ?? Infinity, Math.max(0, position))
  return Math.max(1, Math.min(info.segment_count, Math.trunc(position)))
}

export function activeSegment(segments: MaterialSegment[], position: number) {
  let low = 0
  let high = segments.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (segments[mid].position <= position) low = mid + 1
    else high = mid
  }
  return low - 1
}

export function untimed({ material, segments }: MaterialDetail) {
  return isMedia(material) && segments.length > 0 && segments.every(s => s.position === 0)
}

export function transcriptText(detail: MaterialDetail) {
  const { material, segments } = detail
  if (!segments.length || untimed(detail)) return segments.map(s => s.text).join('\n')
  return 'WEBVTT\n\n' + segments.map(({ position, text }, index) => {
    const next = segments[index + 1]?.position
    const end = next > position ? next : Math.min(position + 3, material.duration_seconds ?? Infinity)
    return clock(position, true) + ' --> ' + clock(end, true) + '\n' + text
  }).join('\n\n')
}

// A course quick note reuses its archive entry ID for the bookmark. A concept
// alone can contain notes from many classes and doesn't identify a record.
async function linkedNotes({ material, bookmarks }: MaterialDetail) {
  const ids = new Set(bookmarks.filter(mark => mark.concept_id).map(mark => mark.id))
  const records = new Map<string, LearningRecord | null>()
  if (!ids.size) return { records, notice: '' }
  try {
    const { concepts } = await getLearning()
    for (const topic of concepts) {
      for (const record of topic.records) {
        if (!ids.has(record.id) || record.source_id !== 'material-' + material.id) continue
        // Imports on different dates could reuse an entry ID. Avoid guessing.
        records.set(record.id, records.has(record.id) ? null : record)
      }
    }
  } catch {
    records.clear()
    return { records, notice: '学习记录读取失败，已导出原书签与概念链接。可稍后重新导出。' }
  }
  const unmatched = [...ids].filter(id => !records.get(id)).length
  return { records, notice: unmatched ? `有 ${unmatched} 条关联书签未匹配到唯一的课段速记，已保留书签与概念链接。` : '' }
}

export async function exportNotes(detail: MaterialDetail) {
  const { material, bookmarks, segments } = detail
  const { records, notice } = await linkedNotes(detail)
  const hasPositions = !untimed(detail)
  const absolute = (position: number) => location.origin + materialUrl(material.id, position)
  const lines = [
    '# ' + material.title, '', '科目　' + material.module, '原件　' + material.filename,
    '', '[回到课程](' + absolute(material.position) + ')',
  ]
  if (material.transcript_source) lines.push('', '文本来源　' + sources[material.transcript_source])
  for (const bookmark of bookmarks) {
    const index = hasPositions ? activeSegment(segments, bookmark.position) : -1
    lines.push('', '## [' + locationText(material.kind, bookmark.position) + '](' + absolute(bookmark.position) + ')')
    const record = records.get(bookmark.id)
    if (!record || (bookmark.note && !entryFields.some(([key]) => record[key] === bookmark.note))) {
      lines.push('', bookmark.note ? '**书签**　' + bookmark.note : '位置书签')
    }
    if (record) {
      lines.push('', '**课段速记**　' + record.concept + ' · ' + sourceText(record))
      for (const [key, label] of entryFields) {
        if (record[key]) lines.push('', '**' + label + '**　' + record[key])
      }
    }
    if (bookmark.concept_id) lines.push('', '[关联概念](' + location.origin + conceptUrl(bookmark.concept_id) + ')')
    const excerpt = segments[index]?.text.trim()
    if (excerpt) lines.push('', isMedia(material) ? '字幕摘录' : '原文摘录', '', '> ' + excerpt.slice(0, 300).replaceAll('\n', '\n> ') + (excerpt.length > 300 ? '…' : ''))
  }
  if (!bookmarks.length) lines.push('', '暂未添加书签或疑问。')
  const url = URL.createObjectURL(new Blob([lines.join('\n') + '\n'], { type: 'text/markdown;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = material.title.replace(/[/\\:*?"<>|]/g, '-').slice(0, 60) + '-课程笔记.md'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  return notice
}
