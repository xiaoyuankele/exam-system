import MarkdownIt from 'markdown-it'
import { mathMarkup } from './math'

// No user-specified HTML, links, images or autolinks. Only use generated local
// asset URLs in the image and reference components, never the Markdown parser.
const md=new MarkdownIt({html:false,linkify:false,breaks:true,maxNesting:24})
md.disable(['image','link','autolink'])
md.inline.ruler.before('escape','inline_math',(state,silent)=>{
  const start=state.pos
  if(state.src[start]!=='$' || state.src[start+1]==='$') return false
  let end=start+1
  while(end<state.posMax && state.src[end]!=='\n') {
    if(state.src[end]==='$' && state.src[end-1]!=='\\') break
    end++
  }
  if(end>=state.posMax || state.src[end]!=='$' || end===start+1) return false
  if(!silent) state.push('inline_math','math',0).content=state.src.slice(start+1,end)
  state.pos=end+1
  return true
})
md.renderer.rules.inline_math=(tokens,i)=>{
  const raw=tokens[i].content
  try {return mathMarkup(raw)}
  catch {return '<span class="write-warning">'+md.utils.escapeHtml('$'+raw+'$（请核对公式）')+'</span>'}
}

export default function Markdown({text}:{text:string}) {
  try {
    const html=md.render(text)
    return <div className="md-view" dangerouslySetInnerHTML={{__html:html}}/>
  } catch {return <div className="write-warning">无法排版，请核对 Markdown 源码。</div>}
}
