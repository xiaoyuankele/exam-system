import type { Annotation, Question } from './api'
import { AnnotatedText } from './AnnotatedText'
import { QuickMath } from './writing/QuickMath'
import type { useAnnotations } from './useAnnotations'

export type AnnotationControls = ReturnType<typeof useAnnotations>

type FieldProps = {
  questionId: string
  optionId?: string
  optionLetter?: string
  text: string
  images?: Question['images']
  annotations: Annotation[]
  controls?: AnnotationControls
  disabled: boolean
}

export function AnnotationField({ questionId, optionId, optionLetter, text, images, annotations, controls, disabled }: FieldProps) {
  const target = optionId === undefined ? 'stem' : 'option'
  const belongsHere = (item: Annotation) => item.question_id === questionId
    && item.target === target && item.option_id === (optionId ?? null)
  const saved = annotations.filter(belongsHere)
  const editor = controls?.editor && belongsHere(controls.editor) ? controls.editor : null
  const existing = editor && saved.some(item => item.id === editor.id)
  const editable = controls && controls.ready && !disabled && !controls.busy
    && (!controls.error || controls.editor !== null)

  async function open(item: Annotation) {
    if (!controls || !editable || controls.editor?.id === item.id) return
    if (controls.editor && !await controls.flush()) return
    controls.begin(item)
  }

  function mark(start: number | null, end: number | null, quote: string) {
    const previous = saved.find(item => item.start === start && item.end === end)
    void open(previous ?? {
      id: crypto.randomUUID(), question_id: questionId, target, option_id: optionId ?? null,
      start, end, quote, note: '',
    })
  }

  const wholeOption = target === 'option' && !text.replace(/\[\[image:\d+\]\]/g, '').trim() && Boolean(images?.length)
  return (
    <>
      <div className={target === 'stem' ? 'stem' : 'option-text'} id={target === 'stem' ? 'question-stem' : undefined}>
        <AnnotatedText text={text} images={images} annotations={saved}
          onRange={editable ? mark : undefined} onEdit={editable ? open : undefined} />
      </div>
      {wholeOption && controls && !editor && !saved.some(item => item.start === null) && (
        <button type="button" className="whole-option-note" aria-label={'批注选项 ' + optionLetter}
          disabled={!editable} onClick={() => mark(null, null, '')}>整项括注</button>
      )}
      {editor && controls && (
        <div className="annotation-editor" key={editor.id} role="group" aria-label="编辑标注"
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || controls.busy || disabled) return
            if (event.key === 'Escape') controls.cancel()
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault()
              void controls.save()
            }
          }}>
          <p className="annotation-quote">{editor.quote
            ? '「' + editor.quote.replace(/\[\[image:\d+\]\]/g, '〔图〕') + '」'
            : '选项 ' + optionLetter + ' · 整项'}</p>
          <label>括注<textarea id="annotation-note" autoFocus rows={2} placeholder="写下理由，留空可只标记原文"
            value={editor.note} disabled={controls.loading || controls.busy || disabled}
            onChange={event => controls.changeNote(event.target.value)} /></label>
          <QuickMath field="annotation-note" disabled={controls.loading || controls.busy || disabled}/>
          {controls.ready && controls.error && <p role="alert" className="submit-error">{controls.error}</p>}
          <div className="annotation-actions">
            <button type="button" className="primary" disabled={!controls.ready || controls.busy || disabled}
              onClick={() => void controls.save()}>{controls.busy ? '处理中…' : controls.deleting ? '重试删除标注' : '保存标注'}</button>
            <button type="button" className="secondary" disabled={controls.busy || disabled} onClick={controls.cancel}>取消</button>
            {existing && !controls.deleting && <button type="button" className="remove-note" disabled={!controls.ready || controls.busy || disabled}
              onClick={() => void controls.remove()}>删除标注</button>}
          </div>
        </div>
      )}
    </>
  )
}
