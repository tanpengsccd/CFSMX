import { readPreference } from '../utils/storage.js'
import { computed, ref, watch } from 'vue'
import { STORAGE } from '../utils/constants.js'
import { closeAllOverlayLayers } from './useStackedModalLayer.js'

const readBool = (key, fallback = false) => {
  try {
    const v = readPreference(key)
    if (v === null) return fallback
    return v === '1' || v === 'true'
  } catch {
    return fallback
  }
}

const writeBool = (key, value) => {
  try {
    localStorage.setItem(key, value ? '1' : '0')
  } catch {}
}

// Default: desktop left sidebar starts collapsed (60px minimalist icon rail) per Stitch design & user preference
const sidebarExpanded = ref(readBool(STORAGE.ADMIN_SIDEBAR_EXPANDED, false))
const mobileSidebarOpen = ref(false)
const visitorPreviewMode = ref(false)

// Active Admin Navigation State
const activeAdminTab = ref('servers') // 'servers' | 'settings' | 'account' | 'apiMcp' | 'database' | 'themeStore'
const activeSettingsSection = ref('display') // 'display' | 'notifications' | 'cloudflare' | 'security' | 'ping'
const settingsGroupExpanded = ref(true)
const selectedApiIndex = ref(0)
const settingsDirty = ref(false)
let confirmLeave
export function registerLeavePrompt(prompt) {
  confirmLeave = prompt
  return () => { if (confirmLeave === prompt) confirmLeave = null }
}
export async function canLeaveSettings() {
  if (!settingsDirty.value) return true
  if (!await confirmLeave?.()) return false
  // 先释放草稿守卫，避免切页后的 router.replace 在旧表单卸载前再次询问。
  settingsDirty.value = false
  return true
}
export const keepsSettings = tab => tab === 'settings' || tab === 'account'


// Cmd+K Settings Quick Search & Highlight State
const settingsPaletteOpen = ref(false)
const highlightedSettingId = ref('')
let highlightTimer = null

// Shared live summary for sidebar pills & cross-component sync
const adminFleetCounts = ref({ online: 0, total: 0 })
const adminGlobalDdnsEnabled = ref(false)
const activeDetailBreadcrumbName = ref('')
const toastState = ref({ message: '', type: 'success', id: 0, sameModal: false })
let toastTimer = null

watch(sidebarExpanded, (val) => {
  writeBool(STORAGE.ADMIN_SIDEBAR_EXPANDED, val)
})

export const dismissAdminToast = () => {
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = null
  toastState.value = { message: '', type: 'success', id: 0, sameModal: false }
}

export const showAdminToast = (message, type = 'success', durationOrOpts = 3600) => {
  if (!message) return
  if (toastTimer) clearTimeout(toastTimer)
  const opts = typeof durationOrOpts === 'object' && durationOrOpts !== null
    ? durationOrOpts
    : { durationMs: durationOrOpts }
  const sameModal = Boolean(opts.sameModal)
  const durationMs = Number(opts.durationMs) > 0 ? Number(opts.durationMs) : (sameModal ? 2200 : 3600)
  toastState.value = { message: String(message), type, id: Date.now(), sameModal }
  toastTimer = setTimeout(() => {
    toastState.value = { message: '', type: 'success', id: 0, sameModal: false }
  }, durationMs)
}

export const useAdminSession = () => {
  const toggleSidebarExpanded = () => {
    sidebarExpanded.value = !sidebarExpanded.value
  }

  const navigateAdmin = async (tab, settingsSection = '') => {
    if (settingsDirty.value && !keepsSettings(tab) && !await canLeaveSettings()) return false
    activeAdminTab.value = tab
    if (tab === 'settings') {
      settingsGroupExpanded.value = true
      if (settingsSection) {
        activeSettingsSection.value = settingsSection
      }
    }
    mobileSidebarOpen.value = false
    closeAllOverlayLayers()
    return true
  }

  const openSettingsPalette = () => {
    settingsPaletteOpen.value = true
  }

  const closeSettingsPalette = () => {
    settingsPaletteOpen.value = false
  }

  const highlightSetting = (settingId) => {
    if (!settingId) return
    if (highlightTimer) clearTimeout(highlightTimer)
    highlightedSettingId.value = settingId
    highlightTimer = setTimeout(() => {
      highlightedSettingId.value = ''
    }, 2600)
  }

  const toggleVisitorPreview = async () => {
    if (!await canLeaveSettings()) return
    visitorPreviewMode.value = !visitorPreviewMode.value
    mobileSidebarOpen.value = false
  }

  const setFleetCounts = ({ online = 0, total = 0 } = {}) => {
    adminFleetCounts.value = { online: Number(online) || 0, total: Number(total) || 0 }
  }

  const setDetailBreadcrumbName = (name = '') => {
    activeDetailBreadcrumbName.value = String(name || '').trim()
  }

  const isSidebarRail = computed(() => !sidebarExpanded.value)

  return {
    sidebarExpanded,
    isSidebarRail,
    mobileSidebarOpen,
    visitorPreviewMode,
    activeAdminTab,
    activeSettingsSection,
    settingsGroupExpanded,
    selectedApiIndex,
    settingsDirty,
    canLeaveSettings,
    settingsPaletteOpen,
    highlightedSettingId,
    adminFleetCounts,
    adminGlobalDdnsEnabled,
    activeDetailBreadcrumbName,
    toastState,
    toggleSidebarExpanded,
    navigateAdmin,
    openSettingsPalette,
    closeSettingsPalette,
    highlightSetting,
    toggleVisitorPreview,
    setFleetCounts,
    setDetailBreadcrumbName,
    showAdminToast
  }
}
