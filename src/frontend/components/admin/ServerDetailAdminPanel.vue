<script setup>
import { Icon } from '@iconify/vue'
import { computed, onBeforeUnmount, ref } from 'vue'
import {
  buildAssetSshCommand,
  copyTextToClipboard,
  DDNS_TTL_OPTIONS,
  ddnsRecordTypesToFlags,
  matchesDdnsAddress,
  parseDdnsDomains,
  toSafeHttpUrl
} from '../../utils/adminApi.js'
import { currentLang, t } from './i18n.js'
import DdnsDependencies from './DdnsDependencies.vue'
import { computeExpireSummary, formatServerPrice, getServerIpInfo } from '../../utils/server.js'
import { formatDateTime } from '../../utils/time.js'

const props = defineProps({
  server: { type: Object, required: true },
  ddnsBusy: { type: Boolean, default: false },
  ddnsLock: String,
  globalDdnsEnabled: { type: Boolean, default: false }
})

const emit = defineEmits([
  'toggle-ddns',
  'edit-ddns',
  'sync-ddns',
  'edit-server',
  'copy-cmd',
  'delete-server',
  'go-cloudflare-settings'
])

const isTruthy = (v) => v === true || v === 1 || v === '1' || v === 'true'

const copiedKey = ref('')
let copyResetTimer = null
const copyValue = async (key, value) => {
  if (!value) return
  const ok = await copyTextToClipboard(value)
  if (!ok) return
  copiedKey.value = key
  if (copyResetTimer) clearTimeout(copyResetTimer)
  copyResetTimer = setTimeout(() => { copiedKey.value = '' }, 1600)
}

onBeforeUnmount(() => {
  if (copyResetTimer) clearTimeout(copyResetTimer)
})

// ==================== Left Card: Cloudflare DDNS ====================
const ddns = computed(() => props.server?.ddns || {})
const ddnsEnabled = computed(() => Boolean(ddns.value.enabled))
const boundDomains = computed(() => parseDdnsDomains(ddns.value.domain))
const serverIp = computed(() => getServerIpInfo(props.server || {}))

const ddnsStatus = computed(() => {
  if (boundDomains.value.length === 0) {
    return {
      key: 'unbound',
      label: t('ddnsUnbound'),
      dotClass: 'bg-slate-400',
      badgeClass: 'border-border/80 bg-muted/60 text-muted-foreground'
    }
  }
  if (ddns.value.last_error) {
    return {
      key: 'error',
      label: t('ddnsError'),
      dotClass: 'bg-rose-500',
      badgeClass: 'border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-300'
    }
  }
  if (ddns.value.ip_drifted) {
    return {
      key: 'drifted',
      label: t('ddnsDrifted'),
      dotClass: 'bg-amber-500',
      badgeClass: 'border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300'
    }
  }
  if (!ddnsEnabled.value) {
    return {
      key: 'disabled',
      label: t('ddnsDisabled'),
      dotClass: 'bg-slate-400',
      badgeClass: 'border-border/80 bg-muted/60 text-muted-foreground'
    }
  }
  return {
    key: 'synced',
    label: t('ddnsSynced'),
    dotClass: 'bg-emerald-500',
    badgeClass: 'border-emerald-500/30 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
  }
})

const ddnsRecordTypeText = computed(() => {
  const flags = ddnsRecordTypesToFlags(ddns.value.record_types || 'both')
  if (flags.a && flags.aaaa) return 'A + AAAA'
  if (flags.a) return 'A'
  if (flags.aaaa) return 'AAAA'
  return 'A + AAAA'
})

const ddnsTtlText = computed(() => {
  if (ddns.value.proxied) return 'Auto'
  const ttl = Number(ddns.value.ttl) || 1
  if (ttl <= 1) return 'Auto'
  const preset = DDNS_TTL_OPTIONS.find(o => o.value === ttl)
  return preset ? `${preset.label} (${ttl}s)` : `${ttl}s`
})

const ddnsLastSyncText = computed(() => {
  const raw = ddns.value.last_synced_at
  if (!raw) return ''
  const formatted = formatDateTime(raw)
  return formatted === '--' ? String(raw) : formatted
})

