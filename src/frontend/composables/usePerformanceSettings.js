import { readPreference } from '../utils/storage.js'
import { ref, reactive, watch } from 'vue'
import { STORAGE } from '../utils/constants.js'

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

const stored = loadStoredPerf()
const mapOverride = ref(typeof stored?.showWorldMap === 'boolean' ? stored.showWorldMap : null)
const siteMap = ref(false)
const isLightweightMode = ref(stored?.lightweight ?? (stored?.enableBackdropBlur === false &&
  stored.enableAnimations === false && stored.showHomeSparklines === false && stored.enableChartAnimation === false))
const motion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')
const reduced = ref(Boolean(motion?.matches))
motion?.addEventListener?.('change', event => { reduced.value = event.matches })
const perf = reactive({
  get showWorldMap() { return mapOverride.value ?? siteMap.value },
  set showWorldMap(value) { mapOverride.value = Boolean(value) },
  get enableBackdropBlur() { return !isLightweightMode.value },
  get enableAnimations() { return !isLightweightMode.value && !reduced.value },
  get enableChartAnimation() { return this.enableAnimations },
  get showHomeSparklines() { return !isLightweightMode.value },
  get renderThrottleMs() { return isLightweightMode.value ? 2000 : 1000 }
})

watch([mapOverride, isLightweightMode], ([showWorldMap, lightweight]) => {
  try {
    localStorage.setItem(STORAGE.CLIENT_PERF_SETTINGS, JSON.stringify({ showWorldMap, lightweight }))
  } catch { /* 禁存储时仅当前页面生效 */ }
})
watch([isLightweightMode, reduced], () => {
  if (typeof document === 'undefined') return
  document.documentElement.classList.toggle('perf-no-blur', !perf.enableBackdropBlur)
  document.documentElement.classList.toggle('perf-no-anim', !perf.enableAnimations)
}, { immediate: true })

export function applyServerPerfDefaults(options) {
  siteMap.value = (options?.showWorldMap ?? options?.defaultShowWorldMap) === true
}

export function usePerformanceSettings() {
  return { perf, isLightweightMode }
}
