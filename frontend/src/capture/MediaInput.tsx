import { useEffect, useRef, useState } from 'react'
import { FileAudio, ImagePlus, Mic, Square, X } from 'lucide-react'
import { mediaLimit } from './media'

type MediaKind = 'image' | 'audio'
const mimes = {
  image: ['image/png','image/jpeg','image/webp','image/jpg'],
  audio: ['audio/webm','audio/mp4','audio/wav','audio/mpeg','audio/aac','audio/ogg','audio/x-wav','audio/wave','audio/x-m4a','audio/m4a','audio/mp3'],
}

export function MediaInput({ file, change, recording, setRecording, disabled }: {
  file?: Blob, change: (file?: Blob) => void, recording: boolean, setRecording: (value: boolean) => void, disabled: boolean
}) {
  const [url, setUrl] = useState('')
  const [error,setError] = useState('')
  const [seconds,setSeconds] = useState(0)
  const [requesting,setRequesting] = useState(false)
  const active = useRef<MediaRecorder | null>(null)
  const alive = useRef(true)
  const onChange = useRef(change)
  onChange.current = change
  useEffect(() => {
    if (!file) { setUrl(''); return }
    const objectUrl = URL.createObjectURL(file)
    setUrl(objectUrl)
    return () => URL.revokeObjectURL(objectUrl)
  },[file])

  useEffect(() => {
    alive.current = true
    function release() {
      const recorder = active.current
      if (recorder?.state === 'recording') recorder.stop()
      recorder?.stream.getTracks().forEach(track => track.stop())
    }
    window.addEventListener('pagehide',release)
    return () => {
      alive.current = false
      window.removeEventListener('pagehide',release)
      release()
    }
  },[])

  function useFile(next: Blob, kind: MediaKind) {
    if (!next.size || next.size > mediaLimit) {
      setError(!next.size ? '未收到有效内容。录音请说完一句话后再停止，或重新选择文件。' : '附件超过 10 MiB，请重新选择。')
      return
    }
    if (!mimes[kind].includes(next.type.split(';')[0].toLowerCase())) {
      setError('暂不支持此格式，请选择 PNG、JPEG、WebP 图片或 WAV、MP3、M4A、WebM、AAC、OGG 音频。')
      return
    }
    setError('')
    onChange.current(next)
  }

  useEffect(() => {
    function paste(event: ClipboardEvent) {
      if (recording || requesting || disabled) return
      const image = Array.from(event.clipboardData?.files ?? []).find(f => f.type.startsWith('image/'))
      if (!image) return
      event.preventDefault()
      if (file) setError('每条速记只能附一份原件。请先移除已有附件。')
      else useFile(image,'image')
    }
    document.addEventListener('paste', paste)
    return () => document.removeEventListener('paste', paste)
  },[recording,requesting,disabled,file])

  async function start() {
    if (active.current || requesting || file) return
    setError('')
    setRequesting(true)
    let stream: MediaStream | undefined
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new Error()
      const mimeType = ['audio/webm;codecs=opus','audio/mp4','audio/ogg;codecs=opus'].find(t => MediaRecorder.isTypeSupported(t))
      if (!mimeType) throw new Error()
      stream = await navigator.mediaDevices.getUserMedia({audio:true})
      if (!alive.current) {
        stream.getTracks().forEach(track=>track.stop())
        return
      }
      const recorder = new MediaRecorder(stream,{mimeType})
      const chunks: Blob[] = []
      let size = 0
      recorder.ondataavailable = event => {
        if (event.data.size) chunks.push(event.data)
        size += event.data.size
        if (size >= mediaLimit && recorder.state === 'recording') recorder.stop()
      }
      recorder.onstop = () => {
        recorder.stream.getTracks().forEach(track => track.stop())
        active.current = null
        if (!alive.current) return
        setRecording(false)
        useFile(new Blob(chunks,{type:mimeType}),'audio')
      }
      recorder.start(1000)
      active.current = recorder
      setSeconds(0)
      setRecording(true)
    } catch {
      stream?.getTracks().forEach(track=>track.stop())
      setError('无法使用麦克风。请检查浏览器权限，也可以选择音频或直接写下原话。')
    } finally {
      if (alive.current) setRequesting(false)
    }
  }

  function stop() {
    if (active.current?.state === 'recording') active.current.stop()
  }

  useEffect(() => {
    if (!recording) return
    const started = Date.now()
    const tick = window.setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)),1000)
    const limit = window.setTimeout(stop, 295000)
    return () => { clearInterval(tick); clearTimeout(limit) }
  },[recording])

  return <div className="capture-media">
    {file ? <>
      {url && (file.type.startsWith('image/') ? <img src={url} alt="待保存的截图" /> : <audio controls src={url} aria-label="待保存的音频" />)}
      <button type="button" className="learn-link" disabled={disabled} onClick={() => { setError(''); change() }}>
        <X size={15} />移除附件</button>
    </> : recording ? <>
      <button type="button" className="secondary" onClick={stop}><Square size={15} />停止录音</button>
      <span>录音中 · {seconds} 秒，接近 5 分钟自动停止</span>
    </> : <>
      <button type="button" className="secondary" disabled={disabled || requesting} onClick={start}>
        <Mic size={16} />{requesting ? '等待麦克风权限…' : '开始录音'}</button>
      {(['audio','image'] as const).map(kind => <label className="import-picker secondary" key={kind}>
        {kind === 'audio' ? <FileAudio size={16}/> : <ImagePlus size={16}/>}
        {kind === 'audio' ? '选择音频' : '选择截图'}
        <input type="file" accept={mimes[kind].join(',')} disabled={disabled || requesting} onChange={e => {
          const next = e.target.files?.[0]
          e.target.value = ''
          if (next) useFile(next,kind)
        }} />
      </label>)}
      <span>支持粘贴截图。每条限一份附件，最多 10 MiB，音频限 5 分钟。</span>
    </>}
    {error && <p role="alert">{error}</p>}
  </div>
}
