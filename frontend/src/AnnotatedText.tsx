import { Fragment, useRef, type MouseEvent, type ReactNode } from 'react'
import type { Annotation, Question } from './api'
import { IllustratedText } from './QuestionContent'
import './annotated-text.css'

type Props = {
  text: string
  images?: Question['images']
  annotations: Annotation[]
  onRange?: (start: number, end: number, quote: string) => void
  onEdit?: (annotation: Annotation) => void
}

type TextAnnotation = Annotation & { start: number, end: number }

// The DOM also contains pictures and the reader's notes. Only source fragments
// contribute offsets, and a picture inside the source occupies its whole marker.
function sourceOffset(field: HTMLElement, node: Node, offset: number, edge: 'start' | 'end', length: number) {
  if (!field.contains(node)) return null
  const element = node instanceof Element ? node : node.parentElement
  if (element?.closest('[data-annotation-note]')) return null

  const point = document.createRange()
  point.setStart(node, offset)
  point.collapse(true)
  for (const part of field.querySelectorAll<HTMLElement>('[data-source-start]')) {
    const start = Number(part.dataset.sourceStart)
    if (part.contains(node)) {
      if (part.hasAttribute('data-source-image')) {
        if (node === part) return offset === 0 ? start : Number(part.dataset.sourceEnd)
        return edge === 'start' ? start : Number(part.dataset.sourceEnd)
      }
      const prefix = document.createRange()
      prefix.selectNodeContents(part)
      prefix.setEnd(node, offset)
      return start + prefix.toString().length
    }
    if (point.comparePoint(part, 0) >= 0) return start
  }
  return length
}

function splitsSurrogate(text: string, offset: number) {
  const left = text.charCodeAt(offset - 1)
  const right = text.charCodeAt(offset)
  return left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff
}

function Note({ item, onEdit }: { item: Annotation, onEdit?: Props['onEdit'] }) {
  const whole = item.start === null
  const caption = item.note ? '（' + item.note + '）' : whole ? '整项已标记' : '✎'
  if (!onEdit) {
    return item.note || whole ? <span data-annotation-note="" className="annotation-note">{caption}</span> : null
  }
  const name = item.note ? '编辑批注：' + item.note : whole ? '编辑整项标记' : '编辑标记：' + item.quote
  return (
    <button type="button" data-annotation-note="" className="annotation-note" aria-label={name} onClick={event => {
      event.preventDefault()
      event.stopPropagation()
      onEdit(item)
    }}>{caption}</button>
  )
}

export function AnnotatedText({ text, images, annotations, onRange, onEdit }: Props) {
  const suppressClick = useRef(false)
  const pressedNote = useRef(false)
  const ranges = annotations.filter((a): a is TextAnnotation => a.start !== null && a.end !== null)
  const whole = annotations.filter(a => a.start === null && a.end === null)

  function selected(event: MouseEvent<HTMLSpanElement>) {
    if (!onRange || event.button !== 0 || pressedNote.current) return
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return
    const range = selection.getRangeAt(0)
    const field = event.currentTarget
    let start = sourceOffset(field, range.startContainer, range.startOffset, 'start', text.length)
    let end = sourceOffset(field, range.endContainer, range.endOffset, 'end', text.length)
    if (start === null || end === null || start >= end) return
    if (splitsSurrogate(text, start)) start -= 1
    if (splitsSurrogate(text, end)) end += 1
    suppressClick.current = true
    onRange(start, end, text.slice(start, end))
  }

  function renderPart(content: ReactNode, start: number, end: number) {
    const isPicture = typeof content !== 'string'
    const ends = new Set([end])
    if (!isPicture) {
      for (const annotation of ranges) {
        if (annotation.start > start && annotation.start < end) ends.add(annotation.start)
        if (annotation.end > start && annotation.end < end) ends.add(annotation.end)
      }
    }
    let previous = start
    return [...ends].sort((a, b) => a - b).map(stop => {
      const from = previous
      previous = stop
      const mark = ranges.find(a => a.start < stop && from < a.end)
      const Tag = mark ? 'mark' : 'span'
      return (
        <Fragment key={from}>
          <Tag data-source-start={from} data-source-end={stop} data-source-image={isPicture ? '' : undefined}
            data-annotation-mark={mark?.id} className={mark ? 'annotation-mark' : undefined}>
            {isPicture ? content : text.slice(from, stop)}
          </Tag>
          {ranges.filter(a => a.end === stop).map(a => <Note key={a.id} item={a} onEdit={onEdit} />)}
        </Fragment>
      )
    })
  }

  function click(event: MouseEvent<HTMLSpanElement>) {
    if (suppressClick.current && event.detail !== 0) {
      suppressClick.current = false
      event.preventDefault()
      event.stopPropagation()
      return
    }
    const element = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-annotation-mark]') : null
    const mark = element && ranges.find(a => a.id === element.dataset.annotationMark)
    if (mark && onEdit) {
      event.preventDefault()
      event.stopPropagation()
      onEdit(mark)
    }
  }

  return (
    <span className={'annotated-text' + (whole.length ? ' annotated-whole' : '')} data-editable={onEdit ? '' : undefined}
      onMouseDown={event => {
        suppressClick.current = false
        pressedNote.current = event.target instanceof Element && !!event.target.closest('[data-annotation-note]')
      }} onMouseUp={selected} onClickCapture={click}>
      <IllustratedText text={text} images={images} renderPart={renderPart} />
      {whole.map(a => <Note key={a.id} item={a} onEdit={onEdit} />)}
    </span>
  )
}
