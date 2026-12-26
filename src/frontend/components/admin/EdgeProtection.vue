<script setup>
import { Icon } from '@iconify/vue'
import { currentLang, t } from './i18n.js'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { showAdminToast } from '../../composables/useAdminSession.js'
import { adminPost } from '../../utils/adminApi.js'
import CollapsibleSection from './CollapsibleSection.vue'
import LockedControlGuard from './LockedControlGuard.vue'
import { jumpToSetting } from './settingFocus.js'
import DangerConfirmModal from './DangerConfirmModal.vue'

const props = defineProps({ staticMode: Boolean, form: Object, apiIndex: Number, panel: String, dirty: Boolean, saving: Boolean,
  routeGate: Object, visitors: { type: Array, default: () => [] }, legacy: Boolean, checking: Boolean })
const zh = computed(() => currentLang.value === 'zh')
const result = ref(null)
const action = ref('')
const busy = ref(false)
const script = ref('cf-server-monitor')
const isRoute = name => ['cf_ingest_route_provision', 'cf_visitor_route_provision'].includes(name)
const routeResult = computed(() => isRoute(action.value))
const manual = computed(() => result.value?.manual || [
  `DNS · Proxied AAAA ${props.form.agent_report_host} → 100::`,
  `Workers Route · ${props.form.agent_report_host}/* → ${script.value}`
])
let disposed = false
onBeforeUnmount(() => { disposed = true })
let revision = 0
watch([() => props.dirty, () => props.checking, () => props.routeGate.locked, script], () => {
  revision++
  result.value = null
  action.value = ''
})
const run = async (name) => {
  const version = revision
  const route = isRoute(name)
  if (busy.value || props.saving || props.dirty || props.checking) return
  if (!route || props.legacy || props.routeGate.locked) return
  const payload = { action: name }
  if (route) {
    const visitor = name === 'cf_visitor_route_provision'
    const hosts = visitor ? props.visitors : [props.form.agent_report_host].filter(Boolean)
    if (!hosts.length || !/^[a-zA-Z0-9_-]{1,63}$/.test(script.value)) {
      showAdminToast(t('invalidRoute'), 'error')
      return
    }
    const routes = hosts.map(host => host + '/* → ' + script.value).join('\n')
    if (!await confirmDialog.value.confirm(t(visitor ? 'visitorRoute' : 'buildRoute'), routes, t('helpRoute'), '', '', { undoable: false })) return
    payload.script = script.value
    if (visitor) payload.hosts = hosts
  }
  if (disposed || version !== revision) return
  action.value = name
  busy.value = true
  result.value = null
  try {
    const res = await adminPost(payload, props.apiIndex, { timeoutMs: 60000 })
    if (disposed || props.dirty || version !== revision) return
    result.value = res.data || { success: false, error: res.message || res.error || 'Invalid response' }
  } finally {
    busy.value = false
  }
}
const confirmDialog = ref(null)
const lock = computed(() => props.dirty ? t('need_save') : props.legacy ? t('legacyHint') : props.checking ? t('checking') : '')
</script>

<template>
  <CollapsibleSection id="cf_ingest_route" v-bind="routeGate" icon="tabler:route" :title="t('routeTitle')" :subtitle="t('routeSub')"
    :badge="t('routeCount', { n: visitors.length + Number(!!form.agent_report_host) })">
    <template v-if="!form.agent_report_host && !visitors.length" #unlock>
      <button type="button" class="action" @click="jumpToSetting('visitor_only_hosts', 'cloudflare')">{{ t('visitorHosts') }} <Icon aria-hidden="true" icon="tabler:arrow-up-right" width="13" class="shrink-0" /></button>
    </template>
    <label class="block">{{ t('workerScript') }}<input v-model.trim="script" class="setting-input" :disabled="busy" maxlength="63" autocomplete="off"></label>
    <p class="hint">{{ t('helpRoute') }}</p>
    <LockedControlGuard :locked="!!lock" :reason="lock">
      <div class="space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <p>{{ t('reportHost') }} · {{ form.agent_report_host || '—' }}</p>
          <button v-if="form.agent_report_host" type="button" class="action" :disabled="busy" @click="run('cf_ingest_route_provision')">{{ t('buildRoute') }}</button>
          <button v-else type="button" class="action" @click="jumpToSetting('agent_report_host', 'cloudflare')">{{ t('goHost') }} <Icon aria-hidden="true" icon="tabler:arrow-up-right" width="13" class="shrink-0" /></button>
        </div>
        <div data-setting-id="cf_visitor_route" class="flex flex-wrap items-center justify-between gap-2">
          <p>{{ t('visitorHosts') }} · {{ visitors.join(', ') || '—' }}</p>
          <p v-if="staticMode" class="hint">{{ t('svManaged') }}</p>
          <button v-else-if="visitors.length"  type="button" class="action" :disabled="busy" @click="run('cf_visitor_route_provision')">{{ t('visitorRoute') }}</button>
          <button v-else type="button" class="action" @click="jumpToSetting('visitor_only_hosts', 'cloudflare')">{{ t('visitorHosts') }} <Icon aria-hidden="true" icon="tabler:arrow-up-right" width="13" class="shrink-0" /></button>
        </div>
      </div>
    </LockedControlGuard>
    <p v-if="busy && routeResult" role="status">{{ t('loading') }}</p>
    <div v-if="result && routeResult" class="space-y-3 border-t border-border pt-4 wrap-anywhere" aria-live="polite">
      <p :class="result.success ? 'signal' : 'notice'">
        {{ result.zoneName || panel }} · {{ result.success ? (zh ? '已完成' : 'Complete') : result.error }}
        {{ result.message }} {{ result.permission }}
      </p>
      <div v-if="action === 'cf_visitor_route_provision'" class="space-y-2">
        <p v-for="entry in result.results" :key="entry.host" :class="entry.ok ? 'signal' : 'notice'">
          {{ entry.host }} · {{ entry.zoneName }} · DNS {{ entry.dnsAction }} · Route {{ entry.routeAction }}
          {{ entry.error }} {{ entry.message }}
        </p>
        <p v-for="warning in result.warnings" :key="warning" class="notice">{{ warning }}</p>
      </div>
      <p v-else>DNS · {{ result.dns || '—' }}　Workers Route · {{ result.route || '—' }}</p>
      <ol v-if="!result.success && action === 'cf_ingest_route_provision'" class="guide list-inside list-decimal">
        <li v-for="step in manual" :key="step">{{ step }}</li>
      </ol>
    </div>
  </CollapsibleSection>
  <DangerConfirmModal ref="confirmDialog" />
</template>
