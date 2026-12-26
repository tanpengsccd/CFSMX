<script setup>
import { useAgentCommand } from './useAgentCommand.js'
import { Icon } from '@iconify/vue'
import { computed, ref, watch } from 'vue'
import { useStackedModalLayer } from '../../composables/useStackedModalLayer.js'
import { GH_PROXY_OPTIONS } from '../../utils/adminApi.js'
import { currentLang, t } from './i18n.js'
import LockedControlGuard from './LockedControlGuard.vue'
import { hasInvalidInstanceChars } from '../../../shared/instanceCommand.js'
import SegmentedControl from './SegmentedControl.vue'
import CollapsibleSection from './CollapsibleSection.vue'

const TARGET_OS_OPTIONS = [
  { value: 'linux', label: 'Linux / macOS' },
  { value: 'windows', label: 'Windows (PS)' },
  { value: 'docker', label: 'Docker' }
]

const props = defineProps({
  open: { type: Boolean, default: false },
  server: { type: Object, default: null },
  settings: { type: Object, default: () => ({}) },
  apiIndex: { type: Number, default: 0 }
})

const emit = defineEmits(['close'])

const targetOs = ref('linux')
const instance = ref('')
const instanceHasInvalidChars = computed(() => targetOs.value !== 'docker' && hasInvalidInstanceChars(instance.value))
const installMode = ref('current-user')
const ghProxy = ref('')
const releaseChannel = ref('')
const version = ref('')
const pingSource = ref('')

watch(targetOs, os => {
  if (os !== 'linux') installMode.value = 'current-user'
  if (os === 'docker') ghProxy.value = pingSource.value = instance.value = ''
}, { flush: 'sync' })

watch(() => props.open, (isOpen) => {
  if (!isOpen) return
  instance.value = ''
  targetOs.value = 'linux'
  installMode.value = 'current-user'
  ghProxy.value = ''
  releaseChannel.value = ''
  version.value = ''
  pingSource.value = ''
})

const installModeOptions = computed(() => [
  { value: 'current-user', label: t('installModeCurrent') },
  { value: 'cfsm-user', label: t('installModeCfsm') }
])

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

const blocked = computed(() => instanceHasInvalidChars.value ? t('instanceError') : '')
const { preview, commandLock, error, refresh, copying, copied, copyCmd } = useAgentCommand(props, () => props.open && props.server && ({
  os: targetOs.value, instanceName: instance.value, version: version.value, channel: releaseChannel.value,
  useProxy: !!ghProxy.value, proxyUrl: targetOs.value === 'docker' ? '' : ghProxy.value,
  mode: 'server', serverId: props.server.id, installMode: installMode.value, probeSource: targetOs.value === 'docker' ? '' : pingSource.value
}), blocked)