const ddnsSyncedIpv4 = computed(() => String(ddns.value.last_synced_ipv4 || '').trim())
const ddnsSyncedIpv6 = computed(() => String(ddns.value.last_synced_ipv6 || '').trim())
const ipv4Drifted = computed(() =>
  Boolean(ddnsSyncedIpv4.value && serverIp.value.ipv4 && ddnsSyncedIpv4.value !== serverIp.value.ipv4) ||
  Boolean(ddns.value.ip_drifted && (ddnsSyncedIpv4.value || serverIp.value.ipv4) && ddnsSyncedIpv4.value !== serverIp.value.ipv4)
)
const ipv6Drifted = computed(() =>
  Boolean(ddnsSyncedIpv6.value && serverIp.value.ipv6 && ddnsSyncedIpv6.value !== serverIp.value.ipv6) ||
  Boolean(ddns.value.ip_drifted && (ddnsSyncedIpv6.value || serverIp.value.ipv6) && ddnsSyncedIpv6.value !== serverIp.value.ipv6)
)
const hasSyncedIpInfo = computed(() =>
  Boolean(ddnsSyncedIpv4.value || ddnsSyncedIpv6.value || (ddns.value.ip_drifted && (serverIp.value.ipv4 || serverIp.value.ipv6)))
)
const showDdnsDetails = computed(() =>
  boundDomains.value.length > 0 ||
  Boolean(ddns.value.zone_id || ddnsLastSyncText.value || hasSyncedIpInfo.value || ddns.value.last_error)
)

// ==================== Right Card: Config, Protocol Diagnostics & CMDB ====================
const protocol = computed(() => {
  const p = props.server?.protocol_status && typeof props.server.protocol_status === 'object'
    ? props.server.protocol_status
    : {}
  return {
    configured: props.server?.configured_mode ?? p.configured_mode ?? props.server?.connection_mode ?? 'auto',
    effective: props.server?.effective_mode ?? p.effective_mode ?? '',
    observed: props.server?.observed_protocol ?? p.observed_protocol ?? '',
    fallbackReason: String(props.server?.last_fallback_reason ?? p.last_fallback_reason ?? '').trim()
  }
})

const isHidden = computed(() => isTruthy(props.server?.is_hidden))
const autoUpdate = computed(() => isTruthy(props.server?.auto_update))
const autoRenewal = computed(() => isTruthy(props.server?.auto_renewal))
const offlineNotifyMuted = computed(() => isTruthy(props.server?.offline_notify_disabled))

const intervalsSummary = computed(() => {
  const collect = Number(props.server?.collect_interval ?? 0)
  const report = Number(props.server?.report_interval || 60)
  const wss = Number(props.server?.wss_report_interval || 2)
  const collectLabel = collect > 0 ? `${collect}s` : 'Auto'
  return `${t('adminDetailCollectShort')} ${collectLabel} · ${t('adminDetailReportShort')} ${report}s · WS ${wss}s`
})

const pingModeLabel = computed(() => {
  const raw = String(props.server?.ping_mode || 'tcp').trim().toUpperCase()
  return raw || 'TCP'
})

const trafficCalcLabel = computed(() => {
  const mode = String(props.server?.traffic_calc_type || 'total').trim().toLowerCase()
  if (mode === 'ul' || mode === 'up') return t('trafficCalcUp')
  if (mode === 'dl' || mode === 'down') return t('trafficCalcDown')
  if (mode === 'max') return t('trafficCalcMax')
  return t('trafficCalcTotal')
})

const trafficOverageInfo = computed(() => {
  const action = String(props.server?.traffic_overage_action || 'none').trim().toLowerCase()
  const kbps = Number(props.server?.traffic_throttle_kbps)
  if (action === 'throttle') {
    const suffix = Number.isFinite(kbps) && kbps > 0 ? ` (${kbps} kb/s)` : ''
    return {
      action,
      text: `${t('serverTrafficOverageThrottle')}${suffix}`,
      toneClass: 'text-amber-700 dark:text-amber-300 font-semibold'
    }
  }
  if (action === 'shutdown') {
    return {
      action,
      text: t('serverTrafficOverageShutdown'),
      toneClass: 'text-rose-700 dark:text-rose-300 font-semibold'
    }
  }
  return {
    action: 'none',
    text: t('serverTrafficOverageNone'),
    toneClass: 'text-muted-foreground'
  }
})

const rxCorrectionNum = computed(() => Number(props.server?.rx_correction) || 0)
const txCorrectionNum = computed(() => Number(props.server?.tx_correction) || 0)
const hasTrafficCorrection = computed(() => rxCorrectionNum.value !== 0 || txCorrectionNum.value !== 0)
const trafficAlertPct = computed(() => {
  const n = Number(props.server?.traffic_alert_percent)
  return Number.isFinite(n) && n > 0 ? n : 0
})
const hasTrafficLimit = computed(() => {
  const n = Number(props.server?.traffic_limit)
  return Number.isFinite(n) && n > 0
})
const showTrafficPolicy = computed(() =>
  hasTrafficLimit.value ||
  trafficAlertPct.value > 0 ||
  trafficOverageInfo.value.action !== 'none' ||
  hasTrafficCorrection.value
)

