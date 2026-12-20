<script setup>
import { Icon } from '@iconify/vue'
import { computed, reactive, ref, watch } from 'vue'
import { showAdminToast } from '../../composables/useAdminSession.js'
import { useStackedModalLayer } from '../../composables/useStackedModalLayer.js'
import {
  adminPost,
  matchesDdnsAddress,
  adminSettingUrl,
  BILLING_CYCLES,
  CURRENCY_OPTIONS,
  DDNS_TTL_OPTIONS,
  ddnsFlagsToRecordTypes,
  ddnsRecordTypesToFlags,
  normalizeBillingCycle,
  parseDdnsDomains
} from '../../utils/adminApi.js'
import { currentLang, t } from './i18n.js'
import DdnsDependencies from './DdnsDependencies.vue'
import { validThrottle } from './dependencies.js'
import DdnsDomainTagInput from './DdnsDomainTagInput.vue'
import LockedControlGuard from './LockedControlGuard.vue'
import SegmentedControl from './SegmentedControl.vue'

const props = defineProps({
  ddnsLock: String,
  globalDdnsEnabled: Boolean,
  open: { type: Boolean, default: false },
  server: { type: Object, default: null },
  settings: { type: Object, default: () => ({}) },
  apiIndex: { type: Number, default: 0 }
})

const emit = defineEmits(['close', 'saved'])

const saving = ref(false)
const ddnsBusy = ref('')
const errorMsg = ref('')
const assetOpen = ref(false)
const ddnsOpen = ref(false)
const extraJsonText = ref('')

const form = reactive({
  id: '',
  name: '',
  server_group: 'Default',
  tags: '',
  region: '',
  note: '',
  currency: '$',
  price: '',
  billing_cycle: 'month',
  expire_date: '',
  traffic_limit: '',
  traffic_calc_type: 'total',
  reset_day: 1,
  traffic_alert_percent: '',
  traffic_overage_action: 'none',
  traffic_throttle_kbps: '',
  collect_interval: 0,
  report_interval: 60,
  connection_mode: 'auto',
  wss_report_interval: 2,
  ping_mode: 'tcp',
  interface: '',
  rx_correction: '',
  tx_correction: '',
  custom_ct: '',
  custom_cu: '',
  custom_cm: '',
  custom_bd: '',
  node_1: '',
  node_2: '',
  node_3: '',
  node_4: '',
  auto_renewal: false,
  auto_update: false,
  is_hidden: false,
  offline_notify_disabled: false,
  asset_meta: {
    provider: '',
    instance_id: '',
    ssh_alias: '',
    ssh_host: '',
    ssh_port: 22,
    ssh_user: '',
    panel_url: '',
    renewal_url: '',
    purpose: '',
    extra: {},
    replace_extra: true
  }
})

const ddnsTagRef = ref(null)

const ddnsForm = reactive({
  enabled: false,
  domain: '',
  recordA: true,
  recordAAAA: true,
  proxied: false,
  ttl: 1,
  zone_id: ''
})

const ddnsDomainsList = computed(() => parseDdnsDomains(ddnsForm.domain))
const issue = computed(() => props.globalDdnsEnabled ? props.ddnsLock : 'globalDdnsOff')
const syncReason = computed(() => {
  if (issue.value) return t(issue.value)
  if (!ddnsDomainsList.value.length) return t('ddnsDomainRequiredLockReason')
  const flags = { a: ddnsForm.recordA, aaaa: ddnsForm.recordAAAA }
  if (!flags.a && !flags.aaaa) return t('ddnsRecordTypeRequired')
  return matchesDdnsAddress(props.server, flags) ? '' : t('ddnsFamily')
})
const ddnsCanSync = computed(() => !syncReason.value)

const isTruthy = (v) => v === true || v === 1 || v === '1' || v === 'true'
const hasTrafficLimit = computed(() => {
  const n = Number(form.traffic_limit)
  return Number.isFinite(n) && n > 0
})
const wssReason = computed(() => form.connection_mode === 'http' ? t('httpOnly')
  : String(props.settings.wss_report_enabled) === 'false' ? t('globalWssOff') : '')
const badThrottle = computed(() => hasTrafficLimit.value && form.traffic_overage_action === 'throttle' &&
  !validThrottle(form.traffic_throttle_kbps) && (form.traffic_throttle_kbps !== '' || props.server?.traffic_overage_action !== 'throttle'))
