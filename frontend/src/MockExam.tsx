import { useEffect, useRef, useState } from 'react'
import { AlarmClock } from 'lucide-react'
import { getAttempt, recordMockTime, type Attempt } from './api'
import { errorMessage } from './useRead'
import { duration } from './studyTime'

export function MockCountdown({ expiresAt, saving, issue, recovering }: {
  expiresAt: number, saving: boolean, issue: boolean, recovering: number
}) {
  const [now, setNow] = useState(performance.now())
  useEffect(() => {
    const interval = setInterval(() => setNow(performance.now()), 250)
    return () => clearInterval(interval)
  }, [])
  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000))
  const clock = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':')
  const status = recovering ? '正在恢复 ' + recovering + ' 题草稿' : issue ? '有记录未同步' : saving ? '答案保存中…' : '答案自动保存'
  return <div className={'exam-clock' + (seconds <= 60 ? ' urgent' : '')}>
    <strong><AlarmClock size={19} />剩余 <span role="timer">{clock}</span></strong>
    <span role="status">{status} · 到期按服务端已保存的选择收卷</span>
  </div>
}

export function MockCredit({ attempt }: { attempt: Attempt }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [details, setDetails] = useState(attempt)
  const [checked, setChecked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const overlap = details.study_time_overlap
  const recorded = details.study_time_recorded
  const elapsed = details.duration_seconds == null ? '未知' : duration(details.duration_seconds)

  async function record() {
    if (busy || recorded || (overlap && !checked)) return
    setBusy(true)
    setError('')
    try {
      await recordMockTime(attempt.id)
      setDetails({ ...details, study_time_recorded: true })
      dialog.current?.close()
    } catch (cause) {
      setError(errorMessage(cause))
      const latest = await getAttempt(attempt.id).catch(() => null)
      if (latest) {
        setDetails(latest)
        if (latest.study_time_recorded) dialog.current?.close()
      }
    } finally {
      setBusy(false)
    }
  }
  return <section className="credit-panel">
    <strong>模考用时 {elapsed}</strong>
    {recorded ? <a href="/time">已记入备考时间</a> : details.duration_seconds != null &&
      <button className="secondary" onClick={() => {
        setChecked(false)
        setError('')
        dialog.current?.showModal()
      }}>记入备考时间</button>}
    <dialog className="confirm-dialog" ref={dialog} aria-labelledby="credit-title"
      onCancel={event => { if (busy) event.preventDefault() }}>
      <h2 id="credit-title">登记模考用时</h2>
      <p>将本次模考的 {elapsed} 计入开始日的备考时间。单题停留时长单独统计。</p>
      {overlap && <>
        <p>检测到重叠时段。请先在<a href="/time" target="_blank" rel="noreferrer">备考时间</a>核对，以免重复记账。</p>
        <label><input type="checkbox" checked={checked} onChange={event => setChecked(event.target.checked)} />我已核对重叠时段</label>
      </>}
      {error && <p role="alert" className="submit-error">{error}</p>}
      <div className="dialog-actions">
        <button className="secondary" disabled={busy} onClick={() => dialog.current?.close()}>取消</button>
        <button className="primary" disabled={busy || (overlap && !checked)} onClick={record}>确认记入</button>
      </div>
    </dialog>
  </section>
}
