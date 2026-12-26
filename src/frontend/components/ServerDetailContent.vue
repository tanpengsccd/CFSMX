<script setup>
import { staticMode, snapshotRevision } from '../utils/staticMode.js'
import { Icon } from '@iconify/vue'
import { computed, defineAsyncComponent, inject, onBeforeUnmount, ref, watch } from 'vue'
import { toHiddenSet } from '../../shared/guestHiddenMetrics.js'
import { showAdminToast } from '../composables/useAdminSession.js'
import { fetchHistoryAll, getFlagRegionCode, isServerOnline } from '../utils/api.js'
import { buildAdminEntryUrl, getBackendStaticAssetUrl } from '../utils/config.js'
import { shields } from '../utils/shieldMonitor.js'
import { DEFAULT_HISTORY_HOURS } from '../utils/constants.js'
import { formatAgentVersion, formatBytes, formatMb, formatSpeed, getUsageTone, hasValidDiskIo, parseGpuInfo, parseLoadAvg } from '../utils/format.js'
import { currentLang, t } from '../utils/i18n.js'
import { extractActiveProbes, pingLabel, lossLabel } from '../utils/latencyTriState.js'
import { getOSDisplayName, getOSIconPath } from '../utils/osIcon.js'
import { getRegionDisplayName } from '../utils/regionNames.js'
import { computeExpireSummary, copyTextToClipboard, formatServerPrice, getServerIpInfo, parseTags } from '../utils/server.js'
import { formatDateTime, formatShortDate, formatUptime } from '../utils/time.js'
import { computeTrafficForecast, formatDaysLeft, formatEstimatedDays } from '../utils/trafficForecast.js'
import ProgressBar from './ui/ProgressBar.vue'

const LoadCharts = defineAsyncComponent(() => import('./LoadCharts.vue'))
const PingLossChart = defineAsyncComponent(() => import('./PingLossChart.vue'))
const ServerDetailAdminPanel = defineAsyncComponent(() => import('./admin/ServerDetailAdminPanel.vue'))

const props = defineProps({
  server: { type: Object, required: true },
  sysConfig: { type: Object, default: () => ({}) },
  isLoggedIn: { type: Boolean, default: false },
  pingOnly: { type: Boolean, default: false },
  adminMode: { type: Boolean, default: false },
  ddnsBusy: { type: Boolean, default: false },
  ddnsLock: String,
  globalDdnsEnabled: { type: Boolean, default: false }
})

const emit = defineEmits([
  'edit-server',
  'copy-cmd',
  'toggle-ddns',
  'edit-ddns',
  'sync-ddns',
  'delete-server',
  'go-cloudflare-settings'
])

// Strictly allowed hours values from theme-ai-prompt.md Section 3 Rule 5
const RANGE_OPTIONS = [
  { hours: 0.5, label: '30m' },
  { hours: 1, label: '1h' },
  { hours: 6, label: '6h' },
  { hours: 24, label: '24h' },
  { hours: 72, label: '3d' },
  { hours: 168, label: '7d' }
]

const { visitorOnly } = inject('appState')
const guestHidden = computed(() => props.adminMode ? new Set() : toHiddenSet(props.sysConfig?.guest_hidden_metrics))
const guestHiddenList = computed(() => Array.from(guestHidden.value))
const isHidden = (key) => guestHidden.value.has(key)

const hasAnyHistoryChart = computed(() => {
  if (props.pingOnly) return !isHidden('probes')
  return !isHidden('cpuLoad') || !isHidden('memory') || !isHidden('rate') || !isHidden('disk') || !isHidden('gpu') || (!isHidden('probes') && props.sysConfig?.show_three_net_details)
})

const staticRanges = [1, 6, 12, 24].map(hours => ({ hours, label: hours + 'h' }))
const historyNotice = ref('')
const longRanges = [[30,'30d'], [365,'1y'], [1095,'3y'], [3650,'10y']].map(([days,label]) => ({hours:days*24,label}))
const historyRanges = computed(() => {
  const base = staticMode ? staticRanges : visitorOnly.value ? RANGE_OPTIONS.filter(item => item.hours <= 24) : RANGE_OPTIONS
  return isHidden('probes') ? base : [...base, ...longRanges]
})
const initialHours = staticMode ? 6 : DEFAULT_HISTORY_HOURS
const archiveMeta = ref(null)
const longRange = computed(() => selectedHours.value >= 720)
const selectedHours = ref(initialHours)
const historyRows = ref([])
const historyDeferred = ref(false)
const historyLoading = ref(false)
const historyError = ref('')
const guestBlocked = ref(false)

