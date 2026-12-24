<script setup>
import { Icon } from '@iconify/vue'
import { computed, reactive, useId } from 'vue'
import { formatAgentVersion, formatBytes, formatMb, formatSpeed, hasValidDiskIo, parseGpuInfo } from '../utils/format.js'
import { currentLang, t } from '../utils/i18n.js'
import { PROBE_DEFS, resolveProbeLabel } from '../utils/latencyTriState.js'
import { alertTone } from '../utils/metricCatalog.js'
import { getServerIpInfo } from '../utils/server.js'
import { formatDateTime, formatUptime } from '../utils/time.js'
import ThreeNetSparkline from './ThreeNetSparkline.vue'
import TrafficTooltipContent from './TrafficTooltipContent.vue'

const props = defineProps({ server: { type: Object, required: true }, latencyWindow: String })
const emit = defineEmits(['open-ping'])
const m = computed(() => props.server._metrics)
const lines = computed(() => PROBE_DEFS.filter(d => props.server[d.pingField] !== false &&
  props.server[d.pingField] !== 'false' && (m.value.probes.some(p => p.key === d.key) ||
  props.server[d.pingField] === null || props.server.ping?.some?.(pt => pt && Object.hasOwn(pt, d.key))))
  .map(d => ({ key: d.key, label: resolveProbeLabel(d, props.server.sysConfig) })))
const quantity = (n, format) => n == null ? '—' : format(n)
const usage = k => [props.server[k + '_used'], props.server[k + '_total']].map(n => quantity(n, formatMb)).join(' / ')
const groups = computed(() => {
  const { tones, faults, expiry } = m.value
  return [
    { key: 'network', title: 'specRuntime', alert: faults.length > 0 },
    { key: 'system', title: 'specHardware', alert: ['cpu', 'memory', 'disk', 'load', 'swap'].some(k => alertTone(tones[k])) },
    { key: 'billing', title: 'cycleTags', alert: expiry || alertTone(tones.traffic) }
  ].filter(g => g.key !== 'billing' || m.value.forecast || m.value.priceText || m.value.expireInfo.configured || m.value.tags.length)
})
// Pick only on mount. Incoming telemetry must not change an operator's open section.
const initial = (groups.value.find(g => g.alert) || groups.value[0]).key
const bodyId = useId()
const expanded = reactive({ [initial]: true })
const sections = computed(() => [...groups.value].sort((a, b) => Number(b.key === initial) - Number(a.key === initial)))
const system = computed(() => {
  const s = props.server
  return [
    ['CPU', [s.cpu_cores ? s.cpu_cores + 'C' : '', s.arch, s.cpu_info].filter(Boolean).join(' · ')],
    [t('colLoad'), s.load_avg],
    ['RAM', usage('ram')], ['Swap', s.swap_total > 0 && usage('swap')], ['Disk', usage('disk')],
    ['OS', s.os], [t('specKernel'), s.kernel_version], [t('agentRelease'), formatAgentVersion(s.agent_version)],
    [t('colUptime'), formatUptime(s.boot_time, currentLang.value, m.value.now)],
    [t('colJoinTime'), formatDateTime(s.created_timestamp || s.timestamp)]
  ].filter(([, value]) => value)
})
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
            <p v-if="!m.online">{{ t('lastRate') }} ↑ {{ quantity(server.net_out_speed, formatSpeed) }} ↓ {{ quantity(server.net_in_speed, formatSpeed) }}</p>
            <p>{{ t('colNetTotal') }} ↑ {{ quantity(server.net_tx, formatBytes) }} ↓ {{ quantity(server.net_rx, formatBytes) }}</p>
            <p>TCP {{ server.tcp_conn ?? '—' }} · UDP {{ server.udp_conn ?? '—' }} · {{ t('colProcesses') }} {{ server.processes ?? '—' }}</p>
            <p>IP · {{ getServerIpInfo(server).stackLabel || '—' }}</p>
            <template v-if="m.lines && lines.length">
              <ThreeNetSparkline :server="server" :probes="lines" :latency-window="latencyWindow" expanded @open-ping="emit('open-ping', server)" />
            </template>
          </div>
          <div v-else-if="g.key === 'system'" class="grid gap-2 pb-2">
            <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
              <template v-for="[label, value] in system" :key="label">
                <dt>{{ label }}</dt><dd>{{ value }}</dd>
              </template>
            </dl>
            <div v-if="hasValidDiskIo(server.disk)" class="grid gap-1">
              <strong>{{ t('colDiskIo') }}</strong>
              <span v-for="k in ['read', 'write']" :key="k">{{ k === 'read' ? 'R' : 'W' }}
                {{ quantity(server.disk[k + '_bps'], formatSpeed) }} · {{ server.disk[k + '_iops'] ?? '—' }} IOPS</span>
              <span>Await {{ server.disk.await_ms ?? '—' }}ms · Util {{ server.disk.util ?? '—' }}%</span>
            </div>
            <div v-for="(gpu, i) in parseGpuInfo(server.gpu_info)" :key="i">
              GPU {{ i + 1 }} · {{ gpu.name }} {{ gpu.info == null ? '—' : gpu.info + '%' }}
            </div>
          </div>
          <div v-else class="grid min-w-0 gap-2 pb-2">
            <p v-if="m.priceText">{{ t('price') }} · {{ m.priceText }}</p>
            <p v-if="m.expireInfo.configured">{{ t('expire') }} · {{ m.expireInfo.date }} · {{ m.expireInfo.label }}</p>
            <p v-if="m.tags.length">{{ t('specTags') }} · {{ m.tags.join(' · ') }}</p>
            <TrafficTooltipContent v-if="m.forecast" :forecast="m.forecast" />
          </div>
        </div>
      </div>
    </section>
  </div>
</template>
