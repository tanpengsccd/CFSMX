import { staticMode } from './staticMode.js'
let apiBases = []
let wsBase = ''
let initialTitle = ''
let configuredApiBase = false

const stripTrailingSlash = (value) => String(value || '').replace(/\/+$/, '')

const computeWsBase = (origin) => {
  try {
    const u = new URL(origin)
    const wsProto = u.protocol === 'https:' ? 'wss:' : 'ws:'
    return `${wsProto}//${u.host}`
  } catch {
    const proto = typeof window !== 'undefined' && window.location?.protocol === 'https:' ? 'wss:' : 'ws:'
    const host = typeof window !== 'undefined' && window.location?.host ? window.location.host : 'localhost'
    return `${proto}//${host}`
  }
}

const getDefaultOrigin = () => {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return stripTrailingSlash(window.location.origin)
  }
  return ''
}

const setApiBases = (values) => {
  apiBases = values.map(stripTrailingSlash).filter(Boolean)
  if (apiBases.length === 0) {
    const origin = getDefaultOrigin()
    if (origin) apiBases = [origin]
  }
  wsBase = computeWsBase(apiBases[0] || getDefaultOrigin())
  if (typeof window !== 'undefined') {
    window.__APP_API_BASES__ = apiBases
    window.__APP_WS_BASE__ = wsBase
  }
}

export const initConfig = () => {
  configuredApiBase = false
  setApiBases([getDefaultOrigin()])

  if (typeof document !== 'undefined') {
    const metaApiBase = document.querySelector('meta[name="apiBase"]')?.getAttribute('content')
    if (!staticMode && metaApiBase) {
      const bases = metaApiBase.split(',').map(s => s.trim()).filter(Boolean)
      if (bases.length > 0) {
        configuredApiBase = true
        setApiBases(bases)
      }
    }
    initialTitle = document.title || ''
  }

  return apiBases
}

export const getApiBases = () => {
  if (apiBases.length > 0) return apiBases
  if (typeof window !== 'undefined' && window.__APP_API_BASES__?.length > 0) {
    return window.__APP_API_BASES__
  }
  const origin = getDefaultOrigin()
  return origin ? [origin] : ['']
}

export const getApiBaseByIndex = (apiIndex = 0) => {
  const bases = getApiBases()
  return bases[apiIndex] || bases[0] || ''
}

export const getWsBaseByIndex = (apiIndex = 0) => {
  return computeWsBase(getApiBaseByIndex(apiIndex))
}

export const hasMultipleApiBases = () => getApiBases().length > 1

export const hasConfiguredApiBase = () => configuredApiBase

export const getInitialTitle = () => initialTitle

/**
 * Flags (/flags/<code>.svg) and OS icons (/os-icons/<filename>) come from the
 * default skin static assets on the CFSMX backend origin.
 */
export const getBackendStaticAssetUrl = (assetPath, apiIndex = 0) => {
  const cleanPath = String(assetPath || '').replace(/^\/+/, '')
  if (!cleanPath) return ''
  const base = getApiBaseByIndex(apiIndex)
  const currentOrigin = getDefaultOrigin()
  if (base && base !== currentOrigin) {
    return `${base}/${cleanPath}`
  }
  return `/${cleanPath}`
}

/**
 * Management entry MUST jump to /admin#/admin (never self-built admin UI).
 * Supports optional generic ?edit=<serverId> deep link for direct EditServerModal opening.
 */
export const buildAdminEntryUrl = ({ editServerId = '', apiIndex = 0 } = {}) => {
  const base = getApiBaseByIndex(apiIndex)
  const currentOrigin = getDefaultOrigin()
  const prefix = base && base !== currentOrigin ? base : ''
  const params = new URLSearchParams()
  if (editServerId) {
    params.set('edit', String(editServerId))
  }
  if (hasMultipleApiBases() && Number.isInteger(apiIndex) && apiIndex >= 0) {
    params.set('apiIndex', String(apiIndex))
  }
  const qs = params.toString()
  return `${prefix}/admin#/admin${qs ? `?${qs}` : ''}`
}
