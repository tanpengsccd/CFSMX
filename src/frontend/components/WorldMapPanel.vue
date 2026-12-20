<script setup>
import { registerMap } from 'echarts/core'
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import VChart from 'vue-echarts'
import { usePerformanceSettings } from '../composables/usePerformanceSettings.js'
import { useTheme } from '../composables/useTheme.js'
import { getFlagRegionCode, isServerOnline } from '../utils/api.js'
import { getBackendStaticAssetUrl } from '../utils/config.js'
import '../utils/echarts.js'
import { currentLang, t } from '../utils/i18n.js'
import { getRegionCoord, getRegionDisplayName } from '../utils/regionNames.js'

const MAP_NAME = 'cfsmx_world_2d'

// Module-level cache so toggling map off/on never re-fetches /static/files/world.zh.json
let geoLoadPromise = null
let cachedCodeToFeatureNames = null
let cachedFeatureNameToCode = null
let cachedMapReady = false

async function ensureWorldMapRegistered() {
  if (cachedMapReady) return true
  if (geoLoadPromise) return geoLoadPromise

  geoLoadPromise = (async () => {
    try {
      const url = getBackendStaticAssetUrl('static/files/world.zh.json', 0)
      const res = await fetch(url)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const raw = await res.json()
      if (!raw || !Array.isArray(raw.features)) throw new Error('Invalid GeoJSON')

      // Drop Antarctica (AQ) so populated continents fill the horizontal panel cleanly
      const features = raw.features.filter(
        f => String(f?.properties?.iso_a2 || '').trim().toUpperCase() !== 'AQ'
      )
      const codeToNames = new Map()
      const nameToCode = new Map()

      for (const f of features) {
        const name = String(f?.properties?.name || '').trim()
        const iso = String(f?.properties?.iso_a2 || '').trim().toUpperCase()
        if (!name || !iso || iso === '-99') continue
        if (!codeToNames.has(iso)) codeToNames.set(iso, [])
        codeToNames.get(iso).push(name)
        nameToCode.set(name, iso)
      }

      registerMap(MAP_NAME, { ...raw, features })
      cachedCodeToFeatureNames = codeToNames
      cachedFeatureNameToCode = nameToCode
      cachedMapReady = true
      return true
    } catch {
      geoLoadPromise = null
      return false
    }
  })()

  return geoLoadPromise
}

const props = defineProps({
  servers: { type: Array, default: () => [] },
  selectedRegion: { type: String, default: '' }
})

const emit = defineEmits(['select-region'])

const { isDark } = useTheme()
const { perf } = usePerformanceSettings()
const mapReady = ref(cachedMapReady)
const mapContainerRef = ref(null)
const chartRef = ref(null)
const mapWidth = ref(900)
const mapHeight = ref(280)
let mapResizeObserver = null

const triggerChartResize = () => {
  nextTick(() => {
    try {
      chartRef.value?.resize?.()
    } catch {
      // ignore
    }
  })
}

onMounted(async () => {
  if (mapContainerRef.value && typeof ResizeObserver !== 'undefined') {
    const updateSize = () => {
      const rect = mapContainerRef.value?.getBoundingClientRect?.()
      if (rect && rect.width > 0 && rect.height > 0) {
        mapWidth.value = Math.round(rect.width)
        mapHeight.value = Math.round(rect.height)
        triggerChartResize()
      }
    }
    updateSize()
    mapResizeObserver = new ResizeObserver(updateSize)
    mapResizeObserver.observe(mapContainerRef.value)
  }
  if (!mapReady.value) {
    mapReady.value = await ensureWorldMapRegistered()
  }
  triggerChartResize()
})

onBeforeUnmount(() => {
  if (mapResizeObserver) {
    mapResizeObserver.disconnect()
    mapResizeObserver = null
  }
})

const regionPoints = computed(() => {
  const byCode = new Map()
  const now = Date.now()
  for (const srv of props.servers) {
    const code = String(srv.region || '').trim().toUpperCase()
    if (!code) continue
    const coord = getRegionCoord(code)
    if (!coord) continue
    const online = srv._metrics?.online ?? isServerOnline(srv, now)
    const flagCode = getFlagRegionCode(code)
    const item = byCode.get(code) || {
      code,
      name: getRegionDisplayName(code, currentLang.value),
      flagUrl: flagCode ? getBackendStaticAssetUrl(`flags/${flagCode}.svg`, srv.apiIndex || 0) : '',
      coord,
      online: 0,
      offline: 0,
      total: 0
    }
    item.total += 1
    if (online) item.online += 1
    else if (srv._metrics?.state !== 'unreported') item.offline += 1
    byCode.set(code, item)
  }
  return Array.from(byCode.values()).sort((a, b) => b.total - a.total || a.code.localeCompare(b.code))
})

const regionMapByCode = computed(() => new Map(regionPoints.value.map(p => [p.code, p])))

