<script setup>
import { Icon } from '@iconify/vue'
import { computed, reactive, useId } from 'vue'
import { toHiddenSet } from '../../shared/guestHiddenMetrics.js'
import { formatAgentVersion, formatBytes, formatMb, formatSpeed, hasValidDiskIo, parseGpuInfo } from '../utils/format.js'
import { currentLang, t } from '../utils/i18n.js'
import { PROBE_DEFS, resolveProbeLabel } from '../utils/latencyTriState.js'
import { alertTone } from '../utils/metricCatalog.js'
import { getServerIpInfo } from '../utils/server.js'
import { formatDateTime, formatUptime } from '../utils/time.js'
import ThreeNetSparkline from './ThreeNetSparkline.vue'
import TrafficTooltipContent from './TrafficTooltipContent.vue'

const props = defineProps({
  server: { type: Object, required: true },
  latencyWindow: String,
  guestView: { type: Boolean, default: false },
  guestEditMode: { type: Boolean, default: false },
  guestHiddenMetrics: { type: Array, default: () => [] }
})
const emit = defineEmits(['open-ping'])
const m = computed(() => props.server._metrics)
const hiddenSet = computed(() => toHiddenSet(props.guestHiddenMetrics?.length ? props.guestHiddenMetrics : props.server?.sysConfig?.guest_hidden_metrics))
const hideForGuest = (key) => props.guestView && hiddenSet.value.has(key)
const markEditHidden = (key) => !props.guestView && props.guestEditMode && hiddenSet.value.has(key)

const lines = computed(() => {
  if (hideForGuest('probes')) return []
  return PROBE_DEFS.filter(d => props.server[d.pingField] !== false &&
    props.server[d.pingField] !== 'false' && (m.value.probes.some(p => p.key === d.key) ||
    props.server[d.pingField] === null || props.server.ping?.some?.(pt => pt && Object.hasOwn(pt, d.key))))
    .map(d => ({ key: d.key, label: resolveProbeLabel(d, props.server.sysConfig) }))
})
const quantity = (n, format) => n == null ? '—' : format(n)
const usage = k => {
  const used = props.server[k + '_used']
  const total = props.server[k + '_total']
  if (used == null && total == null) return ''
  return [used, total].map(n => quantity(n, formatMb)).join(' / ')
}
const system = computed(() => {
  const s = props.server
  const rows = [
    [!hideForGuest('cpuSpec') ? 'CPU' : '', !hideForGuest('cpuSpec') ? [s.cpu_cores ? s.cpu_cores + 'C' : '', s.arch, s.cpu_info].filter(Boolean).join(' · ') : '', 'cpuSpec'],
    [t('colLoad'), !hideForGuest('cpuLoad') ? s.load_avg : '', 'cpuLoad'],
    ['RAM', !hideForGuest('memory') ? usage('ram') : '', 'memory'],
    ['Swap', !hideForGuest('memory') && s.swap_total > 0 ? usage('swap') : '', 'memory'],
    ['Disk', !hideForGuest('disk') ? usage('disk') : '', 'disk'],
    ['OS', !hideForGuest('system') ? s.os : '', 'system'],
    [t('specKernel'), !hideForGuest('system') ? s.kernel_version : '', 'system'],
    [t('agentRelease'), !hideForGuest('system') ? formatAgentVersion(s.agent_version) : '', 'system'],
    [t('colUptime'), !hideForGuest('system') && s.boot_time ? formatUptime(s.boot_time, currentLang.value, m.value.now) : '', 'system'],
    [t('colJoinTime'), (s.created_timestamp || s.timestamp) ? formatDateTime(s.created_timestamp || s.timestamp) : '', null]
  ]
  return rows.filter(([label, value]) => Boolean(label && value))
})
const showDiskIo = computed(() => !hideForGuest('disk') && hasValidDiskIo(props.server.disk))
const visibleGpus = computed(() => hideForGuest('gpu') ? [] : parseGpuInfo(props.server.gpu_info))
const hasSystemContent = computed(() => system.value.length > 0 || showDiskIo.value || visibleGpus.value.length > 0)
const hasBillingContent = computed(() => Boolean(
  (!hideForGuest('traffic') && m.value.forecast) ||
  (!hideForGuest('price') && m.value.priceText) ||
  (!hideForGuest('expiry') && m.value.expireInfo.configured) ||
  (!hideForGuest('tags') && m.value.tags.length)
))
const groups = computed(() => {
  const { tones, faults, expiry } = m.value
  return [
    { key: 'network', title: 'specRuntime', alert: !hideForGuest('probes') && faults.length > 0 },
    hasSystemContent.value ? { key: 'system', title: 'specHardware', alert: ['cpu', 'memory', 'disk', 'load', 'swap'].some(k => alertTone(tones[k])) } : null,
    hasBillingContent.value ? { key: 'billing', title: 'cycleTags', alert: expiry || alertTone(tones.traffic) } : null
  ].filter(Boolean)
})
// Pick only on mount. Incoming telemetry must not change an operator's open section.
const initial = (groups.value.find(g => g.alert) || groups.value[0])?.key || ''
const bodyId = useId()
const expanded = reactive(initial ? { [initial]: true } : {})
const sections = computed(() => [...groups.value].sort((a, b) => Number(b.key === initial) - Number(a.key === initial)))
</script>

