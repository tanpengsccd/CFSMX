import { formatBytes, formatBytesCompact } from './format.js'
import { formatShortDate } from './time.js'

export const GB = 1024 * 1024 * 1024
const DAY_MS = 86_400_000

/**
 * Parse traffic_limit (primarily numeric GB like "1000" or "500.5",
 * plus resilient support for unit-suffixed strings like "1TB", "500GB", "200MB").
 */
export function parseTrafficLimitBytes(value) {
  if (value === null || value === undefined || value === '') return 0
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value * GB : 0
  }
  const raw = String(value).trim().toUpperCase()
  if (!raw) return 0
  const match = raw.match(/^([\d.]+)\s*(B|KB|K|MB|M|GB|G|TB|T|PB|P)?$/)
  if (!match) {
    const n = Number.parseFloat(raw)
    return Number.isFinite(n) && n > 0 ? n * GB : 0
  }
  const amount = Number.parseFloat(match[1])
  if (!Number.isFinite(amount) || amount <= 0) return 0
  const unit = match[2] || 'GB'
  switch (unit) {
    case 'B': return amount
    case 'KB':
    case 'K': return amount * 1024
    case 'MB':
    case 'M': return amount * 1024 * 1024
    case 'TB':
    case 'T': return amount * GB * 1024
    case 'PB':
    case 'P': return amount * GB * 1024 * 1024
    case 'GB':
    case 'G':
    default: return amount * GB
  }
}

export function normalizeTrafficCalcType(calcType) {
  const val = String(calcType || 'total').trim().toLowerCase()
  if (val === 'dl' || val === 'down') return 'dl'
  if (val === 'ul' || val === 'up') return 'ul'
  if (val === 'max') return 'max'
  return 'total'
}

/**
 * Matches CFSMX backend src/utils/traffic.js getTrafficUsageBytes exactly.
 */
export function getTrafficUsedBytes(server) {
  const rx = Math.max(0, Number.parseFloat(server?.net_rx_monthly) || 0)
  const tx = Math.max(0, Number.parseFloat(server?.net_tx_monthly) || 0)
  const mode = normalizeTrafficCalcType(server?.traffic_calc_type)
  switch (mode) {
    case 'dl': return rx
    case 'ul': return tx
    case 'max': return Math.max(rx, tx)
    case 'total':
    default: return rx + tx
  }
}

export function normalizeResetDay(resetDay) {
  const n = Number.parseInt(resetDay, 10)
  if (!Number.isFinite(n) || n < 1) return 1
  return Math.min(31, n)
}

function daysInMonth(year, monthIndex) {
  return new Date(year, monthIndex + 1, 0).getDate()
}

function buildClampedLocalDate(year, monthIndex, targetDay) {
  const maxDay = daysInMonth(year, monthIndex)
  return new Date(year, monthIndex, Math.min(targetDay, maxDay), 0, 0, 0, 0)
}

/**
 * Compute current billing cycle boundaries from resetDay (1..31) and `now`.
 * Applies a 1-day smoothing floor (`elapsedDaysSmoothed = Math.max(elapsedDaysRaw, 1)`)
 * to prevent extreme false exhaustion warnings in the first hours after a monthly reset.
 */
export function computeTrafficCycle(resetDayRaw, nowMs = Date.now()) {
  const resetDay = normalizeResetDay(resetDayRaw)
  const now = new Date(nowMs)
  const y = now.getFullYear()
  const m = now.getMonth()

  const thisMonthReset = buildClampedLocalDate(y, m, resetDay)
  let lastResetDate
  let nextResetDate

  if (now.getTime() >= thisMonthReset.getTime()) {
    lastResetDate = thisMonthReset
    nextResetDate = buildClampedLocalDate(y, m + 1, resetDay)
  } else {
    lastResetDate = buildClampedLocalDate(y, m - 1, resetDay)
    nextResetDate = thisMonthReset
  }

  const lastResetAt = lastResetDate.getTime()
  const nextResetAt = nextResetDate.getTime()
  const cycleTotalDays = Math.max(1, (nextResetAt - lastResetAt) / DAY_MS)
  const elapsedDaysRaw = Math.max(0, (nowMs - lastResetAt) / DAY_MS)
  const elapsedDaysSmoothed = Math.max(1, elapsedDaysRaw)
  const daysUntilReset = Math.max(0, (nextResetAt - nowMs) / DAY_MS)

  return {
    resetDay,
    lastResetAt,
    nextResetAt,
    cycleTotalDays,
    elapsedDaysRaw,
    elapsedDaysSmoothed,
    isResetDaySmoothed: elapsedDaysRaw < 1,
    daysUntilReset
  }
}

/**
 * Compute full traffic usage, remaining quota, reset-day countdown, daily burn rate,
 * and estimated usable duration based on the server's monthly reset day.
 */