const overageOptions = computed(() => [
  { value: 'none', label: t('serverTrafficOverageNone') },
  { value: 'throttle', label: t('serverTrafficOverageThrottle') },
  { value: 'shutdown', label: t('serverTrafficOverageShutdown') }
])
watch(() => form.traffic_overage_action, (next) => {
  if (next !== 'throttle') form.traffic_throttle_kbps = ''
})

const extraJsonInvalid = computed(() => {
  const raw = extraJsonText.value.trim()
  if (!raw) return false
  try {
    const parsed = JSON.parse(raw)
    return !parsed || typeof parsed !== 'object' || Array.isArray(parsed)
  } catch {
    return true
  }
})

const cycleLabel = (item) => (currentLang.value === 'zh' ? item.labelZh : item.labelEn)
const currencyLabel = (item) => `${item.symbol} ${currentLang.value === 'zh' ? item.nameZh : item.nameEn}`

watch(
  () => [props.open, props.server],
  ([isOpen, srv]) => {
    if (!isOpen || !srv) return
    errorMsg.value = ''
    form.id = srv.id || ''
    form.name = srv.name || ''
    form.server_group = srv.server_group || 'Default'
    form.tags = srv.tags || ''
    form.region = srv.region_override ?? srv.region ?? ''
    form.note = srv.note || ''
    form.currency = srv.currency || '$'
    form.price = srv.price ?? ''
    form.billing_cycle = normalizeBillingCycle(srv.billing_cycle)
    form.expire_date = srv.expire_date || ''
    form.traffic_limit = srv.traffic_limit ?? ''
    form.traffic_calc_type = srv.traffic_calc_type || 'total'
    form.reset_day = Number(srv.reset_day ?? 1)
    form.traffic_alert_percent = srv.traffic_alert_percent ?? ''
    const rawOverage = String(srv.traffic_overage_action || 'none').toLowerCase()
    form.traffic_overage_action = ['none', 'throttle', 'shutdown'].includes(rawOverage) ? rawOverage : 'none'
    form.traffic_throttle_kbps =
      form.traffic_overage_action === 'throttle' && srv.traffic_throttle_kbps != null
        ? String(srv.traffic_throttle_kbps)
        : ''
    form.collect_interval = Number(srv.collect_interval ?? 0)
    form.report_interval = Number(srv.report_interval || 60)
    form.connection_mode = srv.connection_mode || 'auto'
    form.wss_report_interval = Number(srv.wss_report_interval || 2)
    form.ping_mode = srv.ping_mode || 'tcp'
    form.interface = srv.interface || ''
    form.rx_correction = srv.rx_correction ?? ''
    form.tx_correction = srv.tx_correction ?? ''
    for (const k of ['custom_ct', 'custom_cu', 'custom_cm', 'custom_bd', 'node_1', 'node_2', 'node_3', 'node_4']) {
      form[k] = srv[k] ?? ''
    }
    form.auto_renewal = isTruthy(srv.auto_renewal)
    form.auto_update = isTruthy(srv.auto_update)
    form.is_hidden = isTruthy(srv.is_hidden)
    form.offline_notify_disabled = isTruthy(srv.offline_notify_disabled)

    const meta = srv.asset_meta || {}
    form.asset_meta = {
      provider: meta.provider || '',
      instance_id: meta.instance_id || '',
      ssh_alias: meta.ssh_alias || '',
      ssh_host: meta.ssh_host || '',
      ssh_port: Number(meta.ssh_port || 22),
      ssh_user: meta.ssh_user || '',
      panel_url: meta.panel_url || '',
      renewal_url: meta.renewal_url || '',
      purpose: meta.purpose || '',
      extra: meta.extra && typeof meta.extra === 'object' ? { ...meta.extra } : {},
      replace_extra: true
    }
    const extraKeys = Object.keys(form.asset_meta.extra)
    extraJsonText.value = extraKeys.length ? JSON.stringify(form.asset_meta.extra) : ''
    assetOpen.value = Boolean(meta.provider || meta.ssh_host || meta.ssh_alias || meta.purpose || extraKeys.length)

    const ddns = srv.ddns || {}
    const flags = ddnsRecordTypesToFlags(ddns.domain ? ddns.record_types : 'both')
    ddnsForm.enabled = Boolean(ddns.enabled)
    ddnsForm.domain = ddns.domain || ''
    ddnsForm.recordA = flags.a
    ddnsForm.recordAAAA = flags.aaaa
    ddnsForm.proxied = Boolean(ddns.proxied)
    ddnsForm.ttl = Number(ddns.ttl) || 1
    ddnsForm.zone_id = ddns.zone_id || ''
    ddnsOpen.value = Boolean(ddns.domain || ddns.enabled)
  },
  { immediate: true }
)

