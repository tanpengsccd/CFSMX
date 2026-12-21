<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { adminPost } from '../../utils/adminApi.js'
import { currentLang, t } from './i18n.js'
import { shieldPresets } from './securitySettings.js'
import SegmentedControl from './SegmentedControl.vue'
import CollapsibleSection from './CollapsibleSection.vue'
import LockedControlGuard from './LockedControlGuard.vue'
import FieldHelpTip from './FieldHelpTip.vue'
import { jumpToSetting } from './settingFocus.js'
import DangerConfirmModal from './DangerConfirmModal.vue'
const confirmDialog = ref(null)

const props = defineProps({ form: Object, isPublic: Boolean, apiIndex: Number, panel: String })
const permanent = computed(() => props.form.surge_shield_mode === 'always_static')
const zh = computed(() => currentLang.value === 'zh')
const modes = computed(() => [
  { value: 'auto', label: zh.value ? '自动熔断' : 'Auto' },
  { value: 'always_static', label: zh.value ? '永久游客静态' : 'Always static' },
  { value: 'off', label: zh.value ? '关闭' : 'Off' }
])
const thresholds = computed(() => [
  ['surge_shield_req_10s', zh.value ? '单实例游客请求 / 10 秒' : 'Guest requests per isolate / 10s'],
  ['surge_shield_ws_concurrent', zh.value ? '游客 WS 并发' : 'Concurrent guest WS'],
  ['surge_shield_ws_connect_10s', zh.value ? '游客 WS 建连 / 10 秒' : 'Guest connections / 10s'],
  ['surge_shield_cooldown_sec', zh.value ? '自动冷却（秒）' : 'Cooldown (s)'],
  ['surge_shield_snapshot_ttl_sec', zh.value ? '快照周期（秒）' : 'Snapshot interval (s)']
])
const presets = computed(() => Object.keys(shieldPresets).map(value => ({ value, label: t(value) })))
const sensitivity = computed({
  get: () => Object.keys(shieldPresets).find(name =>
    thresholds.value.every(([key], i) => props.form[key] === shieldPresets[name][i])) || '',
  set: name => thresholds.value.forEach(([key], i) => { props.form[key] = shieldPresets[name][i] })
})
const reasons = {
  request_burst: '请求突增', ws_concurrent: '并发超限', ws_connect_burst: '建连突增',
  manual: '手动开启', always_static: '永久游客静态'
}
const status = ref(null)
const stats = computed(() => [
  [zh.value ? '管理员 WS' : 'Admin WS', status.value.adminWs],
  [zh.value ? '游客 WS' : 'Guest WS', status.value.guestWs],
  [zh.value ? '游客建连 / 10 秒' : 'Connects / 10s', status.value.connects10s],
  [zh.value ? '游客 WS 拦截' : 'Blocked WS', status.value.degradedRequests],
  [zh.value ? '单实例请求 / 10 秒' : 'Isolate GET / 10s', status.value.isolateRequests10s],
  [zh.value ? '单实例降级' : 'Isolate degraded', status.value.isolateDegradedRequests]
])
const card = ref(null)
const error = ref('')
const overriding = ref(false)
let observer
let inView = false
let disposed = false
let timer
let seq = 0
const visible = () => inView && !document.hidden && !disposed

async function refresh(override) {
  clearTimeout(timer)
  const request = ++seq
  overriding.value = Boolean(override)
  const payload = override ? { action: 'surge_shield_override', ...override } : { action: 'surge_shield_status' }
  const res = await adminPost(payload, props.apiIndex)
  if (disposed || request !== seq) return
  overriding.value = false
  if (res.data?.success && typeof res.data.active === 'boolean') {
    status.value = res.data
    error.value = ''
  } else {
    error.value = res.message || res.data?.message || res.error || res.data?.error || 'shield_unavailable'
  }
  if (visible()) timer = setTimeout(() => refresh(), 10000)
}

async function override(minutes) {
  if (permanent.value) return
  const message = minutes
    ? (zh.value ? `强制开启静态保护 ${minutes} 分钟？` : `Force static mode for ${minutes} minutes?`)
    : (zh.value ? '立即解除当前熔断？永久静态策略仍然生效。' : 'Release the override? Always-static mode stays in effect.')
  if (!overriding.value && await confirmDialog.value.confirm(t(minutes ? 'forceStatic' : 'releaseStatic'), props.panel, message)) {
    refresh(minutes ? { command: 'force', minutes } : { command: 'release' })
  }
}
function sync() {
  clearTimeout(timer)
  if (visible() && !overriding.value) refresh()
}
onMounted(() => {
  document.addEventListener('visibilitychange', sync)
  observer = new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting
    sync()
  })
  observer.observe(card.value)
})
onBeforeUnmount(() => {
  disposed = true
  observer?.disconnect()
  document.removeEventListener('visibilitychange', sync)
  clearTimeout(timer)
})
</script>