// Admin Billing Summary (always visible to admins even when visitor show_price/show_expire are OFF)
const adminPriceText = computed(() => formatServerPrice(props.server, currentLang.value))
const adminExpireInfo = computed(() =>
  computeExpireSummary(props.server?.expire_date, currentLang.value, props.server?._metrics?.now)
)

// Private CMDB asset_meta (collapsed by default per admin-ui-hierarchy-policy)
const assetMeta = computed(() =>
  props.server?.asset_meta && typeof props.server.asset_meta === 'object' ? props.server.asset_meta : {}
)
const sshCommand = computed(() => buildAssetSshCommand(assetMeta.value))
const safePanelUrl = computed(() => toSafeHttpUrl(assetMeta.value.panel_url))
const safeRenewalUrl = computed(() => toSafeHttpUrl(assetMeta.value.renewal_url))
const extraJsonFormatted = computed(() => {
  const extra = assetMeta.value.extra
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return ''
  const keys = Object.keys(extra)
  if (keys.length === 0) return ''
  try {
    return JSON.stringify(extra, null, 2)
  } catch {
    return ''
  }
})
const hasAssetMeta = computed(() => Boolean(
  assetMeta.value.provider ||
  assetMeta.value.instance_id ||
  assetMeta.value.purpose ||
  assetMeta.value.ssh_alias ||
  assetMeta.value.ssh_host ||
  assetMeta.value.ssh_user ||
  assetMeta.value.panel_url ||
  assetMeta.value.renewal_url ||
  extraJsonFormatted.value
))
const assetSummaryText = computed(() => {
  const parts = [
    String(assetMeta.value.provider || '').trim(),
    String(assetMeta.value.ssh_host || assetMeta.value.ssh_alias || '').trim(),
    String(assetMeta.value.purpose || '').trim()
  ].filter(Boolean)
  return parts.length > 0 ? parts.slice(0, 2).join(' · ') : t('adminDetailNotConfigured')
})
</script>