const saveDdns = async ({ syncAfter = false } = {}) => {
  if (!form.id || ddnsBusy.value) return
  if (ddnsTagRef.value && !ddnsTagRef.value.commitDraft()) return
  if (syncAfter && syncReason.value) {
    errorMsg.value = syncReason.value
    return
  }
  const domains = parseDdnsDomains(ddnsForm.domain)
  const recordTypes = ddnsFlagsToRecordTypes({ a: ddnsForm.recordA, aaaa: ddnsForm.recordAAAA })
  if (!recordTypes) {
    errorMsg.value = t('ddnsRecordTypeRequired')
    return
  }
  if ((ddnsForm.enabled || syncAfter) && domains.length === 0) {
    errorMsg.value = t('ddnsDomainRequiredLockReason')
    return
  }
  ddnsBusy.value = syncAfter ? 'sync' : 'save'
  errorMsg.value = ''
  try {
    const saveRes = await adminPost({
      action: 'ddns_save',
      server_id: form.id,
      config: {
        enabled: ddnsForm.enabled,
        domain: domains.join(','),
        domains,
        record_types: recordTypes,
        proxied: ddnsForm.proxied,
        ttl: ddnsForm.proxied ? 1 : (Number(ddnsForm.ttl) || 1),
        zone_id: ddnsForm.zone_id.trim()
      }
    }, props.apiIndex)
    if (saveRes.error) {
      errorMsg.value = saveRes.error
      return
    }
    if (syncAfter) {
      const syncRes = await adminPost({ action: 'ddns_sync', server_id: form.id, force: true }, props.apiIndex)
      const first = syncRes.data?.results?.[0]
      if (syncRes.error || !first?.ok) {
        errorMsg.value = first?.error || syncRes.error || 'DDNS sync failed'
        return
      }
      showAdminToast(`${form.name}: ${first.comment || t('ddnsSyncSuccessToast')}`, 'success')
    } else {
      showAdminToast(`${form.name}: ${t('ddnsSavedToast')}`, 'success')
    }
    emit('saved')
  } finally {
    ddnsBusy.value = ''
  }
}

const submit = async () => {
  if (saving.value || !form.name.trim() || extraJsonInvalid.value) return
  if (badThrottle.value) {
    errorMsg.value = t('throttleRange')
    return
  }
  saving.value = true
  errorMsg.value = ''
  try {
    let parsedExtra = {}
    if (extraJsonText.value.trim()) {
      parsedExtra = JSON.parse(extraJsonText.value.trim())
    }
    const payload = {
      action: 'edit',
      id: form.id,
      name: form.name.trim(),
      server_group: form.server_group.trim() || 'Default',
      tags: form.tags,
      region: form.region.trim(),
      note: form.note,
      currency: form.currency,
      price: form.price,
      billing_cycle: normalizeBillingCycle(form.billing_cycle),
      expire_date: form.expire_date,
      traffic_limit: form.traffic_limit,
      traffic_calc_type: form.traffic_calc_type,
      reset_day: Number(form.reset_day) || 0,
      traffic_alert_percent: form.traffic_alert_percent,
      traffic_overage_action: hasTrafficLimit.value ? form.traffic_overage_action : 'none',
      traffic_throttle_kbps:
        hasTrafficLimit.value && form.traffic_overage_action === 'throttle' && String(form.traffic_throttle_kbps).trim() !== ''
          ? Math.max(1, Math.round(Number(form.traffic_throttle_kbps)))
          : null,
      collect_interval: Number(form.collect_interval) || 0,
      report_interval: Number(form.report_interval) || 60,
      connection_mode: form.connection_mode,
      wss_report_interval: Number(form.wss_report_interval) || 2,
      ping_mode: form.ping_mode,
      interface: form.interface.trim(),
      rx_correction: form.rx_correction,
      tx_correction: form.tx_correction,
      custom_ct: form.custom_ct.trim(),
      custom_cu: form.custom_cu.trim(),
      custom_cm: form.custom_cm.trim(),
      custom_bd: form.custom_bd.trim(),
      node_1: form.node_1.trim(),
      node_2: form.node_2.trim(),
      node_3: form.node_3.trim(),
      node_4: form.node_4.trim(),
      auto_renewal: form.auto_renewal ? 1 : 0,
      auto_update: form.auto_update ? 1 : 0,
      is_hidden: form.is_hidden ? 1 : 0,
      offline_notify_disabled: form.offline_notify_disabled ? 1 : 0,
      asset_meta: {
        ...form.asset_meta,
        extra: parsedExtra,
        replace_extra: true
      }
    }
    const res = await adminPost(payload, props.apiIndex)
    if (res.error) {
      errorMsg.value = res.error
      return
    }
    showAdminToast(`${form.name} ✓`, 'success')
    emit('saved')
    emit('close')
  } finally {
    saving.value = false
  }
}