const buildGeoRegions = (dark) => {
  if (!cachedCodeToFeatureNames) return []
  const regions = []
  const selected = String(props.selectedRegion || '').trim().toUpperCase()

  for (const point of regionPoints.value) {
    const featureNames = cachedCodeToFeatureNames.get(point.code)
    if (!featureNames || featureNames.length === 0) continue
    const isSelected = selected === point.code
    const hasOnline = point.online > 0
    const fill = isSelected
      ? (dark ? 'rgba(16, 185, 129, 0.52)' : 'rgba(16, 185, 129, 0.42)')
      : hasOnline
        ? (dark ? 'rgba(16, 185, 129, 0.28)' : 'rgba(16, 185, 129, 0.22)')
        : (dark ? 'rgba(244, 63, 94, 0.30)' : 'rgba(244, 63, 94, 0.22)')
    const border = isSelected
      ? '#10b981'
      : hasOnline
        ? (dark ? 'rgba(52, 211, 153, 0.72)' : 'rgba(5, 150, 105, 0.62)')
        : (dark ? 'rgba(251, 113, 133, 0.70)' : 'rgba(225, 29, 72, 0.55)')

    for (const name of featureNames) {
      regions.push({
        name,
        itemStyle: {
          areaColor: fill,
          borderColor: border,
          borderWidth: isSelected ? 1.5 : 0.85
        }
      })
    }
  }
  return regions
}

const option = computed(() => {
  const dark = isDark.value
  const labelColor = dark ? 'rgba(244,244,245,0.88)' : 'rgba(15,23,42,0.85)'
  const landFill = dark ? '#17222d' : '#edf2f7'
  const landBorder = dark ? 'rgba(148, 163, 184, 0.32)' : 'rgba(100, 116, 139, 0.40)'
  const hoverFill = dark ? 'rgba(16, 185, 129, 0.34)' : 'rgba(16, 185, 129, 0.24)'
  const selected = String(props.selectedRegion || '').trim().toUpperCase()

  const tooltipConfig = {
    trigger: 'item',
    backgroundColor: dark ? 'rgba(24,24,27,0.95)' : 'rgba(255,255,255,0.96)',
    borderColor: dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.08)',
    textStyle: { color: dark ? '#f4f4f5' : '#18181b', fontSize: 12 },
    formatter(params) {
      if (params.seriesType === 'scatter' || params.seriesType === 'effectScatter') {
        const d = params.data
        return `<strong>${d.name} (${d.code})</strong><br/>${t('online')}: ${d.online} · ${t('offline')}: ${d.offline}`
      }
      const iso = cachedFeatureNameToCode?.get(params.name)
      const pt = iso ? regionMapByCode.value.get(iso) : null
      if (pt) {
        return `<strong>${pt.name} (${pt.code})</strong><br/>${t('online')}: ${pt.online} · ${t('offline')}: ${pt.offline}`
      }
      return params.name || ''
    }
  }

  // Directional label offsets for dense East/Southeast Asia clusters so JP/KR/HK/TW/VN/SG do not collide
  const labelPositions = {
    KR: 'top',
    JP: 'right',
    TW: 'right',
    HK: 'bottom',
    VN: 'left',
    SG: 'bottom'
  }

  const scatterData = regionPoints.value.map((p) => {
    const isSelected = selected === p.code
    return {
      name: p.name,
      code: p.code,
      online: p.online,
      offline: p.offline,
      total: p.total,
      value: [p.coord[0], p.coord[1], p.total],
      label: labelPositions[p.code] ? { position: labelPositions[p.code] } : undefined,
      itemStyle: {
        color: p.online > 0 ? '#10b981' : '#f43f5e',
        borderColor: isSelected ? '#ffffff' : (dark ? '#0f172a' : '#ffffff'),
        borderWidth: isSelected ? 2 : 1.2,
        shadowBlur: perf.enableAnimations ? (isSelected ? 14 : 8) : 0,
        shadowColor: p.online > 0 ? 'rgba(16, 185, 129, 0.55)' : 'rgba(244, 63, 94, 0.55)'
      }
    }
  })

  // Fit full world boundingCoords inside narrow mobile viewports without clipping US or East Asia.
  // Wide aspect containers (>= 2.1:1) can gently zoom in; narrower containers must fit strictly by width.
  const isCompactMap = mapWidth.value < 600
  const aspect = mapWidth.value / Math.max(1, mapHeight.value)
  const geoLayout = isCompactMap || aspect < 2.1
    ? {
        layoutCenter: ['50%', '52%'],
        layoutSize: isCompactMap ? '96%' : '98%',
        zoom: 1
      }
    : {
        top: 6,
        bottom: 6,
        left: 'center',
        zoom: 1.08
      }

  // Primary path: Real 239-country outline GeoJSON map (filled container framing, zero scroll hijack, zero label collision)
  if (mapReady.value) {
    return {
      animation: perf.enableChartAnimation,
      tooltip: tooltipConfig,
      geo: {
        map: MAP_NAME,
        roam: false,
        aspectScale: 0.78,
        ...geoLayout,
        boundingCoords: [[-165, -52], [178, 76]],
        itemStyle: {
          areaColor: landFill,
          borderColor: landBorder,
          borderWidth: 0.65
        },
        emphasis: {
          label: { show: false },
          itemStyle: {
            areaColor: hoverFill,
            borderColor: '#10b981',
            borderWidth: 1
          }
        },
        regions: buildGeoRegions(dark)
      },
      series: [
        {
          type: 'scatter',
          coordinateSystem: 'geo',
          zlevel: 2,
          symbolSize: val => isCompactMap
            ? Math.min(13, 6 + val[2] * 1.3)
            : Math.min(18, 8 + val[2] * 2),
          labelLayout: { hideOverlap: true },
          label: {
            show: true,
            position: 'right',
            distance: isCompactMap ? 2 : 4,
            formatter: params => `${params.data.code}`,
            color: labelColor,
            fontSize: isCompactMap ? 9 : 10,
            fontWeight: 600
          },
          emphasis: {
            scale: 1.35,
            label: {
              show: true,
              formatter: params => `${params.data.code} (${params.data.total})`
            }
          },
          data: scatterData
        }
      ]
    }
  }

  // Graceful fallback if /static/files/world.zh.json is unavailable
  const gridColor = dark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.06)'
  return {
    animation: perf.enableChartAnimation,
    tooltip: tooltipConfig,
    grid: { top: 16, right: 20, bottom: 20, left: 20 },
    xAxis: { type: 'value', min: -140, max: 180, show: false, splitLine: { show: true, lineStyle: { color: gridColor } } },
    yAxis: { type: 'value', min: -50, max: 72, show: false, splitLine: { show: true, lineStyle: { color: gridColor } } },
    series: [
      {
        type: 'scatter',
        symbolSize: val => Math.min(22, 9 + val[2] * 2.2),
        labelLayout: { hideOverlap: true },
        label: {
          show: true,
          position: 'right',
          formatter: params => `${params.data.code} (${params.data.total})`,
          color: labelColor,
          fontSize: 10
        },
        data: scatterData
      }
    ]
  }
})

