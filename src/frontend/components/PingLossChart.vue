<script setup>
import { computed } from 'vue'
import VChart from 'vue-echarts'
import { usePerformanceSettings } from '../composables/usePerformanceSettings.js'
import { useTheme } from '../composables/useTheme.js'
import '../utils/echarts.js'
import { t } from '../utils/i18n.js'
import { extractHistoryProbeSeries, probeAt, pingLabel, PROBE_DEFS } from '../utils/latencyTriState.js'
import { formatChartTime } from '../utils/time.js'

const props = defineProps({
  rows: { type: Array, default: () => [] },
  sysConfig: { type: Object, default: () => ({}) },
  hours: { type: Number, default: 0.167 }
})

const { isDark } = useTheme()
const { perf } = usePerformanceSettings()

const probeSeries = computed(() => extractHistoryProbeSeries(props.rows, props.sysConfig))
const timestamps = computed(() => props.rows.map(r => r.day ? (props.hours > 1095 * 24 ? r.day.slice(0, 7) : r.day.slice(5)) : formatChartTime(r.timestamp, props.hours)))

const themeColors = computed(() => ({
  text: isDark.value ? 'rgba(244,244,245,0.84)' : 'rgba(24,24,27,0.84)',
  muted: isDark.value ? 'rgba(161,161,170,0.72)' : 'rgba(113,113,122,0.78)',
  split: isDark.value ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.07)',
  tooltipBg: isDark.value ? 'rgba(24,24,27,0.95)' : 'rgba(255,255,255,0.96)'
}))

function archiveTooltip(row) {
  const lines = [row.day]
  for (const s of probeSeries.value) {
    const { ping, loss } = probeAt(row, s.key)
    if (loss.state === 'disabled') continue
    const peak = row['ping_' + s.key + '_max']
    const name = String(s.label).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    lines.push(name + ' · ' + pingLabel(ping, t('timeout')) + ' · ' + t('archivePeak') + ' ' +
      (peak ? peak + 'ms' : '—') + ' · ' + t('loss') + ' ' + loss.value + '%')
  }
  return lines.join('<br/>')
}

const pingOption = computed(() => ({
  animation: perf.enableChartAnimation,
  tooltip: {
    trigger: 'axis',
    confine: true,
    backgroundColor: themeColors.value.tooltipBg,
    borderColor: themeColors.value.split,
    textStyle: { color: themeColors.value.text, fontSize: 11 },
    formatter(params) {
      if (!params || !params.length) return ''
      const idx = params[0].dataIndex
      const row = props.rows[idx] || {}
      if (row.day) return archiveTooltip(row)
      const lines = [`<strong>${params[0].axisValue}</strong>`]
      for (const s of probeSeries.value) {
        const def = PROBE_DEFS.find(d => d.key === s.key)
        const { ping: p, loss: l } = probeAt(row, def.key)
        if (p.state === 'disabled' && l.state === 'disabled') continue
        const pStr = pingLabel(p, t('timeout'))
        const lStr = l.state === 'timeout' ? t('timeout') : l.state === 'ok' ? `${Number(l.value).toFixed(l.value === 0 ? 0 : 1)}%` : ''
        lines.push(`<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${s.color};margin-right:6px;"></span>${s.label}: <strong>${pStr}</strong>${lStr ? ` (${t('loss')} ${lStr})` : ''}`)
      }
      return lines.join('<br/>')
    }
  },
  legend: {
    bottom: 2,
    type: 'scroll',
    itemWidth: 12,
    itemHeight: 8,
    itemGap: 12,
    textStyle: { color: themeColors.value.muted, fontSize: 11 },
    data: probeSeries.value.map(s => s.label)
  },
  grid: { top: 16, right: 16, bottom: 50, left: 48 },
  xAxis: {
    type: 'category',
    data: timestamps.value,
    axisLine: { lineStyle: { color: themeColors.value.split } },
    axisLabel: { color: themeColors.value.muted, fontSize: 10, margin: 8 },
    axisTick: { show: false }
  },
  yAxis: {
    type: 'value',
    min: 0,
    splitLine: { lineStyle: { color: themeColors.value.split } },
    axisLabel: { color: themeColors.value.muted, fontSize: 10, formatter: '{value}ms' }
  },
  series: probeSeries.value.map(s => ({
    name: s.label,
    type: 'line',
    showSymbol: s.pingPoints.filter(v => v != null).length <= 3,
    symbolSize: 5,
    connectNulls: false,
    smooth: 0.2,
    itemStyle: { color: s.color },
    data: s.pingPoints
  }))
}))

