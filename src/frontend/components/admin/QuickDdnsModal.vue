<script setup>
import CollapsibleSection from './CollapsibleSection.vue'
import { Icon } from '@iconify/vue'
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { showAdminToast } from '../../composables/useAdminSession.js'
import { useStackedModalLayer } from '../../composables/useStackedModalLayer.js'
import {
  adminPost,
  DDNS_TTL_OPTIONS,
  ddnsFlagsToRecordTypes,
  ddnsRecordTypesToFlags,
  matchesDdnsAddress,
  ddnsAddresses,
  parseDdnsDomains
} from '../../utils/adminApi.js'
import { t } from './i18n.js'
import DdnsDependencies from './DdnsDependencies.vue'
import { formatDateTime } from '../../utils/time.js'
import DdnsDomainTagInput from './DdnsDomainTagInput.vue'
import LockedControlGuard from './LockedControlGuard.vue'
import SegmentedControl from './SegmentedControl.vue'

const props = defineProps({
  ddnsLock: String,
  globalDdnsEnabled: Boolean,
  open: { type: Boolean, default: false },
  server: { type: Object, default: null },
  apiIndex: { type: Number, default: 0 },
  autoEnable: { type: Boolean, default: false }
})

const emit = defineEmits(['close', 'updated'])

const tagInputRef = ref(null)
const busy = ref('')
const errorMsg = ref('')

const form = reactive({
  enabled: false,
  domain: '',
  recordA: true,
  recordAAAA: true,
  proxied: false,
  ttl: 1,
  zone_id: ''
})

watch(
  () => [props.open, props.server, props.autoEnable],
  async ([isOpen, srv, forceEnable]) => {
    if (!isOpen || !srv) return
    errorMsg.value = ''
    const ddns = srv.ddns || {}
    const hasConfigured = Boolean(ddns.domain)
    const flags = ddnsRecordTypesToFlags(hasConfigured ? ddns.record_types : 'both')
    form.enabled = forceEnable ? true : Boolean(ddns.enabled)
    form.domain = ddns.domain || ''
    form.recordA = flags.a
    form.recordAAAA = flags.aaaa
    form.proxied = Boolean(ddns.proxied)
    form.ttl = Number(ddns.ttl) || 1
    form.zone_id = ddns.zone_id || ''
    await nextTick()
    if (!form.domain) tagInputRef.value?.focus()
  },
  { immediate: true }
)

const serverIp = computed(() => ddnsAddresses(props.server))
const boundDomains = computed(() => parseDdnsDomains(form.domain))
const issue = computed(() => props.globalDdnsEnabled ? props.ddnsLock : 'globalDdnsOff')
const syncReason = computed(() => {
  if (issue.value) return t(issue.value)
  if (!boundDomains.value.length) return t('ddnsDomainRequiredLockReason')
  const flags = { a: form.recordA, aaaa: form.recordAAAA }
  if (!flags.a && !flags.aaaa) return t('ddnsRecordTypeRequired')
  return matchesDdnsAddress(props.server, flags) ? '' : t('ddnsFamily')
})
const canSyncNow = computed(() => !syncReason.value)

const lastSyncText = computed(() => {
  const raw = props.server?.ddns?.last_synced_at
  if (!raw) return ''
  const formatted = formatDateTime(raw)
  return formatted === '--' ? '' : formatted
})

const saveDdns = async ({ syncNow = false } = {}) => {
  if (!props.server || busy.value) return
  if (tagInputRef.value && !tagInputRef.value.commitDraft()) return

  if (syncNow && syncReason.value) {
    errorMsg.value = syncReason.value
    return
  }
  const domains = parseDdnsDomains(form.domain)
  const recordTypes = ddnsFlagsToRecordTypes({ a: form.recordA, aaaa: form.recordAAAA })

  if (!recordTypes) {
    errorMsg.value = t('ddnsRecordTypeRequired')
    return
  }
  if ((form.enabled || syncNow) && domains.length === 0) {
    errorMsg.value = t('ddnsDomainRequiredLockReason')
    return
  }

  errorMsg.value = ''
  busy.value = syncNow ? 'sync' : 'save'
  try {
    const config = {
      enabled: form.enabled,
      domain: domains.join(','),
      domains,
      record_types: recordTypes,
      proxied: form.proxied,
      ttl: form.proxied ? 1 : (Number(form.ttl) || 1),
      zone_id: form.zone_id.trim()
    }
    const saveRes = await adminPost({ action: 'ddns_save', server_id: props.server.id, config }, props.apiIndex)

    if (saveRes.error) {
      errorMsg.value = saveRes.error
      return
    }

    if (syncNow) {
      const syncRes = await adminPost({
        action: 'ddns_sync',
        server_id: props.server.id,
        force: true
      }, props.apiIndex)
      if (syncRes.error || syncRes.data?.ok === false) {
        const detail = syncRes.data?.results?.[0]?.error || syncRes.error || t('ddnsError')
        errorMsg.value = detail
        emit('updated', config)
        return
      }
      const comment = syncRes.data?.results?.[0]?.comment || ''
      showAdminToast(comment ? `${t('ddnsSyncSuccessToast')} (${comment})` : t('ddnsSyncSuccessToast'), 'success')
    } else {
      showAdminToast(t('ddnsSavedToast'), 'success')
    }

    emit('updated', config)
    emit('close')
  } finally {
    busy.value = ''
  }
}

