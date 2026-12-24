<script setup>
import { useSettingFocus } from './settingFocus.js'
import CollapsibleSection from './CollapsibleSection.vue'
import { Icon } from '@iconify/vue'
import { ref } from 'vue'
import { showAdminToast } from '../../composables/useAdminSession.js'
import { formatServerBackup, buildServerBackupFilename, parseServerBackup } from '../../../shared/backup.js'
import { adminDbAction, adminPost } from '../../utils/adminApi.js'
import { t } from './i18n.js'

import Switch from './Switch.vue'
import ArchiveMaintenance from './ArchiveMaintenance.vue'
import DangerConfirmModal from './DangerConfirmModal.vue'
import { getApiBaseByIndex } from '../../utils/config.js'

const confirmDialog = ref(null)
const props = defineProps({
  apiIndex: { type: Number, default: 0 }
})

const busy = ref('')
const importSummary = ref(null)
const includeCustomCode = ref(false)
const fileRef = ref(null)

const exportBackup = async () => {
  if (busy.value) return
  busy.value = 'export'
  try {
    const res = await adminPost({ action: 'export_servers' }, props.apiIndex)
    if (res.error || !Array.isArray(res.data?.servers)) {
      showAdminToast(res.error || t('dbExportFailed'), 'error')
      return
    }
    const blob = new Blob([formatServerBackup({
      servers: res.data.servers,
      settings: res.data.settings,
      asset_meta: res.data.asset_meta
    })], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = buildServerBackupFilename()
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
    showAdminToast(t('dbExportDone'), 'success')
  } finally {
    busy.value = ''
  }
}

const handleImportFile = async (e) => {
  const file = e?.target?.files?.[0]
  if (!file || busy.value) return
  const site = props.apiIndex
  const host = new URL(getApiBaseByIndex(site) || window.location.origin, window.location.origin).hostname
  busy.value = 'import'
  importSummary.value = null
  try {
    const parsed = parseServerBackup(await file.text())
    if (!parsed.servers.length && !parsed.settings) throw new Error(t('invalidBackup'))
    if (site !== props.apiIndex) return
    const impact = t(parsed.settings ? 'importWithSettings' : 'importServersOnly', { count: parsed.servers.length })
    const allowCode = !!parsed.settings && includeCustomCode.value === true
    if (!await confirmDialog.value?.confirm(t('dbImportBtn'), host, allowCode ? impact + '\n' + t('importTrust') : impact, parsed.settings ? 'IMPORT' : '')) return
    if (site !== props.apiIndex) return
    const res = await adminPost({
      action: 'import_servers',
      servers: parsed.servers,
      settings: parsed.settings,
      ...(allowCode ? { includeCustomCode: true } : {})
    }, site)
    if (site !== props.apiIndex) return
    if (res.error) {
      showAdminToast(res.error, 'error')
      return
    }
    importSummary.value = res.data
    showAdminToast(t('importFinished'), 'success')
  } catch (err) {
    showAdminToast(err?.message || t('invalidBackup'), 'error')
  } finally {
    busy.value = ''
    includeCustomCode.value = false
    if (fileRef.value) fileRef.value.value = ''
  }
}

const clearHistory = async () => {
  const site = props.apiIndex
  const host = new URL(getApiBaseByIndex(site) || window.location.origin, window.location.origin).hostname
  if (busy.value || !await confirmDialog.value.confirm(t('dbClearHistoryBtn'), host + ' · ' + t('dbScope'), t('dbClearConfirm'), 'CLEAR')) return
  if (site !== props.apiIndex || busy.value) return
  busy.value = 'clear'
  try {
    const res = await adminDbAction('/api/v1/maintenance/clear-history', props.apiIndex, { confirm: true })
    if (res.error) showAdminToast(res.error, 'error')
    else showAdminToast(t('dbCleared'), 'success')
  } finally {
    busy.value = ''
  }
}
useSettingFocus(busy)
</script>

<template>
  <div class="mx-auto w-full max-w-[880px] space-y-5 px-4 py-6 sm:px-6 text-xs">
    <h1 class="text-xl font-bold tracking-tight text-foreground">{{ t('navDatabase') }}</h1>
    <ArchiveMaintenance :key="apiIndex" :api-index="apiIndex" />

    <CollapsibleSection id="db_backup" default-open :title="t('dbBackupTitle')">
      <div>
        <p class="mt-1 text-muted-foreground">{{ t('dbBackupDesc') }}</p>
      </div>
      <div class="flex items-start gap-2 rounded-lg border border-border p-3">
        <Switch v-model="includeCustomCode" :label="t('importCode')" :disabled="Boolean(busy)" />
        <div>
          <strong>{{ t('importCode') }}</strong>
          <p class="mt-1 text-xs leading-relaxed text-muted-foreground">{{ t('importTrust') }}</p>
        </div>
      </div>
      <div class="flex flex-wrap gap-3">
        <button type="button" :disabled="Boolean(busy)" class="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-700 px-4 font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 dark:bg-emerald-500 dark:text-slate-950" @click="exportBackup">
          <Icon icon="tabler:download" width="15" height="15" />
          <span>{{ busy === 'export' ? '...' : t('dbExportBtn') }}</span>
        </button>
        <input ref="fileRef" type="file" accept=".json" class="hidden" @change="handleImportFile">
        <button type="button" :disabled="Boolean(busy)" class="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-card px-4 font-medium text-foreground hover:bg-muted disabled:opacity-50" @click="fileRef?.click()">
          <Icon icon="tabler:upload" width="15" height="15" />
          <span>{{ busy === 'import' ? '...' : t('dbImportBtn') }}</span>
        </button>
      </div>
      <div v-if="importSummary" class="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-emerald-700 dark:text-emerald-300">
        {{ t('importResult', { imported: importSummary.imported ?? 0, skipped: importSummary.skipped ?? 0 }) }}
      </div>
      <p v-if="importSummary?.settings?.ignoredFields?.length" role="status"
        class="rounded-lg border border-amber-500/35 bg-amber-50 p-3 wrap-anywhere text-amber-900 dark:bg-amber-950 dark:text-amber-100">
        {{ t('importSkipped') }} · {{ importSummary.settings.ignoredFields.join(', ') }}
      </p>
    </CollapsibleSection>

    <CollapsibleSection id="db_maintenance" default-open :title="t('dbMaintenanceTitle')">
      <div>
        <div class="rounded-xl border border-rose-500/25 bg-rose-500/5 p-4 space-y-2.5">
          <p class="text-muted-foreground">{{ t('dbClearHistoryDesc') }}</p>
          <button type="button" :disabled="Boolean(busy)" class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-rose-500/50 px-3.5 font-semibold text-rose-800 hover:bg-rose-500/10 dark:text-rose-200 disabled:opacity-50" @click="clearHistory">
            <Icon icon="tabler:trash" width="15" height="15" />
            <span>{{ busy === 'clear' ? '...' : t('dbClearHistoryBtn') }}</span>
          </button>
        </div>
      </div>
    </CollapsibleSection>
  </div>
  <DangerConfirmModal ref="confirmDialog" />
</template>
