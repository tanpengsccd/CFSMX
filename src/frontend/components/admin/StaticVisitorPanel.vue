<script setup>
import { computed, ref, watch } from 'vue'
import { adminPost } from '../../utils/adminApi.js'
import { isSecretMaskSentinel } from '../../../shared/secretMask.js'
import { t } from './i18n.js'
import { jumpToSetting } from './settingFocus.js'
import { activationLink, staticError, syncAssets } from './staticVisitor.js'
import LockedControlGuard from './LockedControlGuard.vue'
import SegmentedControl from './SegmentedControl.vue'
import SecretField from './SecretField.vue'
import DangerConfirmModal from './DangerConfirmModal.vue'

const props = defineProps({
  config: Object,
  baseline: Object,
  form: Object,
  report: Object,
  apiIndex: Number,
  dirty: Boolean,
  locked: Boolean,
  checking: Boolean,
  failure: String
})
const emit = defineEmits(['wizard', 'check', 'mode'])
const open = defineModel('open')
const c = props.config
const r2 = computed(() => c.static_visitor_provider === 'r2')
const bound = computed(
  () => props.baseline.static_visitor_mode === 'static' && props.baseline.static_visitor_provider === 'r2'
)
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
const writes = computed(
  () =>
    (!props.dirty && info.value.monthlyWrites) ||
    43200 *
      (1 +
        (c.static_visitor_history_enabled === 'true'
          ? Math.min(status.value.lastPushAt ? status.value.serversCount : 8, Number(c.static_visitor_history_batch_size) || 0)
          : 0))
)
const fields = computed(() => [
  ['refresh_sec', 30, 300],
  ['edge_ttl_sec', 10, 300],
  ...(c.static_visitor_history_enabled === 'true' ? [['history_batch_size', 1, 8]] : [])
])
const block = computed(() => {
  if (!props.form.is_public) return 'enablePublic'
  if (!props.form.visitor_only_hosts.trim()) return 'svHosts'
  if (props.dirty) return 'svSave'
  if (!r2.value) return c.static_visitor_put_base_url ? '' : 'svURL'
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
function select(isStatic, provider = c.static_visitor_provider) {
  if (bound.value && props.dirty && (!isStatic || provider !== 'r2')) {
    problem.value = { code: 'rollback_required' }
    return
  }
  if (bound.value && (!isStatic || provider !== 'r2')) return rollback()
  open.value = isStatic
  c.static_visitor_provider = provider
  c.static_visitor_mode = (isStatic && provider === 'http_put') || bound.value ? 'static' : 'worker'
  if (c.static_visitor_mode === 'worker') c.static_visitor_enabled = 'false'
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
        await call(name, { dryRun: false, hosts: plan.hosts, bucket: plan.bucket, edgeTtlSec: c.static_visitor_edge_ttl_sec })
        changedMode = true
      }
      busy.value = 'sync_assets'
      await syncAssets(call, force.value, (batch) => {
        progress.value = batch
      })
    } else await call(name)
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
  [open, () => props.baseline],
  () => {
    if (open.value)
      readStatus().catch((err) => {
        problem.value = { code: err.message }
      })
  },
  { immediate: true }
)
watch([() => props.dirty, () => props.report, r2, open], () => {
  preview.value = problem.value = completed.value = progress.value = null
})
const date = (value) => (value ? new Date(value).toLocaleString() : '—')
</script>

