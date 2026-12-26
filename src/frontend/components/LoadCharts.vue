<script setup>
import { computed } from 'vue'
import VChart from 'vue-echarts'
import { toHiddenSet } from '../../shared/guestHiddenMetrics.js'
import { usePerformanceSettings } from '../composables/usePerformanceSettings.js'
import { useTheme } from '../composables/useTheme.js'
import '../utils/echarts.js'
import { computeBinarySpeedAxis, formatMb, formatSpeed, hasValidDiskIo, parseGpuInfo, parseLoadAvg } from '../utils/format.js'
import { t } from '../utils/i18n.js'
import { formatChartTime } from '../utils/time.js'

const props = defineProps({
  server: { type: Object, required: true },
  rows: { type: Array, default: () => [] },
  hours: { type: Number, default: 0.167 },
  guestHiddenMetrics: { type: Array, default: () => [] }
})

const hiddenSet = computed(() => toHiddenSet(props.guestHiddenMetrics))
const showCpuChart = computed(() => !hiddenSet.value.has('cpuLoad'))
const showMemChart = computed(() => !hiddenSet.value.has('memory'))
const showNetChart = computed(() => !hiddenSet.value.has('rate'))

const { isDark } = useTheme()
const { perf } = usePerformanceSettings()

const themeColors = computed(() => ({
  text: isDark.value ? 'rgba(244,244,245,0.82)' : 'rgba(24,24,27,0.82)',
  muted: isDark.value ? 'rgba(161,161,170,0.7)' : 'rgba(113,113,122,0.75)',
  split: isDark.value ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.07)',
  tooltipBg: isDark.value ? 'rgba(24,24,27,0.95)' : 'rgba(255,255,255,0.96)'
}))

const timestamps = computed(() => props.rows.map(r => formatChartTime(r.timestamp, props.hours)))

const makeBaseOption = (series, yAxisExtra = {}, tooltipFormatter = null) => ({
  animation: perf.enableChartAnimation,
  tooltip: {
    trigger: 'axis',
    backgroundColor: themeColors.value.tooltipBg,
    borderColor: themeColors.value.split,
    textStyle: { color: themeColors.value.text, fontSize: 11 },
    formatter: tooltipFormatter || undefined
  },
  legend: {
    bottom: 2,
    type: 'scroll',
    textStyle: { color: themeColors.value.muted, fontSize: 11 },
    itemWidth: 12,
    itemHeight: 8,
    itemGap: 12
  },
  grid: { top: 16, right: 16, bottom: 48, left: 54 },
  xAxis: {
    type: 'category',
    data: timestamps.value,
    axisLine: { lineStyle: { color: themeColors.value.split } },
    axisLabel: { color: themeColors.value.muted, fontSize: 10, margin: 8 },
    axisTick: { show: false }
  },
  yAxis: {
    type: 'value',
    splitLine: { lineStyle: { color: themeColors.value.split } },
    axisLabel: { color: themeColors.value.muted, fontSize: 10 },
    ...yAxisExtra
  },
  series: series.map(line => ({ ...line, showSymbol: line.data.filter(v => v != null).length <= 3, symbolSize: 5 }))
})

const cpuOption = computed(() => makeBaseOption([
  {
    name: 'CPU %',
    type: 'line',
    smooth: 0.25,
    data: props.rows.map(r => Number.isFinite(Number(r.cpu)) ? Number(Number(r.cpu).toFixed(1)) : null),
    itemStyle: { color: '#10b981' },
    areaStyle: { color: 'rgba(16,185,129,0.12)' }
  },
  {
    name: 'Load 1m',
    type: 'line',
    smooth: 0.25,
    yAxisIndex: 1,
    data: props.rows.map(r => parseLoadAvg(r.load_avg ?? r.load).load1),
    itemStyle: { color: '#f59e0b' }
  }
], {}, null))

const cpuDualOption = computed(() => {
  const coreFloor = hiddenSet.value.has('cpuSpec') ? 1 : Math.max(1, Number(props.server?.cpu_cores) || 1)
  return {
    ...cpuOption.value,
    grid: { top: 16, right: 44, bottom: 48, left: 44 },
    yAxis: [
      {
        type: 'value',
        min: 0,
        max: 100,
        splitLine: { lineStyle: { color: themeColors.value.split } },
        axisLabel: { color: themeColors.value.muted, fontSize: 10, formatter: '{value}%' }
      },
      {
        type: 'value',
        min: 0,
        max: (val) => Math.max(coreFloor, Math.ceil((Number(val?.max) || 0) * 1.2 * 10) / 10),
        splitLine: { show: false },
        axisLabel: { color: themeColors.value.muted, fontSize: 10 }
      }
    ]
  }
})