<template>
  <CollapsibleSection id="sec_surge" default-open icon="tabler:activity-heartbeat" :title="t('surgeTitle')" :subtitle="t('surgeSub')"
    :badge="modes.find(item => item.value === form.surge_shield_mode)?.label" :tone="form.surge_shield_mode === 'off' ? 'neutral' : 'on'">
    <p v-if="!isPublic" class="notice">{{ t('privateShield') }}</p>
    <div data-setting-id="surge_shield_mode" class="flex flex-wrap items-center gap-1">
    <SegmentedControl v-model="form.surge_shield_mode" :options="modes" aria-label="Surge Shield" />
      <FieldHelpTip :text="t('helpSurge')" />
    </div>
    <div ref="card" class="space-y-3 rounded-xl border border-border p-3 tabular-nums sm:p-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <strong>{{ zh ? '实时护盾状态' : 'Live shield status' }}</strong>
        <span v-if="status" :class="status.active ? 'notice' : 'signal'">
          {{ status.active ? (zh ? '静态保护' : 'Static') : (zh ? '实时推送' : 'Live') }}
          <template v-if="status.active">
            · {{ (zh && reasons[status.reason]) || status.reason }}
            <template v-if="status.reason !== 'always_static' && status.mode !== 'always_static'">
              · {{ zh ? '剩余' : 'Remaining' }} {{ status.retryAfterSec }}s
            </template>
          </template>
        </span>
      </div>
      <p v-if="error" role="alert" class="notice">{{ error }} · {{ zh ? '状态可能已过期' : 'Status may be stale' }}</p>
      <dl v-if="status" class="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <div v-for="[label, value] in stats" :key="label">
          <dt class="hint">{{ label }}</dt><dd class="mt-0.5 text-lg font-semibold">{{ value ?? '—' }}</dd>
        </div>
      </dl>
      <p class="hint">{{ zh ? '可见时每 10 秒更新。临时操作立即生效，不改变保存的模式。' : 'Refreshes every 10s while visible. Overrides take effect immediately and preserve saved mode.' }}</p>
      <LockedControlGuard :locked="permanent" :reason="t('staticOnly')">
      <div class="grid grid-cols-2 items-center gap-2 border-t border-border pt-3 sm:flex sm:flex-wrap">
        <button type="button" class="action" :disabled="overriding" @click="override(30)">{{ t('temporaryStatic') }}</button>
        <button type="button" class="action" :disabled="overriding" @click="override(0)">{{ zh ? '立即解除' : 'Release now' }}</button>
      </div>
      </LockedControlGuard>
    </div>
    <div v-if="permanent">
      <p class="mb-2">{{ thresholds[4][1] }} <FieldHelpTip :text="t('help_surge_shield_snapshot_ttl_sec')" /></p>
      <SegmentedControl v-model="form.surge_shield_snapshot_ttl_sec" :aria-label="thresholds[4][1]"
        :options="['30','45','60'].map(value => ({ value, label: value + 's' }))" />
    </div>
    <LockedControlGuard v-else :locked="form.surge_shield_mode === 'off'" :reason="t('needSurge')"
      :action-label="t('goSurge')" :action="() => jumpToSetting('surge_shield_mode')">
      <p class="mb-2">{{ t('sensitivity') }}</p>
      <SegmentedControl v-model="sensitivity" :aria-label="t('sensitivity')" :options="presets" />
    </LockedControlGuard>
    <CollapsibleSection id="surge_thresholds" :title="t('thresholds')" :subtitle="t('thresholdsSub')"
      :badge="permanent ? form.surge_shield_snapshot_ttl_sec + 's' : t(sensitivity || 'customized')">
      <dl class="divide-y divide-border">
        <div v-for="[key, label] in permanent ? thresholds.slice(4) : thresholds" :key="key" class="flex justify-between gap-2 py-2">
          <dt>{{ label }} <FieldHelpTip :text="t('help_' + key)" /></dt>
          <dd class="tabular-nums">{{ form[key] }}</dd>
        </div>
      </dl>
    </CollapsibleSection>
  </CollapsibleSection>
  <DangerConfirmModal ref="confirmDialog" />
</template>