export function computeTrafficForecast(server, nowMs = Date.now()) {
  const calcType = normalizeTrafficCalcType(server?.traffic_calc_type)
  const rxMonthly = Math.max(0, Number.parseFloat(server?.net_rx_monthly) || 0)
  const txMonthly = Math.max(0, Number.parseFloat(server?.net_tx_monthly) || 0)
  const usedBytes = getTrafficUsedBytes(server)
  const limitBytes = parseTrafficLimitBytes(server?.traffic_limit)
  const hasLimit = limitBytes > 0
  const cycle = computeTrafficCycle(server?.reset_day, nowMs)

  if (!hasLimit) {
    return {
      hasLimit: false,
      calcType,
      rxMonthly,
      txMonthly,
      usedBytes,
      limitBytes: 0,
      remainingBytes: null,
      usagePercent: 0,
      dailyAvgBytes: usedBytes / cycle.elapsedDaysSmoothed,
      estimatedUsableDays: null,
      estimatedExhaustAt: null,
      willExceedBeforeReset: false,
      status: 'unlimited',
      ...cycle
    }
  }

  const remainingBytes = Math.max(0, limitBytes - usedBytes)
  const usagePercent = (usedBytes / limitBytes) * 100
  const dailyAvgBytes = usedBytes / cycle.elapsedDaysSmoothed

  if (remainingBytes <= 0) {
    return {
      hasLimit: true,
      calcType,
      rxMonthly,
      txMonthly,
      usedBytes,
      limitBytes,
      remainingBytes: 0,
      usagePercent,
      overageBytes: usedBytes - limitBytes,
      dailyAvgBytes,
      estimatedUsableDays: 0,
      estimatedExhaustAt: nowMs,
      willExceedBeforeReset: true,
      status: 'exhausted',
      ...cycle
    }
  }

  if (dailyAvgBytes <= 0) {
    return {
      hasLimit: true,
      calcType,
      rxMonthly,
      txMonthly,
      usedBytes,
      limitBytes,
      remainingBytes,
      usagePercent,
      dailyAvgBytes: 0,
      estimatedUsableDays: Infinity,
      estimatedExhaustAt: null,
      willExceedBeforeReset: false,
      status: 'ok',
      ...cycle
    }
  }

  const estimatedUsableDays = remainingBytes / dailyAvgBytes
  const willExceedBeforeReset = estimatedUsableDays < cycle.daysUntilReset
  const estimatedExhaustAt = nowMs + estimatedUsableDays * DAY_MS

  let status = 'ok'
  if (usagePercent >= 95 || (willExceedBeforeReset && estimatedUsableDays < cycle.daysUntilReset * 0.6)) {
    status = 'danger'
  } else if (usagePercent >= 80 || willExceedBeforeReset) {
    status = 'warn'
  }

  return {
    hasLimit: true,
    calcType,
    rxMonthly,
    txMonthly,
    usedBytes,
    limitBytes,
    remainingBytes,
    usagePercent,
    dailyAvgBytes,
    estimatedUsableDays,
    estimatedExhaustAt,
    willExceedBeforeReset,
    status,
    ...cycle
  }
}

export function formatEstimatedDays(days, lang = 'zh') {
  const isZh = String(lang || '').startsWith('zh')
  if (days === null || days === undefined) return '--'
  if (days === Infinity) return isZh ? '充足' : 'Plenty'
  if (days <= 0) return isZh ? '已耗尽' : '0d'
  if (days < 1) {
    const hrs = Math.max(1, Math.round(days * 24))
    return isZh ? `约${hrs}小时` : `~${hrs}h`
  }
  if (days >= 999) return isZh ? '999+天' : '999+d'
  const rounded = days >= 10 ? Math.round(days) : Number(days.toFixed(1))
  return isZh ? `约${rounded}天` : `~${rounded}d`
}

export function formatDaysLeft(days, lang = 'zh') {
  const isZh = String(lang || '').startsWith('zh')
  if (!Number.isFinite(days)) return '--'
  if (days < 1) {
    const hrs = Math.max(1, Math.ceil(days * 24))
    return isZh ? `${hrs}小时` : `${hrs}h`
  }
  const rounded = Math.ceil(days)
  return isZh ? `${rounded}天` : `${rounded}d`
}

/**
 * Compact single-line summary for Row Compact Mode & Card summary.
 */
export function formatTrafficInlineSummary(forecast, lang = 'zh') {
  const isZh = String(lang || '').startsWith('zh')
  const resetText = isZh ? `${forecast.resetDay}日` : `D${forecast.resetDay}`
  if (!forecast.hasLimit) {
    return {
      pctText: formatBytesCompact(forecast.usedBytes),
      remainText: '∞',
      resetText,
      metaText: isZh ? `∞ · ${forecast.resetDay}日重置` : `∞ · D${forecast.resetDay}`,
      forecastBadge: isZh ? '不限' : 'Unlim'
    }
  }

  const pctText = `${forecast.usagePercent.toFixed(1)}%`
  const remainText = isZh
    ? `剩${formatBytesCompact(forecast.remainingBytes)}`
    : `${formatBytesCompact(forecast.remainingBytes)}`

  let forecastBadge = ''
  if (forecast.status === 'exhausted') {
    forecastBadge = forecast.overageBytes ? (isZh ? '超额 +' : 'Over +') + formatBytesCompact(forecast.overageBytes)
      : isZh ? '已耗尽' : 'Exhausted'
  } else if (forecast.estimatedUsableDays === Infinity) {
    forecastBadge = isZh ? '够用' : 'OK'
  } else if (forecast.willExceedBeforeReset) {
    forecastBadge = isZh
      ? `预计${formatEstimatedDays(forecast.estimatedUsableDays, lang)}耗尽`
      : `${formatEstimatedDays(forecast.estimatedUsableDays, lang)} left`
  } else {
    forecastBadge = isZh
      ? `${formatEstimatedDays(forecast.estimatedUsableDays, lang)}·够用`
      : `${formatEstimatedDays(forecast.estimatedUsableDays, lang)} OK`
  }

  return {
    pctText,
    remainText,
    resetText,
    metaText: `${remainText} · ${resetText} · ${forecastBadge}`,
    forecastBadge,
    usedOverLimit: `${formatBytes(forecast.usedBytes)} / ${formatBytes(forecast.limitBytes)}`,
    nextResetDateText: formatShortDate(forecast.nextResetAt),
    exhaustDateText: forecast.estimatedExhaustAt ? formatShortDate(forecast.estimatedExhaustAt) : '--'
  }
}