const lossOption = computed(() => ({
  animation: perf.enableChartAnimation,
  tooltip: {
    trigger: 'axis',
    confine: true,
    backgroundColor: themeColors.value.tooltipBg,
    borderColor: themeColors.value.split,
    textStyle: { color: themeColors.value.text, fontSize: 11 },
    formatter(params) {
      if (!params || !params.length) return ''
      const idx = params[0].dataIndex
      const row = props.rows[idx] || {}
      if (row.day) return archiveTooltip(row)
      const lines = [`<strong>${params[0].axisValue}</strong>`]
      for (const s of probeSeries.value) {
        const def = PROBE_DEFS.find(d => d.key === s.key)
        const { loss: l } = probeAt(row, def.key)
        if (l.state === 'disabled') continue
        const lStr = l.state === 'timeout' ? t('timeout') : `${Number(l.value).toFixed(l.value === 0 ? 0 : 1)}%`
        lines.push(`<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${s.color};margin-right:6px;"></span>${s.label}: <strong>${lStr}</strong>`)
      }
      return lines.join('<br/>')
    }
  },
  legend: {
    bottom: 2,
    type: 'scroll',
    itemWidth: 12,
    itemHeight: 8,
    itemGap: 12,
    textStyle: { color: themeColors.value.muted, fontSize: 11 },
    data: probeSeries.value.map(s => s.label)
  },
  grid: { top: 16, right: 16, bottom: 50, left: 44 },
  xAxis: {
    type: 'category',
    data: timestamps.value,
    axisLine: { lineStyle: { color: themeColors.value.split } },
    axisLabel: { color: themeColors.value.muted, fontSize: 10, margin: 8 },
    axisTick: { show: false }
  },
  yAxis: {
    type: 'value',
    min: 0,
    max: 100,
    splitLine: { lineStyle: { color: themeColors.value.split } },
    axisLabel: { color: themeColors.value.muted, fontSize: 10, formatter: '{value}%' }
  },
  series: probeSeries.value.map(s => ({
    name: s.label,
    type: 'line',
    showSymbol: s.lossPoints.filter(v => v != null).length <= 3,
    symbolSize: 5,
    connectNulls: false,
    itemStyle: { color: s.color },
    data: s.lossPoints
  }))
}))
</script>

<template>
  <div v-if="probeSeries.length > 0" class="space-y-3">
    <!-- Summary badges (preserving null -> Timeout and 0% loss!) -->
    <div class="flex flex-wrap gap-2 tabular-nums">
      <div
        v-for="s in probeSeries"
        :key="s.key"
        class="emerald-surface flex items-center gap-2 rounded-lg border border-border/70 px-2.5 py-1.5 text-xs"
      >
        <span class="size-2 rounded-full" :style="{ backgroundColor: s.color }" />
        <span class="font-semibold">{{ s.label }}</span>
        <span class="text-muted-foreground">
          {{ s.avgPing !== null ? `${Math.round(s.avgPing)}ms` : t('timeout') }}
        </span>
        <span v-if="s.avgLoss !== null" class="text-[11px] text-muted-foreground">
          · {{ t('loss') }} {{ s.avgLoss.toFixed(s.avgLoss === 0 ? 0 : 1) }}%
        </span>
        <span v-if="s.timeoutCount > 0" class="rounded bg-rose-500/15 px-1 text-[10px] text-rose-500">
          {{ t('timeout') }} ×{{ s.timeoutCount }}
        </span>
      </div>
    </div>

    <div class="grid grid-cols-1 gap-3 lg:grid-cols-2">
      <div class="emerald-surface rounded-xl border border-border/70 p-3">
        <div class="mb-2 text-xs font-semibold text-foreground">{{ t('chartPing') }}</div>
        <div class="relative h-56 w-full">
          <span v-if="probeSeries.every(s => s.timeoutCount && s.avgPing == null)"
            class="pointer-events-none absolute inset-0 z-10 grid place-items-center text-sm font-semibold text-rose-700 dark:text-rose-300">
            {{ t('timeout') }}
          </span>
          <VChart :option="pingOption" autoresize class="h-full w-full" />
        </div>
      </div>

      <div class="emerald-surface rounded-xl border border-border/70 p-3">
        <div class="mb-2 text-xs font-semibold text-foreground">{{ t('chartLoss') }}</div>
        <div class="h-56 w-full">
          <VChart :option="lossOption" autoresize class="h-full w-full" />
        </div>
      </div>
    </div>
  </div>
</template>
