import katex from 'katex'
import 'katex/dist/katex.min.css'

export function mathMarkup(text:string,display=false) {
  if (!text.trim() || text.length>5000 || /\\(?:href|url|includegraphics|html\w+|class|style|gdef|global|def|let|newcommand|renewcommand)\b/i.test(text))
    throw new Error('不支持空公式、超长内容、外部资源或自定义指令。')
  return katex.renderToString(text,{displayMode:display,throwOnError:true,trust:false,
    maxExpand:400,maxSize:12,strict:'ignore',output:'htmlAndMathml'})
}
