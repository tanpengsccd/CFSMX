<script setup>
import CollapsibleSection from './CollapsibleSection.vue'
import { onMounted, ref } from 'vue'
import { t } from './i18n.js'
import { adminPost } from '../../utils/adminApi.js'
import { getApiBaseByIndex } from '../../utils/config.js'
import DangerConfirmModal from './DangerConfirmModal.vue'
import { estimateQuota } from '../../../shared/quotaEstimator.js'
import StorageMeter from './StorageMeter.vue'

const archiveMiB = (estimateQuota({}, 50).archiveGrowthBytes / 1048576).toFixed(2)
const props = defineProps({ apiIndex: Number })
const info = ref(null)
const pending = ref(false)
const busy = ref(false)
const years = ref(10)
const modal = ref(null)
const message = ref('')
async function call(name, options = {}) {
  const res = await adminPost({ action: 'latency_archive_' + name, ...options }, props.apiIndex, {
    timeoutMs: 60000,
  })
  if (!res.data?.success) throw new Error('archive_failed')
  return res.data
}
async function run(name) {
  if (busy.value) return
  busy.value = true
  message.value = ''
  try {
    if (name === 'prune') {
      const retainYears = years.value
      const preview = await call(name, { retainYears, dryRun: true })
      const host = new URL(getApiBaseByIndex(props.apiIndex) || location.origin, location.origin).hostname
      if (
        !(await modal.value.confirm(
          t('archivePrune'),
          host + ' · ' + preview.before + ' · ' + t('archiveRows') + ' ' + preview.removed,
          t('archiveDanger'),
          'PRUNE',
        ))
      )
        return
      await call(name, { retainYears })
    } else if (name === 'run') await call(name)
    const status = await call('status')
    info.value = status.d1Storage
    pending.value = status.archiveState?.backfilled === false
    if (name !== 'status') message.value = 'archiveDone'
  } catch {
    message.value = 'archiveError'
  } finally {
    busy.value = false
  }
}
onMounted(() => run('status'))
</script>
<template>
  <CollapsibleSection id="archive" default-open :title="t('archiveTitle')">
    <p v-if="pending" class="text-muted-foreground">{{ t('archiveContinuing') }}</p>
    <StorageMeter v-if="info" :info="info" />
    <p class="text-muted-foreground">{{ t('archiveSize', { size: archiveMiB }) }}</p>
    <fieldset :disabled="busy" class="flex flex-wrap items-center gap-2">
      <button type="button" class="rounded-lg border border-border px-3 py-2" @click="run('run')">
        {{ t('archiveRun') }}
      </button>
      <label class="flex items-center gap-2"
        >{{ t('archiveKeep') }}
        <select v-model="years" class="rounded-lg border border-border bg-background p-2">
          <option v-for="year in [3, 5, 10]" :key="year" :value="year">{{ year }}</option>
        </select>
      </label>
      <button
        type="button"
        class="rounded-lg border border-red-500/40 px-3 py-2 text-red-700 dark:text-red-300"
        @click="run('prune')"
      >
        {{ t('archivePrune') }}
      </button>
    </fieldset>
    <p v-if="busy || message" role="status">{{ t(busy ? 'loading' : message) }}</p>
    <DangerConfirmModal ref="modal" />
  </CollapsibleSection>
</template>
