import { useEffect, type ReactNode } from 'react'
import { BookOpen, BookOpenCheck, CalendarDays, ChartNoAxesCombined, Clock3, Ellipsis, History, House, LibraryBig, Map, NotebookPen, Presentation } from 'lucide-react'
import './shell.css'

const pages = {
  home: '今日任务', plan: '备考计划', time: '备考时间', learning: '学习中心',
  bank: '题库', review: '历次复盘', today: '今日任务', submitted: '作答复盘', practice: '自选练习',
  stats: '学习统计', mock: '限时模考', paper: '纸卷作答',
  materials: '课程与讲义', knowledge: '知识地图',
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
  const active = section === 'today' ? 'home' : ['practice', 'mock', 'paper'].includes(section) ? 'bank' : section === 'submitted' ? 'review' : section
  useEffect(() => {
    document.title = pages[section] + ' · 备考手记'
  }, [section])
  return (
    <div className="study-shell">
      <a className="skip-link" href="#workspace">跳到正文</a>
      <header className="side-rail">
        <a href="/" className="wordmark">
          <span className="brand-icon"><BookOpen size={26} strokeWidth={1.65} aria-hidden /></span>备考手记
        </a>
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
          <button className="nav-more" popoverTarget="extra-pages" data-active={['time','stats','materials','knowledge'].includes(active)}>
            <Ellipsis size={19} />更多
          </button>
          <div id="extra-pages" popover="auto" className="extra-pages">
            <a href="/knowledge" aria-current={active === 'knowledge' ? 'page' : undefined}><Map size={17} />知识地图</a>
            <a href="/materials" aria-current={active === 'materials' ? 'page' : undefined}><Presentation size={17} />课程与讲义</a>
            <a href="/time" aria-current={active === 'time' ? 'page' : undefined}><Clock3 size={17} />备考时间</a>
            <a href="/stats" aria-current={active === 'stats' ? 'page' : undefined}><ChartNoAxesCombined size={17} />学习统计</a>
            <a href="/learning?quick=1"><NotebookPen size={17} />随手记</a>
          </div>
        </nav>
        <a href="/learning?quick=1" className="sidebar-note"><NotebookPen size={17} aria-hidden />随手记</a>
      </header>
      <main id="workspace" className="workspace">
        {['today', 'practice', 'mock', 'paper', 'submitted'].includes(section) && <div className="page-caption">{pages[section]}</div>}
        {children}
      </main>
    </div>
  )
}
