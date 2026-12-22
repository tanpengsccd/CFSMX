import { staticMode } from './staticMode.js'
import { buildAdminEntryUrl, getApiBaseByIndex, getApiBases } from './config.js'
import { safeStorage } from './safeStorage.js'
import { STORAGE } from './constants.js'
import {
  exchanges,
  clearStoredTurnstile,
  getStoredTurnstileVerified,
  setStoredTurnstileVerified,
  turnstileScope
} from './turnstile.js'

export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000

const DEFAULT_ERROR_MESSAGES = {
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Database upgrade required',
  500: 'Internal Server Error'
}

const gatedSites = new Set()
let turnstileChallengeHandler = null
let unauthorizedRedirectInFlight = false

export const setTurnstileEnabled = (baseUrl, enabled) => {
  const scope = turnstileScope(baseUrl)
  if (enabled) gatedSites.add(scope)
  else gatedSites.delete(scope)
}

export const registerTurnstileChallengeHandler = (handler) => {
  turnstileChallengeHandler = typeof handler === 'function' ? handler : null
}

export const redirectToAdminLogin = (apiIndex = 0) => {
  if (staticMode || typeof window === 'undefined' || unauthorizedRedirectInFlight) return
  unauthorizedRedirectInFlight = true
  window.location.assign(buildAdminEntryUrl({ apiIndex }))
}

const createHeaders = ({
  includeAuth = true,
  includeTurnstileVerified = true,
  baseUrl
} = {}) => {
  const headers = {
    'Content-Type': 'application/json'
  }

  if (includeAuth) {
    const token = safeStorage.getItem(STORAGE.JWT_TOKEN)
    if (token) {
      headers.Authorization = `Bearer ${token}`
    }
  }

  // Single-use tokens are passed explicitly by the requesting widget only.
  const verified = includeTurnstileVerified && getStoredTurnstileVerified(baseUrl)
  if (verified) headers['X-Turnstile-Verified'] = verified

  return headers
}

const doFetch = async (url, init, timeoutMs, signal) => {
  if (!timeoutMs) {
    return fetch(url, { ...init, signal })
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...init, signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

const handleResponse = async (res, { autoRedirect, apiIndex, baseUrl, triggerTurnstileHandler, headers, method }) => {
  if (!res.ok) {
    const status = res.status
    const payload = await res.json().catch(() => null)
    const errObj = payload?.error && typeof payload.error === 'object' ? payload.error : null
    const result = {
      error: errObj
        ? (errObj.message || errObj.code || DEFAULT_ERROR_MESSAGES[status] || 'Request failed')
        : (payload?.error || DEFAULT_ERROR_MESSAGES[status] || 'Request failed'),
      code: errObj?.code || payload?.code || status,
      shield: payload?.shield,
      activationUrl: payload?.activationUrl,
      ...(payload?.signupUrl || payload?.dashboardUrl || payload?.backup || payload?.visitorZones || payload?.slotStatus || payload?.details
        ? { cloudflareResult: payload } : {}),
      message: errObj?.message || payload?.message || null,
      status
    }
    if (status === 401) {
      safeStorage.removeItem(STORAGE.JWT_TOKEN)
      if (autoRedirect) redirectToAdminLogin(apiIndex)
    }
    if (status === 403) {
      const sent = headers['X-Turnstile-Verified'] || ''
      const explicit = payload?.needsTurnstile || [result.error, result.code].some(
        value => ['verificationFailed', 'turnstileRequired', 'verificationRequired'].includes(value)
      )
      const generic = result.error === DEFAULT_ERROR_MESSAGES[403] && Number(result.code) === 403
      const gatedRead = method === 'GET' && (sent || gatedSites.has(turnstileScope(baseUrl)))
      result.needsTurnstile = Boolean(explicit || (generic && (!triggerTurnstileHandler || gatedRead)))
      // Ignore late failures from requests sent before a newer ticket was issued.
      if (triggerTurnstileHandler && result.needsTurnstile && sent === getStoredTurnstileVerified(baseUrl)) {
        clearStoredTurnstile(baseUrl)
        turnstileChallengeHandler?.(apiIndex)
      }
    }
    return result
  }

  try {
    const data = await res.json()
    if (data && typeof data === 'object' && data.turnstile_verified) {
      setStoredTurnstileVerified(String(data.turnstile_verified), baseUrl)
    }
    return { data, status: res.status }
  } catch {
    return { data: null, status: res.status }
  }
}

const request = async (method, url, body = null, options = {}) => {
  if (staticMode) return { error: "Read-only snapshot" }
  const {
    includeAuth = true,
    includeTurnstileVerified = true,
    autoRedirect = true,
    triggerTurnstileHandler = true,
    extraHeaders = null,
    apiIndex = 0,
    baseUrl = null,
    timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS
  } = options

  const base = baseUrl ?? getApiBaseByIndex(apiIndex)
  const pending = exchanges.get(turnstileScope(base))
  if (pending && method === 'GET' && includeTurnstileVerified) await pending.promise
  const headers = {
    ...createHeaders({
      includeAuth,
      includeTurnstileVerified,
      baseUrl: base
    }),
    ...(extraHeaders && typeof extraHeaders === 'object' ? extraHeaders : {})
  }

  try {
    const res = await doFetch(`${base}${url}`, {
      method,
      headers,
      body: body != null ? JSON.stringify(body) : undefined,
      credentials: 'include'
    }, timeoutMs, options.signal)
    const result = await handleResponse(res, { autoRedirect, apiIndex, baseUrl: base, triggerTurnstileHandler, headers, method })
    if (res.status === 403 && method === 'GET' && triggerTurnstileHandler &&
        result.error === 'Turnstile verification failed' && headers['X-Turnstile-Verified'] &&
        headers['X-Turnstile-Verified'] === getStoredTurnstileVerified(base)) {
      clearStoredTurnstile(base)
      return request(method, url, body, { ...options, includeTurnstileVerified: false, triggerTurnstileHandler: false })
    }
    return {
      ...result,
      baseUrl: base,
      apiIndex
    }
  } catch (error) {
    if (error?.name === 'AbortError') {
      return { error: 'Request timeout', status: 0, baseUrl: base, apiIndex, timeout: true }
    }
    return {
      error: error?.message || 'Network error',
      status: 0,
      baseUrl: base,
      apiIndex,
      corsError: true
    }
  }
}

export const http = {
  getByIndex: (url, apiIndex = 0, options = {}) =>
    request('GET', url, null, { ...options, apiIndex }),
  patchByIndex: (url, body, apiIndex = 0, options = {}) =>
    request('PATCH', url, body, { ...options, apiIndex }),
  postByIndex: (url, body, apiIndex = 0, options = {}) =>
    request('POST', url, body, { ...options, apiIndex }),
  getAll: async (url, options = {}) => {
    const bases = getApiBases()
    return Promise.all(
      bases.map((base, idx) =>
        request('GET', url, null, { ...options, baseUrl: base, apiIndex: idx })
      )
    )
  }
}