<template>
  <section class="min-w-0 space-y-3 border-t border-border pt-4 text-xs leading-5 wrap-anywhere">
    <fieldset class="min-w-0 space-y-2" :disabled="!!busy">
      <legend class="font-semibold">{{ t('svMode') }}</legend>
      <SegmentedControl
        :model-value="open"
        :aria-label="t('svMode')"
        :options="[
          { value: false, label: t('svWorker') },
          { value: true, label: t('svStatic') }
        ]"
        @update:model-value="select($event)"
      />
      <p class="hint">{{ t(open ? 'svTraffic' : 'svWorkerHint') }}</p>
      <template v-if="open">
        <p class="pt-2 font-semibold">{{ t('svProvider') }}</p>
        <SegmentedControl
          :model-value="c.static_visitor_provider"
          :aria-label="t('svProvider')"
          :options="[
            { value: 'r2', label: t('svR2') },
            { value: 'http_put', label: t('svPut') }
          ]"
          @update:model-value="select(true, $event)"
        />
        <aside
          role="note"
          class="space-y-1 rounded-xl border p-3"
          :class="
            inactive && r2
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
          <p>{{ t('svAlternate') }}</p>
          <div v-if="inactive && r2" class="flex flex-wrap gap-2">
            <button type="button" class="action" @click="$emit('check')">
              {{ t(checking ? 'checking' : 'svRecheck') }}
            </button>
            <button type="button" class="action" @click="select(true, 'http_put')">
              {{ t('svSwitch') }}
            </button>
          </div>
        </aside>
        <p v-if="r2 && failure" role="alert">{{ failure }}</p>
        <div v-if="r2 && report?.staticR2MissingKeys?.length" class="flex flex-wrap items-center gap-2">
          <span v-for="key in report.staticR2MissingKeys" :key="key" class="rounded bg-muted px-2">{{
            key
          }}</span>
          <button type="button" class="action" @click="$emit('wizard')">{{ t('svUpgrade') }} ↗</button>
        </div>
        <LockedControlGuard v-if="r2" :locked="bound" :reason="t('svBinding')" hide-lock-icon>
          <div class="grid min-w-0 gap-3 sm:grid-cols-2">
            <label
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
        <template v-else>
          <label class="block"
            >{{ t('svURL')
            }}<input
              v-model.trim="c.static_visitor_put_base_url"
              class="setting-input"
              placeholder="https://status.example.com"
            />
            <span class="hint block">{{ t('svURLHint') }}</span></label
          >
          <label class="block"
            >{{ t('svHeader')
            }}<input v-model.trim="c.static_visitor_put_auth_header" class="setting-input" />
            <span class="hint block">{{ t('svHeaderHint') }}</span></label
          >
          <label for="put-token">{{ t('svToken') }}</label>
          <SecretField
            id="put-token"
            write-only
            v-model="c.static_visitor_put_token"
            :saved="baseline.static_visitor_put_token"
          />
          <button
            v-if="isSecretMaskSentinel(c.static_visitor_put_token)"
            type="button"
            class="action"
            @click="c.static_visitor_put_token = ''"
          >
            {{ t('svClear') }}
          </button>
          <p class="hint">{{ t('svTokenHint') }}</p>
          <details>
            <summary class="cursor-pointer font-semibold">{{ t('svExample') }}</summary>
            <p class="hint">{{ t('svPaths') }}</p>
            <pre class="mt-2 whitespace-pre-wrap rounded-lg bg-muted p-3">
