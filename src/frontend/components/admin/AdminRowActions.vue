<script setup>
import { computed } from 'vue'
import { t } from './i18n.js'
import DdnsDependencies from './DdnsDependencies.vue'
import { matchesDdnsAddress } from '../../utils/adminApi.js'

const props = defineProps({ compact: Boolean, server: { type: Object, required: true }, busy: Boolean, ddnsLock: String, globalDdnsEnabled: Boolean })
const emit = defineEmits(['action'])
const protocol = computed(() => ({ ...props.server, ...props.server.protocol_status }))
const fields = computed(() => [
  [t('modeConfigured'), protocol.value.configured_mode ?? props.server.connection_mode],
  [t('modeEffective'), protocol.value.effective_mode],
  [t('modeObserved'), protocol.value.observed_protocol],
  [t('fallbackReason'), protocol.value.last_fallback_reason],
  [t('assetMetaProvider'), props.server.asset_meta?.provider],
  [t('assetMetaInstanceId'), props.server.asset_meta?.instance_id],
  [t('assetMetaPurpose'), props.server.asset_meta?.purpose],
  [t('serverNoteLabel'), props.server.note],
  [t('serverAutoRenewal'), props.server.auto_renewal == null ? null : t(Number(props.server.auto_renewal) ? 'switchOn' : 'switchOff')]
].filter(([, value]) => value != null && value !== ''))
</script>

<template>
  <div class="space-y-2 border-t border-border pt-2">
    <dl class="grid gap-1 sm:grid-cols-2">
      <div v-for="[label, value] in fields" :key="label" class="flex gap-2">
        <dt class="shrink-0 text-muted-foreground">{{ label }}</dt>
        <dd class="wrap-anywhere">{{ value }}</dd>
      </div>
    </dl>
    <p class="wrap-anywhere">
      DDNS · {{ server.ddns?.domain || t('ddnsUnbound') }}
      {{ server.ddns?.last_error || (server.ddns?.ip_drifted ? t('ddnsDrifted') : t(server.ddns?.enabled ? 'switchOn' : 'switchOff')) }}
    </p>
    <DdnsDependencies :issue="ddnsLock" :server="server" :api-index="server.apiIndex" />
    <div v-if="compact" class="flex flex-wrap gap-1">
      <button type="button" @click="emit('action', 'edit-server')">{{ t('editNode') }}</button>
      <button type="button" @click="emit('action', 'copy-cmd')">{{ t('copyCmdTitle') }}</button>
      <button type="button" @click="emit('action', 'edit-ddns')">DDNS</button>
      <button type="button" role="switch" :aria-checked="!!server.ddns?.enabled" :disabled="busy"
        @click="emit('action', ddnsLock && !server.ddns?.enabled ? 'edit-ddns' : 'toggle-ddns')">DDNS · {{ t(server.ddns?.enabled ? 'switchOff' : 'switchOn') }}</button>
      <button v-if="globalDdnsEnabled && !ddnsLock && server.ddns?.domain && matchesDdnsAddress(server)" type="button" :disabled="busy" @click="emit('action', 'sync-ddns')">{{ t('ddnsSyncNow') }}</button>
    </div>
    <details v-if="compact" class="border-t border-border pt-2 text-rose-700 dark:text-rose-300">
      <summary class="cursor-pointer py-3">{{ t('dangerArea') }}</summary>
      <button type="button" @click="emit('action', 'delete-server')">{{ t('deleteBtn') }}</button>
    </details>
  </div>
</template>