const isVisible = computed(() => Boolean(props.open && props.server))
useStackedModalLayer(isVisible, () => emit('close'))
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open && server"
      role="dialog"
      aria-modal="true"
      class="fixed inset-0 z-[55] flex items-center justify-center bg-black/50 p-4 backdrop-blur-[3px]"
      @click.self="emit('close')"
    >
      <div class="flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl">
        <div class="flex shrink-0 items-center justify-between border-b border-border/70 px-5 py-3.5">
          <div class="min-w-0">
            <h3 class="truncate text-sm font-bold text-foreground">{{ t('copyCmdTitle') }} · {{ server.name }}</h3>
            <p class="mt-0.5 truncate font-mono text-xs text-muted-foreground">{{ server.id }}</p>
          </div>
          <button
            type="button"
            :aria-label="t('close')"
            :title="t('close')"
            class="inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
            @click="emit('close')"
          >
            <Icon icon="tabler:x" width="16" height="16" />
          </button>
        </div>

        <div class="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs">
          <div>
            <label class="mb-1 block font-medium text-foreground">{{ t('targetOsLabel') }}</label>
            <SegmentedControl v-model="targetOs" :options="TARGET_OS_OPTIONS" size="sm" />
          </div>
          <div v-if="targetOs !== 'docker'">
            <label class="mb-1 block font-medium text-foreground">{{ t('ghProxyLabel') }}</label>
            <SegmentedControl v-model="ghProxy" :options="ghProxyOptions" size="sm" />
          </div>
          <CollapsibleSection id="install_options" :title="t('installAdvanced')"
            :badge="version || releaseChannel || instance || pingSource || installMode !== 'current-user' ? t('customized') : t('stateDefault')">
            <div>
              <label class="mb-1 block font-medium text-foreground">{{ t('releaseChannelLabel') }}</label>
              <SegmentedControl v-model="releaseChannel" :options="releaseChannelOptions" size="sm" />
              <p class="mt-1 text-xs leading-relaxed text-muted-foreground">{{ t('releaseChannelHint') }}</p>
            </div>
            <div v-if="targetOs === 'linux'">
              <label class="mb-1 block font-medium text-foreground">{{ t('installModeLabel') }}</label>
              <SegmentedControl v-model="installMode" :options="installModeOptions" size="sm" />
            </div>
            <div class="w-36">
              <label class="mb-1 block font-medium text-foreground">{{ t('agentVersionLabel') }}</label>
              <input v-model.trim="version" type="text" placeholder="latest" class="h-8 w-full rounded-lg border border-input bg-background px-2.5 font-mono text-foreground focus:border-emerald-500 focus:outline-none">
            </div>
            <div v-if="targetOs !== 'docker'" class="space-y-1">
              <label class="block">{{ t('instanceLabel') }}
                <input v-model.trim="instance" type="text" class="mt-1 block h-9 w-full rounded-lg border border-input bg-background px-3 font-mono focus:border-emerald-500" :aria-invalid="instanceHasInvalidChars">
              </label>
              <p v-if="instanceHasInvalidChars" role="alert" class="text-rose-800 dark:text-rose-200">{{ t('instanceError') }}</p>
            </div>
            <label v-if="targetOs !== 'docker'" class="block">{{ t('pingSource') }}
              <input v-model.trim="pingSource" type="text" class="mt-1 block h-9 w-full rounded-lg border border-input bg-background px-3 font-mono focus:border-emerald-500">
            </label>
            <p v-if="targetOs !== 'docker'" class="leading-relaxed text-muted-foreground">{{ t('multiPanelInstallHint') }}</p>
          </CollapsibleSection>
          <p v-if="settings.agent_report_host || settings.agent_report_path" class="rounded-lg bg-amber-500/10 px-3 py-2 leading-5 text-amber-800 dark:text-amber-300">{{ t('privateCommand') }}</p>
          <p v-if="settings.agent_report_host" class="rounded-lg bg-amber-100 px-3 py-2 text-amber-950 dark:bg-amber-950 dark:text-amber-100">{{ t('routeReminder') }}</p>
          <p class="text-xs leading-relaxed text-muted-foreground">{{ t('commandHint') }}</p>
          <p v-if="error" role="alert">{{ error }} <button type="button" @click="refresh">{{ t('retry') }}</button></p>
          <pre class="overflow-x-auto rounded-xl border border-border bg-muted/60 p-3.5 font-mono text-xs leading-relaxed text-foreground whitespace-pre-wrap break-all">{{ commandLock ? '—' : preview }}</pre>
        </div>

        <div class="flex shrink-0 items-center justify-end border-t border-border/70 px-5 py-3">
          <div class="flex gap-2">
            <button type="button" class="h-8 rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground hover:bg-muted" @click="emit('close')">{{ t('cancelBtn') }}</button>
            <LockedControlGuard :block="false" :locked="!!commandLock" :reason="commandLock" :visible-reason="false">
              <button type="button" class="inline-flex h-8 items-center gap-1.5 rounded-lg bg-emerald-700 px-4 text-xs font-semibold text-white hover:bg-emerald-800 dark:bg-emerald-400 dark:text-slate-950" :disabled="copying" @click="copyCmd">
                <Icon :icon="copied ? 'tabler:check' : 'tabler:copy'" width="14" height="14" />
                <span>{{ copied ? t('copiedBtn') : t('copyFullCommand') }}</span>
              </button>
            </LockedControlGuard>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>
