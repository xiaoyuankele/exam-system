import type { QuestionResult } from './api'
import { IllustratedText } from './QuestionContent'
import { answerText, type QuestionType } from './objective'

export const outcomeText = { correct: '答对', wrong: '答错', unanswered: '未答', written: '已写' }

export function AnswerComparison({ labels, result, selected, type }: {
  type?: QuestionType
  labels: ReadonlyMap<string, string>, result: QuestionResult, selected?: string
}) {
  function letterFor(id: string | null) {
    return id == null ? '未记录' : answerText(result.question_type ?? type, id, labels)
  }
  const hasExplanation = result.explanation.trim() || result.explanation_images.length > 0
  return (
    <section className="answer-comparison" aria-labelledby="comparison-heading">
      <h3 id="comparison-heading">答题对照</h3>
      <dl className="comparison-choices">
        <div><dt>我的选择</dt><dd className={'outcome-' + result.outcome}>{selected === undefined ? '未答' : letterFor(selected)}</dd></div>
        <div><dt>参考答案</dt><dd>{letterFor(result.correct_option_id)}</dd></div>
      </dl>
      <h4>题源解析</h4>
      <div className="source-explanation">
        {hasExplanation
          ? <IllustratedText text={result.explanation} images={result.explanation_images} />
          : '暂无题源解析。'}
      </div>
    </section>
  )
}
