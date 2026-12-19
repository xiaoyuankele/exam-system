import './clock-digits.css'

export function ClockDigits({ seconds }: { seconds: number }) {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  const rest = seconds % 60
  const clock = [hours, minutes, rest].map(value => String(value).padStart(2, '0')).join(':')
  return <time role="timer" dateTime={'PT' + seconds + 'S'} className="timer-clock"
    aria-label={hours + ' 小时 ' + minutes + ' 分 ' + rest + ' 秒'}>
    {Array.from(clock, (char, index) => <span key={index} aria-hidden="true"
      className={char === ':' ? 'sep' : 'digit'}>{char}</span>)}
  </time>
}
