import { computed, ref } from 'vue'
import { STORAGE } from '../utils/constants.js'

const STORAGE_KEY = STORAGE.THEME_PREFERENCE

const normalizeTheme = (value, fallback = 'auto') => {
  const v = String(value || '').trim().toLowerCase()
  if (v === 'auto' || v === 'light' || v === 'dark') return v
  return fallback === 'light' || fallback === 'dark' ? fallback : 'auto'
}

const readStored = () => {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null
  } catch {
    return null
  }
}

const getSystemDark = () => {
  if (typeof window === 'undefined' || !window.matchMedia) return false
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

let serverDefaultTheme = 'auto'
const themeMode = ref(normalizeTheme(readStored(), serverDefaultTheme))
const embedThemeOverride = ref('')
const systemDark = ref(getSystemDark())

const isDark = computed(() => {
  if (embedThemeOverride.value === 'dark') return true
  if (embedThemeOverride.value === 'light') return false
  if (themeMode.value === 'dark') return true
  if (themeMode.value === 'light') return false
  return systemDark.value
})

const syncDarkReaderMeta = (dark) => {
  if (typeof document === 'undefined' || !document.head) return
  const resolved = dark ? 'dark' : 'light'
  document.documentElement.style.colorScheme = resolved

  let cs = document.querySelector('meta[name="color-scheme"]')
  if (!cs) {
    cs = document.createElement('meta')
    cs.setAttribute('name', 'color-scheme')
    document.head.appendChild(cs)
  }
  cs.setAttribute('content', resolved)

  const locks = document.querySelectorAll('meta[name="darkreader-lock"]')
  if (dark) {
    Array.from(locks).slice(1).forEach(el => el.remove())
    if (locks.length === 0) {
      const lock = document.createElement('meta')
      lock.setAttribute('name', 'darkreader-lock')
      document.head.appendChild(lock)
    }
  } else {
    locks.forEach((el) => el.remove())
  }
}

const syncDomTheme = () => {
  if (typeof document === 'undefined') return
  const dark = isDark.value
  document.documentElement.classList.toggle('dark', dark)
  document.body.classList.toggle('dark', dark)
  document.body.classList.toggle('light', !dark)
  syncDarkReaderMeta(dark)
}

if (typeof window !== 'undefined' && window.matchMedia) {
  const mq = window.matchMedia('(prefers-color-scheme: dark)')
  const listener = (e) => {
    systemDark.value = Boolean(e.matches)
    syncDomTheme()
  }
  if (mq.addEventListener) mq.addEventListener('change', listener)
  else if (mq.addListener) mq.addListener(listener)
}

export const applyDefaultTheme = (preferredTheme) => {
  serverDefaultTheme = normalizeTheme(preferredTheme, 'auto')
  const stored = readStored()
  themeMode.value = normalizeTheme(stored, serverDefaultTheme)
  syncDomTheme()
}

export const applyEmbedThemeOverride = (next) => {
  const normalized = next === 'dark' || next === 'light' ? next : ''
  embedThemeOverride.value = normalized
  syncDomTheme()
}

export const setThemeMode = (next) => {
  const normalized = normalizeTheme(next, 'auto')
  embedThemeOverride.value = ''
  themeMode.value = normalized
  try {
    localStorage.setItem(STORAGE_KEY, normalized)
  } catch {
    // ignore
  }
  syncDomTheme()
}

export const cycleThemeMode = () => {
  const order = ['auto', 'light', 'dark']
  const idx = order.indexOf(themeMode.value)
  setThemeMode(order[(idx + 1) % order.length])
}

export const useTheme = () => {
  syncDomTheme()
  return {
    themeMode,
    isDark,
    setThemeMode,
    cycleThemeMode
  }
}
