import { getApiBaseByIndex, getApiBases } from './config.js'
import { STORAGE } from './constants.js'

const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

let scriptPromise = null

export const isTruthyConfig = (value) => value === true || value === 'true' || value === 1 || value === '1'

/**
 * Route-aware visitor Turnstile gate decision:
 * - Admin routes (/admin) handle Turnstile inside AdminLoginView, so clicking Admin Panel
 *   from a Turnstile-gated visitor route must immediately switch to AdminConsole.
 * - Private unauthenticated sites redirect straight to /admin rather than gating '/'.
 */
export const shouldRequireVisitorTurnstile = ({
  configLoaded = false,
  turnstileEnabled = false,
  turnstileVerified = false,
  isAdminRoute = false,
  isPublicSite = true,
  isLoggedIn = false
} = {}) => {
  if (!configLoaded || !turnstileEnabled || turnstileVerified || isAdminRoute) {
    return false
  }
  return Boolean(isPublicSite || isLoggedIn)
}

// Include the path for reverse proxies hosting several APIs on one origin.
export const turnstileScope = (baseUrl = getApiBaseByIndex()) => {
  const base = String(baseUrl).trim()
  try {
    const url = new URL(base, globalThis.location?.href)
    return url.origin + url.pathname.replace(/\/+$/, '')
  } catch {
    return base.replace(/\/+$/, '')
  }
}

const tickets = new Map()
export const exchanges = new Map()
const stores = ['sessionStorage', 'localStorage']

const readStorage = (key) => {
  for (const name of stores) {
    try {
      const value = globalThis[name]?.getItem(key)
      if (value) return value
    } catch { /* Storage access itself can throw in an iframe. */ }
  }
  return ''
}

const syncStorage = (key, value) => {
  for (const name of stores) {
    try {
      if (value) globalThis[name]?.setItem(key, value)
      else globalThis[name]?.removeItem(key)
    } catch { /* Memory stays authoritative even if removal fails. */ }
  }
}

const writeTicket = (kind, value, baseUrl) => {
  const key = `${kind}:${turnstileScope(baseUrl)}`
  tickets.set(key, value)
  syncStorage(key, value)
  if (kind === STORAGE.TURNSTILE_TOKEN || getApiBases().length === 1 ||
      !getApiBases().some(base => turnstileScope(base) === globalThis.window?.location?.origin) ||
      turnstileScope(baseUrl) === globalThis.window?.location?.origin) {
    syncStorage(kind, '')
  }
}

const readTicket = (kind, baseUrl) => {
  const scope = turnstileScope(baseUrl)
  const key = `${kind}:${scope}`
  if (tickets.has(key)) return tickets.get(key)
  // An unscoped legacy ticket has no reliable owner in a multi-site deployment.
  const bases = getApiBases()
  const origin = globalThis.window?.location?.origin
  const owner = origin || (bases.length === 1 ? turnstileScope(bases[0]) : '')
  const legacy = kind === STORAGE.TURNSTILE_VERIFIED && owner === scope ? readStorage(kind) : ''
  const value = readStorage(key) || legacy
  writeTicket(kind, value, baseUrl)
  return value
}

export const getStoredTurnstileVerified = baseUrl => readTicket(STORAGE.TURNSTILE_VERIFIED, baseUrl)
export const getStoredTurnstileToken = baseUrl => readTicket(STORAGE.TURNSTILE_TOKEN, baseUrl)
export const setStoredTurnstileToken = (token, baseUrl) => writeTicket(STORAGE.TURNSTILE_TOKEN, token || '', baseUrl)
export const setStoredTurnstileVerified = (verified, baseUrl) => writeTicket(STORAGE.TURNSTILE_VERIFIED, verified || '', baseUrl)

export const clearStoredTurnstile = (baseUrl) => {
  setStoredTurnstileToken('', baseUrl)
  setStoredTurnstileVerified('', baseUrl)
}

export const loadTurnstileScript = () => {
  if (typeof window !== 'undefined' && window.turnstile) {
    return Promise.resolve(window.turnstile)
  }
  if (scriptPromise) return scriptPromise

  scriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = TURNSTILE_SCRIPT_SRC
    script.async = true
    script.defer = true
    const timer = setTimeout(() => fail(), 15_000)
    const fail = () => {
      clearTimeout(timer)
      script.remove()
      reject(new Error('Turnstile unavailable'))
    }
    script.onload = () => {
      clearTimeout(timer)
      if (window.turnstile) resolve(window.turnstile)
      else fail()
    }
    script.onerror = fail
    document.head.appendChild(script)
  }).catch(error => {
    scriptPromise = null
    throw error
  })

  return scriptPromise
}
