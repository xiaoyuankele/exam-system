export function shiftDay(day: string, days: number) {
  const date = new Date(day + 'T00:00:00Z')
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

export function duration(seconds: number) {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  const rest = seconds % 60
  return [hours && hours + ' 小时', minutes && minutes + ' 分', rest && rest + ' 秒']
    .filter(Boolean).join(' ') || '0 秒'
}
