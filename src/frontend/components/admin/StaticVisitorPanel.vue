<script setup>
import { Icon } from '@iconify/vue'
import CollapsibleSection from './CollapsibleSection.vue'
import StitchCheckbox from './StitchCheckbox.vue'
import Switch from './Switch.vue'
import { computed, ref, watch } from 'vue'
import StorageMeter from './StorageMeter.vue'
import { adminPost } from '../../utils/adminApi.js'
import SegmentedControl from './SegmentedControl.vue'
import { showAdminToast } from '../../composables/useAdminSession.js'
import { estimateQuota } from '../../../shared/quotaEstimator.js'
import { STATIC_BASELINE_SERVER_COUNT } from '../../../shared/staticVisitor.js'
import { currentLang, t } from './i18n.js'
import { jumpToSetting } from './settingFocus.js'
import { activationLink, staticError, syncAssets, validBucket } from './staticVisitor.js'
import LockedControlGuard from './LockedControlGuard.vue'
import DangerConfirmModal from './DangerConfirmModal.vue'
import SelectMenu from '../ui/SelectMenu.vue'

const props = defineProps({
  config: Object,
  info: Object,
  bound: Boolean,
  refreshBinding: Function,
  form: Object,
  report: Object,
  apiIndex: Number,
  dirty: Boolean,
  serverCount: Number, locked: Boolean,
  checking: Boolean,
  failure: String
})
const emit = defineEmits(['wizard', 'check', 'mode'])
const c = props.config
const status = computed(() => props.info.status || {})
const bucketInvalid = computed(() => !validBucket(c.static_visitor_r2_bucket))
const preview = ref(null)
const problem = ref(null)
const busy = ref('')
const completed = ref('')
const force = ref(false)
const progress = ref(null)
const modal = ref(null)
const restore = ref(true)
const rollbackPlan = ref(null)
const rollbackError = ref('')
const warnings = ref([])
const backups = ref([])
const incomplete = computed(() => incompleteRecovery(problem.value))
const failures = computed(() => problem.value?.recoveryFailures || problem.value?.details?.recoveryFailures || [])
let previewRevision = 0
const inactive = computed(() => props.report?.r2NotEnabled || problem.value?.code === 'r2_not_enabled')
const activation = computed(() => {
  const url = problem.value?.activationUrl
  return /^https:\/\/dash\.cloudflare\.com\//.test(url)
    ? url
    : activationLink(props.form.cloudflare_account_id)
})
const count = computed(() => props.info.monthlyWrites?.serverCount ?? props.serverCount)
const estimate = n => estimateQuota({ ...c, visitor_only_hosts: props.form.visitor_only_hosts }, n, n)
const writes = computed(() => estimate(count.value))
const baselineWrites = computed(() => estimate(STATIC_BASELINE_SERVER_COUNT).classA)
const fields = computed(() => [
  ['refresh_sec', 30, 300],
  ['edge_ttl_sec', 10, 300]
])
const block = computed(() => {
  if (!props.form.is_public) return 'enablePublic'
  if (!props.form.visitor_only_hosts.trim()) return 'svHosts'
  if (props.dirty) return 'svSave'
  if (
    props.locked ||
    !props.form.cloudflare_account_id ||
    ['dns', 'waf', 'zones', 'workers_routes'].some(
      (key) => props.report?.capabilities?.[key]?.status !== 'ok'
    )
  )
    return 'svCredentials'
  if (inactive.value) return 'svActivate'
  if (!props.report?.staticR2Ready)
    return props.report?.staticR2MissingKeys?.length ? 'svUpgrade' : 'svCredentials'
  return ''
})
function resolve() {
  if (block.value === 'enablePublic') jumpToSetting('sec_advanced', '', 'account')
  else if (block.value === 'svHosts')
    document.querySelector('[data-setting-id="visitor_only_hosts"] input')?.focus()
  else if (block.value === 'svUpgrade') emit('wizard')
  else jumpToSetting('cloudflare_token', 'cloudflare')
}
async function call(name, args = {}) {
  const res = await adminPost({ action: 'static_visitor_' + name, ...args }, props.apiIndex, {
    timeoutMs: 60000
  })
  if (!res.data?.success) {
    const data = res.data || res.cloudflareResult || res
    throw Object.assign(new Error(data.error || res.code || 'network_error'), { details: data })
  }
  return res.data
}
function download(b) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([JSON.stringify(b.snapshot, null, 2)], { type: 'application/json' }))
  link.download = b.filename || 'waf-backup.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}
