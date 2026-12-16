import { Fragment, useState, type ReactNode } from 'react'
import type { Question } from './api'

type Picture = Question['images'][number]

export function optionLabels(options: Question['options']) {
  const useOriginal = options.every(option => /^[A-Z]$/.test(option.id))
  return new Map(options.map((option, index) => {
    const position = index < 26 ? String.fromCharCode(65 + index) : String(index + 1)
    return [option.id, useOriginal ? option.id : position]
  }))
}

function QuestionPicture({ image }: { image: Picture }) {
  const [failed, setFailed] = useState(false)
  return failed
    ? <span className="picture-error" role="status"><strong>配图加载失败</strong> {image.alt}</span>
    : <img src={image.url} alt={image.alt} onError={() => setFailed(true)} />
}

type IllustratedProps = {
  text: string
  images?: Picture[]
  renderPart?: (content: ReactNode, start: number, end: number) => ReactNode
}

export function IllustratedText({ text, images = [], renderPart }: IllustratedProps) {
  const referenced = new Set<number>()
  let offset = 0
  const pieces = text.split(/(\[\[image:\d+\]\])/g).map((part, index) => {
    if (!part) return null
    const start = offset
    offset += part.length
    let content: ReactNode = part
    const marker = /^\[\[image:(\d+)\]\]$/.exec(part)
    if (marker) {
      const position = Number(marker[1]) - 1
      const image = images[position]
      referenced.add(position)
      content = image
        ? <span className="inline-picture"><QuestionPicture key={image.url} image={image} /></span>
        : <span className="picture-error">配图缺失</span>
    }
    return <Fragment key={index}>{renderPart ? renderPart(content, start, offset) : content}</Fragment>
  })
  return <>
    {pieces}
    {images.map((image, index) => !referenced.has(index) && (
      <span className="question-figure" key={index}><QuestionPicture key={image.url} image={image} /></span>
    ))}
  </>
}

export function MaterialBlock({ material }: { material: NonNullable<Question['material']> }) {
  const [full, setFull] = useState(false)
  const long = material.text.length > 450 || material.images.length > 1
  return (
    <details className="material-block" open>
      <summary>阅读材料</summary>
      <p className={long && !full ? 'scrollable-material' : undefined} tabIndex={long && !full ? 0 : undefined}>
        <IllustratedText text={material.text} images={material.images} />
      </p>
      {long && <button className="material-size" type="button" aria-pressed={full} onClick={() => setFull(!full)}>
        {full ? '限制材料高度' : '展开完整材料'}
      </button>}
    </details>
  )
}
