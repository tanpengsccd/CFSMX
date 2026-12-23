<script setup>
import CollapsibleSection from './CollapsibleSection.vue'
import StitchCheckbox from './StitchCheckbox.vue'
import Switch from './Switch.vue'
import { computed, ref, watch } from 'vue'
import StorageMeter from './StorageMeter.vue'
import { adminPost } from '../../utils/adminApi.js'
import { estimateStaticWrites } from '../../../shared/staticVisitor.js'
import { currentLang, t } from './i18n.js'
import { jumpToSetting } from './settingFocus.js'
import { activationLink, staticError, syncAssets } from './staticVisitor.js'
import LockedControlGuard from './LockedControlGuard.vue'
import DangerConfirmModal from './DangerConfirmModal.vue'

const props = defineProps({
  config: Object,
  baseline: Object,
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
const bound = computed(() => props.baseline.static_visitor_mode === 'static')
const info = ref({})
const status = computed(() => info.value.status || {})
const preview = ref(null)
const problem = ref(null)
const busy = ref('')
const completed = ref('')
const force = ref(false)
const progress = ref(null)
const modal = ref(null)
const restore = ref(false)
const inactive = computed(() => props.report?.r2NotEnabled || problem.value?.code === 'r2_not_enabled')
const activation = computed(() => {
  const url = problem.value?.activationUrl
  return /^https:\/\/dash\.cloudflare\.com\//.test(url)
    ? url
    : activationLink(props.form.cloudflare_account_id)
})
const writes = computed(() => estimateStaticWrites(c, props.serverCount))
const actual = computed(() => estimateStaticWrites(c, info.value.monthlyWrites?.serverCount ?? 0))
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
    const data = res.data || res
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
async function readStatus() {
  info.value = await call('status')
}
async function run(name) {
  if (name === 'provision' && !preview.value) return
  if (busy.value || (block.value && name !== 'rollback')) return
  busy.value = name
  problem.value = completed.value = progress.value = null
  const plan = preview.value
  preview.value = null
  let changedMode
  try {
    if (name === 'preview') {
      preview.value = await call('provision', { dryRun: true })
      return
    }
    if (name === 'rollback') {
      await call(name, { restoreWorkerMode: restore.value })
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
    await readStatus()
  } catch (err) {
    problem.value = {
      ...err.details,
      code: err.message,
      retry: completed.value ? null : busy.value === 'provision' ? 'preview' : busy.value
    }
  } finally {
    busy.value = ''
    if (changedMode !== undefined) emit('mode', changedMode)
  }
}
async function rollback() {
  if (props.dirty || busy.value) return
  restore.value = false
  if (await modal.value.confirm(t('svRollback'), props.form.visitor_only_hosts, t('svWarning')))
    run('rollback')
}
watch(
  [() => props.locked, () => props.baseline],
  () => {
    if (!props.locked)
      readStatus().catch((err) => {
        problem.value = { code: err.message }
      })
  },
  { immediate: true }
)
watch([() => props.dirty, () => props.report], () => {
  preview.value = problem.value = completed.value = progress.value = null
})
const date = (value) => (value ? new Date(value).toLocaleString() : '—')
</script>

<template>
  <CollapsibleSection id="cf_static" default-open :title="t('svStatic')" class="leading-5 wrap-anywhere" :badge="bound ? (currentLang === 'zh' ? 'R2 运行中' : 'R2 live') : (currentLang === 'zh' ? '待开通' : 'Pending')" :tone="bound ? 'on' : 'neutral'">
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
          class="inline-block font-semibold underline underline-offset-4"
          :href="activation"
          target="_blank"
          rel="noopener noreferrer"
          >{{ t('svOpen') }} ↗</a
        >
        <div v-if="inactive" class="flex flex-wrap gap-2">
          <button type="button" class="action" @click="$emit('check')">
            {{ t(checking ? 'checking' : 'svRecheck') }}
          </button>
        </div>
      </aside>
      <p v-if="failure" role="alert">{{ failure }}</p>
      <div v-if="report?.staticR2MissingKeys?.length" class="flex flex-wrap items-center gap-2">
        <span v-for="key in report.staticR2MissingKeys" :key="key" class="rounded bg-muted px-2">{{
          key
        }}</span>
        <button type="button" class="action" @click="$emit('wizard')">{{ t('svUpgrade') }} ↗</button>
      </div>
      <LockedControlGuard :locked="bound" :reason="t('svBucketLocked')" hide-lock-icon>
        <div class="grid min-w-0 gap-3 sm:grid-cols-2">
          <label data-setting-id="static_visitor_r2_bucket"
            >{{ t('svBucket')
            }}<input v-model.trim="c.static_visitor_r2_bucket" class="setting-input" maxlength="63" />
            <span class="hint block">{{ t('svBucketHint') }}</span></label
          >
          <label
            >{{ t('svRegion')
            }}<select v-model="c.static_visitor_r2_jurisdiction" class="setting-input cf-select">
              <option value="">{{ t('stateDefault') }}</option>
              <option value="eu">EU</option>
              <option value="us">US</option>
            </select>
            <span class="hint block">{{ t('svRegionHint') }}</span></label
          >
        </div>
      </LockedControlGuard>
      <label class="flex items-center gap-2"
        ><Switch :checked="c.static_visitor_history_enabled === 'true'" @toggle="c.static_visitor_history_enabled = String($event)" />{{ t('svHistory') }}</label
      >
      <p class="hint">{{ t('svHistoryHint') }}</p>
      <div class="grid min-w-0 gap-3 sm:grid-cols-3">
        <label
          >{{ t('svInterval') }}
          <select v-model="c.static_visitor_push_interval_sec" class="setting-input cf-select">
            <option v-for="n in [60, 120, 300]" :key="n" :value="String(n)">
              {{ n }} {{ t('svSeconds') }} {{ n === 120 ? t('svRecommended') : '' }}
            </option>
          </select>
          <span class="hint block">{{ t('svIntervalHint') }}</span>
        </label>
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
      <label v-if="c.static_visitor_history_enabled === 'true'" class="block"
        >{{ t('svCycle') }}
        <select v-model="c.static_visitor_history_cycle_min" class="setting-input cf-select">
          <option v-for="n in [10, 15, 30]" :key="n" :value="String(n)">
            {{ n }} {{ t('svMinutes') }} {{ n === 15 ? t('svRecommended') : '' }}
          </option>
        </select>
      </label>
      <p class="tabular-nums">
        {{ t('svWrites') }} · {{ writes.total.toLocaleString() }} / 1,000,000 · {{ writes.pct }}%
      </p>
      <progress class="w-full accent-emerald-600" :value="writes.total" max="1000000" />
      <p v-if="info.monthlyWrites" class="hint">
        {{ t('svActual') }} · {{ actual.serverCount }} · {{ actual.total.toLocaleString() }} / 1,000,000 ·
        {{ actual.pct }}%
      </p>
      <template v-if="bound">
        <label class="flex items-center gap-2"
          ><Switch :checked="c.static_visitor_enabled === 'true'" @toggle="c.static_visitor_enabled = String($event)" />{{ t('svCron') }}</label
        >
        <p class="hint">{{ t('svCronHint') }}</p>
      </template>
    </fieldset>

    <div v-if="bound" class="space-y-1 rounded-lg bg-muted p-3 tabular-nums">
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
          <button type="button" class="action" :class="{ primary: preview || !bound }" @click="run(preview ? 'provision' : 'preview')">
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
    <div v-if="problem" role="alert" class="notice space-y-1">
      <strong>{{ t(staticError(problem.code) || 'svFailure') }}</strong>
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
    <DangerConfirmModal ref="modal"
      ><label class="flex items-center gap-2"
        ><StitchCheckbox v-model="restore" />{{ t('svRestore') }}</label
      ></DangerConfirmModal
    >
  </CollapsibleSection>
</template>

<style scoped>
section :deep(.action) {
  white-space: normal;
  min-height: 2.75rem;
  height: auto;
}
section .action.primary {
  background: var(--color-emerald-700);
  color: white;
}
section .action.primary:hover {
  background: var(--color-emerald-800);
}
section .hint {
  font-size: 12px;
}
</style>