function feedback(data) {
  warnings.value = data?.warnings || data?.details?.warnings || []
  backups.value = (data?.wafBackups || data?.details?.wafBackups || []).filter(b => b?.snapshot)
}
async function failed(err, refresh = false) {
  feedback(err.details)
  const changed = ['binding_changed', 'static_not_provisioned', 'settings_conflict'].includes(err.message)
  problem.value = {
    ...err.details,
    code: err.message,
    retry: completed.value || changed || incompleteRecovery(err.details) ? null : busy.value === 'provision' ? 'preview' : busy.value
  }
  if (refresh || changed || incomplete.value) await props.refreshBinding()
}
function incompleteRecovery(data) {
  return data?.recoveryIncomplete || data?.details?.recoveryIncomplete
}
async function run(name, rollbackChoice) {
  if (name === 'provision' && !preview.value) return
  if (name === 'rollback' && (props.dirty || typeof rollbackChoice !== 'boolean')) return
  if (busy.value || (block.value && name !== 'rollback')) return
  busy.value = name
  feedback(null)
  problem.value = completed.value = progress.value = null
  const plan = preview.value
  preview.value = null
  let changedMode
  try {
    if (name === 'preview') {
      preview.value = await call('provision', { dryRun: true })
      feedback(preview.value)
      return
    }
    if (name === 'rollback') {
      const result = await call(name, { dryRun: false, restoreWorkerMode: rollbackChoice })
      feedback(result)
      backups.value.forEach(download)
      showAdminToast([t(rollbackChoice ? 'svRestored' : 'svDetached'),
        warnings.value.includes('invalid_handoff_meta') && t('svMetaWarning')].filter(Boolean).join(' '))
      changedMode = false
    } else if (name === 'provision' || name === 'sync_assets') {
      if (name === 'provision') {
        const result = await call(name, {
          dryRun: false,
          hosts: plan.hosts,
          bucket: plan.bucket,
          edgeTtlSec: c.static_visitor_edge_ttl_sec
        })
        changedMode = true
        await props.refreshBinding()
        feedback(result)
        result.wafBackups?.filter(b => b?.snapshot).forEach(download)
      }
      busy.value = 'sync_assets'
      await syncAssets(call, name === 'provision' || force.value, (batch) => {
        progress.value = batch
      })
    }
    if (['provision', 'sync_assets', 'push_now'].includes(name)) {
      busy.value = 'push_now'
      let offset = 0
      do {
        const batch = await call('push_now', { includeHistory: true, includeArchive: true, offset })
        if (batch.nextOffset != null && !(Number.isSafeInteger(batch.nextOffset) && batch.nextOffset > offset)) throw new Error('invalid_cursor')
        offset = batch.nextOffset
      } while (offset != null)
    }
    completed.value = name
    await props.refreshBinding()
  } catch (err) {
    await failed(err, changedMode === true)
  } finally {
    busy.value = ''
    if (changedMode !== undefined) emit('mode', changedMode)
  }
}
async function previewRollback(choice) {
  const revision = ++previewRevision
  restore.value = choice
  rollbackPlan.value = null
  rollbackError.value = ''
  try {
    const plan = await call('rollback', { dryRun: true, restoreWorkerMode: choice })
    if (revision === previewRevision) rollbackPlan.value = { ...plan, choice }
  } catch (err) {
    if (revision !== previewRevision) return
    rollbackError.value = t(staticError(err.message) || 'svFailure')
    if (err.message === 'binding_changed') modal.value?.cancel()
    await failed(err)
  }
}
async function rollback() {
  if (props.dirty || busy.value || !props.bound) return
  preview.value = null
  previewRollback(true)
  const confirmed = await modal.value.confirm(t('svRollbackChoice'), status.value.publishedHosts?.join(', '), t('svWarning'))
  previewRevision++
  const plan = rollbackPlan.value
  if (confirmed && props.bound && plan?.choice === restore.value) await run('rollback', plan.choice)
}
watch([() => props.dirty, () => props.report], () => {
  preview.value = problem.value = completed.value = progress.value = null
  feedback(null)
})
const date = (value) => (value ? new Date(value).toLocaleString() : '—')
</script>