const handleChartClick = (params) => {
  if (!params) return
  if (params.data?.code) {
    emit('select-region', params.data.code)
    return
  }
  const iso = cachedFeatureNameToCode?.get(params.name)
  if (iso && regionMapByCode.value.has(iso)) {
    emit('select-region', iso)
  }
}
</script>

<template>
  <div data-world-map-panel="true" class="emerald-surface overflow-hidden rounded-xl border border-border/70 p-3">
    <div class="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
      <div class="flex items-center gap-2">
        <span class="font-medium text-foreground">{{ t('worldMapTitle') }}</span>
        <span class="hidden text-[11px] opacity-75 sm:inline">{{ t('mapClickTip') }}</span>
      </div>
      <div class="flex items-center gap-2">
        <button
          v-if="selectedRegion"
          type="button"
          class="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-600 hover:bg-emerald-500/25 dark:text-emerald-400"
          @click="emit('select-region', '')"
        >
          <span>{{ getRegionDisplayName(selectedRegion, currentLang) }} ({{ selectedRegion }})</span>
          <span>×</span>
        </button>
        <span>{{ regionPoints.length }} {{ t('worldMapRegions') }}</span>
      </div>
    </div>

    <div class="grid grid-cols-1 items-stretch gap-3 lg:grid-cols-[1fr_240px]">
      <!-- 2D World Map Canvas with Real Country Outlines -->
      <div ref="mapContainerRef" class="h-40 w-full sm:h-72">
        <VChart
          ref="chartRef"
          :key="mapReady ? 'geo' : 'fallback'"
          :option="option"
          :update-options="{ notMerge: true }"
          autoresize
          class="h-full w-full"
          @click="handleChartClick"
        />
      </div>

      <!-- Interactive Region Legend & Filter Pills -->
      <div class="flex max-h-72 flex-row flex-wrap content-start gap-1.5 overflow-y-auto border-t border-border/50 pt-2 lg:flex-col lg:flex-nowrap lg:border-l lg:border-t-0 lg:pl-3 lg:pt-0">
        <button
          v-for="pt in regionPoints"
          :key="pt.code"
          type="button"
          class="flex items-center justify-between gap-2 rounded-lg border px-2 py-1 text-left text-[11px] transition-colors tabular-nums"
          :class="selectedRegion === pt.code
            ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
            : 'border-border/60 bg-muted/30 text-foreground/90 hover:border-emerald-500/40 hover:bg-muted/60'"
          @click="emit('select-region', pt.code)"
        >
          <span class="flex min-w-0 items-center gap-1.5">
            <img v-if="pt.flagUrl" :src="pt.flagUrl" :alt="pt.code" class="size-3.5 shrink-0 rounded-[2px] object-cover">
            <span class="truncate font-medium">{{ pt.name }}</span>
          </span>
          <span class="shrink-0 font-semibold" :class="pt.online > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-500'">
            {{ pt.online }}/{{ pt.total }}
          </span>
        </button>
      </div>
    </div>
  </div>
</template>