<template>
  <section class="grid grid-cols-1 gap-3 lg:grid-cols-2 lg:items-start" data-admin-detail-panel="true">
    <!-- ==================== LEFT CARD: CLOUDFLARE DDNS ==================== -->
    <div class="emerald-surface flex flex-col gap-3 rounded-xl border border-border/70 p-3.5 text-xs">
      <!-- Top Row: Icon + Title + Status Badge + Inline Capsule Switch -->
      <div class="flex items-center justify-between gap-2">
        <div class="flex min-w-0 flex-wrap items-center gap-1.5">
          <Icon icon="tabler:world-cog" width="15" height="15" class="shrink-0 text-emerald-500" />
          <h3 class="font-semibold text-foreground">{{ t('adminDetailDdnsTitle') }}</h3>
          <span
            class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium"
            :class="ddnsStatus.badgeClass"
          >
            <span class="size-1.5 shrink-0 rounded-full" :class="ddnsStatus.dotClass" />
            <span>{{ ddnsStatus.label }}</span>
          </span>
        </div>

        <!-- Touch-safe Capsule Switch (inner fixed-size pill prevents 44px mobile distortion) -->
        <button
          type="button"
          role="switch"
          :aria-checked="ddnsEnabled"
          :aria-label="`${t('adminDetailDdnsTitle')} (${ddnsEnabled ? t('switchOn') : t('switchOff')})`"
          :disabled="ddnsBusy"
          :title="ddnsEnabled ? t('switchOff') : t('switchOn')"
          data-admin-ddns-switch="true"
          class="inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
          @click="emit(ddnsLock && !server.ddns?.enabled ? 'edit-ddns' : 'toggle-ddns', server)"
        >
          <span
            class="relative inline-flex h-5 w-9 items-center rounded-full transition-colors"
            :class="ddnsEnabled ? 'bg-emerald-600 dark:bg-emerald-500' : 'bg-muted-foreground/30'"
          >
            <span
              class="inline-block size-3.5 rounded-full bg-white shadow-xs transition-transform"
              :class="ddnsEnabled ? 'translate-x-4.5' : 'translate-x-1'"
            />
          </span>
        </button>
      </div>

      <DdnsDependencies :issue="ddnsLock" :server="server" :api-index="server.apiIndex" />

      <!-- Bound Domains Section -->
      <div class="space-y-1.5">
        <div class="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span>{{ t('ddnsBoundDomainsLabel') }}</span>
          <span v-if="boundDomains.length > 0" class="rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold tabular-nums">
            {{ boundDomains.length }}
          </span>
        </div>
        <div v-if="boundDomains.length > 0" class="flex flex-wrap gap-1.5">
          <button
            v-for="domain in boundDomains"
            :key="domain"
            type="button"
            :title="t('ddnsClickToCopyDomain')"
            class="cf-chip-btn inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md border border-border/75 bg-muted/45 px-2 py-1 font-mono text-[11px] text-foreground transition-colors hover:border-emerald-500/50 hover:text-emerald-600 active:scale-[0.98] dark:hover:text-emerald-400"
            @click="copyValue(`domain:${domain}`, domain)"
          >
            <span class="min-w-0 truncate">{{ domain }}</span>
            <Icon
              :icon="copiedKey === `domain:${domain}` ? 'tabler:check' : 'tabler:copy'"
              width="12"
              height="12"
              class="shrink-0"
              :class="copiedKey === `domain:${domain}` ? 'text-emerald-500' : 'opacity-60'"
            />
          </button>
        </div>
        <p v-else class="rounded-lg border border-dashed border-border/70 bg-muted/25 px-2.5 py-2 text-[11px] text-muted-foreground">
          {{ t('ddnsUnboundHint') }}
        </p>
      </div>

      <!-- Key Parameters & Sync Telemetry -->
      <div v-if="showDdnsDetails" class="space-y-2 border-t border-border/50 pt-2.5">
        <div class="grid grid-cols-[9em_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[11.5px]">
          <span class="shrink-0 text-muted-foreground">{{ t('ddnsRecordTypeLabel') }}</span>
          <span class="font-mono font-medium text-foreground">{{ ddnsRecordTypeText }}</span>

          <span class="shrink-0 text-muted-foreground">{{ t('ddnsProxyModeLabel') }}</span>
          <span class="flex items-center gap-1.5 font-medium">
            <Icon
              :icon="ddns.proxied ? 'tabler:cloud-filled' : 'tabler:cloud-off'"
              width="13"
              height="13"
              :class="ddns.proxied ? 'text-amber-500' : 'text-muted-foreground'"
            />
            <span :class="ddns.proxied ? 'text-amber-700 dark:text-amber-300' : 'text-foreground'">
              {{ ddns.proxied ? t('ddnsProxyProxied') : t('ddnsProxyDnsOnly') }}
            </span>
          </span>

          <span class="shrink-0 text-muted-foreground">{{ t('ddnsTtlLabel') }}</span>
          <span class="font-mono font-medium text-foreground">{{ ddnsTtlText }}</span>

          <template v-if="ddns.zone_id">
            <span class="shrink-0 text-muted-foreground">{{ t('ddnsZoneIdShort') }}</span>
            <span class="min-w-0">
              <button
                type="button"
                class="cf-chip-btn inline-flex max-w-full cursor-pointer items-center gap-1 rounded border border-border/70 bg-muted/45 px-1.5 py-0.5 font-mono text-[10.5px] text-foreground transition-colors hover:border-emerald-500/50 hover:text-emerald-600 dark:hover:text-emerald-400"
                @click="copyValue('zone_id', ddns.zone_id)"
              >
                <span class="truncate">{{ ddns.zone_id }}</span>
                <Icon
                  :icon="copiedKey === 'zone_id' ? 'tabler:check' : 'tabler:copy'"
                  width="11"
                  height="11"
                  class="shrink-0"
                  :class="copiedKey === 'zone_id' ? 'text-emerald-500' : 'opacity-60'"
                />
              </button>
            </span>
          </template>

          <template v-if="ddnsLastSyncText">
            <span class="shrink-0 text-muted-foreground">{{ t('ddnsLastSyncLabel') }}</span>
            <span class="font-mono font-medium text-foreground">{{ ddnsLastSyncText }}</span>
          </template>

          <template v-if="hasSyncedIpInfo">
            <span class="shrink-0 text-muted-foreground">{{ t('ddnsLastSyncedIpLabel') }}</span>
            <div class="min-w-0 space-y-1 font-mono text-[11px]">
              <div v-if="ddnsSyncedIpv4 || ipv4Drifted" class="flex flex-wrap items-center gap-1">
                <span class="rounded bg-muted px-1 py-0.5 text-[9.5px] font-sans text-muted-foreground">v4</span>
                <template v-if="ipv4Drifted">
                  <span class="font-semibold text-amber-700 dark:text-amber-300" :title="t('ddnsReportedIpLabel')">
                    {{ serverIp.ipv4 || '--' }}
                  </span>
                  <Icon icon="tabler:arrow-right" width="12" height="12" class="text-amber-500" />
                  <span class="text-muted-foreground line-through" :title="t('ddnsSyncedIpLabel')">
                    {{ ddnsSyncedIpv4 || '--' }}
                  </span>
                  <span class="rounded bg-amber-500/15 px-1 py-0.5 font-sans text-[9.5px] font-semibold text-amber-700 dark:text-amber-300">
                    {{ t('ddnsDrifted') }}
                  </span>
                </template>
                <span v-else class="text-foreground">{{ ddnsSyncedIpv4 }}</span>
              </div>

              <div v-if="ddnsSyncedIpv6 || ipv6Drifted" class="flex flex-wrap items-center gap-1">
                <span class="rounded bg-muted px-1 py-0.5 text-[9.5px] font-sans text-muted-foreground">v6</span>
                <template v-if="ipv6Drifted">
                  <span class="break-all font-semibold text-amber-700 dark:text-amber-300" :title="t('ddnsReportedIpLabel')">
                    {{ serverIp.ipv6 || '--' }}
                  </span>
                  <Icon icon="tabler:arrow-right" width="12" height="12" class="shrink-0 text-amber-500" />
                  <span class="break-all text-muted-foreground line-through" :title="t('ddnsSyncedIpLabel')">
                    {{ ddnsSyncedIpv6 || '--' }}
                  </span>
                  <span class="rounded bg-amber-500/15 px-1 py-0.5 font-sans text-[9.5px] font-semibold text-amber-700 dark:text-amber-300">
                    {{ t('ddnsDrifted') }}
                  </span>
                </template>
                <span v-else class="break-all text-foreground">{{ ddnsSyncedIpv6 }}</span>
              </div>
            </div>
          </template>
        </div>

        <!-- Last Error Alert -->
        <div
          v-if="ddns.last_error"
          class="flex items-start gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-700 dark:text-rose-300"
        >
          <Icon icon="tabler:alert-circle" width="14" height="14" class="mt-0.5 shrink-0 text-rose-500" />
          <span class="min-w-0 break-words font-mono">{{ ddns.last_error }}</span>
        </div>
      </div>

      <!-- Bottom Action Bar -->
      <div class="mt-auto flex flex-wrap items-center gap-2 border-t border-border/50 pt-3">
        <button
          type="button"
          class="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border/80 bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted active:scale-[0.97]"
          @click="emit('edit-ddns', server)"
        >
          <Icon icon="tabler:settings-2" width="14" height="14" class="text-muted-foreground" />
          <span>{{ t('ddnsConfigBtn') }}</span>
        </button>

        <button
          v-if="globalDdnsEnabled && !ddnsLock && boundDomains.length > 0 && matchesDdnsAddress(server)"
          type="button"
          :disabled="ddnsBusy"
          class="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-emerald-500/45 bg-emerald-500/10 px-3 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-500/20 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50 dark:text-emerald-300"
          @click="emit('sync-ddns', server)"
        >
          <Icon icon="tabler:refresh" width="14" height="14" :class="ddnsBusy ? 'animate-spin' : ''" />
          <span>{{ t('ddnsSyncNow') }}</span>
        </button>
      </div>
    </div>

    <!-- ==================== RIGHT CARD: NODE CONFIG & DIAGNOSTICS ==================== -->
    <div class="emerald-surface flex flex-col gap-3 rounded-xl border border-border/70 p-3.5 text-xs">
      <!-- Top Row -->
      <div class="flex flex-wrap items-center gap-2">
        <div class="flex min-w-0 items-center gap-1.5">
          <Icon icon="tabler:adjustments-horizontal" width="15" height="15" class="shrink-0 text-emerald-500" />
          <h3 class="truncate font-semibold text-foreground">{{ t('adminDetailConfigTitle') }}</h3>
        </div>
        <button
          type="button"
          class="ml-auto inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-border/80 bg-card px-2.5 text-[11px] font-medium text-muted-foreground transition-colors hover:border-emerald-500/45 hover:bg-emerald-500/10 hover:text-emerald-600 active:scale-[0.97] dark:hover:text-emerald-400"
          @click="emit('copy-cmd', server)"
        >
          <Icon icon="tabler:terminal-2" width="13" height="13" />
          <span>{{ t('copyCmdShort') }}</span>
        </button>
        <button
          type="button"
          class="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-border/80 bg-card px-2.5 text-[11px] font-medium text-muted-foreground transition-colors hover:border-emerald-500/45 hover:bg-emerald-500/10 hover:text-emerald-600 active:scale-[0.97] dark:hover:text-emerald-400"
          @click="emit('edit-server', server)"
        >
          <Icon icon="tabler:edit" width="13" height="13" />
          <span>{{ t('adminDetailEditConfigBtn') }}</span>
        </button>
      </div>

      <!-- Status & Policy Badges Strip -->
      <div class="flex flex-wrap items-center gap-1.5 text-[10.5px]">
        <span
          v-if="server.server_group"
          class="inline-flex items-center gap-1 rounded-md border border-border/75 bg-muted/50 px-2 py-0.5 font-medium text-foreground"
        >
          <Icon icon="tabler:folder" width="12" height="12" class="text-muted-foreground" />
          <span>{{ server.server_group }}</span>
        </span>

        <button
          v-if="server.id"
          type="button"
          :title="`${t('adminDetailCopyIdTip')}: ${server.id}`"
          class="cf-chip-btn inline-flex max-w-[180px] cursor-pointer items-center gap-1 rounded-md border border-border/75 bg-muted/45 px-2 py-0.5 font-mono text-muted-foreground transition-colors hover:border-emerald-500/50 hover:text-emerald-600 active:scale-[0.98] dark:hover:text-emerald-400"
          @click="copyValue('server_id', server.id)"
        >
          <span class="truncate">ID {{ server.id }}</span>
          <Icon
            :icon="copiedKey === 'server_id' ? 'tabler:check' : 'tabler:copy'"
            width="11"
            height="11"
            class="shrink-0"
            :class="copiedKey === 'server_id' ? 'text-emerald-500' : 'opacity-65'"
          />
        </button>

        <span
          v-if="isHidden"
          class="inline-flex items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/12 px-2 py-0.5 font-medium text-amber-700 dark:text-amber-300"
        >
          <Icon icon="tabler:lock" width="12" height="12" />
          <span>{{ t('serverHidden') }}</span>
        </span>

        <span
          class="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-medium"
          :class="autoUpdate
            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
            : 'border-border/75 bg-muted/45 text-muted-foreground'"
        >
          <Icon icon="tabler:refresh-dot" width="12" height="12" />
          <span>{{ t('serverAutoUpdate') }} · {{ autoUpdate ? t('switchOn') : t('switchOff') }}</span>
        </span>

        <span
          class="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-medium"
          :class="offlineNotifyMuted
            ? 'border-border/75 bg-muted/45 text-muted-foreground'
            : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'"
        >
          <Icon :icon="offlineNotifyMuted ? 'tabler:bell-off' : 'tabler:bell'" width="12" height="12" />
          <span>{{ t('adminDetailOfflineNotifyLabel') }} · {{ offlineNotifyMuted ? t('adminDetailOfflineNotifyMuted') : t('switchOn') }}</span>
        </span>

        <span
          v-if="autoRenewal"
          class="inline-flex items-center gap-1 rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 font-medium text-sky-700 dark:text-sky-300"
        >
          <Icon icon="tabler:calendar-repeat" width="12" height="12" />
          <span>{{ t('serverAutoRenewal') }}</span>
        </span>
      </div>

      <!-- Protocol Diagnostics & Node Configuration Grid -->
      <div class="grid grid-cols-[9em_minmax(0,1fr)] gap-x-3 gap-y-1.5 border-t border-border/50 pt-2.5 text-[11.5px]">
        <!-- Report Protocol -->
        <span class="shrink-0 text-muted-foreground">{{ t('adminDetailProtocolLabel') }}</span>
        <div class="flex min-w-0 flex-wrap items-center gap-1.5 font-mono text-[11px]">
          <span class="rounded bg-muted/70 px-1.5 py-0.5 text-foreground">
            <span class="font-sans text-muted-foreground">{{ t('modeConfigured') }}:</span> {{ protocol.configured }}
          </span>
          <span v-if="protocol.effective" class="rounded bg-emerald-500/10 px-1.5 py-0.5 text-emerald-700 dark:text-emerald-300">
            <span class="font-sans opacity-80">{{ t('modeEffective') }}:</span> {{ protocol.effective }}
          </span>
          <span v-if="protocol.observed" class="rounded bg-sky-500/10 px-1.5 py-0.5 text-sky-700 dark:text-sky-300">
            <span class="font-sans opacity-80">{{ t('modeObserved') }}:</span> {{ protocol.observed }}
          </span>
        </div>

        <!-- Fallback Reason (only when present) -->
        <template v-if="protocol.fallbackReason">
          <span class="shrink-0 text-muted-foreground">{{ t('fallbackReason') }}</span>
          <div class="rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-1 text-[11px] font-medium text-amber-800 break-words dark:text-amber-200">
            {{ protocol.fallbackReason }}
          </div>
        </template>

        <!-- Intervals -->
        <span class="shrink-0 text-muted-foreground">{{ t('adminDetailIntervalsLabel') }}</span>
        <span class="font-mono text-[11px] font-medium text-foreground">{{ intervalsSummary }}</span>

        <!-- Ping / Interface -->
        <span class="shrink-0 text-muted-foreground">{{ t('adminDetailPingNetLabel') }}</span>
        <span class="font-mono text-[11px] font-medium text-foreground">
          {{ pingModeLabel }}<template v-if="server.interface"> · {{ server.interface }}</template>
        </span>

        <!-- Traffic Policy -->
        <template v-if="showTrafficPolicy">
          <span class="shrink-0 text-muted-foreground">{{ t('adminDetailTrafficPolicyLabel') }}</span>
          <div class="min-w-0 space-y-1 text-[11px]">
            <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span class="font-medium text-foreground">{{ trafficCalcLabel }}</span>
              <span v-if="trafficAlertPct > 0" class="text-muted-foreground">
                · {{ t('adminDetailTrafficAlertShort') }} {{ trafficAlertPct }}%
              </span>
            </div>
            <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span class="text-muted-foreground">{{ t('adminDetailTrafficOverageShort') }}:</span>
              <span :class="trafficOverageInfo.toneClass">{{ trafficOverageInfo.text }}</span>
              <span v-if="hasTrafficCorrection" class="font-mono text-muted-foreground">
                · {{ t('adminDetailTrafficCorrectionLabel') }} Rx {{ rxCorrectionNum }} GB / Tx {{ txCorrectionNum }} GB
              </span>
            </div>
          </div>
        </template>

        <!-- Admin Billing Summary (independent of visitor visibility flags) -->
        <template v-if="adminPriceText || adminExpireInfo.configured">
          <span class="shrink-0 text-muted-foreground">{{ t('adminDetailBillingLabel') }}</span>
          <div class="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 font-medium text-foreground">
            <span v-if="adminPriceText">{{ adminPriceText }}</span>
            <span v-if="adminPriceText && adminExpireInfo.configured" class="text-muted-foreground">·</span>
            <span v-if="adminExpireInfo.configured">
              {{ adminExpireInfo.date }}
              <span
                class="text-[11px]"
                :class="adminExpireInfo.status === 'expired'
                  ? 'text-rose-600 dark:text-rose-400'
                  : adminExpireInfo.status === 'warning'
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-muted-foreground'"
              >
                ({{ adminExpireInfo.label }})
              </span>
            </span>
          </div>
        </template>

        <!-- Node Note -->
        <template v-if="server.note">
          <span class="shrink-0 text-muted-foreground">{{ t('serverNoteLabel') }}</span>
          <p class="min-w-0 whitespace-pre-wrap break-words text-foreground/90">{{ server.note }}</p>
        </template>
      </div>

      <!-- Progressive Disclosure 1: Private CMDB Asset Meta (Collapsed by Default) -->
      <details class="group rounded-lg border border-border/65 bg-muted/20" data-admin-cmdb-details="true">
        <summary class="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs font-semibold text-foreground select-none [&::-webkit-details-marker]:hidden">
          <span class="flex min-w-0 items-center gap-1.5">
            <Icon icon="tabler:chevron-right" width="14" height="14" class="shrink-0 text-muted-foreground transition-transform duration-150 group-open:rotate-90" />
            <Icon icon="tabler:database-cog" width="14" height="14" class="shrink-0 text-emerald-500" />
            <span class="truncate">{{ t('assetMetaTitle') }}</span>
          </span>
          <span class="max-w-[48%] truncate text-[11px] font-normal text-muted-foreground">
            {{ assetSummaryText }}
          </span>
        </summary>

        <div class="space-y-2 border-t border-border/50 px-3 py-2.5 text-[11.5px]">
          <template v-if="hasAssetMeta">
            <div class="grid grid-cols-[6.5em_minmax(0,1fr)] gap-x-3 gap-y-1.5">
              <template v-if="assetMeta.provider">
                <span class="shrink-0 text-muted-foreground">{{ t('assetMetaProvider') }}</span>
                <span class="min-w-0 break-words font-medium text-foreground">{{ assetMeta.provider }}</span>
              </template>

              <template v-if="assetMeta.instance_id">
                <span class="shrink-0 text-muted-foreground">{{ t('assetMetaInstanceId') }}</span>
                <span class="min-w-0 break-all font-mono text-foreground">{{ assetMeta.instance_id }}</span>
              </template>

              <template v-if="assetMeta.purpose">
                <span class="shrink-0 text-muted-foreground">{{ t('assetMetaPurpose') }}</span>
                <span class="min-w-0 break-words text-foreground">{{ assetMeta.purpose }}</span>
              </template>

              <template v-if="assetMeta.ssh_alias">
                <span class="shrink-0 text-muted-foreground">{{ t('assetMetaSshAlias') }}</span>
                <span class="min-w-0 break-all font-mono text-foreground">{{ assetMeta.ssh_alias }}</span>
              </template>

              <template v-if="sshCommand">
                <span class="shrink-0 text-muted-foreground">{{ t('adminDetailSshCmdLabel') }}</span>
                <div class="min-w-0">
                  <button
                    type="button"
                    :title="t('adminDetailCopySshTip')"
                    class="cf-chip-btn inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md border border-border/75 bg-background/80 px-2 py-1 font-mono text-[11px] text-foreground transition-colors hover:border-emerald-500/50 hover:text-emerald-600 active:scale-[0.98] dark:hover:text-emerald-400"
                    @click="copyValue('ssh_cmd', sshCommand)"
                  >
                    <span class="min-w-0 truncate">{{ sshCommand }}</span>
                    <Icon
                      :icon="copiedKey === 'ssh_cmd' ? 'tabler:check' : 'tabler:copy'"
                      width="12"
                      height="12"
                      class="shrink-0"
                      :class="copiedKey === 'ssh_cmd' ? 'text-emerald-500' : 'opacity-65'"
                    />
                  </button>
                </div>
              </template>

              <template v-if="assetMeta.panel_url">
                <span class="shrink-0 text-muted-foreground">{{ t('assetMetaPanelUrl') }}</span>
                <a
                  v-if="safePanelUrl"
                  :href="safePanelUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="cf-chip-btn inline-flex min-w-0 items-center gap-1 break-all font-mono text-[11px] text-emerald-600 hover:underline dark:text-emerald-400"
                >
                  <span class="truncate">{{ safePanelUrl }}</span>
                  <Icon icon="tabler:external-link" width="12" height="12" class="shrink-0" />
                </a>
                <span v-else class="min-w-0 break-all font-mono text-[11px] text-muted-foreground">{{ assetMeta.panel_url }}</span>
              </template>

              <template v-if="assetMeta.renewal_url">
                <span class="shrink-0 text-muted-foreground">{{ t('assetMetaRenewalUrl') }}</span>
                <a
                  v-if="safeRenewalUrl"
                  :href="safeRenewalUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="cf-chip-btn inline-flex min-w-0 items-center gap-1 break-all font-mono text-[11px] text-emerald-600 hover:underline dark:text-emerald-400"
                >
                  <span class="truncate">{{ safeRenewalUrl }}</span>
                  <Icon icon="tabler:external-link" width="12" height="12" class="shrink-0" />
                </a>
                <span v-else class="min-w-0 break-all font-mono text-[11px] text-muted-foreground">{{ assetMeta.renewal_url }}</span>
              </template>
            </div>

            <div v-if="extraJsonFormatted" class="space-y-1 pt-1">
              <div class="text-[11px] text-muted-foreground">{{ t('assetMetaExtraJson') }}</div>
              <pre class="max-h-36 overflow-auto rounded-md border border-border/60 bg-background/75 p-2 font-mono text-[10.5px] leading-relaxed text-foreground">{{ extraJsonFormatted }}</pre>
            </div>
          </template>

          <p v-else class="text-[11px] text-muted-foreground">
            {{ t('adminDetailAssetEmptyHint') }}
          </p>
        </div>
      </details>

      <!-- Progressive Disclosure 2: Danger Zone (Collapsed by Default) -->
      <details class="group rounded-lg border border-rose-500/30 bg-rose-500/6" data-admin-danger-details="true">
        <summary class="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs font-semibold text-rose-700 select-none dark:text-rose-300 [&::-webkit-details-marker]:hidden">
          <span class="flex min-w-0 items-center gap-1.5">
            <Icon icon="tabler:chevron-right" width="14" height="14" class="shrink-0 opacity-75 transition-transform duration-150 group-open:rotate-90" />
            <Icon icon="tabler:alert-triangle" width="14" height="14" class="shrink-0 text-rose-500" />
            <span>{{ t('dangerArea') }}</span>
          </span>
          <span class="truncate text-[11px] font-normal text-rose-600/80 dark:text-rose-300/80">
            {{ t('adminDetailDangerSummary') }}
          </span>
        </summary>

        <div class="flex flex-wrap items-center justify-between gap-2.5 border-t border-rose-500/20 px-3 py-2.5">
          <p class="min-w-0 flex-1 text-[11px] leading-relaxed text-rose-700/90 dark:text-rose-200/90">
            {{ t('deleteServerWarn') }}
          </p>
          <button
            type="button"
            class="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-rose-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-rose-700 active:scale-[0.97]"
            @click="emit('delete-server', server)"
          >
            <Icon icon="tabler:trash" width="14" height="14" />
            <span>{{ t('deleteServerTitle') }}</span>
          </button>
        </div>
      </details>
    </div>
  </section>
</template>