<template>
  <CollapsibleSection id="cf_static" icon="tabler:cloud-upload" default-open :title="t('svStatic')" class="leading-5 wrap-anywhere" :badge="bound ? (currentLang === 'zh' ? 'R2 运行中' : 'R2 live') : (currentLang === 'zh' ? '待开通' : 'Pending')" :tone="bound ? 'on' : 'neutral'">
    <strong class="inline-block rounded-lg px-3 py-2" :class="bound
      ? 'bg-emerald-500/10 text-emerald-900 dark:text-emerald-200'
      : 'bg-muted'">{{ t(bound ? 'svRunning' : 'svPending') }}</strong>
    <p v-if="report?.missingVisitorZones?.length" role="alert">{{ t('svMissingZones') }} · {{ report.missingVisitorZones.join(', ') }}</p>
    <StorageMeter v-if="info.d1Storage" :info="info.d1Storage" compact @manage="jumpToSetting('archive', '', 'database')" />
    <fieldset class="min-w-0 space-y-2" :disabled="!!busy">
      <p class="hint">{{ t('svTraffic') }}</p>
      <aside
        role="note"
        class="space-y-1 rounded-xl border p-3"
        :class="
          inactive
            ? 'border-amber-500/50 bg-amber-500/10 text-amber-900 dark:text-amber-200'
            : 'border-emerald-500/30 bg-emerald-500/5'
        "
      >
        <strong>{{ t('svPayment') }}</strong>
        <p>{{ t('svPrice') }}</p>
        <a
          class="inline-flex items-center gap-1 font-semibold underline underline-offset-4"
          :href="activation"
          target="_blank"
          rel="noopener noreferrer"
          >{{ t('svOpen') }} <Icon aria-hidden="true" icon="tabler:external-link" width="13" class="shrink-0" /></a
        >
        <div v-if="inactive" class="flex flex-wrap gap-2">
          <button type="button" class="action" @click="$emit('check')">
            {{ t(checking ? 'checking' : 'svRecheck') }}
          </button>
        </div>
      </aside>
      <p v-if="failure" role="alert">{{ failure }}</p>
      <div v-if="report?.staticR2MissingKeys?.length" class="flex flex-wrap items-center gap-2">
        <span v-for="key in report.staticR2MissingKeys" :key="key" class="rounded bg-muted px-2 py-0.5">{{
          key
        }}</span>
        <button type="button" class="action" @click="$emit('wizard')">{{ t('svUpgrade') }} <Icon aria-hidden="true" icon="tabler:arrow-up-right" width="13" class="shrink-0" /></button>
      </div>
      <LockedControlGuard :locked="bound" :reason="t('svBucketLocked')" hide-lock-icon>
        <div class="grid min-w-0 gap-3 sm:grid-cols-2">
          <label data-setting-id="static_visitor_r2_bucket"
            >{{ t('svBucket')
            }}<input v-model.trim="c.static_visitor_r2_bucket" class="setting-input" :aria-invalid="bucketInvalid" />
            <span class="hint block">{{ t('svBucketHint') }}</span>
            <span v-if="bucketInvalid" role="alert" class="block text-xs text-rose-700 dark:text-rose-300">{{ t('svInvalidBucket') }}</span></label
          >
          <div class="space-y-1">
            <span class="block">{{ t('svRegion') }}</span>
            <SelectMenu
              v-model="c.static_visitor_r2_jurisdiction"
              full-width
              :aria-label="t('svRegion')"
              :options="[
                { value: '', label: t('stateDefault') },
                { value: 'eu', label: 'EU' },
                { value: 'us', label: 'US' }
              ]"
            />
            <span class="hint block">{{ t('svRegionHint') }}</span>
          </div>
        </div>
      </LockedControlGuard>
      <label class="flex items-center gap-2"
        ><Switch :checked="c.static_visitor_history_enabled === 'true'" @toggle="c.static_visitor_history_enabled = String($event)" />{{ t('svHistory') }}</label
      >
      <p class="hint">{{ t('svHistoryHint') }}</p>
      <div class="grid min-w-0 gap-3 sm:grid-cols-3">
        <div class="space-y-1">
          <span class="block">{{ t('svInterval') }}</span>
          <SelectMenu
            v-model="c.static_visitor_push_interval_sec"
            full-width
            :aria-label="t('svInterval')"
            :options="[60, 120, 300].map(n => ({ value: String(n), label: `${n} ${t('svSeconds')}${n === 120 ? ' ' + t('svRecommended') : ''}` }))"
          />
          <span class="hint block">{{ t('svIntervalHint') }}</span>
        </div>
        <label v-for="[key, min, max] in fields" :key="key"
          >{{ t('sv_' + key) }}
          <input
            type="number"
            class="setting-input"
            :min="min"
            :max="max"
            :value="c['static_visitor_' + key]"
            @input="c['static_visitor_' + key] = $event.target.value"
          />
          <span class="hint block">{{ min }}–{{ max }} · {{ t('sv_' + key + '_hint') }}</span>
        </label>
      </div>
      <div v-if="c.static_visitor_history_enabled === 'true'" class="space-y-1">
        <span class="block">{{ t('svCycle') }}</span>
        <SelectMenu
          v-model="c.static_visitor_history_cycle_min"
          full-width
          :aria-label="t('svCycle')"
          :options="[10, 15, 30].map(n => ({ value: String(n), label: `${n} ${t('svMinutes')}${n === 15 ? ' ' + t('svRecommended') : ''}` }))"
        />
      </div>
      <p class="tabular-nums">
        {{ t('svWrites', { count }) }} · {{ writes.classA.toLocaleString() }} / {{ writes.limits.classA.toLocaleString() }}
      </p>
      <div role="progressbar" :aria-label="t('svWrites', { count })" aria-valuemin="0"
        :aria-valuenow="Math.min(writes.classA, writes.limits.classA)" :aria-valuemax="writes.limits.classA"
        :aria-valuetext="writes.classA.toLocaleString() + ' / ' + writes.limits.classA.toLocaleString()"
        class="h-2 overflow-hidden rounded-full bg-muted">
        <div class="h-full rounded-full bg-emerald-600 dark:bg-emerald-400"
          :style="{ width: Math.min(100, 100 * writes.classA / writes.limits.classA) + '%' }" />
      </div>
      <p v-if="count !== STATIC_BASELINE_SERVER_COUNT && baselineWrites !== writes.classA" class="hint">
        {{ t('svBaseline', { writes: baselineWrites.toLocaleString() }) }}
      </p>
      <template v-if="bound">
        <label class="flex items-center gap-2"
          ><Switch :checked="c.static_visitor_enabled === 'true'" @toggle="c.static_visitor_enabled = String($event)" />{{ t('svCron') }}</label
        >
        <p class="hint">{{ t('svCronHint') }}</p>
      </template>
    </fieldset>

    <div v-if="bound" class="space-y-1 rounded-lg bg-muted p-3 tabular-nums">
      <p v-if="status.bucket">{{ t('svPublishedTarget', {
        bucket: status.bucket, region: status.jurisdiction || t('stateDefault'), version: status.bindingVersion ?? '—'
      }) }}</p>
      <p>{{ t('svPushTime') }} · {{ date(status.lastPushAt) }}</p>
      <p>{{ t('svSyncTime') }} · {{ date(status.lastAssetSyncAt) }}</p>
      <p>{{ t('svCounts') }} · {{ status.assetCount || 0 }} / {{ status.serversCount || 0 }}</p>
      <strong v-if="info.buildHash">{{
        t(info.buildHash === status.lastBuildHash ? 'svCurrent' : 'svUpdate')
      }}</strong>
      <p v-if="status.consecutiveErrors">
        {{ t('svErrors') }} × {{ status.consecutiveErrors }} ·
        {{ t(staticError(status.lastErrorCode) || 'svFailure') }}
      </p>
    </div>
    <LockedControlGuard
      :locked="!!block"
      :reason="block ? t(block) : ''"
      hide-lock-icon
      :action="resolve"
      :action-label="
        ['svSave', 'svActivate'].includes(block)
          ? ''
          : t(['enablePublic', 'svHosts', 'svUpgrade'].includes(block) ? block : 'navSettingsCloudflare')
      "
    >
      <fieldset :disabled="!!busy" class="min-w-0 space-y-3">
        <p v-if="!bound" class="hint">{{ t('svIntro') }}</p>
        <div v-if="preview" class="space-y-1 rounded-lg border border-border p-3">
          <strong>1. {{ t(preview.createBucket ? 'svCreate' : 'svReuse') }} · {{ preview.bucket }}</strong>
          <p v-for="item in preview.changes" :key="item.host">
            2. {{ item.host }} · {{ t(item.action === 'detach_worker_domain' ? 'svDetach' : item.bound ? 'svBound' : 'svBind') }} · {{ t('svMigrate') }} ×
            {{ item.deleteRoutes }} · {{ t('svDNS') }} × {{ item.deleteDns }}
          </p>
          <p v-for="zone in preview.zones" :key="zone.name">
            3. {{ zone.name }} · {{ t('svRules') }} · {{ zone.hosts.join(', ') }}
          </p>
          <p>4. {{ t('svFirstSync') }}</p>
          <p class="hint">{{ t('svRisk') }}</p>
        </div>
        <label v-if="bound" class="flex items-center gap-2"
          ><StitchCheckbox v-model="force" />{{ t('svForce') }}</label
        >
        <div class="flex flex-wrap gap-2">
          <button type="button" class="action" @click="run(preview ? 'provision' : 'preview')">
            {{ t(preview ? 'svConfirm' : bound ? 'svReplan' : 'svPreview') }}
          </button>
          <template v-if="bound">
          <button type="button" class="action" @click="run('sync_assets')">{{ t('svSync') }}</button>
          <button type="button" class="action" @click="run('push_now')">{{ t('svPush') }}</button>
          </template>
        </div>
      </fieldset>
    </LockedControlGuard>
    <div v-if="busy" role="status">
      {{ t(busy === 'push_now' ? 'svPushHistory' : busy === 'sync_assets' ? 'svSyncing' : 'loading') }} {{ progress?.nextOffset ?? '' }}
      {{ progress ? '/ ' + progress.total : '' }}…
      <div v-if="progress" class="h-1 overflow-hidden rounded bg-muted">
        <div
          class="h-full bg-emerald-600 motion-safe:transition-[width]"
          :style="{ width: (100 * progress.nextOffset) / (progress.total || 1) + '%' }"
        />
      </div>
    </div>
    <p v-if="completed" role="status">{{ t('svDone') }}</p>
    <p v-if="warnings.includes('invalid_handoff_meta')" class="notice" role="alert">{{ t('svMetaWarning') }}</p>
    <button type="button" v-for="b in backups" :key="b.id" class="action" @click="download(b)">{{ t('svBackupDownload') }} · {{ b.zoneName || b.filename }}</button>
    <div v-if="problem" role="alert" class="notice space-y-1">
      <strong>{{ t(staticError(problem.code) || 'svFailure') }}</strong>
      <div v-if="incomplete" class="space-y-2 rounded-lg bg-rose-50 p-3 text-rose-900 dark:bg-rose-950 dark:text-rose-100">
        <strong>{{ t('svRecovery') }}</strong>
        <p v-for="(item, index) in failures" :key="index" class="rounded-md border border-rose-500/30 p-2 wrap-anywhere">
          {{ item.resource }} · {{ item.target }} · {{ item.error }}
        </p>
      </div>
      <p v-if="problem.details?.service">{{ problem.details.service }}</p>
      <p v-if="problem.details?.zoneName">{{ problem.details.zoneName }} · {{ problem.details.used }} / {{ problem.details.limit }}</p>
      <button v-if="['svZone', 'svWorkerPermission'].includes(staticError(problem.code))" type="button" class="action" @click="$emit('wizard')">{{ t('svUpgrade') }}</button>
      <button v-else-if="['bucket_not_found', 'static_not_provisioned'].includes(problem.code) && !block" type="button" class="action" @click="run('preview')">{{ t('svPreview') }}</button>
      <p v-if="problem.code === 'r2_not_enabled'">{{ problem.message }}</p>
      <button
        v-if="problem.retry && !block && problem.retry !== 'rollback' && staticError(problem.code) === 'svFailure'"
        type="button"
        class="action"
        @click="run(problem.retry)"
      >
        {{ t(problem.retry === 'preview' ? 'svPreview' : 'retry') }}
      </button>
    </div>
    <button
      v-if="bound && !dirty && !busy"
      type="button"
      class="action text-rose-800 dark:text-rose-200"
      @click="rollback"
    >
      {{ t('svRollback') }}
    </button>
    <DangerConfirmModal ref="modal" :confirm-label="t(restore ? 'svRollback' : 'svDetachOnly')"
      :confirm-disabled="!rollbackPlan || dirty || !bound">
      <SegmentedControl :model-value="restore" :aria-label="t('svRollbackChoice')" @update:model-value="previewRollback"
        :options="[{ value: true, label: t('svRestore') }, { value: false, label: t('svDetachOnly') }]" />
      <p role="status" class="rounded-lg bg-muted p-3">{{ t(restore ? 'svRestoreImpact' : 'svDetachImpact') }}</p>
      <p v-if="rollbackError" class="notice" role="alert">{{ rollbackError }}</p>
      <p v-else-if="!rollbackPlan" class="hint">{{ t('loading') }}</p>
      <p v-else-if="rollbackPlan.warnings?.includes('invalid_handoff_meta')" role="alert" class="notice">{{ t('svMetaWarning') }}</p>
    </DangerConfirmModal>
  </CollapsibleSection>
</template>

<style scoped>
section :deep(.action) {
  white-space: normal;
  height: auto;
}
section .hint {
  font-size: 12px;
}
</style>