server {
  server_name status.example.com;
  root /srv/status;
  location / {
    set $auth "";
    limit_except GET PUT { deny all; }
    if ($request_method = PUT) {
      set $auth "P$http_authorization";
    }
    if ($auth !~ "^(|PBearer demo_token_placeholder)$") { return 403; }
    dav_methods PUT;
    create_full_put_path on;
    dav_access user:rw;
  }
}</pre>
          </details>
        </template>
        <label class="flex items-center gap-2"
          ><input
            type="checkbox"
            v-model="c.static_visitor_history_enabled"
            true-value="true"
            false-value="false"
          />{{ t('svHistory') }}</label
        >
        <p class="hint">{{ t('svHistoryHint') }}</p>
        <div class="grid min-w-0 gap-3 sm:grid-cols-3">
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
        <template v-if="r2">
          <p class="tabular-nums">
            {{ t('svWrites') }} · {{ writes.toLocaleString() }} / 1,000,000 ·
            {{ (writes / 10000).toFixed(1) }}%
          </p>
          <progress class="w-full accent-emerald-600" :value="writes" max="1000000" />
        </template>
        <template v-if="!r2 || bound">
          <label class="flex items-center gap-2"
            ><input
              type="checkbox"
              v-model="c.static_visitor_enabled"
              true-value="true"
              false-value="false"
            />{{ t('svCron') }}</label
          >
          <p class="hint">{{ t('svCronHint') }}</p>
        </template>
      </template>
    </fieldset>
    <template v-if="open">
      <div class="space-y-1 rounded-lg bg-muted p-3 tabular-nums">
        <p>{{ t('svPushTime') }} · {{ date(status.lastPushAt) }}</p>
        <p>{{ t('svSyncTime') }} · {{ date(status.lastAssetSyncAt) }}</p>
        <p>{{ t('svCounts') }} · {{ status.assetCount || 0 }} / {{ status.serversCount || 0 }}</p>
        <strong v-if="info.buildHash">{{
          t(info.buildHash === status.lastBuildHash ? 'svCurrent' : 'svUpdate')
        }}</strong>
        <p v-if="status.consecutiveErrors">
          {{ t('svErrors') }} × {{ status.consecutiveErrors }} · {{ status.lastErrorCode }} ·
          {{ t(staticError(status.lastErrorCode) || 'svFailure') }}
        </p>
      </div>
      <LockedControlGuard
        :locked="!!block"
        :reason="block ? t(block) : ''"
        hide-lock-icon
        :action="resolve"
        :action-label="
          ['svSave', 'svURL', 'svActivate'].includes(block)
            ? ''
            : t(['enablePublic', 'svHosts', 'svUpgrade'].includes(block) ? block : 'navSettingsCloudflare')
        "
      >
        <fieldset :disabled="!!busy" class="min-w-0 space-y-3">
          <div v-if="preview" class="space-y-1 rounded-lg border border-border p-3">
            <strong>{{ t(preview.createBucket ? 'svCreate' : 'svReuse') }} · {{ preview.bucket }}</strong>
            <p v-for="item in preview.changes" :key="item.host">
              {{ item.host }} · {{ t(item.bound ? 'svBound' : 'svBind') }} · {{ t('svMigrate') }} ×
              {{ item.deleteRoutes }} · {{ t('svDNS') }} × {{ item.deleteDns }}
            </p>
            <p v-for="zone in preview.zones" :key="zone.name">
              {{ zone.name }} · {{ t('svRules') }} · {{ zone.hosts.join(', ') }}
            </p>
            <p class="hint">{{ t('svRisk') }}</p>
          </div>
          <label class="flex items-center gap-2"
            ><input v-model="force" type="checkbox" />{{ t('svForce') }}</label
          >
          <div class="flex flex-wrap gap-2">
            <button v-if="r2" type="button" class="action" @click="run(preview ? 'provision' : 'preview')">
              {{ t(preview ? 'svConfirm' : 'svPreview') }}
            </button>
            <button v-else type="button" class="action" @click="run('test_put')">{{ t('svTest') }}</button>
            <button type="button" class="action" @click="run('sync_assets')">{{ t('svSync') }}</button>
            <button type="button" class="action" @click="run('push_now')">{{ t('svPush') }}</button>
          </div>
        </fieldset>
      </LockedControlGuard>
      <div v-if="busy" role="status">
        {{ t(busy === 'sync_assets' ? 'svSyncing' : 'loading') }} {{ progress?.nextOffset ?? '' }}
        {{ progress ? '/ ' + progress.total : '' }}…
        <div v-if="progress" class="h-1 overflow-hidden rounded bg-muted">
          <div
            class="h-full bg-emerald-600 motion-safe:transition-[width]"
            :style="{ width: (100 * progress.nextOffset) / (progress.total || 1) + '%' }"
          />
        </div>
      </div>
      <p v-if="completed" role="status">{{ t(completed === 'test_put' ? 'svVerified' : 'svDone') }}</p>
      <div v-if="problem" role="alert" class="notice space-y-1">
        <p>{{ problem.code }} · {{ t(staticError(problem.code) || 'svFailure') }}</p>
        <p v-if="problem.code === 'r2_not_enabled'">{{ problem.message }}</p>
        <button
          v-if="problem.retry && !block && problem.retry !== 'rollback'"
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
          ><input type="checkbox" v-model="restore" />{{ t('svRestore') }}</label
        ></DangerConfirmModal
      >
    </template>
  </section>
</template>

<style scoped>
section :deep([role='radiogroup']) {
  display: grid;
  align-items: stretch;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
section :deep([role='radio']),
section :deep(.action) {
  white-space: normal;
  min-height: 2.75rem;
  height: auto;
}
section :deep([role='radio'][aria-checked='true']) {
  background: var(--card);
  color: var(--foreground);
  box-shadow: inset 0 0 0 1px var(--ring);
}
@media (prefers-reduced-motion: no-preference) {
  details[open] > :not(summary) {
    animation: reveal 180ms ease-out;
  }
  @keyframes reveal {
    from { opacity: 0; transform: translateY(-3px); }
  }
}
section .hint {
  font-size: 12px;
}
</style>
