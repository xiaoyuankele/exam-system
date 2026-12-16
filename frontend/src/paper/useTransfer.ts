import { useCallback, useEffect, useRef, useState } from 'react'
import { startTransfer, stopTransfer, type PaperTransfer } from '../api'

export function useTransfer(taskId: string) {
  const [transfer, setTransfer] = useState<PaperTransfer | null>(null)
  const owner = useRef<string | null>(null)
  const shared = useRef(false)
  const closing = useRef<Promise<void> | null>(null)
  // Only the initiating tab should revoke a transfer. Never persist the URL or QR.
  const key = 'exam.transfer-owner:' + taskId
  const owns = useCallback((id: string) => {
    if (owner.current !== id) return false
    if (!shared.current) return true
    try {
      return localStorage.getItem(key) === id
    } catch {
      return true
    }
  }, [key])

  const forget = useCallback((id: string) => {
    if (owner.current !== id) return
    try {
      if (localStorage.getItem(key) === id) localStorage.removeItem(key)
    } catch {
      // The tab-local guard also works with storage disabled.
    }
    owner.current = null
    setTransfer(null)
  }, [key])

  const stop = useCallback(async () => {
    const id = owner.current
    if (!id) return
    if (closing.current) return closing.current
    if (!owns(id)) return forget(id)
    const request = stopTransfer(taskId).then(() => forget(id))
    closing.current = request
    try {
      await request
    } finally {
      closing.current = null
    }
  }, [taskId, owns, forget])

  async function start() {
    const id = crypto.randomUUID()
    owner.current = id
    try {
      localStorage.setItem(key, id)
      shared.current = true
    } catch {
      shared.current = false
    }
    try {
      const result = await startTransfer(taskId)
      if (!closing.current && owns(id)) setTransfer(result)
    } catch (error) {
      // The server can have opened the listener even if POST never returned.
      if (owns(id)) await stop().catch(() => undefined)
      throw error
    }
  }

  useEffect(() => {
    const id = owner.current
    if (!transfer || !id) return
    const timeout = setTimeout(() => forget(id), Math.max(0, Date.parse(transfer.expires_at) - Date.now()))
    return () => clearTimeout(timeout)
  }, [transfer, forget])

  useEffect(() => {
    function close() { void stop().catch(() => undefined) }
    function storageChanged(event: StorageEvent) {
      const id = owner.current
      if (id && event.key === key && !owns(id)) forget(id)
    }
    window.addEventListener('storage', storageChanged)
    window.addEventListener('pagehide', close)
    return () => {
      window.removeEventListener('storage', storageChanged)
      window.removeEventListener('pagehide', close)
      close()
    }
  }, [key, owns, forget, stop])

  return { transfer, start, stop }
}
