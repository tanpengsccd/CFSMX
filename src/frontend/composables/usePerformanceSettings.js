import { readPreference } from '../utils/storage.js'
import { computed, reactive, watch } from 'vue'
import { STORAGE } from '../utils/constants.js'

const VALID_THROTTLES = [1000, 2000, 3000]

const DEFAULT_PERF = Object.freeze({
  showWorldMap: false,
  enableBackdropBlur: true,
  enableAnimations: true,
  showHomeSparklines: true,
  enableChartAnimation: true,
  renderThrottleMs: 1000
})

function loadStoredPerf() {
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = readPreference(STORAGE.CLIENT_PERF_SETTINGS)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed
  } catch {
    return null
  }
}

function saveStoredPerf(state) {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(STORAGE.CLIENT_PERF_SETTINGS, JSON.stringify({
      showWorldMap: Boolean(state.showWorldMap),
      enableBackdropBlur: Boolean(state.enableBackdropBlur),
      enableAnimations: Boolean(state.enableAnimations),
      showHomeSparklines: Boolean(state.showHomeSparklines),
      enableChartAnimation: Boolean(state.enableChartAnimation),
      renderThrottleMs: VALID_THROTTLES.includes(state.renderThrottleMs) ? state.renderThrottleMs : 1000
    }))
  } catch {
    // ignore
  }
}

const stored = loadStoredPerf()
const hasUserPerfOverride = Boolean(stored)

const perfState = reactive({
  showWorldMap: typeof stored?.showWorldMap === 'boolean' ? stored.showWorldMap : DEFAULT_PERF.showWorldMap,
  enableBackdropBlur: typeof stored?.enableBackdropBlur === 'boolean' ? stored.enableBackdropBlur : DEFAULT_PERF.enableBackdropBlur,
  enableAnimations: typeof stored?.enableAnimations === 'boolean' ? stored.enableAnimations : DEFAULT_PERF.enableAnimations,
  showHomeSparklines: typeof stored?.showHomeSparklines === 'boolean' ? stored.showHomeSparklines : DEFAULT_PERF.showHomeSparklines,
  enableChartAnimation: typeof stored?.enableChartAnimation === 'boolean' ? stored.enableChartAnimation : DEFAULT_PERF.enableChartAnimation,
  renderThrottleMs: VALID_THROTTLES.includes(stored?.renderThrottleMs) ? stored.renderThrottleMs : DEFAULT_PERF.renderThrottleMs
})

const syncPerfDomClasses = () => {
  if (typeof document === 'undefined') return
  document.documentElement.classList.toggle('perf-no-blur', !perfState.enableBackdropBlur)
  document.documentElement.classList.toggle('perf-no-anim', !perfState.enableAnimations)
}

syncPerfDomClasses()

watch(
  () => ({ ...perfState }),
  (next) => {
    syncPerfDomClasses()
    saveStoredPerf(next)
  },
  { deep: true }
)

export function applyServerPerfDefaults(themeOptions) {
  if (hasUserPerfOverride) return
  if (typeof themeOptions?.defaultShowWorldMap === 'boolean') {
    perfState.showWorldMap = themeOptions.defaultShowWorldMap
  }
}

export function usePerformanceSettings() {
  const isLightweightMode = computed({
    get() {
      return (
        !perfState.showWorldMap
        && !perfState.enableBackdropBlur
        && !perfState.enableAnimations
        && !perfState.showHomeSparklines
        && !perfState.enableChartAnimation
        && perfState.renderThrottleMs >= 2000
      )
    },
    set(enabled) {
      if (enabled) {
        perfState.showWorldMap = false
        perfState.enableBackdropBlur = false
        perfState.enableAnimations = false
        perfState.showHomeSparklines = false
        perfState.enableChartAnimation = false
        perfState.renderThrottleMs = 2000
      } else {
        perfState.enableBackdropBlur = true
        perfState.enableAnimations = true
        perfState.showHomeSparklines = true
        perfState.enableChartAnimation = true
        perfState.renderThrottleMs = 1000
      }
    }
  })

  return {
    perf: perfState,
    isLightweightMode,
    throttleOptions: VALID_THROTTLES
  }
}
