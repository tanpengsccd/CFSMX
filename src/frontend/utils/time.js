export function normalizeTimestamp(value, fallback = 0) {
  const num = Number(value)
  if (!Number.isFinite(num) || num <= 0) return fallback
  return num < 10_000_000_000 ? num * 1000 : num
}

export function formatUptime(bootTimeRaw, lang = 'zh', now = Date.now()) {
  const bootMs = normalizeTimestamp(bootTimeRaw, 0)
  if (!bootMs || bootMs > now) return '--'
  const totalSec = Math.max(0, Math.floor((now - bootMs) / 1000))
  const days = Math.floor(totalSec / 86400)
  const hours = Math.floor((totalSec % 86400) / 3600)
  const mins = Math.floor((totalSec % 3600) / 60)
  const isZh = String(lang || '').startsWith('zh')

  if (days > 0) {
    return isZh ? `${days}天${hours}时` : `${days}d ${hours}h`
  }
  if (hours > 0) {
    return isZh ? `${hours}时${mins}分` : `${hours}h ${mins}m`
  }
  return isZh ? `${mins}分` : `${mins}m`
}

export function formatDateTime(tsRaw, includeTime = true) {
  const ms = normalizeTimestamp(tsRaw, 0)
  if (!ms) return '--'
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return '--'
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  if (!includeTime) return `${y}-${m}-${day}`
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  return `${y}-${m}-${day} ${hh}:${mm}:${ss}`
}

export function formatShortDate(dateOrMs) {
  const d = dateOrMs instanceof Date ? dateOrMs : new Date(normalizeTimestamp(dateOrMs, 0))
  if (Number.isNaN(d.getTime()) || d.getTime() === 0) return '--'
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

export function formatChartTime(tsRaw, hours = 0.167) {
  const ms = normalizeTimestamp(tsRaw, 0)
  if (!ms) return ''
  const d = new Date(ms)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  if (hours <= 0.5) return `${hh}:${mm}:${ss}`
  if (hours <= 24) return `${hh}:${mm}`
  const mo = String(d.getMonth() + 1).padStart(2, '0')
  const da = String(d.getDate()).padStart(2, '0')
  return `${mo}-${da} ${hh}:${mm}`
}