const memOption = computed(() => {
  const ramTotal = Number(props.server.ram_total) || 0
  const swapTotal = Number(props.server.swap_total) || 0
  const series = [
    {
      name: 'RAM %',
      type: 'line',
      smooth: 0.25,
      data: props.rows.map((r) => {
        const total = Number(r.ram_total) || ramTotal
        const used = Number(r.ram_used)
        if (!total || !Number.isFinite(used)) return null
        return Number(((used / total) * 100).toFixed(1))
      }),
      itemStyle: { color: '#3b82f6' },
      areaStyle: { color: 'rgba(59,130,246,0.12)' }
    }
  ]
  if (swapTotal > 0 || props.rows.some(r => Number(r.swap_used) > 0)) {
    series.push({
      name: 'Swap %',
      type: 'line',
      smooth: 0.25,
      data: props.rows.map((r) => {
        const total = Number(r.swap_total) || swapTotal
        const used = Number(r.swap_used)
        if (!total || !Number.isFinite(used)) return null
        return Number(((used / total) * 100).toFixed(1))
      }),
      itemStyle: { color: '#8b5cf6' }
    })
  }
  return makeBaseOption(series, {
    min: 0,
    max: 100,
    axisLabel: { color: themeColors.value.muted, fontSize: 10, formatter: '{value}%' }
  }, (params) => {
    const idx = params?.[0]?.dataIndex ?? 0
    const row = props.rows[idx] || {}
    const lines = [`<strong>${params?.[0]?.axisValue || ''}</strong>`]
    for (const p of params || []) {
      lines.push(`${p.marker} ${p.seriesName}: ${p.value ?? '--'}%`)
    }
    if (Number.isFinite(Number(row.ram_used))) {
      lines.push(`RAM: ${formatMb(row.ram_used)} / ${formatMb(row.ram_total || ramTotal)}`)
    }
    return lines.join('<br/>')
  })
})

const netOption = computed(() => {
  const upPoints = props.rows.map(r => Number.isFinite(Number(r.net_out_speed)) ? Number(r.net_out_speed) : null)
  const downPoints = props.rows.map(r => Number.isFinite(Number(r.net_in_speed)) ? Number(r.net_in_speed) : null)
  const axis = computeBinarySpeedAxis([...upPoints, ...downPoints])
  return makeBaseOption([
    {
      name: t('realtimeUp'),
      type: 'line',
      smooth: 0.2,
      data: upPoints,
      itemStyle: { color: '#10b981' },
      areaStyle: { color: 'rgba(16,185,129,0.1)' }
    },
    {
      name: t('realtimeDown'),
      type: 'line',
      smooth: 0.2,
      data: downPoints,
      itemStyle: { color: '#0ea5e9' },
      areaStyle: { color: 'rgba(14,165,233,0.1)' }
    }
  ], {
    min: 0,
    max: axis.max,
    interval: axis.interval,
    axisLabel: { color: themeColors.value.muted, fontSize: 10, formatter: v => formatSpeed(v) }
  }, (params) => {
    const lines = [`<strong>${params?.[0]?.axisValue || ''}</strong>`]
    for (const p of params || []) {
      lines.push(`${p.marker} ${p.seriesName}: ${p.value != null ? formatSpeed(p.value) : '--'}`)
    }
    return lines.join('<br/>')
  })
})

// Strictly render Disk IO chart ONLY when valid disk IO data exists and disk is not hidden
const showDiskIoChart = computed(() =>
  !hiddenSet.value.has('disk') && (hasValidDiskIo(props.server?.disk) || props.rows.some(r => hasValidDiskIo(r.disk)))
)