const isVisible = computed(() => Boolean(props.open && props.server))
useStackedModalLayer(isVisible, () => emit('close'), {
  canClose: () => !busy.value
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open && server"
      role="dialog"
      aria-modal="true"
      class="fixed inset-0 z-[55] flex items-center justify-center bg-black/50 p-4 backdrop-blur-[3px]"
      @click.self="!busy && emit('close')"
    >
      <div class="flex max-h-[94vh] supports-[height:100dvh]:max-h-[94dvh] w-full max-w-[540px] flex-col rounded-2xl border border-border bg-card shadow-2xl">
        <!-- Header -->
        <div class="flex items-start justify-between gap-3 border-b border-border/70 px-5 py-4">
          <div class="flex min-w-0 items-start gap-3">
            <span class="flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent text-emerald-600 dark:text-emerald-400">
              <Icon icon="tabler:world-cog" width="19" height="19" />
            </span>
            <div class="min-w-0">
              <h3 class="text-sm font-bold tracking-tight text-foreground">{{ t('ddnsQuickTitle') }}</h3>
              <p class="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                {{ server.name }}
                <template v-if="serverIp.ipv4"> · IPv4 {{ serverIp.ipv4 }}</template>
                <template v-if="serverIp.ipv6"> · IPv6 {{ serverIp.ipv6 }}</template>
              </p>
            </div>
          </div>
          <button
            type="button"
            :disabled="Boolean(busy)"
            :aria-label="t('close')"
            :title="t('close')"
            class="inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
            @click="emit('close')"
          >
            <Icon icon="tabler:x" width="16" height="16" />
          </button>
        </div>

        <!-- Body -->
        <div class="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs">
          <DdnsDependencies :issue="issue" :server="server" :api-index="apiIndex" />
          <!-- Master Enable Switch Bar -->
          <div class="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/25 bg-accent/70 px-3.5 py-3">
            <div>
              <div class="font-semibold text-foreground">{{ t('ddnsEnabledLabel') }}</div>
              <div class="mt-0.5 text-[11px] text-muted-foreground">{{ t('ddnsEnableSub') }}</div>
            </div>
            <button
              type="button"
              role="switch"
              :aria-checked="form.enabled"
              class="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors"
              :class="form.enabled ? 'bg-emerald-600 dark:bg-emerald-500' : 'bg-muted-foreground/30'"
              @click="form.enabled = !form.enabled"
            >
              <span
                class="inline-block size-3.5 rounded-full bg-white shadow-xs transition-transform"
                :class="form.enabled ? 'translate-x-4.5' : 'translate-x-1'"
              />
            </button>
          </div>

          <!-- Multi-FQDN Tag Input -->
          <div>
            <div class="mb-1.5 flex items-center justify-between gap-2">
              <label class="font-semibold text-foreground">{{ t('ddnsMultiDomainLabel') }}</label>
              <span
                v-if="boundDomains.length > 0"
                class="rounded-full border border-border bg-muted/60 px-2 py-0.5 text-[10.5px] font-medium text-muted-foreground tabular-nums"
              >
                {{ t('ddnsMultiDomainCount').replace('{n}', String(boundDomains.length)) }}
              </span>
            </div>
            <DdnsDomainTagInput
              ref="tagInputRef"
              v-model="form.domain"
              @validation-error="msg => { errorMsg = msg }"
            />
          </div>

          <!-- Record Types Checkboxes (Default BOTH Checked — No Dropdown!) -->
          <div>
            <label class="mb-1.5 block font-semibold text-foreground">{{ t('ddnsRecordTypesMultiLabel') }}</label>
            <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label
                class="flex cursor-pointer items-start gap-2.5 rounded-xl border px-3.5 py-2.5 transition-colors"
                :class="form.recordA
                  ? 'border-emerald-500/50 bg-emerald-500/10 text-foreground'
                  : 'border-border bg-background/60 text-muted-foreground hover:bg-muted/40'"
              >
                <input v-model="form.recordA" type="checkbox" class="mt-0.5 size-4 rounded accent-emerald-600">
                <span class="min-w-0">
                  <span class="block font-semibold text-foreground">{{ t('ddnsRecordA') }}</span>
                  <span class="mt-0.5 block truncate font-mono text-[10.5px] text-muted-foreground">
                    {{ serverIp.ipv4 || t('ddnsNoIpReported') }}
                  </span>
                </span>
              </label>

              <label
                class="flex cursor-pointer items-start gap-2.5 rounded-xl border px-3.5 py-2.5 transition-colors"
                :class="form.recordAAAA
                  ? 'border-emerald-500/50 bg-emerald-500/10 text-foreground'
                  : 'border-border bg-background/60 text-muted-foreground hover:bg-muted/40'"
              >
                <input v-model="form.recordAAAA" type="checkbox" class="mt-0.5 size-4 rounded accent-emerald-600">
                <span class="min-w-0">
                  <span class="block font-semibold text-foreground">{{ t('ddnsRecordAAAA') }}</span>
                  <span class="mt-0.5 block truncate font-mono text-[10.5px] text-muted-foreground">
                    {{ serverIp.ipv6 || t('ddnsNoIpReported') }}
                  </span>
                </span>
              </label>
            </div>
          </div>

          <!-- Proxy Checkbox + TTL Segmented Control (Locked when Proxied!) -->
          <div class="space-y-2.5 rounded-xl border border-border/70 bg-muted/20 p-3.5">
            <label class="flex cursor-pointer items-center gap-2 font-medium text-foreground">
              <input v-model="form.proxied" type="checkbox" class="size-4 rounded accent-emerald-600">
              <span>{{ t('ddnsProxyLabel') }}</span>
            </label>
          </div>
          <CollapsibleSection id="ddns_advanced" :title="t('ddnsAdvanced')"
            :subtitle="form.proxied ? t('ddnsProxiedTtlLockReason') : ''"
            :badge="form.zone_id || (!form.proxied && form.ttl !== 1) ? t('customized') : t('stateDefault')">
            <div class="flex flex-wrap items-center gap-2.5">
              <span class="font-medium text-muted-foreground">{{ t('ddnsTtlLabel') }}:</span>
              <LockedControlGuard
                :locked="form.proxied"
                :reason="t('ddnsProxiedTtlLockReason')"
                :block="false"
              >
                <SegmentedControl
                  :model-value="form.proxied ? 1 : form.ttl"
                  :options="DDNS_TTL_OPTIONS"
                  :disabled="form.proxied"
                  size="sm"
                  @update:model-value="v => { form.ttl = Number(v) || 1 }"
                />
              </LockedControlGuard>
            </div>

          <!-- Optional Zone Override -->
          <div>
            <label class="mb-1.5 block font-medium text-foreground">{{ t('ddnsZoneOverrideLabel') }}</label>
            <input
              v-model.trim="form.zone_id"
              type="text"
              :placeholder="t('ddnsZoneOverridePlaceholder')"
              class="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-foreground placeholder:font-sans placeholder:text-muted-foreground focus:border-emerald-500 focus:outline-none"
            >
          </div>
          </CollapsibleSection>
          <!-- Last Sync Strip -->
          <div
            v-if="lastSyncText || server.ddns?.last_error"
            class="flex items-start gap-2 rounded-xl border border-border/70 bg-muted/45 px-3 py-2 text-[11px]"
          >
            <span
              class="mt-1 size-1.5 shrink-0 rounded-full"
              :class="server.ddns?.last_error ? 'bg-rose-500' : 'bg-emerald-500'"
            />
            <div class="min-w-0 font-mono text-muted-foreground">
              <div v-if="lastSyncText">{{ t('ddnsLastSyncLabel') }}: {{ lastSyncText }}</div>
              <div v-if="server.ddns?.last_error" class="mt-0.5 text-rose-500">{{ server.ddns.last_error }}</div>
            </div>
          </div>

          <div v-if="errorMsg" class="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-rose-600 dark:text-rose-400">
            {{ errorMsg }}
          </div>
        </div>

        <p v-if="syncReason && !issue" class="px-5 py-1 text-xs text-amber-900 dark:text-amber-200">{{ syncReason }}</p>
        <!-- Footer -->
        <div class="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 px-5 py-3.5">
          <button
            type="button"
            class="h-8 rounded-lg px-3 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
            @click="emit('close')"
          >
            {{ t('cancelBtn') }}
          </button>

          <div class="flex items-center gap-2">
            <button
              type="button"
              :disabled="Boolean(busy)"
              class="h-8 rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
              @click="saveDdns({ syncNow: false })"
            >
              {{ busy === 'save' ? '...' : t('ddnsSaveOnly') }}
            </button>
            <LockedControlGuard
              :locked="!canSyncNow"
              :reason="syncReason" :visible-reason="false"
              :block="false"
            >
              <button
                type="button"
                :disabled="Boolean(busy) || !canSyncNow"
                class="inline-flex h-8 items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-slate-950 dark:hover:bg-emerald-400"
                @click="saveDdns({ syncNow: true })"
              >
                <Icon icon="tabler:refresh" width="14" height="14" :class="busy === 'sync' ? 'animate-spin' : ''" />
                <span>{{ t('ddnsSaveAndSync') }}</span>
              </button>
            </LockedControlGuard>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>
