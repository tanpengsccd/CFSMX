const BILLING_SHORT = {
  month: { zh: '月', en: 'mo' },
  quarter: { zh: '季', en: 'qtr' },
  half_year: { zh: '半年', en: '6m' },
  year: { zh: '年', en: 'yr' },
  two_years: { zh: '2年', en: '2yr' },
  three_years: { zh: '3年', en: '3yr' },
  four_years: { zh: '4年', en: '4yr' },
  five_years: { zh: '5年', en: '5yr' }
}

export function isStringFlagEnabled(value) {
  const raw = String(value ?? '').trim().toLowerCase()
  return Boolean(raw) && raw !== '0' && raw !== 'false'
}

/**
 * Extract an actual IP address string (IPv4 or IPv6) when provided by the backend.
 * Returns empty string for reachability flags ('0', '1', 'true', 'false') or blanks.
 */
export function extractPublicIpAddress(value) {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  const lower = raw.toLowerCase()
  if (lower === '0' || lower === '1' || lower === 'false' || lower === 'true') return ''
  return raw
}

/**
 * Resolve IPv4 / IPv6 real addresses (when available, e.g., admin-authorized backend)
 * plus reachability flags (safe fallback on standard public endpoints).
 */
export function getServerIpInfo(server) {
  const ipv4 = extractPublicIpAddress(server?.ip_v4_address) || extractPublicIpAddress(server?.ip_v4)
  const ipv6 = extractPublicIpAddress(server?.ip_v6_address) || extractPublicIpAddress(server?.ip_v6)
  const hasV4 = Boolean(ipv4) || isStringFlagEnabled(server?.ip_v4)
  const hasV6 = Boolean(ipv6) || isStringFlagEnabled(server?.ip_v6)
  const primaryIp = ipv4 || ipv6 || ''
  const stackLabel = `${hasV4 ? 'v4' : ''}${hasV4 && hasV6 ? '+' : ''}${hasV6 ? 'v6' : ''}`
  return {
    ipv4,
    ipv6,
    hasRealIp: Boolean(primaryIp),
    primaryIp,
    hasV4,
    hasV6,
    stackLabel
  }
}

export async function copyTextToClipboard(text) {
  const value = String(text ?? '').trim()
  if (!value) return false
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value)
      return true
    }
  } catch {
    // fallback below
  }
  try {
    if (typeof document === 'undefined') return false
    const textarea = document.createElement('textarea')
    textarea.value = value
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(textarea)
    return ok
  } catch {
    return false
  }
}

export function formatServerPrice(server, lang = 'zh') {
  const raw = String(server?.price ?? '').trim()
  if (!raw) return ''
  const isZh = String(lang || '').startsWith('zh')
  if (raw === '0' || raw === '-1' || raw === '0.00') {
    return isZh ? '免费' : 'Free'
  }
  const num = Number.parseFloat(raw.replace(/,/g, ''))
  if (!Number.isFinite(num)) return raw
  if (num <= 0) return isZh ? '免费' : 'Free'
  const currency = String(server?.currency || '¥').trim()
  const cycleKey = String(server?.billing_cycle || 'month').trim()
  const cycle = BILLING_SHORT[cycleKey] || BILLING_SHORT.month
  const cycleText = isZh ? cycle.zh : cycle.en
  return `${currency}${Number(num.toFixed(2))}/${cycleText}`
}

// Safari 需要 ISO 日期时间分隔符，保留日期、时区和原有本地时间语义。
export function parseExpireDate(value) {
  return Date.parse(String(value ?? '').trim().replace(/^(\d{4}-\d{2}-\d{2}) (?=\d{2}:\d{2})/, '$1T'))
}

export function computeExpireSummary(expireDateStr, lang = 'zh', now = Date.now()) {
  const raw = String(expireDateStr || '').trim()
  const isZh = String(lang || '').startsWith('zh')
  if (!raw || raw.startsWith('9999') || raw.startsWith('0000')) {
    return { configured: false, label: '', status: 'none', daysLeft: null, date: '' }
  }
  const ts = parseExpireDate(raw)
  if (!Number.isFinite(ts)) {
    return { configured: true, label: raw, status: 'normal', daysLeft: null, date: raw }
  }
  // Date-only billing fields are calendar dates in the browser's local zone.
  const today = new Date(now)
  const start = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())
  const daysLeft = Math.floor((ts - start) / 86_400_000)
  if (daysLeft < 0) {
    return {
      configured: true,
      label: isZh ? `已过期 ${Math.abs(daysLeft)}天` : `Expired ${Math.abs(daysLeft)}d`,
      status: 'expired',
      daysLeft,
      date: raw.slice(0, 10)
    }
  }
  if (daysLeft <= 7) {
    return {
      configured: true,
      label: daysLeft === 0 ? (isZh ? '今天到期' : 'Due today') : isZh ? `剩 ${daysLeft}天` : `${daysLeft}d left`,
      status: 'warning',
      daysLeft,
      date: raw.slice(0, 10)
    }
  }
  return {
    configured: true,
    label: isZh ? `剩 ${daysLeft}天` : `${daysLeft}d left`,
    status: 'normal',
    daysLeft,
    date: raw.slice(0, 10)
  }
}

export function parseTags(tagsStr) {
  return String(tagsStr || '')
    .split(/[,;]/)
    .map(item => item.trim())
    .filter(Boolean)
}
