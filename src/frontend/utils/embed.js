/**
 * Generic iframe embed helpers & postMessage bridge for third-party consoles.
 * Zero host-specific coupling — communicates solely via standard query params
 * (`?embed=1&theme=dark|light`) and whitelisted postMessage events.
 */

export const EMBED_MSG_READY = 'cfsmx:ready'
export const EMBED_MSG_THEME = 'cfsmx:theme'
export const EMBED_MSG_CLOSE = 'cfsmx:close'
export const EMBED_MSG_PING = 'cfsmx:ping'

const messageTypes = new Set([EMBED_MSG_READY, EMBED_MSG_THEME, EMBED_MSG_CLOSE, EMBED_MSG_PING])

export function normalizeEmbedMessage(type) {
  const current = typeof type === 'string' && type.replace(/^cfsm:/, 'cfsmx:')
  return messageTypes.has(current) ? current : ''
}

export function isEmbeddedFrame() {
  if (typeof window === 'undefined') return false
  try {
    return window.self !== window.top
  } catch {
    return true
  }
}

// Rebuild from safe parts only. Both the page and hash can contain credentials.
export function getStandaloneUrl(loc, admin = false) {
  if (!loc) return ''
  try {
    const parsed = new URL(loc.href || `${loc.origin || ''}${loc.pathname || ''}`)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
    return parsed.origin + parsed.pathname + (admin ? '#/admin' : '')
  } catch {
    return ''
  }
}

export function normalizeEmbedTheme(raw) {
  const v = String(raw || '').trim().toLowerCase()
  return v === 'dark' || v === 'light' ? v : ''
}

export function parseEmbedParams(routeQuery = {}, loc = typeof window !== 'undefined' ? window.location : null) {
  let embedVal = routeQuery?.embed
  let themeVal = routeQuery?.theme

  if (loc) {
    try {
      const searchParams = new URLSearchParams(loc.search || '')
      if (embedVal === undefined && searchParams.has('embed')) {
        embedVal = searchParams.get('embed')
      }
      if (themeVal === undefined && searchParams.has('theme')) {
        themeVal = searchParams.get('theme')
      }
      const hash = String(loc.hash || '')
      const qIdx = hash.indexOf('?')
      if (qIdx >= 0) {
        const hashParams = new URLSearchParams(hash.slice(qIdx + 1))
        if (embedVal === undefined && hashParams.has('embed')) {
          embedVal = hashParams.get('embed')
        }
        if (themeVal === undefined && hashParams.has('theme')) {
          themeVal = hashParams.get('theme')
        }
      }
    } catch {
      // ignore malformed query strings
    }
  }

  const embedFlag = String(embedVal ?? '').trim().toLowerCase()
  return {
    embed: embedFlag === '1' || embedFlag === 'true' || embedFlag === 'yes',
    theme: normalizeEmbedTheme(themeVal)
  }
}

export function getParentOrigin(referrer = typeof document !== 'undefined' ? document.referrer : '') {
  const raw = String(referrer || '').trim()
  if (!raw) return ''
  try {
    return new URL(raw).origin
  } catch {
    return ''
  }
}

export function isOriginAllowed(origin, allowedOrigins = [], selfOrigin = '') {
  const normalized = String(origin || '').trim()
  if (!normalized) return false
  if (selfOrigin && normalized === selfOrigin) return true
  return Array.isArray(allowedOrigins) && allowedOrigins.includes(normalized)
}

/**
 * Guard against hash-routing bypass (`https://sm.example.com/#/admin` inside an iframe)
 * when visitor framing is enabled (`csp_frame_ancestors`) but admin framing is disabled
 * or restricted to a different allowlist (`csp_admin_frame_ancestors`).
 */
export function isAdminEmbedBlocked({
  embedded = isEmbeddedFrame(),
  isAdminRoute = false,
  adminEmbedOrigins = [],
  parentOrigin = getParentOrigin(),
  selfOrigin = typeof window !== 'undefined' ? window.location.origin : ''
} = {}) {
  if (!embedded || !isAdminRoute) return false
  if (!Array.isArray(adminEmbedOrigins) || adminEmbedOrigins.length === 0) {
    return true
  }
  if (!parentOrigin) {
    return true
  }
  return !isOriginAllowed(parentOrigin, adminEmbedOrigins, selfOrigin)
}

export function resolvePostMessageTargetOrigin({
  allowedOrigins = [],
  parentOrigin = getParentOrigin(),
  selfOrigin = typeof window !== 'undefined' ? window.location.origin : ''
} = {}) {
  if (parentOrigin && isOriginAllowed(parentOrigin, allowedOrigins, selfOrigin)) {
    return parentOrigin
  }
  if (Array.isArray(allowedOrigins) && allowedOrigins.length === 1) {
    return allowedOrigins[0]
  }
  return ''
}

// 两代协议使用同一来源校验。只接收已知的四类父窗口消息。
export function readEmbedParentMessage(event, allowedOrigins = []) {
  if (!isEmbeddedFrame() || !event || event.source !== window.parent) return null
  if (!isOriginAllowed(event.origin, allowedOrigins, window.location.origin)) return null
  const type = normalizeEmbedMessage(event.data?.type)
  return type ? { ...event.data, type } : null
}

export function postToEmbedParent(payload, allowedOrigins = []) {
  if (!isEmbeddedFrame() || typeof window === 'undefined' || !window.parent) return false
  const targetOrigin = resolvePostMessageTargetOrigin({ allowedOrigins })
  if (!targetOrigin) return false
  try {
    const type = normalizeEmbedMessage(payload?.type)
    if (!type) return false
    window.parent.postMessage({ ...payload, type }, targetOrigin)
    window.parent.postMessage({ ...payload, type: type.replace(/^cfsmx:/, 'cfsm:') }, targetOrigin)
    return true
  } catch {
    return false
  }
}