let requestSeq = 0

const loadHistory = async (hours = selectedHours.value) => {
  if (!props.server?.id || !hasAnyHistoryChart.value) {
    historyRows.value = []
    historyLoading.value = false
    return
  }
  if (hours > 24 && hours < 720 && !props.isLoggedIn) {
    guestBlocked.value = true
    return
  }
  guestBlocked.value = false
  const seq = ++requestSeq
  historyLoading.value = true
  historyError.value = ''
  try {
    const { rows, meta, degraded, staticHistoryPending, staticHistoryDisabled } = await fetchHistoryAll(props.server.id, hours, props.server.apiIndex || 0)
    if (seq !== requestSeq) return
    archiveMeta.value = meta
    historyNotice.value = staticHistoryPending && hours >= 720 ? 'archivePending' : staticHistoryPending ? 'snapshotPending' : staticHistoryDisabled ? 'snapshotDisabled' : ''
    historyDeferred.value = degraded
    historyRows.value = rows
  } catch (err) {
    if (seq !== requestSeq) return
    if (err?.status === 401 && hours > 24) {
      guestBlocked.value = true
      return
    }
    historyError.value = err?.message || t('loadError')
    historyRows.value = []
  } finally {
    if (seq === requestSeq) historyLoading.value = false
  }
}

watch(snapshotRevision, () => {
  if (staticMode && !document.hidden) loadHistory()
})
const selectRange = (hours) => {
  if (hours > 24 && hours < 720 && !props.isLoggedIn) {
    if (visitorOnly.value) return
    guestBlocked.value = true
    showAdminToast(t('guestLongHistoryTip'), 'error')
    return
  }
  guestBlocked.value = false
  if (selectedHours.value === hours) return
  selectedHours.value = hours
  loadHistory(hours)
}

watch(
  () => `${props.server?.apiIndex || 0}:${props.server?.id || ''}`,
  () => {
    selectedHours.value = initialHours
    guestBlocked.value = false
    loadHistory(initialHours)
  },
  { immediate: true }
)

watch(() => shields.has(props.server.apiIndex || 0), (active, previous) => {
  if (!active && previous) loadHistory()
})

const online = computed(() => props.server._metrics?.online ?? isServerOnline(props.server))
const cpuPct = computed(() => Math.max(0, Math.min(100, Number(props.server.cpu) || 0)))
const load = computed(() => parseLoadAvg(props.server.load_avg))
const ramPct = computed(() => {
  const total = Number(props.server.ram_total) || 0
  return total > 0 ? Math.min(100, ((Number(props.server.ram_used) || 0) / total) * 100) : 0
})
const diskPct = computed(() => {
  const total = Number(props.server.disk_total) || 0
  return total > 0 ? Math.min(100, ((Number(props.server.disk_used) || 0) / total) * 100) : 0
})
const forecast = computed(() => isHidden('traffic') ? null : computeTrafficForecast(props.server, props.server._metrics?.now))
const activeProbes = computed(() => isHidden('probes') ? [] : extractActiveProbes(props.server, props.sysConfig))
const gpus = computed(() => isHidden('gpu') ? [] : parseGpuInfo(props.server?.gpu_info))
const hasDiskIo = computed(() => !isHidden('disk') && hasValidDiskIo(props.server?.disk))
const flagCode = computed(() => isHidden('location') ? '' : getFlagRegionCode(props.server.region))
const flagUrl = computed(() => flagCode.value ? getBackendStaticAssetUrl(`flags/${flagCode.value}.svg`, props.server.apiIndex || 0) : '')
const osUrl = computed(() => isHidden('system') ? '' : getBackendStaticAssetUrl(getOSIconPath(props.server.os), props.server.apiIndex || 0))
const canShowPrice = computed(() => props.sysConfig?.show_price === true && !isHidden('price'))
const priceText = computed(() => canShowPrice.value ? formatServerPrice(props.server, currentLang.value) : '')
const expireInfo = computed(() => (props.sysConfig?.show_expire === true && !isHidden('expiry')) ? computeExpireSummary(props.server.expire_date, currentLang.value, props.server._metrics?.now) : { configured: false })
const tags = computed(() => isHidden('tags') ? [] : parseTags(props.server.tags))
const ipInfo = computed(() => isHidden('location') ? { hasRealIp: false, hasV4: false, hasV6: false, stackLabel: '' } : getServerIpInfo(props.server))
const agentVersionLabel = computed(() => isHidden('system') ? '' : formatAgentVersion(props.server?.agent_version))
const adminLoginUrl = computed(() => buildAdminEntryUrl({ apiIndex: props.server.apiIndex || 0 }))

