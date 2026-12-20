import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type MutableRefObject, type ReactNode } from 'react'
import { NotebookPen, X } from 'lucide-react'
import type { Capture, CaptureContext } from '../api'
import { localDay } from '../learning/summary'
import { protectTabMedia } from './media'
import './capture.css'

const CaptureDialog = lazy(() => import('./CaptureDialog'))
export const inboxUrl = '/learning?view=captures'
export type CaptureSource = {
  context: CaptureContext
  day?: string
  label?: string
  detail?: (position?: number) => void
  saved?: (item: Capture) => void
}
type SourceReader = () => CaptureSource | undefined
const NoteContext = createContext<{
  source: MutableRefObject<SourceReader | undefined>
  open: (override?: CaptureSource) => void
} | null>(null)

export function useCapture(read?: SourceReader) {
  const { source, open } = useContext(NoteContext)!
  useLayoutEffect(() => {
    if (!read) return
    source.current = read
    return () => { if (source.current === read) source.current = undefined }
  }, [read, source])
  return open
}

export function QuickNoteButton({ mobile = false }: { mobile?: boolean }) {
  const open = useCapture()
  return <button type="button" data-capture aria-haspopup="dialog" aria-keyshortcuts="Control+Shift+S Meta+Shift+S"
    className={mobile ? 'mobile-search' : 'sidebar-note'} title="随手记（⌘ 或 Ctrl + Shift + S）"
    onClick={() => open()}><NotebookPen size={17} aria-hidden />随手记</button>
}

function selection() {
  const range = window.getSelection()
  const workspace = document.getElementById('workspace')
  if (!range?.rangeCount || range.isCollapsed || !workspace?.contains(range.anchorNode) ||
    !workspace.contains(range.focusNode)) return
  return [...range.toString().trim()].slice(0, 10000).join('') || undefined
}

export function CaptureProvider({ children }: { children: ReactNode }) {
  const source = useRef<SourceReader>(undefined)
  const prior = useRef<HTMLElement | null>(null)
  const quote = useRef<string>(undefined)
  const [active, setActive] = useState<CaptureSource>()
  const [receipt, setReceipt] = useState<Capture>()
  useEffect(protectTabMedia, [])

  const open = useCallback((override?: CaptureSource) => {
    if (document.querySelector('dialog[open]')) return
    const popover = document.getElementById('extra-pages')
    const mobile = popover?.matches(':popover-open')
    prior.current = mobile ? document.querySelector('.nav-more') : document.activeElement as HTMLElement
    if (mobile) popover?.hidePopover()
    const origin = override ?? source.current?.() ?? { context: { kind: 'manual' } }
    const excerpt = selection() || quote.current || origin.context.quote
    quote.current = undefined
    setReceipt(undefined)
    setActive({ ...origin, day: origin.day ?? localDay(new Date().toISOString()),
      context: { ...origin.context, quote: excerpt || undefined } })
  }, [])
  const value = useMemo(() => ({ source, open }), [open])
  useEffect(() => {
    // Pointer focus can clear a range before click. Snapshot it before opening the dialog.
    function remember(e: PointerEvent) {
      const target = e.target
      if (!(target instanceof Element)) return
      if (target.closest('.nav-more')) quote.current = selection()
      else if (target.closest('[data-capture]')) quote.current = selection() || (target.closest('#extra-pages') ? quote.current : undefined)
      else quote.current = undefined
    }
    function key(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.repeat || e.altKey ||
        !(e.metaKey || e.ctrlKey) || !e.shiftKey || e.key.toLowerCase() !== 's' || document.querySelector('dialog[open]')) return
      e.preventDefault()
      open()
    }
    document.addEventListener('pointerdown', remember, true)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', remember, true)
      document.removeEventListener('keydown', key)
    }
  }, [open])
  useEffect(() => {
    if (!receipt) return
    const timer = window.setTimeout(() => setReceipt(undefined), 6500)
    return () => clearTimeout(timer)
  }, [receipt])
  function close() {
    setActive(undefined)
    requestAnimationFrame(() => prior.current?.focus({ preventScroll: true }))
  }
  return <NoteContext.Provider value={value}>
    {children}
    {active && <Suspense fallback={<p className="capture-toast" role="status">正在打开速记…</p>}>
      <CaptureDialog origin={active} close={close} saved={item => {
        active.saved?.(item)
        setReceipt(item)
        close()
      }} />
    </Suspense>}
    {receipt && <aside className="capture-toast" role="status">
      <span>{receipt.duplicate_of ? '发现相似原话，已保留本条。' : '已保存到速记收件箱。'}</span>
      <a href={inboxUrl + '&capture=' + encodeURIComponent(receipt.id)}>查看原话</a>
      <button type="button" aria-label="关闭速记提示" onClick={() => setReceipt(undefined)}><X size={16} /></button>
    </aside>}
  </NoteContext.Provider>
}
