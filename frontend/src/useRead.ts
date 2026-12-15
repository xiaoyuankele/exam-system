import { useEffect, useState } from 'react'
import { ApiError } from './api'

type LoadState<T> =
  | { status: 'loading' }
  | { status: 'error', error: unknown }
  | { status: 'ready', data: T }

export function useRead<T>(read: (signal: AbortSignal) => Promise<T>) {
  const [state, setState] = useState<LoadState<T>>({ status: 'loading' })
  const [version, setVersion] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    read(signal).then(
      data => { if (!signal.aborted) setState({ status: 'ready', data }) },
      error => { if (!signal.aborted) setState({ status: 'error', error }) },
    )
    return () => controller.abort()
  }, [read, version])

  function refresh() {
    setVersion(previous => previous + 1)
  }

  function retry() {
    setState({ status: 'loading' })
    refresh()
  }

  return { state, retry, refresh }
}

export function errorMessage(error: unknown) {
  return error instanceof ApiError && error.message
    ? error.message
    : '请检查与本地服务的连接后重试。'
}
