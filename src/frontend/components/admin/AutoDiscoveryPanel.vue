<script setup>
import Switch from './Switch.vue'
import { useAgentCommand } from './useAgentCommand.js'
import { Icon } from '@iconify/vue'
import { computed, ref } from 'vue'
import { adminSettingUrl, GH_PROXY_OPTIONS } from '../../utils/adminApi.js'
import { currentLang, t } from './i18n.js'
import LockedControlGuard from './LockedControlGuard.vue'
import { hasInvalidInstanceChars } from '../../../shared/instanceCommand.js'
import SegmentedControl from './SegmentedControl.vue'

const TARGET_OS_OPTIONS = [
  { value: 'linux', label: 'Linux / macOS' },
  { value: 'windows', label: 'Windows (PS)' }
]

const props = defineProps({
  enabled: { type: Boolean, default: false },
  settings: { type: Object, default: () => ({}) },
  apiIndex: { type: Number, default: 0 }
})

const emit = defineEmits(['close'])
const targetOs = ref('linux')
const instance = ref('')
const instanceHasInvalidChars = computed(() => hasInvalidInstanceChars(instance.value))
const ghProxy = ref('')
const releaseChannel = ref('')
const name = ref('')
const version = ref('')
const autoUpdate = ref(false)

const releaseChannelOptions = computed(() => [
  { value: '', label: t('releaseChannelStable') },
  { value: 'beta', label: t('releaseChannelBeta') }
])

const ghProxyOptions = computed(() => GH_PROXY_OPTIONS.map((o) => ({
  value: o.value,
  label: o.value
    ? o.value.replace(/^https?:\/\//, '').replace(/\/$/, '')
    : (currentLang.value === 'zh' ? o.labelZh : o.labelEn)
})))

const blocked = computed(() => instanceHasInvalidChars.value ? t('instanceError') : !props.enabled ? t('autoDiscoveryDisabledWarn') : '')
const { preview, commandLock, error, refresh, copying, copied, copyCmd } = useAgentCommand(props, () => ({
  os: targetOs.value, instanceName: instance.value, version: version.value, channel: releaseChannel.value,
  useProxy: !!ghProxy.value, proxyUrl: ghProxy.value,
  mode: 'auto', name: name.value, autoUpdate: autoUpdate.value
}), blocked)

</script>

<template>
  <div class="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs">
    <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted p-3">
      <strong>{{ t('autoDiscoveryBtn') }} · {{ t(enabled ? 'stateOn' : 'stateOff') }}</strong>
      <a class="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1 font-medium hover:bg-accent" :href="adminSettingUrl(apiIndex, 'cloudflare', 'auto_discovery')">{{ t('manageDiscovery') }} <Icon aria-hidden="true" icon="tabler:arrow-up-right" width="13" class="shrink-0" /></a>
      <p class="basis-full text-xs text-muted-foreground">{{ currentLang === 'zh' ? '新探针首次上报时会自动添加服务器。安装命令含注册凭据，请勿公开。' : 'The first report from a new agent adds the server automatically. Keep the installation command private because it contains registration credentials.' }}</p>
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
      <div>
        <label class="mb-1 block font-medium text-foreground">{{ t('releaseChannelLabel') }}</label>
        <SegmentedControl v-model="releaseChannel" :options="releaseChannelOptions" size="sm" />
        <p class="mt-1 text-xs leading-relaxed text-muted-foreground">{{ t('releaseChannelHint') }}</p>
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
      <Switch v-model="autoUpdate" />
      <span>{{ t('serverAutoUpdate') }}</span>
    </label>

    <div class="space-y-1">
      <label class="block">{{ t('instanceLabel') }}
        <input v-model.trim="instance" type="text" class="mt-1 block h-9 w-full rounded-lg border border-input bg-background px-3 font-mono focus:border-emerald-500" :aria-invalid="instanceHasInvalidChars">
      </label>
      <p v-if="instanceHasInvalidChars" role="alert" class="text-rose-800 dark:text-rose-200">{{ t('instanceError') }}</p>
    </div>
    <p class="leading-relaxed text-muted-foreground">{{ t('multiPanelInstallHint') }}</p>
    <p v-if="settings.agent_report_host || settings.agent_report_path" class="rounded-lg bg-amber-500/10 px-3 py-2 leading-5 text-amber-800 dark:text-amber-300">{{ t('privateCommand') }}</p>
    <p v-if="settings.agent_report_host" class="rounded-lg bg-amber-100 px-3 py-2 text-amber-950 dark:bg-amber-950 dark:text-amber-100">{{ t('routeReminder') }}</p>
    <p class="text-xs leading-relaxed text-muted-foreground">{{ t('commandHint') }}</p>
    <p v-if="error" role="alert">{{ error }} <button type="button" @click="refresh">{{ t('retry') }}</button></p>
    <pre class="overflow-x-auto rounded-xl border border-border bg-muted/60 p-3.5 font-mono text-xs leading-relaxed text-foreground whitespace-pre-wrap break-all">{{ commandLock ? '—' : preview }}</pre>
  </div>

  <div class="flex shrink-0 justify-end gap-2 border-t border-border/70 px-5 py-3">
    <button type="button" class="h-8 rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground hover:bg-muted" @click="emit('close')">{{ t('cancelBtn') }}</button>
    <LockedControlGuard :block="false" :locked="!!commandLock" :reason="commandLock" :visible-reason="false">
      <button type="button" class="inline-flex h-8 items-center gap-1.5 rounded-lg bg-emerald-700 px-4 text-xs font-semibold text-white hover:bg-emerald-800 dark:bg-emerald-400 dark:text-slate-950" :disabled="copying" @click="copyCmd">
        <Icon :icon="copied ? 'tabler:check' : 'tabler:copy'" width="14" height="14" />
        <span>{{ copied ? t('copiedBtn') : t('copyFullCommand') }}</span>
      </button>
    </LockedControlGuard>
  </div>
</template>
