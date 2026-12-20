import { readPreference } from './storage.js'

const RELOAD_STORAGE_KEY = 'cfsmx_chunk_reload_at'
const RELOAD_COOLDOWN_MS = 15_000

export const isChunkLoadError = (err) => {
  const msg = String(err?.message || err || '')
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|ChunkLoadError|Unable to preload CSS/i.test(msg)
}

export const tryAutoReloadForChunkError = (now = Date.now()) => {
  if (typeof window === 'undefined') return false
  try {
    const last = Number(readPreference(RELOAD_STORAGE_KEY, window.sessionStorage) || 0)
    if (last && (now - last) < RELOAD_COOLDOWN_MS) {
      return false
    }
    window.sessionStorage?.setItem(RELOAD_STORAGE_KEY, String(now))
  } catch {
    // ignore storage errors in private contexts
  }
  window.location.reload()
  return true
}
