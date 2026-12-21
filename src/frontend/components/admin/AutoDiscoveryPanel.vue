<script setup>
import { Icon } from '@iconify/vue'
import { computed, ref } from 'vue'
import { adminSettingUrl, copyTextToClipboard, GH_PROXY_OPTIONS } from '../../utils/adminApi.js'
import { buildReportUrl } from '../../../shared/agentReport.js'
import { getApiBaseByIndex } from '../../utils/config.js'
import { currentLang, t } from './i18n.js'
import LockedControlGuard from './LockedControlGuard.vue'
import { buildAutoDiscoveryInstallCommand } from '../../../shared/installCommand.js'
import { hasInvalidInstanceChars } from '../../../shared/instanceCommand.js'
import SegmentedControl from './SegmentedControl.vue'

const TARGET_OS_OPTIONS = [
  { value: 'linux', label: 'Linux / macOS' },
  { value: 'windows', label: 'Windows (PS)' }
]

const props = defineProps({
  enabled: { type: Boolean, default: false },
  apiSecret: { type: String, default: '' },
  settings: { type: Object, default: () => ({}) },
  siteUa: { type: String, default: 'cfsm' },
  apiIndex: { type: Number, default: 0 }
})

const emit = defineEmits(['close'])
const targetOs = ref('linux')
const instance = ref('')
const instanceHasInvalidChars = computed(() => hasInvalidInstanceChars(instance.value))
const installMode = ref('current-user')
const ghProxy = ref('')
const name = ref('')
const version = ref('')
const autoUpdate = ref(false)
const copied = ref(false)

const ghProxyOptions = computed(() => GH_PROXY_OPTIONS.map((o) => ({
  value: o.value,
  label: o.value
    ? o.value.replace(/^https?:\/\//, '').replace(/\/$/, '')
    : (currentLang.value === 'zh' ? o.labelZh : o.labelEn)
})))

const command = computed(() => {
  const ua = String(props.siteUa || '').trim()
  return buildAutoDiscoveryInstallCommand({
    host: getApiBaseByIndex(props.apiIndex),
    reportUrl: buildReportUrl(getApiBaseByIndex(props.apiIndex), props.settings),
    targetOs: targetOs.value,
    installMode: installMode.value,
    ghProxy: ghProxy.value,
    instance: instance.value,
    name: name.value,
    version: version.value,
    autoUpdate: autoUpdate.value,
    secret: props.apiSecret,
    ua: ua && ua !== 'cfsm' ? ua : ''
  })
})

const commandLock = computed(() => instanceHasInvalidChars.value ? t('instanceError') : !props.enabled ? t('autoDiscoveryDisabledWarn') : !props.apiSecret.trim() ? t('missingSecret') : '')
const copyCmd = async () => {
  if (commandLock.value) return
  if (await copyTextToClipboard(command.value)) {
    copied.value = true
    setTimeout(() => { copied.value = false }, 1600)
  }
}
</script>

<template>
        <div class="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs">
          <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted p-3">
            <strong>{{ t('autoDiscoveryBtn') }} · {{ t(enabled ? 'stateOn' : 'stateOff') }}</strong>
            <a class="action" :href="adminSettingUrl(apiIndex, 'security', 'auto_discovery')">{{ t('manageDiscovery') }} ↗</a>
            <p v-if="!enabled" class="basis-full text-amber-900 dark:text-amber-200">{{ t('autoDiscoveryDisabledWarn') }}</p>
          </div>
          <div class="space-y-3">
            <div class="flex flex-wrap items-end justify-between gap-3">
              <div>
                <label class="mb-1 block font-medium text-foreground">{{ t('targetOsLabel') }}</label>
                <SegmentedControl v-model="targetOs" :options="TARGET_OS_OPTIONS" size="sm" />
              </div>
              <div>
                <label class="mb-1 block font-medium text-foreground">{{ t('ghProxyLabel') }}</label>
                <SegmentedControl v-model="ghProxy" :options="ghProxyOptions" size="sm" />
              </div>
            </div>
            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label class="mb-1 block font-medium text-foreground">{{ t('serverNameLabel') }}</label>
                <input v-model.trim="name" type="text" placeholder="Auto (IP)" class="h-8 w-full rounded-lg border border-input bg-background px-2.5 text-foreground focus:border-emerald-500 focus:outline-none">
              </div>
              <div>
                <label class="mb-1 block font-medium text-foreground">{{ t('agentVersionLabel') }}</label>
                <input v-model.trim="version" type="text" placeholder="latest" class="h-8 w-full rounded-lg border border-input bg-background px-2.5 font-mono text-foreground focus:border-emerald-500 focus:outline-none">
              </div>
            </div>
          </div>

          <label class="flex cursor-pointer items-center gap-2 text-foreground">
            <input v-model="autoUpdate" type="checkbox" class="accent-emerald-600">
            <span>{{ t('serverAutoUpdate') }}</span>
          </label>

          <div class="space-y-1">
            <label class="block">{{ t('instanceLabel') }}
              <input v-model.trim="instance" type="text" class="setting-input" :aria-invalid="instanceHasInvalidChars">
            </label>
            <p v-if="instanceHasInvalidChars" role="alert" class="text-rose-800 dark:text-rose-200">{{ t('instanceError') }}</p>
          </div>
          <p class="leading-relaxed text-muted-foreground">{{ t('multiPanelInstallHint') }}</p>
          <p v-if="settings.agent_report_host || settings.agent_report_path" class="rounded-lg bg-amber-500/10 px-3 py-2 leading-5 text-amber-800 dark:text-amber-300">{{ t('privateCommand') }}</p>
          <p v-if="settings.agent_report_host" class="rounded-lg bg-amber-100 px-3 py-2 text-amber-950 dark:bg-amber-950 dark:text-amber-100">{{ t('routeReminder') }}</p>
          <p v-if="!apiSecret.trim()" role="alert" class="text-rose-800 dark:text-rose-200">{{ t('missingSecret') }}</p>
          <LockedControlGuard :locked="!!commandLock" :reason="commandLock" :visible-reason="false">
            <pre class="overflow-x-auto rounded-xl border border-border bg-muted/60 p-3.5 font-mono text-[11px] leading-relaxed text-foreground whitespace-pre-wrap break-all">{{ commandLock ? '—' : command }}</pre>
          </LockedControlGuard>
        </div>

        <div class="flex shrink-0 justify-end gap-2 border-t border-border/70 px-5 py-3">
          <button type="button" class="h-8 rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground hover:bg-muted" @click="emit('close')">{{ t('cancelBtn') }}</button>
          <LockedControlGuard :block="false" :locked="!!commandLock" :reason="commandLock" :visible-reason="false">
            <button type="button" class="inline-flex h-8 items-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700 dark:bg-emerald-500 dark:text-slate-950" @click="copyCmd">
            <Icon :icon="copied ? 'tabler:check' : 'tabler:copy'" width="14" height="14" />
            <span>{{ copied ? t('copiedBtn') : t('copyBtn') }}</span>
          </button>
          </LockedControlGuard>
        </div>
</template>
