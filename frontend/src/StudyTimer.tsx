import { useEffect, useRef, useState } from 'react'
import { ApiError, updateStudyTimer, type StudyTimer, type TimerCommand, type StudyEntry } from './api'

export function TimerClock({ timer, receivedAt }: { timer: StudyTimer | null, receivedAt: number }) {
  const [now, setNow] = useState(Date.now)
  const running = timer?.state === 'running'
  useEffect(() => {
    if (!running) return
    const interval = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(interval)
  }, [receivedAt, running])
  const sinceRead = running ? Math.max(0, Math.floor((now - receivedAt) / 1000)) : 0
  const seconds = (timer?.elapsed_seconds ?? 0) + sinceRead
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
  return <time role="timer" dateTime={'PT' + seconds + 'S'} className="timer-clock">
    {parts.map(value => String(value).padStart(2, '0')).join(':')}
  </time>
}

// Reuse the ID when the previous start request may have reached the server.
export function useTimerCommands() {
  const pending = useRef<TimerCommand | null>(null)
  return async (timer: StudyTimer | null, action: TimerCommand['action'], activity: StudyEntry['activity'], itemId?: string) => {
    let command: TimerCommand
    if (action === 'start') {
      const prior = pending.current
      command = prior && prior.activity === activity && prior.plan_item_id === itemId ? prior : {
        id: crypto.randomUUID(), action, activity, version: 0, plan_item_id: itemId,
      }
      pending.current = command
    } else {
      if (!timer) return
      command = { id: timer.id, version: timer.version, action }
    }
    try {
      await updateStudyTimer(command)
      pending.current = null
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) pending.current = null
      throw error
    }
  }
}