const showTopCpuCard = computed(() => !isHidden('cpuLoad'))
const showTopMemCard = computed(() => !isHidden('memory'))
const showTopDiskCard = computed(() => !isHidden('disk'))
const showTopNetCard = computed(() => !isHidden('rate') || !isHidden('traffic') || !isHidden('connections'))
const topCardCount = computed(() => (showTopCpuCard.value ? 1 : 0) + (showTopMemCard.value ? 1 : 0) + (showTopDiskCard.value ? 1 : 0) + (showTopNetCard.value ? 1 : 0))
const showHardwareCard = computed(() => !isHidden('system') || !isHidden('cpuSpec') || !isHidden('location') || Boolean(priceText.value) || expireInfo.value.configured || tags.value.length > 0 || Boolean(props.server.created_timestamp || props.server.timestamp))

const copiedIp = ref('')
let copyResetTimer = null
onBeforeUnmount(() => clearTimeout(copyResetTimer))
const showExhaustion = computed(() => Boolean(forecast.value && forecast.value.hasLimit && forecast.value.willExceedBeforeReset && forecast.value.estimatedExhaustAt))
const handleCopyIp = async (ip) => {
  if (!ip) return
  const ok = await copyTextToClipboard(ip)
  if (!ok) return
  copiedIp.value = ip
  if (copyResetTimer) clearTimeout(copyResetTimer)
  copyResetTimer = setTimeout(() => { copiedIp.value = '' }, 1600)
}
</script>