const isVisible = computed(() => Boolean(props.open && props.server))
useStackedModalLayer(isVisible, () => emit('close'), {
  canClose: () => !saving.value
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open && server"
      role="dialog"
      aria-modal="true"
      class="fixed inset-0 z-[55] flex items-center justify-center bg-black/50 p-3 backdrop-blur-[3px] sm:p-4"
      @click.self="!saving && emit('close')"
    >
      <div class="flex max-h-[90vh] supports-[height:100dvh]:max-h-[90dvh] w-full max-w-3xl flex-col rounded-2xl border border-border bg-card shadow-2xl">
        <div class="flex shrink-0 items-center justify-between border-b border-border/70 px-5 py-3.5">
          <div class="min-w-0">
            <h3 class="truncate text-sm font-bold text-foreground">{{ t('editBtn') }} · {{ form.name || server.name }}</h3>
            <p class="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">{{ form.id }}</p>
          </div>
          <button
            type="button"
            :disabled="saving"
            :aria-label="t('close')"
            :title="t('close')"
            class="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
            @click="emit('close')"
          >
            <Icon icon="tabler:x" width="16" height="16" />
          </button>
        </div>

        <div class="flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs">
          <!-- Basic Identity -->
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label class="mb-1 block font-medium text-foreground">{{ t('serverNameLabel') }} *</label>
              <input v-model="form.name" type="text" class="h-9 w-full rounded-lg border border-input bg-background px-3 text-foreground focus:border-emerald-500 focus:outline-none">
            </div>
            <div>
              <label class="mb-1 block font-medium text-foreground">{{ t('serverGroupLabel') }}</label>
              <input v-model="form.server_group" type="text" class="h-9 w-full rounded-lg border border-input bg-background px-3 text-foreground focus:border-emerald-500 focus:outline-none">
            </div>
            <div>
              <label class="mb-1 block font-medium text-foreground">{{ t('serverTagsLabel') }}</label>
              <input v-model="form.tags" type="text" class="h-9 w-full rounded-lg border border-input bg-background px-3 text-foreground focus:border-emerald-500 focus:outline-none">
            </div>
            <div>
              <label class="mb-1 block font-medium text-foreground">{{ t('serverRegionLabel') }}</label>
              <input v-model.trim="form.region" type="text" placeholder="JP / US / HK" class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground focus:border-emerald-500 focus:outline-none">
            </div>
          </div>

          <div>
            <label class="mb-1 block font-medium text-foreground">{{ t('serverNoteLabel') }}</label>
            <textarea v-model="form.note" rows="2" class="w-full rounded-lg border border-input bg-background px-3 py-2 text-foreground focus:border-emerald-500 focus:outline-none" />
          </div>

          <!-- Billing -->
          <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div>
              <label class="mb-1 block font-medium text-foreground">{{ t('serverCurrencyLabel') }}</label>
              <select v-model="form.currency" class="cf-select h-9 w-full rounded-lg border border-input bg-background pl-2 text-foreground focus:border-emerald-500 focus:outline-none">
                <option v-for="c in CURRENCY_OPTIONS" :key="c.symbol" :value="c.symbol">{{ currencyLabel(c) }}</option>
              </select>
            </div>
            <div>
              <label class="mb-1 block font-medium text-foreground">{{ t('serverPriceLabel') }}</label>
              <input v-model="form.price" type="text" inputmode="decimal" placeholder="0.00" class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground focus:border-emerald-500 focus:outline-none">
            </div>
            <div>
              <label class="mb-1 block font-medium text-foreground">{{ t('serverBillingCycleLabel') }}</label>
              <select v-model="form.billing_cycle" class="cf-select h-9 w-full rounded-lg border border-input bg-background pl-2 text-foreground focus:border-emerald-500 focus:outline-none">
                <option v-for="b in BILLING_CYCLES" :key="b.value" :value="b.value">{{ cycleLabel(b) }}</option>
              </select>
            </div>
            <div>
              <label class="mb-1 block font-medium text-foreground">{{ t('serverExpireDateLabel') }}</label>
              <input v-model="form.expire_date" type="date" class="h-9 w-full rounded-lg border border-input bg-background px-2.5 text-foreground focus:border-emerald-500 focus:outline-none">
            </div>
          </div>

          <!-- Traffic -->
          <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div>
              <label class="mb-1 block font-medium text-foreground">{{ t('serverTrafficLimitLabel') }}</label>
              <input v-model="form.traffic_limit" type="number" min="0" step="1" class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground focus:border-emerald-500 focus:outline-none">
            </div>
            <LockedControlGuard class="col-span-full" :locked="!hasTrafficLimit" :reason="t('trafficNeeded')">
              <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div class="sm:col-span-2">
                  <label class="mb-1 block font-medium text-foreground">{{ t('serverTrafficCalcLabel') }}</label>
                  <SegmentedControl
                    v-model="form.traffic_calc_type"
                    size="sm"
                    :options="[
                      { value: 'total', label: 'Total' },
                      { value: 'ul', label: 'UL' },
                      { value: 'dl', label: 'DL' },
                      { value: 'max', label: 'Max' }
                    ]"
                  />
                </div>
                <div>
                  <label class="mb-1 block font-medium text-foreground">{{ t('serverResetDayLabel') }}</label>
                  <select v-model.number="form.reset_day" class="cf-select h-9 w-full rounded-lg border border-input bg-background pl-2 text-foreground focus:border-emerald-500 focus:outline-none">
                    <option :value="0">0</option>
                    <option v-for="d in 31" :key="d" :value="d">{{ d }}</option>
                  </select>
                </div>
                <div>
                  <label class="mb-1 block font-medium text-foreground">{{ t('serverTrafficAlertLabel') }}</label>
                  <input v-model="form.traffic_alert_percent" type="number" min="0" max="100" class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground focus:border-emerald-500 focus:outline-none">
                </div>
                <div class="col-span-2 sm:col-span-3">
                  <label class="mb-1 block font-medium text-foreground">{{ t('serverTrafficOverageLabel') }}</label>
                  <SegmentedControl v-model="form.traffic_overage_action" size="sm" :options="overageOptions" />
                  <div v-if="hasTrafficLimit && form.traffic_overage_action === 'throttle'" class="mt-2 flex flex-col gap-1.5 sm:flex-row sm:items-center">
                    <label class="shrink-0 text-[11px] font-medium text-muted-foreground">{{ t('serverTrafficThrottleKbpsLabel') }}</label>
                    <input
                      v-model="form.traffic_throttle_kbps"
                      type="number"
                      min="1"
                      max="10000000"
                      step="1"
                      :placeholder="t('serverTrafficThrottlePlaceholder')"
                      class="h-8 w-full max-w-[240px] rounded-lg border border-input bg-background px-2.5 font-mono text-foreground focus:border-emerald-500 focus:outline-none"
                    >
                  </div>
                  <p v-if="hasTrafficLimit && form.traffic_overage_action === 'throttle'" class="mt-1 text-[11px] text-amber-600 dark:text-amber-400">
                    {{ t(badThrottle ? 'throttleRange' : 'serverTrafficThrottleHint') }}
                  </p>
                  <p v-else-if="hasTrafficLimit && form.traffic_overage_action === 'shutdown'" class="mt-1 text-[11px] text-rose-600 dark:text-rose-400">
                    {{ t('serverTrafficShutdownHint') }}
                  </p>
                </div>
              </div>
            </LockedControlGuard>
          </div>

          <!-- Agent Intervals & Network (Segmented Pills instead of short dropdowns) -->
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label class="mb-1 block font-medium text-foreground">{{ t('serverCollectIntervalLabel') }}</label>
              <SegmentedControl
                v-model="form.collect_interval"
                size="sm"
                :options="[0, 1, 2, 5, 10].map(s => ({ value: s, label: s === 0 ? 'Auto' : `${s}s` }))"
              />
            </div>
            <div>
              <label class="mb-1 block font-medium text-foreground">{{ t('serverReportIntervalLabel') }}</label>
              <SegmentedControl
                v-model="form.report_interval"
                size="sm"
                :options="[30, 60, 120, 180].map(s => ({ value: s, label: `${s}s` }))"
              />
            </div>
            <div>
              <label class="mb-1 block font-medium text-foreground">{{ t('serverConnectionModeLabel') }}</label>
              <SegmentedControl
                v-model="form.connection_mode"
                size="sm"
                :options="[
                  { value: 'auto', label: 'Auto (WS)' },
                  { value: 'http', label: 'HTTP' }
                ]"
              />
            </div>
            <LockedControlGuard :locked="!!wssReason" :reason="wssReason"
              :href="form.connection_mode === 'http' ? '' : adminSettingUrl(apiIndex, 'display', 'display_wss')" :action-label="t('settingsWssEnabled')">
              <label class="mb-1 block font-medium text-foreground">{{ t('serverWssIntervalLabel') }}</label>
              <SegmentedControl
                v-model="form.wss_report_interval"
                size="sm"
                :options="[1, 2, 3, 4, 5].map(s => ({ value: s, label: `${s}s` }))"
              />
            </LockedControlGuard>
            <div>
              <label class="mb-1 block font-medium text-foreground">{{ t('serverPingModeLabel') }}</label>
              <SegmentedControl
                v-model="form.ping_mode"
                size="sm"
                :options="[
                  { value: 'tcp', label: 'TCP' },
                  { value: 'icmp', label: 'ICMP (root)' }
                ]"
              />
            </div>
            <div>
              <label class="mb-1 block font-medium text-foreground">{{ t('serverInterfaceLabel') }}</label>
              <input v-model.trim="form.interface" type="text" placeholder="eth0" class="h-8 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground focus:border-emerald-500 focus:outline-none">
            </div>
            <div>
              <label class="mb-1 block font-medium text-foreground">{{ t('serverRxCorrectionLabel') }}</label>
              <input v-model="form.rx_correction" type="number" min="0" step="0.1" class="h-8 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground focus:border-emerald-500 focus:outline-none">
            </div>
            <div>
              <label class="mb-1 block font-medium text-foreground">{{ t('serverTxCorrectionLabel') }}</label>
              <input v-model="form.tx_correction" type="number" min="0" step="0.1" class="h-8 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground focus:border-emerald-500 focus:outline-none">
            </div>
          </div>

          <!-- Ping Nodes Override -->
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div v-for="field in ['custom_ct', 'custom_cu', 'custom_cm', 'custom_bd', 'node_1', 'node_2', 'node_3', 'node_4']" :key="field">
              <label class="mb-1 block font-medium text-foreground">{{ settings[`${field}_name`] || field }}</label>
              <input v-model.trim="form[field]" type="text" :placeholder="settings[field] || 'host[:port]'" class="h-8 w-full rounded-lg border border-input bg-background px-3 font-mono text-xs text-foreground focus:border-emerald-500 focus:outline-none">
            </div>
          </div>

          <!-- Flags -->
          <div class="flex flex-wrap gap-4 rounded-xl border border-border/70 bg-muted/25 px-3.5 py-2.5">
            <label class="flex cursor-pointer items-center gap-2 text-foreground"><input v-model="form.auto_renewal" type="checkbox" class="accent-emerald-600"><span>{{ t('serverAutoRenewal') }}</span></label>
            <label class="flex cursor-pointer items-center gap-2 text-foreground"><input v-model="form.auto_update" type="checkbox" class="accent-emerald-600"><span>{{ t('serverAutoUpdate') }}</span></label>
            <label class="flex cursor-pointer items-center gap-2 text-foreground"><input v-model="form.is_hidden" type="checkbox" class="accent-emerald-600"><span>{{ t('serverHidden') }}</span></label>
            <label class="flex cursor-pointer items-center gap-2 text-foreground"><input v-model="form.offline_notify_disabled" type="checkbox" class="accent-emerald-600"><span>{{ t('serverDisableOfflineNotify') }}</span></label>
          </div>

          <!-- Collapsible Private CMDB Asset Meta -->
          <div class="rounded-xl border border-border/70 bg-muted/20">
            <button type="button" class="flex w-full items-center justify-between px-3.5 py-2.5 text-left font-semibold text-foreground" @click="assetOpen = !assetOpen">
              <span class="flex items-center gap-1.5">
                <Icon :icon="assetOpen ? 'tabler:chevron-down' : 'tabler:chevron-right'" width="15" height="15" />
                <span>{{ t('assetMetaTitle') }}</span>
              </span>
              <span class="text-[11px] font-normal text-muted-foreground">{{ t('assetMetaHint') }}</span>
            </button>
            <div v-if="assetOpen" class="space-y-3 border-t border-border/60 px-3.5 py-3">
              <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div><label class="mb-1 block text-muted-foreground">{{ t('assetMetaProvider') }}</label><input v-model.trim="form.asset_meta.provider" type="text" class="h-8 w-full rounded-lg border border-input bg-background px-2.5 text-foreground focus:border-emerald-500 focus:outline-none"></div>
                <div><label class="mb-1 block text-muted-foreground">{{ t('assetMetaInstanceId') }}</label><input v-model.trim="form.asset_meta.instance_id" type="text" class="h-8 w-full rounded-lg border border-input bg-background px-2.5 font-mono text-foreground focus:border-emerald-500 focus:outline-none"></div>
                <div><label class="mb-1 block text-muted-foreground">{{ t('assetMetaPurpose') }}</label><input v-model.trim="form.asset_meta.purpose" type="text" class="h-8 w-full rounded-lg border border-input bg-background px-2.5 text-foreground focus:border-emerald-500 focus:outline-none"></div>
              </div>
              <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div><label class="mb-1 block text-muted-foreground">{{ t('assetMetaSshAlias') }}</label><input v-model.trim="form.asset_meta.ssh_alias" type="text" class="h-8 w-full rounded-lg border border-input bg-background px-2.5 font-mono text-foreground focus:border-emerald-500 focus:outline-none"></div>
                <div><label class="mb-1 block text-muted-foreground">{{ t('assetMetaSshHost') }}</label><input v-model.trim="form.asset_meta.ssh_host" type="text" class="h-8 w-full rounded-lg border border-input bg-background px-2.5 font-mono text-foreground focus:border-emerald-500 focus:outline-none"></div>
                <div><label class="mb-1 block text-muted-foreground">{{ t('assetMetaSshPort') }}</label><input v-model.number="form.asset_meta.ssh_port" type="number" class="h-8 w-full rounded-lg border border-input bg-background px-2.5 font-mono text-foreground focus:border-emerald-500 focus:outline-none"></div>
                <div><label class="mb-1 block text-muted-foreground">{{ t('assetMetaSshUser') }}</label><input v-model.trim="form.asset_meta.ssh_user" type="text" class="h-8 w-full rounded-lg border border-input bg-background px-2.5 font-mono text-foreground focus:border-emerald-500 focus:outline-none"></div>
              </div>
              <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div><label class="mb-1 block text-muted-foreground">{{ t('assetMetaPanelUrl') }}</label><input v-model.trim="form.asset_meta.panel_url" type="url" class="h-8 w-full rounded-lg border border-input bg-background px-2.5 font-mono text-foreground focus:border-emerald-500 focus:outline-none"></div>
                <div><label class="mb-1 block text-muted-foreground">{{ t('assetMetaRenewalUrl') }}</label><input v-model.trim="form.asset_meta.renewal_url" type="url" class="h-8 w-full rounded-lg border border-input bg-background px-2.5 font-mono text-foreground focus:border-emerald-500 focus:outline-none"></div>
              </div>
              <div>
                <label class="mb-1 block text-muted-foreground">{{ t('assetMetaExtraJson') }}</label>
                <textarea v-model="extraJsonText" rows="2" placeholder='{"rack":"TYO-2"}' class="w-full rounded-lg border bg-background px-2.5 py-1.5 font-mono text-xs text-foreground focus:outline-none" :class="extraJsonInvalid ? 'border-rose-500' : 'border-input focus:border-emerald-500'" />
              </div>
            </div>
          </div>

          <DdnsDependencies :issue="issue" :server="server" :api-index="apiIndex" />
          <div class="rounded-xl border border-border/70 bg-muted/20">
            <button type="button" class="flex w-full items-center justify-between px-3.5 py-2.5 text-left font-semibold text-foreground" @click="ddnsOpen = !ddnsOpen">
              <span class="flex items-center gap-1.5">
                <Icon :icon="ddnsOpen ? 'tabler:chevron-down' : 'tabler:chevron-right'" width="15" height="15" />
                <span>{{ t('ddnsQuickTitle') }}</span>
              </span>
              <span class="font-mono text-[11px] font-normal text-muted-foreground">
                {{ ddnsDomainsList.length ? (ddnsDomainsList.length > 1 ? `${ddnsDomainsList[0]} +${ddnsDomainsList.length - 1}` : ddnsDomainsList[0]) : t('ddnsUnbound') }}
              </span>
            </button>
            <div v-if="ddnsOpen" class="space-y-3 border-t border-border/60 px-3.5 py-3">
              <div>
                <label class="mb-1 block font-medium text-foreground">{{ t('ddnsMultiDomainLabel') }}</label>
                <DdnsDomainTagInput ref="ddnsTagRef" v-model="ddnsForm.domain" @validation-error="msg => { errorMsg = msg }" />
              </div>
              <div class="flex flex-wrap items-center gap-4">
                <label class="flex cursor-pointer items-center gap-2 font-medium text-foreground"><input v-model="ddnsForm.recordA" type="checkbox" class="size-4 accent-emerald-600"><span>{{ t('ddnsRecordA') }}</span></label>
                <label class="flex cursor-pointer items-center gap-2 font-medium text-foreground"><input v-model="ddnsForm.recordAAAA" type="checkbox" class="size-4 accent-emerald-600"><span>{{ t('ddnsRecordAAAA') }}</span></label>
              </div>
              <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label class="mb-1 block text-muted-foreground">{{ t('ddnsTtlLabel') }}</label>
                  <LockedControlGuard :locked="ddnsForm.proxied" :reason="t('ddnsProxiedTtlLockReason')" :block="false">
                    <SegmentedControl
                      :model-value="ddnsForm.proxied ? 1 : ddnsForm.ttl"
                      :options="DDNS_TTL_OPTIONS"
                      :disabled="ddnsForm.proxied"
                      size="sm"
                      @update:model-value="v => { ddnsForm.ttl = Number(v) || 1 }"
                    />
                  </LockedControlGuard>
                </div>
                <div>
                  <label class="mb-1 block text-muted-foreground">{{ t('ddnsZoneOverrideLabel') }}</label>
                  <input v-model.trim="ddnsForm.zone_id" type="text" :placeholder="t('ddnsZoneOverridePlaceholder')" class="h-8 w-full rounded-lg border border-input bg-background px-2.5 font-mono text-foreground focus:border-emerald-500 focus:outline-none">
                </div>
              </div>
              <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div class="flex flex-wrap items-center gap-4">
                  <label class="flex cursor-pointer items-center gap-2 text-foreground"><input v-model="ddnsForm.enabled" type="checkbox" class="accent-emerald-600"><span>{{ t('ddnsEnabledLabel') }}</span></label>
                  <label class="flex cursor-pointer items-center gap-2 text-foreground"><input v-model="ddnsForm.proxied" type="checkbox" class="accent-emerald-600"><span>{{ t('ddnsProxyLabel') }}</span></label>
                </div>
                <div class="flex items-center gap-2">
                  <button type="button" :disabled="Boolean(ddnsBusy)" class="h-7 rounded-lg border border-border bg-card px-2.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50" @click="saveDdns({ syncAfter: false })">
                    {{ ddnsBusy === 'save' ? '...' : t('ddnsSaveOnly') }}
                  </button>
                  <LockedControlGuard :locked="!ddnsCanSync" :reason="syncReason" :block="false">
                    <button type="button" :disabled="Boolean(ddnsBusy) || !ddnsCanSync" class="h-7 rounded-lg border border-emerald-500/50 bg-emerald-500/10 px-2.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-500/20 disabled:opacity-50 dark:text-emerald-300" @click="saveDdns({ syncAfter: true })">
                      {{ ddnsBusy === 'sync' ? '...' : t('ddnsSaveAndSync') }}
                    </button>
                  </LockedControlGuard>
                </div>
              </div>
              <p class="text-[11px] text-muted-foreground">{{ t('ddnsIndependentSaveHint') }}</p>
            </div>
          </div>

          <p v-if="errorMsg" class="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-400">
            {{ errorMsg }}
          </p>
        </div>

        <div class="flex shrink-0 items-center justify-end gap-2 border-t border-border/70 px-5 py-3">
          <button type="button" class="h-8 rounded-lg border border-border bg-card px-3.5 text-xs font-medium text-foreground hover:bg-muted" @click="emit('close')">
            {{ t('cancelBtn') }}
          </button>
          <button
            type="button"
            :disabled="saving || !form.name.trim() || extraJsonInvalid"
            class="inline-flex h-8 items-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-slate-950"
            @click="submit"
          >
            <Icon v-if="saving" icon="tabler:loader-2" width="14" height="14" class="animate-spin" />
            <span>{{ t('saveBtn') }}</span>
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>
