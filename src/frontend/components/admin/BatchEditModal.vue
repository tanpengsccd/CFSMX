<script setup>
import StitchCheckbox from './StitchCheckbox.vue'
import CollapsibleSection from './CollapsibleSection.vue'
import { Icon } from '@iconify/vue'
import { computed, reactive, ref, watch } from 'vue'
import { showAdminToast } from '../../composables/useAdminSession.js'
import { adminPost, BILLING_CYCLES, CURRENCY_OPTIONS } from '../../utils/adminApi.js'
import { currentLang, t } from './i18n.js'
import LockedControlGuard from './LockedControlGuard.vue'
import { batchPatch, validThrottle, setBatchFlag } from './dependencies.js'
import { useStackedModalLayer } from '../../composables/useStackedModalLayer.js'
import SegmentedControl from './SegmentedControl.vue'
import SelectMenu from '../ui/SelectMenu.vue'

const CONNECTION_MODE_OPTIONS = [
  { value: 'auto', label: 'Auto (WS)' },
  { value: 'http', label: 'HTTP' }
]

const REPORT_INTERVAL_OPTIONS = [
  { value: 30, label: '30s' },
  { value: 60, label: '60s' },
  { value: 120, label: '120s' },
  { value: 180, label: '180s' }
]

const props = defineProps({
  open: { type: Boolean, default: false },
  servers: { type: Array, default: () => [] },
  apiIndex: { type: Number, default: 0 }
})

const emit = defineEmits(['close', 'saved'])

const saving = ref(false)
const errorMsg = ref('')

const enabled = reactive({
  server_group: false,
  tags: false,
  currency: false,
  billing_cycle: false,
  auto_renewal: false,
  auto_update: false,
  is_hidden: false,
  connection_mode: false,
  report_interval: false,
  traffic_overage_action: false
})

const values = reactive({
  server_group: 'Default',
  tags: '',
  currency: '$',
  billing_cycle: 'month',
  auto_renewal: false,
  auto_update: false,
  is_hidden: false,
  connection_mode: 'auto',
  report_interval: 60,
  traffic_overage_action: 'none',
  traffic_throttle_kbps: ''
})

const flags = { auto_renewal: 'serverAutoRenewal', auto_update: 'serverAutoUpdate', is_hidden: 'serverHidden' }
const choices = computed(() => [
  { value: 'keep', label: t('keep') }, { value: true, label: t('turnOn') }, { value: false, label: t('turnOff') }
])
const advancedCount = computed(() => ['currency', 'billing_cycle', 'traffic_overage_action'].filter(key => enabled[key]).length)
const overageOptions = computed(() => [
  { value: 'none', label: t('serverTrafficOverageNone') },
  { value: 'throttle', label: t('serverTrafficOverageThrottle') },
  { value: 'shutdown', label: t('serverTrafficOverageShutdown') }
])

watch(() => values.traffic_overage_action, (next) => {
  if (next !== 'throttle') values.traffic_throttle_kbps = ''
})

watch(() => props.open, (isOpen) => {
  if (!isOpen) return
  errorMsg.value = ''
  for (const k of Object.keys(enabled)) enabled[k] = false
})

useStackedModalLayer(computed(() => props.open), () => emit('close'), { canClose: () => !saving.value })
const badThrottle = computed(() => enabled.traffic_overage_action && values.traffic_overage_action === 'throttle' &&
  !validThrottle(values.traffic_throttle_kbps))
const saveLock = computed(() => badThrottle.value ? t('throttleRange')
  : !Object.values(enabled).some(Boolean) ? t('batchSelect') : '')