<template>
  <div class="space-y-4 tabular-nums">
    <!-- Full Specs + Live Telemetry + Traffic Forecast (hidden in pingOnly quick dialog) -->
    <template v-if="!pingOnly">
      <!-- Top Resource Bars -->
      <div v-if="topCardCount > 0" class="grid grid-cols-1 gap-2.5 sm:grid-cols-2" :class="topCardCount >= 4 ? 'lg:grid-cols-4' : topCardCount === 3 ? 'lg:grid-cols-3' : ''">
        <div v-if="showTopCpuCard" class="emerald-surface space-y-1.5 rounded-xl border border-border/70 p-3">
          <div class="flex items-center justify-between text-xs text-muted-foreground">
            <span>{{ !isHidden('cpuSpec') && Number(server.cpu_cores) > 0 ? `CPU (${server.cpu_cores}C)` : 'CPU' }}</span>
            <span class="font-bold text-foreground">{{ cpuPct.toFixed(1) }}%</span>
          </div>
          <ProgressBar :percentage="cpuPct" :tone="getUsageTone(cpuPct)" :height="5" />
          <div class="text-xs text-muted-foreground">
            Load: {{ load.load1.toFixed(2) }} / {{ load.load5.toFixed(2) }} / {{ load.load15.toFixed(2) }}
          </div>
        </div>

        <div v-if="showTopMemCard" class="emerald-surface space-y-1.5 rounded-xl border border-border/70 p-3">
          <div class="flex items-center justify-between text-xs text-muted-foreground">
            <span>{{ t('colMemory') }}</span>
            <span class="font-bold text-foreground">{{ ramPct.toFixed(1) }}%</span>
          </div>
          <ProgressBar :percentage="ramPct" :tone="getUsageTone(ramPct)" :height="5" />
          <div class="text-xs text-muted-foreground">
            {{ formatMb(server.ram_used) }} / {{ formatMb(server.ram_total) }}
            <span v-if="server.swap_total > 0"> · Swap {{ formatMb(server.swap_used) }}</span>
          </div>
        </div>

        <div v-if="showTopDiskCard" class="emerald-surface space-y-1.5 rounded-xl border border-border/70 p-3">
          <div class="flex items-center justify-between text-xs text-muted-foreground">
            <span>{{ t('colDisk') }}</span>
            <span class="font-bold text-foreground">{{ diskPct.toFixed(1) }}%</span>
          </div>
          <ProgressBar :percentage="diskPct" :tone="getUsageTone(diskPct)" :height="5" />
          <div class="text-xs text-muted-foreground">
            {{ formatMb(server.disk_used) }} / {{ formatMb(server.disk_total) }}
          </div>
        </div>

        <div v-if="showTopNetCard" class="emerald-surface space-y-1.5 rounded-xl border border-border/70 p-3">
          <div class="flex items-center justify-between text-xs text-muted-foreground">
            <span>{{ isHidden('traffic') && !isHidden('rate') ? t('colRateLiveOnly') : isHidden('rate') && !isHidden('traffic') ? t('colRateCumOnly') : t('colRate') }}</span>
            <span class="cf-status text-xs font-medium" :data-tone="server._metrics?.tone">
              {{ t(server._metrics?.state || (online ? 'online' : 'offline')) }}
            </span>
          </div>
          <div v-if="!isHidden('rate')" class="flex items-center justify-between text-xs font-semibold">
            <span class="text-emerald-600 dark:text-emerald-400">↑ {{ online && server.net_out_speed != null ? formatSpeed(server.net_out_speed) : '—' }}</span>
            <span class="text-sky-600 dark:text-sky-400">↓ {{ online && server.net_in_speed != null ? formatSpeed(server.net_in_speed) : '—' }}</span>
          </div>
          <div v-if="!isHidden('traffic') && (server.net_tx != null || server.net_rx != null)" class="truncate text-xs text-muted-foreground" :title="t('colNetTotal')">
            Σ↑ {{ server.net_tx == null ? '—' : formatBytes(server.net_tx) }} ↓ {{ server.net_rx == null ? '—' : formatBytes(server.net_rx) }}
          </div>
          <div v-if="!isHidden('connections')" class="text-xs text-muted-foreground">
            TCP {{ server.tcp_conn ?? '—' }} · UDP {{ server.udp_conn ?? '—' }} · P {{ server.processes ?? '—' }}
          </div>
        </div>
      </div>

      <!-- Traffic Forecast Panel -->
      <div v-if="sysConfig.show_tf === true && !isHidden('traffic') && forecast" class="emerald-surface rounded-xl border border-border/70 p-3.5">
        <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 text-xs font-semibold">
            <Icon icon="tabler:chart-pie" width="15" height="15" class="text-emerald-500" />
            <span>{{ t('specTraffic') }}</span>
          </div>
          <span
            class="cf-status text-xs font-semibold"
            :data-tone="forecast.status === 'exhausted' ? 'danger' : forecast.status === 'unlimited' ? 'neutral' : forecast.status"
          >
            <span v-if="forecast.hasLimit">{{ forecast.usagePercent.toFixed(1) }}% · </span>
            <template v-if="!forecast.hasLimit">{{ t('trafficUnlimited') }}</template>
            <template v-else-if="forecast.overageBytes">{{ t('quotaOver') }} +{{ formatBytes(forecast.overageBytes) }}</template>
            <template v-else-if="forecast.status === 'exhausted'">{{ t('trafficExhausted') }}</template>
            <template v-else-if="forecast.willExceedBeforeReset">
              {{ formatEstimatedDays(forecast.estimatedUsableDays, currentLang) }} · {{ t('trafficWillExceed') }}
            </template>
            <template v-else>
              {{ formatEstimatedDays(forecast.estimatedUsableDays, currentLang) }} · {{ t('trafficEnough') }}
            </template>
          </span>
        </div>

        <ProgressBar
          v-if="forecast.hasLimit"
          :percentage="forecast.usagePercent"
          :tone="forecast.status"
          :height="6"
          class="mb-2.5"
        />

        <div class="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3 lg:grid-cols-6">
          <div class="rounded-lg bg-muted/40 p-2">
            <div class="text-xs text-muted-foreground">{{ t('trafficUsed') }}</div>
            <div class="font-semibold">
              {{ formatBytes(forecast.usedBytes) }}
              <span v-if="forecast.hasLimit" class="text-xs text-muted-foreground">/ {{ formatBytes(forecast.limitBytes) }}</span>
            </div>
          </div>
          <div class="rounded-lg bg-muted/40 p-2">
            <div class="text-xs text-muted-foreground">{{ t('trafficRemaining') }}</div>
            <div class="font-semibold">{{ forecast.hasLimit ? formatBytes(forecast.remainingBytes) : '∞' }}</div>
          </div>
          <div class="rounded-lg bg-muted/40 p-2">
            <div class="text-xs text-muted-foreground">{{ t('trafficResetDay') }}</div>
            <div class="font-semibold">{{ t('trafficResetDayFmt', { day: forecast.resetDay }) }} ({{ formatDaysLeft(forecast.daysUntilReset, currentLang) }})</div>
          </div>
          <div class="rounded-lg bg-muted/40 p-2">
            <div class="text-xs text-muted-foreground">{{ t('trafficDailyAvg') }}</div>
            <div class="font-semibold">{{ formatBytes(forecast.dailyAvgBytes) }}/{{ t('trafficDayUnit') }}</div>
          </div>
          <div class="rounded-lg bg-muted/40 p-2">
            <div class="text-xs text-muted-foreground">{{ t('trafficUpload') }} / {{ t('trafficDownload') }}</div>
            <div class="font-semibold">↑{{ formatBytes(forecast.txMonthly) }} ↓{{ formatBytes(forecast.rxMonthly) }}</div>
          </div>
          <div class="rounded-lg bg-muted/40 p-2">
            <div class="text-xs text-muted-foreground">{{ t(showExhaustion ? 'trafficExhaustDate' : 'trafficNextResetDate') }}</div>
            <div class="font-semibold">
              {{ formatShortDate(showExhaustion ? forecast.estimatedExhaustAt : forecast.nextResetAt) }}
            </div>
          </div>
        </div>
      </div>

      <!-- System Hardware + DiskIO + GPU + Live Probes -->
      <div class="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div v-if="showHardwareCard" class="emerald-surface rounded-xl border border-border/70 p-3.5 text-xs">
          <div class="mb-2 flex items-center gap-1.5 font-semibold">
            <Icon icon="tabler:cpu" width="15" height="15" class="text-emerald-500" />
            <span>{{ t('specHardware') }}</span>
          </div>
          <div class="grid grid-cols-[9em_minmax(0,1fr)] gap-x-2 gap-y-1.5 sm:gap-x-4">
            <template v-if="!isHidden('system') || (!isHidden('cpuSpec') && server.arch)">
              <span class="shrink-0 whitespace-nowrap text-muted-foreground">{{ t('specOsArch') }}</span>
              <span
                class="flex min-w-0 items-center gap-1.5 font-medium"
                :title="`${!isHidden('system') ? (server.os || '--') : ''}${!isHidden('cpuSpec') && server.arch ? ` (${server.arch})` : ''}`"
              >
                <img v-if="osUrl" :src="osUrl" :alt="getOSDisplayName(server.os)" class="size-4 shrink-0 dark:rounded-full dark:bg-white/12 dark:p-[1px]">
                <span class="min-w-0 break-words sm:truncate">
                  {{ !isHidden('system') ? (server.os || '--') : '' }} {{ !isHidden('cpuSpec') && server.arch ? `(${server.arch})` : '' }}
                </span>
              </span>
            </template>

            <template v-if="!isHidden('cpuSpec')">
              <span class="shrink-0 whitespace-nowrap text-muted-foreground">CPU</span>
              <span class="min-w-0 break-words font-medium sm:truncate" :title="server.cpu_info || '--'">{{ server.cpu_info || '--' }}</span>
            </template>

            <template v-if="!isHidden('system')">
              <span class="shrink-0 whitespace-nowrap text-muted-foreground">{{ t('specKernel') }}</span>
              <span class="min-w-0 break-words font-medium sm:truncate" :title="server.kernel_version || '--'">{{ server.kernel_version || '--' }}</span>
            </template>

            <template v-if="!isHidden('location')">
              <span class="shrink-0 whitespace-nowrap text-muted-foreground">{{ t('specRegionIp') }}</span>
              <span class="flex flex-wrap items-center gap-1.5 font-medium">
                <img v-if="flagUrl" :src="flagUrl" :alt="server.region" class="size-3.5 rounded-[2px]">
                <span>{{ getRegionDisplayName(server.region, currentLang) || '--' }}</span>
                <template v-if="adminMode && ipInfo.hasRealIp">
                  <button
                    v-if="ipInfo.ipv4"
                    type="button"
                    data-copy-ip="ipv4"
                    class="cf-chip-btn inline-flex items-center gap-1 rounded border border-border/70 bg-muted/50 px-1.5 py-0.5 font-mono text-xs text-foreground transition-colors hover:border-emerald-500/50 hover:text-emerald-600 dark:hover:text-emerald-400"
                    :title="t('copyIp')"
                    @click="handleCopyIp(ipInfo.ipv4)"
                  >
                    <span>{{ ipInfo.ipv4 }}</span>
                    <Icon :icon="copiedIp === ipInfo.ipv4 ? 'tabler:check' : 'tabler:copy'" width="12" height="12" :class="copiedIp === ipInfo.ipv4 ? 'text-emerald-500' : 'opacity-60'" />
                  </button>
                  <button
                    v-if="ipInfo.ipv6"
                    type="button"
                    data-copy-ip="ipv6"
                    class="cf-chip-btn inline-flex max-w-[220px] items-center gap-1 rounded border border-border/70 bg-muted/50 px-1.5 py-0.5 font-mono text-xs text-foreground transition-colors hover:border-emerald-500/50 hover:text-emerald-600 dark:hover:text-emerald-400"
                    :title="t('copyIp')"
                    @click="handleCopyIp(ipInfo.ipv6)"
                  >
                    <span class="truncate">{{ ipInfo.ipv6 }}</span>
                    <Icon :icon="copiedIp === ipInfo.ipv6 ? 'tabler:check' : 'tabler:copy'" width="12" height="12" class="shrink-0" :class="copiedIp === ipInfo.ipv6 ? 'text-emerald-500' : 'opacity-60'" />
                  </button>
                </template>
                <template v-else>
                  <span class="inline-flex items-center gap-1">· IPv4 <Icon :icon="ipInfo.hasV4 ? 'tabler:check' : 'tabler:x'" width="12" height="12" class="inline shrink-0" /> · IPv6 <Icon :icon="ipInfo.hasV6 ? 'tabler:check' : 'tabler:x'" width="12" height="12" class="inline shrink-0" /></span>
                </template>
              </span>
            </template>

            <template v-if="!isHidden('system') || (server.created_timestamp || server.timestamp)">
              <span class="text-muted-foreground">{{ !isHidden('system') ? `${t('uptime')} / ${t('joinDate')}` : t('joinDate') }}</span>
              <span class="font-medium">
                <template v-if="!isHidden('system')">{{ formatUptime(server.boot_time, currentLang, server._metrics?.now) }} · </template>{{ formatShortDate(server.created_timestamp || server.timestamp) }}
              </span>
            </template>

            <template v-if="priceText || expireInfo.configured">
              <span class="text-muted-foreground">{{ [priceText && t('price'), expireInfo.configured && t('expire')].filter(Boolean).join(' / ') }}</span>
              <span class="flex min-w-0 flex-wrap gap-x-1 font-medium tabular-nums">
                <span v-if="priceText" class="wrap-anywhere">{{ priceText }}{{ expireInfo.configured ? ' ·' : '' }}</span>
                <template v-if="expireInfo.configured">
                  <span class="wrap-anywhere">{{ expireInfo.date }}</span>
                  <span class="wrap-anywhere">({{ expireInfo.label }})</span>
                </template>
              </span>
            </template>

            <template v-if="tags.length > 0">
              <span class="shrink-0 whitespace-nowrap text-muted-foreground">{{ t('specTags') }}</span>
              <span class="flex flex-wrap gap-1">
                <span v-for="tag in tags" :key="tag" class="rounded bg-muted px-1.5 py-0.5 text-xs">{{ tag }}</span>
              </span>
            </template>
          </div>
        </div>

        <div class="emerald-surface space-y-3 rounded-xl border border-border/70 p-3.5 text-xs">
          <!-- Active Probes -->
          <div v-if="sysConfig.show_three_net_details && !isHidden('probes')">
            <div class="mb-2 flex items-center gap-1.5 font-semibold">
              <Icon icon="tabler:radar-2" width="15" height="15" class="text-emerald-500" />
              <span>{{ t('specPing') }}</span>
            </div>
            <div v-if="activeProbes.length > 0" class="flex flex-wrap gap-1.5">
              <div
                v-for="p in activeProbes"
                :key="p.key"
                class="cf-cell px-2 py-1" :data-tone="p.tone">
                {{ p.label }} {{ pingLabel(p.ping, t('timeout')) }} · {{ lossLabel(p.loss) }}
              </div>
            </div>
            <div v-else class="text-muted-foreground">--</div>
          </div>

          <!-- Disk IO (only when present) -->
          <div v-if="hasDiskIo" class="border-t border-border/50 pt-2">
            <div class="mb-1.5 font-semibold">{{ t('specDiskIo') }}</div>
            <div class="grid grid-cols-3 gap-2 text-xs">
              <div class="rounded bg-muted/40 p-1.5">R {{ formatSpeed(server.disk.read_bps) }} ({{ Math.round(server.disk.read_iops || 0) }} IOPS)</div>
              <div class="rounded bg-muted/40 p-1.5">W {{ formatSpeed(server.disk.write_bps) }} ({{ Math.round(server.disk.write_iops || 0) }} IOPS)</div>
              <div class="rounded bg-muted/40 p-1.5">Await {{ Number(server.disk.await_ms || 0).toFixed(1) }}ms · Util {{ Number(server.disk.util || 0).toFixed(1) }}%</div>
            </div>
          </div>

          <!-- GPU (only when present) -->
          <div v-if="gpus.length > 0" class="border-t border-border/50 pt-2">
            <div class="mb-1.5 font-semibold">{{ t('specGpu') }}</div>
            <div class="flex flex-wrap gap-1.5">
              <span
                v-for="g in gpus"
                :key="`${g.id}-${g.name}`"
                class="rounded bg-sky-500/10 px-2 py-1 text-xs font-medium text-sky-600 dark:text-sky-300"
              >
                {{ g.name || `GPU ${g.id}` }}<template v-if="g.info != null"> · {{ Number(g.info).toFixed(1) }}%</template>
              </span>
            </div>
          </div>

          <div class="border-t border-border/50 pt-2 text-xs text-muted-foreground">
            {{ t('specLastReport') }}: {{ formatDateTime(server.last_updated) }}
            <span v-if="agentVersionLabel"> · Agent {{ agentVersionLabel }}</span>
          </div>
        </div>
      </div>

      <!-- Lazy Admin Operations & Diagnostics Panel (zero JS downloaded for visitors) -->
      <ServerDetailAdminPanel
        v-if="adminMode && server._adminHydrated"
        :server="server"
        :ddns-busy="ddnsBusy"
        :global-ddns-enabled="globalDdnsEnabled" :ddns-lock="ddnsLock"
        @toggle-ddns="emit('toggle-ddns', $event)"
        @edit-ddns="emit('edit-ddns', $event)"
        @sync-ddns="emit('sync-ddns', $event)"
        @copy-cmd="emit('copy-cmd', $event)"
        @edit-server="emit('edit-server', $event)"
        @delete-server="emit('delete-server', $event)"
        @go-cloudflare-settings="emit('go-cloudflare-settings')"
      />
    </template>

    <!-- Shared History Range Selector (hidden cleanly when all chartable metrics are hidden) -->
    <template v-if="hasAnyHistoryChart">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="text-xs font-semibold text-muted-foreground">{{ t('historyRange') }}</span>
      <div class="grid w-full min-w-0 max-w-full grid-cols-4 gap-0.5 sm:flex sm:w-auto sm:flex-wrap rounded-lg border border-border/70 bg-muted/40 p-0.5">
        <button
          v-for="item in historyRanges"
          :key="item.hours" :data-first="item.hours === 720 || undefined"
          type="button"
          :title="item.hours > 24 && item.hours < 720 && !isLoggedIn ? t('guestLongHistoryTip') : undefined"
          :aria-label="item.hours > 24 && item.hours < 720 && !isLoggedIn ? `${item.label} - ${t('guestLongHistoryTip')}` : item.label"
          class="min-w-11 shrink-0 sm:data-first:ml-1 sm:data-first:border-l data-first:border-border cursor-pointer rounded-md px-1 py-1 text-xs font-medium whitespace-nowrap transition-colors sm:px-2"
          :class="selectedHours === item.hours
            ? 'bg-emerald-500 text-white shadow-xs'
            : item.hours > 24 && item.hours < 720 && !isLoggedIn
              ? 'text-muted-foreground/75 hover:bg-amber-500/10 hover:text-amber-600 dark:hover:text-amber-300'
              : 'text-muted-foreground hover:bg-background/70 hover:text-foreground'"
          @click="selectRange(item.hours)"
        >
          {{ item.label }}
          <Icon v-if="item.hours > 24 && item.hours < 720 && !isLoggedIn" icon="tabler:lock" width="11" height="11" class="ml-0.5 inline opacity-70" />
        </button>
      </div>
    </div>

    <!-- Guest >24h prompt -->
    <div
      v-if="guestBlocked && !visitorOnly"
      class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-700 dark:text-amber-300"
    >
      <span>{{ t('guestLongHistoryTip') }}</span>
      <a
        :href="adminLoginUrl"
        class="rounded-md bg-amber-500 px-2.5 py-1 text-xs font-semibold text-white hover:bg-amber-600"
      >
        {{ t('goAdminLogin') }}
      </a>
    </div>

    <!-- Loading / Error / Charts -->
    <div v-if="historyLoading" class="flex items-center justify-center py-10 text-xs text-muted-foreground">
      <Icon icon="tabler:loader-2" width="18" height="18" class="mr-2 animate-spin text-emerald-500" />
      <span>{{ t('loading') }}</span>
    </div>

    <div
      v-else-if="historyError"
      class="flex items-center justify-between rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-500"
    >
      <span>{{ historyError }}</span>
      <button type="button" class="underline" @click="loadHistory(selectedHours)">{{ t('retry') }}</button>
    </div>

    <p v-else-if="historyNotice" role="status" class="rounded-xl bg-muted p-4 text-xs leading-5 text-muted-foreground">{{ t(historyNotice) }}</p>
    <div v-else-if="historyDeferred"  role="status" class="flex items-center justify-center gap-2 rounded-xl border border-dashed border-emerald-500/30 bg-emerald-500/5 px-4 py-8 text-xs leading-5 text-emerald-800 dark:text-emerald-200">
      <Icon icon="tabler:shield-pause" width="18" class="shrink-0" />
      {{ t(visitorOnly ? 'visitorShieldHistory' : 'shieldHistory') }}
    </div>
    <div v-else-if="historyRows.length === 0" class="py-8 text-center text-xs text-muted-foreground">
      {{ t('noHistoryData') }}
    </div>

    <template v-else>
      <div v-if="longRange && !isHidden('probes')" class="space-y-1 text-xs text-muted-foreground">
        <p v-if="archiveMeta?.totalDays">{{ t('archiveTitle') }} · {{ t('archive_' + archiveMeta.granularity) }} · {{ archiveMeta.totalDays }} {{ t('archiveDays') }} {{ archiveMeta.sinceDay }}</p>
        <p v-if="!pingOnly">{{ t('archiveHint') }}</p>
      </div>
      <LoadCharts v-else-if="!pingOnly" :server="server" :rows="historyRows" :hours="selectedHours" :guest-hidden-metrics="guestHiddenList" />
      <PingLossChart v-if="!isHidden('probes') && (longRange || sysConfig.show_three_net_details)" :rows="historyRows" :sys-config="sysConfig" :hours="selectedHours" />
    </template>
    </template>
  </div>
</template>
