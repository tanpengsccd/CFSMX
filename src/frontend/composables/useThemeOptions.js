import { reactive, ref } from 'vue'
import { saveThemeOptions } from '../utils/api.js'

export const DEFAULT_THEME_OPTIONS = Object.freeze({
  defaultViewMode: 'list',
  defaultDetailMode: false,
  defaultShowWorldMap: false,
  offlineNodesLast: true,
  alertEnabled: false,
  alertTitle: '',
  alertContent: '',
  icpNumber: '',
  icpUrl: 'https://beian.miit.gov.cn/',
  policeNumber: '',
  policeUrl: ''
})

const themeOptions = reactive({ ...DEFAULT_THEME_OPTIONS })
const savingThemeOptions = ref(false)

export function normalizeThemeOptions(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  return {
    defaultViewMode: src.defaultViewMode === 'card' || src.defaultViewMode === 'list'
      ? src.defaultViewMode
      : DEFAULT_THEME_OPTIONS.defaultViewMode,
    defaultDetailMode: typeof src.defaultDetailMode === 'boolean'
      ? src.defaultDetailMode
      : DEFAULT_THEME_OPTIONS.defaultDetailMode,
    defaultShowWorldMap: typeof src.defaultShowWorldMap === 'boolean'
      ? src.defaultShowWorldMap
      : DEFAULT_THEME_OPTIONS.defaultShowWorldMap,
    offlineNodesLast: typeof src.offlineNodesLast === 'boolean'
      ? src.offlineNodesLast
      : DEFAULT_THEME_OPTIONS.offlineNodesLast,
    alertEnabled: Boolean(src.alertEnabled),
    alertTitle: typeof src.alertTitle === 'string' ? src.alertTitle : '',
    alertContent: typeof src.alertContent === 'string' ? src.alertContent : '',
    icpNumber: typeof src.icpNumber === 'string' ? src.icpNumber : '',
    icpUrl: typeof src.icpUrl === 'string' && src.icpUrl.trim() ? src.icpUrl.trim() : DEFAULT_THEME_OPTIONS.icpUrl,
    policeNumber: typeof src.policeNumber === 'string' ? src.policeNumber : '',
    policeUrl: typeof src.policeUrl === 'string' ? src.policeUrl.trim() : ''
  }
}

export function applyServerThemeOptions(raw) {
  applyPreset(raw?.color_preset)
  Object.assign(themeOptions, normalizeThemeOptions(raw))
}

export function useThemeOptions() {
  const persistThemeOptions = async (draft, apiIndex = 0) => {
    savingThemeOptions.value = true
    try {
      const normalized = normalizeThemeOptions(draft)
      const saved = await saveThemeOptions(normalized, apiIndex)
      applyServerThemeOptions(saved)
      return saved
    } finally {
      savingThemeOptions.value = false
    }
  }

  return {
    themeOptions,
    savingThemeOptions,
    persistThemeOptions
  }
}

// 仅消费旧内置版受信任的预设，不拼接任意用户 CSS。
const presets = [
  {
    key: 'default',
    labelKey: 'colorPresetDefault',
    dark: { accent_primary: '#00d4aa', accent_secondary: '#4da6ff', bg_primary: '#0a0e14', bg_card: '#151b26', text_primary: '#d3dae3', border: '#1e2a3a' },
    light: { accent_primary: '#1a7f5a', accent_secondary: '#2563eb', bg_primary: '#f5f5f0', bg_card: '#fafaf5', text_primary: '#2c2c2c', border: '#d4d4c8' }
  },
  {
    key: 'ocean',
    labelKey: 'colorPresetOcean',
    dark: { accent_primary: '#38bdf8', accent_secondary: '#818cf8', bg_primary: '#08131f', bg_card: '#0f2033', text_primary: '#d9e8f7', border: '#1c3449' },
    light: { accent_primary: '#0369a1', accent_secondary: '#4f46e5', bg_primary: '#f0f6fb', bg_card: '#f9fcff', text_primary: '#173247', border: '#cfe1ef' }
  },
  {
    key: 'aurora',
    labelKey: 'colorPresetAurora',
    dark: { accent_primary: '#34d399', accent_secondary: '#6ee7b7', bg_primary: '#08130f', bg_card: '#0e231a', text_primary: '#d5f2e4', border: '#1a3b2c' },
    light: { accent_primary: '#047857', accent_secondary: '#0f766e', bg_primary: '#f0f8f4', bg_card: '#f9fdfa', text_primary: '#153a2b', border: '#cbe6d8' }
  },
  {
    key: 'nebula',
    labelKey: 'colorPresetNebula',
    dark: { accent_primary: '#c4b5fd', accent_secondary: '#f0abfc', bg_primary: '#0d0916', bg_card: '#1a1329', text_primary: '#e8dff7', border: '#2e2245' },
    light: { accent_primary: '#6d28d9', accent_secondary: '#be185d', bg_primary: '#f7f4fc', bg_card: '#fcfaff', text_primary: '#31204a', border: '#ded2ef' }
  },
  {
    key: 'sunset',
    labelKey: 'colorPresetSunset',
    dark: { accent_primary: '#fbbf24', accent_secondary: '#fb7185', bg_primary: '#150d08', bg_card: '#251811', text_primary: '#f7e6d6', border: '#3f2a1d' },
    light: { accent_primary: '#b45309', accent_secondary: '#be123c', bg_primary: '#fdf8f2', bg_card: '#fffcf8', text_primary: '#3d2818', border: '#ecdcc9' }
  },
  {
    key: 'sakura',
    labelKey: 'colorPresetSakura',
    dark: { accent_primary: '#f9a8d4', accent_secondary: '#a5b4fc', bg_primary: '#150b12', bg_card: '#261721', text_primary: '#f8e2ec', border: '#3f2432' },
    light: { accent_primary: '#be185d', accent_secondary: '#6d28d9', bg_primary: '#fdf5f9', bg_card: '#fffafc', text_primary: '#3d1f2e', border: '#f0d9e4' }
  },
  {
    key: 'forest',
    labelKey: 'colorPresetForest',
    dark: { accent_primary: '#a3e635', accent_secondary: '#22d3ee', bg_primary: '#0b1209', bg_card: '#162013', text_primary: '#dcefd1', border: '#2a3a22' },
    light: { accent_primary: '#3f6212', accent_secondary: '#0e7490', bg_primary: '#f5f9f0', bg_card: '#fbfdf8', text_primary: '#23331a', border: '#d8e5ca' }
  },
  {
    key: 'graphite',
    labelKey: 'colorPresetGraphite',
    dark: { accent_primary: '#94a3b8', accent_secondary: '#60a5fa', bg_primary: '#0d1014', bg_card: '#171c23', text_primary: '#dde3ea', border: '#2a323d' },
    light: { accent_primary: '#475569', accent_secondary: '#1d4ed8', bg_primary: '#f4f5f7', bg_card: '#fafbfc', text_primary: '#242b33', border: '#d7dce3' }
  }
]

function applyPreset(key) {
  if (typeof document === 'undefined') return
  const preset = presets.find(item => item.key === key && key !== 'default')
  const id = 'cfsmx-custom-colors'
  const existing = document.getElementById(id)
  if (!preset) return existing?.remove()
  const style = existing || document.createElement('style')
  style.id = id
  const rule = (selector, colors) => `${selector}{--background:${colors.bg_primary};--card:${colors.bg_card};--foreground:${colors.text_primary};--border:${colors.border};--ring:${colors.accent_primary}}`
  style.textContent = rule(':root', preset.light) + rule('html.dark', preset.dark)
  if (!existing) document.head.appendChild(style)
}