const submit = async () => {
  if (saveLock.value || !props.servers.length || saving.value) return
  const site = props.apiIndex
  const targets = [...props.servers]
  if (targets.some(s => !s._adminHydrated || s.apiIndex !== site || s._key !== `${site}:${s.id}`)) return
  saving.value = true
  errorMsg.value = ''
  try {
    const patch = batchPatch(enabled, values)
    const res = await adminPost({
      action: 'batch_edit', ids: targets.map(server => server.id), fields: Object.keys(patch), patch
    }, site)
    if (site !== props.apiIndex || !props.open) return
    const count = Number(res.data?.updated_count || 0)
    if (count) emit('saved')
    if (res.error || !res.data?.success || count !== targets.length) {
      const first = res.data?.results?.find(row => !row.ok)
      errorMsg.value = [count + '/' + targets.length, first?.error || res.message || res.error || t('loadError')].join(' · ')
      return
    }
    showAdminToast(count + '/' + targets.length, 'success')
    emit('close')
  } catch (e) {
    errorMsg.value = e?.message || 'Batch edit failed'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <Teleport to="body">
    <div v-if="open" role="dialog" aria-modal="true" class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[3px]" @click.self="!saving && emit('close')">
      <div class="flex max-h-[94dvh] w-full max-w-lg flex-col rounded-2xl border border-border bg-card shadow-2xl">
        <div class="flex items-center justify-between border-b border-border/70 px-5 py-3.5">
          <div>
            <h3 class="text-sm font-bold text-foreground">{{ t('batchEditTitle') }} ({{ servers.length }})</h3>
            <p class="mt-0.5 text-xs text-muted-foreground">{{ t('batchEditTip') }}</p>
          </div>
          <button type="button" class="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted" @click="!saving && emit('close')">
            <Icon icon="tabler:x" width="16" height="16" />
          </button>
        </div>

        <div class="max-h-[68vh] supports-[height:100dvh]:max-h-[68dvh] space-y-3 overflow-y-auto px-5 py-4 text-xs">
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div class="rounded-xl border border-border/70 p-3">
              <label class="mb-1.5 flex cursor-pointer items-center gap-2 font-medium text-foreground">
                <StitchCheckbox v-model="enabled.server_group" />
                <span>{{ t('serverGroupLabel') }}</span>
              </label>
              <LockedControlGuard :locked="!enabled.server_group" :reason="t('batchEnable')" :visible-reason="false">
                <input v-model="values.server_group" type="text" class="h-8 w-full rounded-lg border border-input bg-background px-2.5 text-foreground">
              </LockedControlGuard>
            </div>

            <div class="rounded-xl border border-border/70 p-3">
              <label class="mb-1.5 flex cursor-pointer items-center gap-2 font-medium text-foreground">
                <StitchCheckbox v-model="enabled.tags" />
                <span>{{ t('serverTagsLabel') }}</span>
              </label>
              <LockedControlGuard :locked="!enabled.tags" :reason="t('batchEnable')" :visible-reason="false">
                <input v-model="values.tags" type="text" class="h-8 w-full rounded-lg border border-input bg-background px-2.5 text-foreground">
              </LockedControlGuard>
            </div>

            <div class="rounded-xl border border-border/70 p-3">
              <label class="mb-1.5 flex cursor-pointer items-center gap-2 font-medium text-foreground">
                <StitchCheckbox v-model="enabled.connection_mode" />
                <span>{{ t('serverConnectionModeLabel') }}</span>
              </label>
              <LockedControlGuard :locked="!enabled.connection_mode" :reason="t('batchEnable')" :visible-reason="false">
                <SegmentedControl v-model="values.connection_mode" :options="CONNECTION_MODE_OPTIONS" size="sm" />
              </LockedControlGuard>
            </div>

            <div class="rounded-xl border border-border/70 p-3">
              <label class="mb-1.5 flex cursor-pointer items-center gap-2 font-medium text-foreground">
                <StitchCheckbox v-model="enabled.report_interval" />
                <span>{{ t('serverReportIntervalLabel') }}</span>
              </label>
              <LockedControlGuard :locked="!enabled.report_interval" :reason="t('batchEnable')" :visible-reason="false">
                <SegmentedControl v-model="values.report_interval" :options="REPORT_INTERVAL_OPTIONS" size="sm" />
              </LockedControlGuard>
            </div>

          </div>
          <div class="divide-y divide-border">
            <div v-for="(label, key) in flags" :key="key" class="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>{{ t(label) }}</span>
              <SegmentedControl :model-value="enabled[key] ? values[key] : 'keep'" :aria-label="t(label)" :options="choices"
                @update:model-value="choice => setBatchFlag(enabled, values, key, choice)" />
            </div>
          </div>
          <CollapsibleSection id="batch_advanced" :title="t('batchAdvanced')" :badge="advancedCount ? t('customized') + ' · ' + advancedCount : t('keep')">
            <div class="rounded-xl border border-border/70 p-3">
              <label class="mb-1.5 flex cursor-pointer items-center gap-2 font-medium text-foreground">
                <StitchCheckbox v-model="enabled.currency" />
                <span>{{ t('serverCurrencyLabel') }}</span>
              </label>
              <LockedControlGuard :locked="!enabled.currency" :reason="t('batchEnable')" :visible-reason="false">
                <SelectMenu
                  v-model="values.currency"
                  full-width
                  size="sm"
                  :disabled="!enabled.currency"
                  :aria-label="t('serverCurrencyLabel')"
                  :options="CURRENCY_OPTIONS.map(c => ({ value: c.symbol, label: `${c.symbol} ${currentLang === 'zh' ? c.nameZh : c.nameEn}` }))"
                />
              </LockedControlGuard>
            </div>

            <div class="rounded-xl border border-border/70 p-3">
              <label class="mb-1.5 flex cursor-pointer items-center gap-2 font-medium text-foreground">
                <StitchCheckbox v-model="enabled.billing_cycle" />
                <span>{{ t('serverBillingCycleLabel') }}</span>
              </label>
              <LockedControlGuard :locked="!enabled.billing_cycle" :reason="t('batchEnable')" :visible-reason="false">
                <SelectMenu
                  v-model="values.billing_cycle"
                  full-width
                  size="sm"
                  :disabled="!enabled.billing_cycle"
                  :aria-label="t('serverBillingCycleLabel')"
                  :options="BILLING_CYCLES.map(b => ({ value: b.value, label: currentLang === 'zh' ? b.labelZh : b.labelEn }))"
                />
              </LockedControlGuard>
            </div>

            <div class="rounded-xl border border-border/70 p-3 sm:col-span-2">
              <label class="mb-1.5 flex cursor-pointer items-center gap-2 font-medium text-foreground">
                <StitchCheckbox v-model="enabled.traffic_overage_action" />
                <span>{{ t('serverTrafficOverageLabel') }}</span>
              </label>
              <LockedControlGuard :locked="!enabled.traffic_overage_action" :reason="t('batchEnable')" :visible-reason="false">
                <SegmentedControl v-model="values.traffic_overage_action" :options="overageOptions" size="sm" />
              </LockedControlGuard>
              <p v-if="badThrottle" role="alert" class="mt-2 text-amber-900 dark:text-amber-200">{{ t('throttleRange') }}</p>
              <div v-if="enabled.traffic_overage_action && values.traffic_overage_action === 'throttle'" class="mt-2 flex items-center gap-2">
                <label for="batch-throttle" class="shrink-0 text-muted-foreground">{{ t('batchThrottleRequired') }}</label>
                <input
                  id="batch-throttle" required
                  v-model="values.traffic_throttle_kbps"
                  type="number"
                  min="1"
                  max="10000000"
                  step="1"
                  :placeholder="t('serverTrafficThrottlePlaceholder')"
                  class="h-8 w-full max-w-[220px] rounded-lg border border-input bg-background px-2.5 font-mono text-foreground"
                >
              </div>
            </div>
          </CollapsibleSection>

          <p v-if="errorMsg" class="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-rose-500">{{ errorMsg }}</p>
        </div>

        <div class="flex justify-end gap-2 border-t border-border/70 px-5 py-3">
          <button type="button" class="h-8 rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground hover:bg-muted" @click="!saving && emit('close')">{{ t('cancelBtn') }}</button>
          <LockedControlGuard :block="false" :locked="!!saveLock" :reason="saveLock">
          <button type="button" :disabled="saving" class="h-8 rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-slate-950" @click="submit">
            {{ saving ? '...' : t('saveBtn') }}
          </button>
          </LockedControlGuard>
        </div>
      </div>
    </div>
  </Teleport>
</template>
