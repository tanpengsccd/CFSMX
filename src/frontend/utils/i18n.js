import { computed, ref } from 'vue'
import en from '../locales/en.js'
import zh from '../locales/zh.js'
import { safeStorage } from './safeStorage.js'
import { STORAGE } from './constants.js'

const LOCALES = { zh, en }
let defaultLangSetting = 'auto'

const normalizeLangPref = (val, fallback = 'auto') => {
  const s = String(val || '').trim().toLowerCase()
  if (s === 'auto') return 'auto'
  if (s === 'zh' || s.startsWith('zh-')) return 'zh'
  if (s === 'en' || s.startsWith('en-')) return 'en'
  return fallback
}

const detectBrowserLang = () => {
  if (typeof navigator === 'undefined') return 'zh'
  const langs = Array.isArray(navigator.languages) && navigator.languages.length
    ? navigator.languages
    : [navigator.language]
  for (const lang of langs) {
    const low = String(lang || '').toLowerCase()
    if (low.startsWith('zh')) return 'zh'
    if (low.startsWith('en')) return 'en'
  }
  return 'en'
}

const resolveLang = (pref) => {
  const normalized = normalizeLangPref(pref, 'auto')
  return normalized === 'auto' ? detectBrowserLang() : normalized
}

const readStoredLang = () => {
  try {
    return normalizeLangPref(safeStorage.getItem(STORAGE.LANGUAGE_PREFERENCE), null)
  } catch {
    return null
  }
}

export const currentLang = ref(resolveLang(readStoredLang() || defaultLangSetting))

export const applyDefaultLanguage = (serverDefaultLang) => {
  defaultLangSetting = normalizeLangPref(serverDefaultLang, 'auto')
  const stored = readStoredLang()
  currentLang.value = resolveLang(stored || defaultLangSetting)
  if (typeof document !== 'undefined') {
    document.documentElement.lang = currentLang.value === 'zh' ? 'zh-CN' : 'en'
  }
  return currentLang.value
}

export const setLanguage = (lang) => {
  if (!normalizeLangPref(lang, null)) return false
  const resolved = resolveLang(lang)
  currentLang.value = resolved
  try {
    safeStorage.setItem(STORAGE.LANGUAGE_PREFERENCE, resolved)
  } catch {
    // ignore
  }
  if (typeof document !== 'undefined') {
    document.documentElement.lang = resolved === 'zh' ? 'zh-CN' : 'en'
  }
  return true
}

export const toggleLanguage = () => {
  setLanguage(currentLang.value === 'zh' ? 'en' : 'zh')
}

export const createTranslator = locales => (key, params = null) => {
  const dict = locales[currentLang.value] || locales.en
  let text = dict[key] ?? locales.en[key] ?? key
  if (params && typeof params === 'object') {
    for (const [k, v] of Object.entries(params)) {
      text = text.replace(`{${k}}`, String(v))
    }
  }
  return text
}

export const t = createTranslator(LOCALES)

export const useTranslation = () => computed(() => LOCALES[currentLang.value] || LOCALES.en)
