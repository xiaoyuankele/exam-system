import { ArrowLeft, CalendarCheck2, GitBranch, ListTree, NotebookPen } from 'lucide-react'
import { errorMessage } from '../useRead'
import './tools.css'

const views = {
  scratch: { label: '演草纸', icon: NotebookPen },
  outlines: { label: '幕布大纲', icon: ListTree },
  network: { label: '知识网络', icon: GitBranch },
  strategy: { label: '个性化建议', icon: CalendarCheck2 },
}
type View = keyof typeof views

export function networkUrl(id: string) {
  return '/learning?view=network&concept=' + encodeURIComponent(id)
}

export function outlineUrl(document: string, version?: number, node?: string) {
  const params = new URLSearchParams({view:'outlines'})
  if (document) params.set('document',document)
  if (version) params.set('version', String(version))
  if (node) params.set('node',node)
  return '/learning?' + params
}

export function LearningTools({ view }: {view?: View}) {
  return <nav className="study-tools" aria-label="学习工具">
    {view && <a href="/learning"><ArrowLeft size={15}/>返回学习中心</a>}
    {(Object.keys(views) as View[]).map(name => {
      const { label, icon: Icon } = views[name]
      return <a key={name} href={'/learning?view=' + name} aria-current={name === view ? 'page' : undefined}>
        <Icon size={17}/>{label}</a>
    })}
  </nav>
}

export function ReadError({error, retry}: {error: unknown, retry: () => void}) {
  return <p className="learn-error" role="alert">{errorMessage(error)} <button className="learn-link" onClick={retry}>重试读取</button></p>
}