const diskIoOption = computed(() => {
  const readPoints = props.rows.map(r => r.disk && Number.isFinite(Number(r.disk.read_bps)) ? Number(r.disk.read_bps) : null)
  const writePoints = props.rows.map(r => r.disk && Number.isFinite(Number(r.disk.write_bps)) ? Number(r.disk.write_bps) : null)
  const axis = computeBinarySpeedAxis([...readPoints, ...writePoints])
  return makeBaseOption([
    {
      name: 'Read',
      type: 'line',
      smooth: 0.2,
      data: readPoints,
      itemStyle: { color: '#14b8a6' }
    },
    {
      name: 'Write',
      type: 'line',
      smooth: 0.2,
      data: writePoints,
      itemStyle: { color: '#f97316' }
    }
  ], {
    min: 0,
    max: axis.max,
    interval: axis.interval,
    axisLabel: { color: themeColors.value.muted, fontSize: 10, formatter: v => formatSpeed(v) }
  }, (params) => {
    const idx = params?.[0]?.dataIndex ?? 0
    const disk = props.rows[idx]?.disk
    const lines = [`<strong>${params?.[0]?.axisValue || ''}</strong>`]
    for (const p of params || []) {
      lines.push(`${p.marker} ${p.seriesName}: ${p.value != null ? formatSpeed(p.value) : '--'}`)
    }
    if (disk) {
      lines.push(`IOPS: R ${Math.round(disk.read_iops || 0)} / W ${Math.round(disk.write_iops || 0)}`)
      lines.push(`Await: ${Number(disk.await_ms || 0).toFixed(1)}ms · Util: ${Number(disk.util || 0).toFixed(1)}%`)
    }
    return lines.join('<br/>')
  })
})

// GPU chart strictly parses `gpu_info` JSON string/array
const gpuNames = computed(() => {
  const names = new Map()
  for (const g of parseGpuInfo(props.server?.gpu_info)) {
    const id = String(g.id ?? names.size)
    names.set(id, g.name || `GPU ${id}`)
  }
  for (const r of props.rows) {
    for (const g of parseGpuInfo(r.gpu_info)) {
      const id = String(g.id ?? names.size)
      if (!names.has(id)) names.set(id, g.name || `GPU ${id}`)
    }
  }
  return Array.from(names.entries())
})

const showGpuChart = computed(() => !hiddenSet.value.has('gpu') && gpuNames.value.length > 0)
const hasAnyChart = computed(() => showCpuChart.value || showMemChart.value || showNetChart.value || showDiskIoChart.value || showGpuChart.value)

const gpuOption = computed(() => {
  const palette = ['#10b981', '#8b5cf6', '#f59e0b', '#ec4899']
  const series = gpuNames.value.map(([id, name], idx) => ({
    name,
    type: 'line',
    smooth: 0.2,
    itemStyle: { color: palette[idx % palette.length] },
    data: props.rows.map((r) => {
      const found = parseGpuInfo(r.gpu_info).find(g => String(g.id ?? '') === id)
      return found && found.info !== null && Number.isFinite(Number(found.info)) ? Number(found.info) : null
    })
  }))
  return makeBaseOption(series, {
    min: 0,
    max: 100,
    axisLabel: { color: themeColors.value.muted, fontSize: 10, formatter: '{value}%' }
  })
})
</script>

<template>
  <div v-if="hasAnyChart" class="grid grid-cols-1 gap-3 lg:grid-cols-2">
    <div v-if="showCpuChart" class="emerald-surface rounded-xl border border-border/70 p-3">
      <div class="mb-2 text-xs font-semibold text-foreground">{{ t('chartCpu') }}</div>
      <div class="h-52 w-full">
        <VChart :option="cpuDualOption" autoresize class="h-full w-full" />
      </div>
    </div>

    <div v-if="showMemChart" class="emerald-surface rounded-xl border border-border/70 p-3">
      <div class="mb-2 text-xs font-semibold text-foreground">{{ t('chartMemory') }}</div>
      <div class="h-52 w-full">
        <VChart :option="memOption" autoresize class="h-full w-full" />
      </div>
    </div>

    <div v-if="showNetChart" class="emerald-surface rounded-xl border border-border/70 p-3" :class="(!showDiskIoChart && !showGpuChart) && 'lg:col-span-2'">
      <div class="mb-2 text-xs font-semibold text-foreground">{{ t('chartNetwork') }}</div>
      <div class="h-52 w-full">
        <VChart :option="netOption" autoresize class="h-full w-full" />
      </div>
    </div>

    <div v-if="showDiskIoChart" class="emerald-surface rounded-xl border border-border/70 p-3">
      <div class="mb-2 text-xs font-semibold text-foreground">{{ t('chartDiskIo') }}</div>
      <div class="h-52 w-full">
        <VChart :option="diskIoOption" autoresize class="h-full w-full" />
      </div>
    </div>

    <div v-if="showGpuChart" class="emerald-surface rounded-xl border border-border/70 p-3 lg:col-span-2">
      <div class="mb-2 text-xs font-semibold text-foreground">{{ t('chartGpu') }}</div>
      <div class="h-52 w-full">
        <VChart :option="gpuOption" autoresize class="h-full w-full" />
      </div>
    </div>
  </div>
</template>