<template>
  <div class="cf-expansion grid min-w-0 gap-1 text-xs">
    <section v-for="g in sections" :key="g.key" class="border-t border-border">
      <button type="button" :aria-expanded="!!expanded[g.key]" :aria-controls="bodyId + '-' + g.key"
        class="flex min-h-8 w-full cursor-pointer items-center gap-1.5 rounded-md py-2 font-semibold"
        @click="expanded[g.key] = !expanded[g.key]">
        {{ t(g.title) }}
        <Icon v-if="g.alert" icon="tabler:alert-triangle" width="14" class="text-amber-700 dark:text-amber-300" :aria-label="t('faultCount')" />
        <Icon aria-hidden="true" icon="tabler:chevron-down" width="15" class="cf-chevron ml-auto" />
      </button>
      <div :id="bodyId + '-' + g.key" class="cf-collapse-grid" :data-open="!!expanded[g.key]" :inert="!expanded[g.key]">
        <div class="cf-collapse-inner">
          <div v-if="g.key === 'network'" class="grid gap-2 pb-2">
            <p>{{ t('specLastReport') }} · {{ formatDateTime(m.report) }}</p>
            <p v-if="!m.online && !hideForGuest('rate') && (server.net_out_speed != null || server.net_in_speed != null)" :class="markEditHidden('rate') && 'rounded border border-dashed border-amber-500/50 bg-amber-500/8 px-1.5 py-0.5 opacity-65'">
              {{ t('lastRate') }} ↑ {{ quantity(server.net_out_speed, formatSpeed) }} ↓ {{ quantity(server.net_in_speed, formatSpeed) }}
            </p>
            <p v-if="!hideForGuest('traffic') && (server.net_tx != null || server.net_rx != null)" :class="markEditHidden('traffic') && 'rounded border border-dashed border-amber-500/50 bg-amber-500/8 px-1.5 py-0.5 opacity-65'">
              {{ t('colNetTotal') }} ↑ {{ quantity(server.net_tx, formatBytes) }} ↓ {{ quantity(server.net_rx, formatBytes) }}
            </p>
            <p v-if="!hideForGuest('connections') && (server.tcp_conn != null || server.udp_conn != null || server.processes != null)" :class="markEditHidden('connections') && 'rounded border border-dashed border-amber-500/50 bg-amber-500/8 px-1.5 py-0.5 opacity-65'">
              TCP {{ server.tcp_conn ?? '—' }} · UDP {{ server.udp_conn ?? '—' }} · {{ t('colProcesses') }} {{ server.processes ?? '—' }}
            </p>
            <p v-if="!hideForGuest('location') && getServerIpInfo(server).stackLabel" :class="markEditHidden('location') && 'rounded border border-dashed border-amber-500/50 bg-amber-500/8 px-1.5 py-0.5 opacity-65'">
              IP · {{ getServerIpInfo(server).stackLabel }}
            </p>
            <template v-if="m.lines && lines.length && !hideForGuest('probes')">
              <ThreeNetSparkline :server="server" :probes="lines" :latency-window="latencyWindow" expanded @open-ping="emit('open-ping', server)" />
            </template>
          </div>
          <div v-else-if="g.key === 'system'" class="grid gap-2 pb-2">
            <dl v-if="system.length" class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
              <template v-for="[label, value, gk] in system" :key="label">
                <dt :class="gk && markEditHidden(gk) && 'opacity-65'">{{ label }}</dt>
                <dd :class="gk && markEditHidden(gk) && 'rounded border border-dashed border-amber-500/50 bg-amber-500/8 px-1.5 opacity-65'">{{ value }}</dd>
              </template>
            </dl>
            <div v-if="showDiskIo" class="grid gap-1" :class="markEditHidden('disk') && 'rounded border border-dashed border-amber-500/50 bg-amber-500/8 p-1.5 opacity-65'">
              <strong>{{ t('colDiskIo') }}</strong>
              <span v-for="k in ['read', 'write']" :key="k">{{ k === 'read' ? 'R' : 'W' }}
                {{ quantity(server.disk[k + '_bps'], formatSpeed) }} · {{ server.disk[k + '_iops'] ?? '—' }} IOPS</span>
              <span>Await {{ server.disk.await_ms ?? '—' }}ms · Util {{ server.disk.util ?? '—' }}%</span>
            </div>
            <div v-for="(gpu, i) in visibleGpus" :key="i" :class="markEditHidden('gpu') && 'rounded border border-dashed border-amber-500/50 bg-amber-500/8 px-1.5 py-0.5 opacity-65'">
              GPU {{ i + 1 }} · {{ gpu.name }} {{ gpu.info == null ? '—' : gpu.info + '%' }}
            </div>
          </div>
          <div v-else class="grid min-w-0 gap-2 pb-2">
            <p v-if="!hideForGuest('price') && m.priceText" :class="markEditHidden('price') && 'rounded border border-dashed border-amber-500/50 bg-amber-500/8 px-1.5 py-0.5 opacity-65'">{{ t('price') }} · {{ m.priceText }}</p>
            <p v-if="!hideForGuest('expiry') && m.expireInfo.configured" :class="markEditHidden('expiry') && 'rounded border border-dashed border-amber-500/50 bg-amber-500/8 px-1.5 py-0.5 opacity-65'">{{ t('expire') }} · {{ m.expireInfo.date }} · {{ m.expireInfo.label }}</p>
            <p v-if="!hideForGuest('tags') && m.tags.length" :class="markEditHidden('tags') && 'rounded border border-dashed border-amber-500/50 bg-amber-500/8 px-1.5 py-0.5 opacity-65'">{{ t('specTags') }} · {{ m.tags.join(' · ') }}</p>
            <TrafficTooltipContent v-if="!hideForGuest('traffic') && m.forecast" :forecast="m.forecast" />
          </div>
        </div>
      </div>
    </section>
  </div>
</template>
