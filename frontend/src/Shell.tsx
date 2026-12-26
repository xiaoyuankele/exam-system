import { useEffect, useRef, useState, type ReactNode } from 'react'
import { WorkspaceSearch } from './WorkspaceSearch'
import { TrashProvider } from './trash/Controls'
import { BoardHost } from './art/Drawings'
import { CaptureProvider, QuickNoteButton } from './capture/CaptureProvider'
import { BookOpen, BookOpenCheck, CalendarDays, ChartNoAxesCombined, Clock3, Ellipsis, History, House, LibraryBig, Map, Presentation, Search } from 'lucide-react'
import './shell.css'

const pages = {
  home: '今日任务', plan: '备考计划', time: '备考时间', learning: '学习中心',
  bank: '题库', review: '历次复盘', today: '今日任务', submitted: '作答复盘', practice: '自选练习',
  stats: '学习统计', mock: '限时模考', paper: '纸卷作答',
  materials: '课程与讲义', course:'讲义专项练习', knowledge: '知识地图',
}
type Section = keyof typeof pages

const groups = [
  { title: '日常', items: [
    { id: 'home', url: '/', title: '今日任务', short: '今日', Icon: House },
    { id: 'plan', url: '/plan', title: '备考计划', short: '计划', Icon: CalendarDays },
    { id: 'time', url: '/time', title: '备考时间', short: '时间', Icon: Clock3 },
  ] },
  { title: '知识学习', items: [
    { id: 'learning', url: '/learning', title: '学习中心', short: '学习', Icon: BookOpenCheck },
    { id: 'knowledge', url: '/knowledge', title: '知识地图', short: '考点', Icon: Map },
    { id: 'materials', url: '/materials', title: '课程与讲义', short: '课程', Icon: Presentation },
  ] },
  { title: '练习与复盘', items: [
    { id: 'bank', url: '/bank', title: '题库', short: '题库', Icon: LibraryBig },
    { id: 'review', url: '/review', title: '复盘', short: '复盘', Icon: History },
    { id: 'stats', url: '/stats', title: '学习统计', short: '统计', Icon: ChartNoAxesCombined },
  ] },
] as const

export function Shell({ section, children }: { section: Section, children: ReactNode }) {
  const active = section === 'today' ? 'home' : ['practice', 'mock', 'paper','course'].includes(section) ? 'bank' : section === 'submitted' ? 'review' : section
  const [search, setSearch] = useState(false)
  const previous = useRef<HTMLElement | null>(null)
  const more = useRef<HTMLButtonElement>(null)
  function open(target: HTMLElement | null) {
    previous.current = target
    document.getElementById('extra-pages')?.hidePopover?.()
    setSearch(true)
  }
  function close(destination?: HTMLElement) {
    setSearch(false)
    const target = destination ?? previous.current
    requestAnimationFrame(() => {
      target?.focus({ preventScroll: true })
      destination?.scrollIntoView({ block: 'center' })
    })
  }
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== 'k' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey ||
        event.isComposing || event.keyCode === 229 || event.defaultPrevented) return
      event.preventDefault()
      if (event.repeat || document.querySelector('dialog[open]') || ['today','practice','paper','mock'].includes(section)) return
      const target = document.activeElement
      if (target?.closest('input, textarea, select, [contenteditable], [role="textbox"]')) return
      open(target instanceof HTMLElement ? target : null)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [section])
  useEffect(() => {
    document.title = pages[section] + ' · 备考手记'
  }, [section])
  return (
    <CaptureProvider><TrashProvider><BoardHost><div className="study-shell">
      <a className="skip-link" href="#workspace">跳到正文</a>
      <header className="side-rail">
        <a href="/" className="wordmark">
          <span className="brand-icon"><BookOpen size={26} strokeWidth={1.6} aria-hidden /></span>备考手记
        </a>
        <button className="sidebar-search" aria-label="查找" aria-haspopup="dialog" onClick={e => open(e.currentTarget)}>
          <Search size={18} aria-hidden />查找 <kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>
        </button>
        <nav className="main-nav" aria-label="主导航">
          {groups.map(group => <div className="nav-group" key={group.title}>
            <span className="group-name">{group.title}</span>
            {group.items.map(({ id, Icon, url, title, short }) =>
              <a href={url} key={id} aria-label={title} className={['time','stats','materials','knowledge'].includes(id) ? 'wide-nav' : undefined}
                aria-current={active === id ? 'page' : undefined}>
                <Icon size={19} strokeWidth={1.7} aria-hidden />
                <span className="wide-label">{title}</span><span className="compact-label">{short}</span>
              </a>)}
          </div>)}
          <button ref={more} className="nav-more" popoverTarget="extra-pages" data-active={['time','stats','materials','knowledge'].includes(active)}>
            <Ellipsis size={19} />更多
          </button>
          <div id="extra-pages" popover="auto" className="extra-pages">
            <button className="mobile-search" aria-haspopup="dialog" onClick={() => open(more.current)}><Search size={17} />查找</button>
            <a href="/knowledge" aria-current={active === 'knowledge' ? 'page' : undefined}><Map size={17} />知识地图</a>
            <a href="/materials" aria-current={active === 'materials' ? 'page' : undefined}><Presentation size={17} />课程与讲义</a>
            <a href="/time" aria-current={active === 'time' ? 'page' : undefined}><Clock3 size={17} />备考时间</a>
            <a href="/stats" aria-current={active === 'stats' ? 'page' : undefined}><ChartNoAxesCombined size={17} />学习统计</a>
            <QuickNoteButton mobile />
          </div>
        </nav>
        <QuickNoteButton />
      </header>
      <main id="workspace" className="workspace">
        {['today', 'practice', 'mock', 'paper', 'submitted'].includes(section) && <div className="page-caption">{pages[section]}</div>}
        {children}
      </main>
      {search && <WorkspaceSearch close={close} />}
    </div></BoardHost></TrashProvider></CaptureProvider>
  )
}
