<script setup>
import CollapsibleSection from './CollapsibleSection.vue'
import { Icon } from '@iconify/vue'
import { computed, ref, watch } from 'vue'
import { showAdminToast } from '../../composables/useAdminSession.js'
import { useStackedModalLayer } from '../../composables/useStackedModalLayer.js'
import { adminPost, copyTextToClipboard } from '../../utils/adminApi.js'
import { getApiBaseByIndex } from '../../utils/config.js'
import { t } from './i18n.js'
import { buildUninstallCommand } from '../../../shared/installCommand.js'
import { hasInvalidInstanceChars } from '../../../shared/instanceCommand.js'
import SegmentedControl from './SegmentedControl.vue'

const UNINSTALL_OS_OPTIONS = [
  { value: 'linux', label: 'Linux' },
  { value: 'mac', label: 'macOS' },
  { value: 'windows', label: 'Windows' }
]

const props = defineProps({
  open: { type: Boolean, default: false },
  server: { type: Object, default: null },
  apiIndex: { type: Number, default: 0 }
})

const emit = defineEmits(['close', 'deleted'])

const targetOs = ref('linux')
const instance = ref('')
const instanceHasInvalidChars = computed(() => hasInvalidInstanceChars(instance.value))
const deleteAllInstances = ref(false)
const deleting = ref(false)
const copied = ref(false)
const errorMsg = ref('')

watch([targetOs, instance, deleteAllInstances], () => { copied.value = false })
watch(() => props.open, (isOpen) => {
  if (!isOpen) return
  instance.value = ''
  targetOs.value = 'linux'
  deleteAllInstances.value = false
  copied.value = false
  errorMsg.value = ''
})

const uninstallCommand = computed(() => buildUninstallCommand({
  host: getApiBaseByIndex(props.apiIndex),
  targetOs: targetOs.value,
  version: 'go',
  instance: instance.value,
  all: deleteAllInstances.value
}))

const copyUninstall = async () => {
  if (instanceHasInvalidChars.value && !deleteAllInstances.value) return
  if (await copyTextToClipboard(uninstallCommand.value)) {
    copied.value = true
    setTimeout(() => { copied.value = false }, 1600)
  }
}

const confirmDelete = async () => {
  if (!props.server || deleting.value) return
  deleting.value = true
  errorMsg.value = ''
  try {
    const res = await adminPost({ action: 'delete', id: props.server.id }, props.apiIndex)
    if (res.error) {
      errorMsg.value = res.error
      return
    }
    showAdminToast(`${props.server.name} ${t('deleteBtn')} ✓`, 'success')
    emit('deleted', props.server.id)
    emit('close')
  } finally {
    deleting.value = false
  }
}

const isVisible = computed(() => Boolean(props.open && props.server))
useStackedModalLayer(isVisible, () => emit('close'), {
  canClose: () => !deleting.value
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open && server"
      role="dialog"
      aria-modal="true"
      class="fixed inset-0 z-[55] flex items-center justify-center bg-black/50 p-4 backdrop-blur-[3px]"
      @click.self="!deleting && emit('close')"
    >
      <div class="max-h-[94vh] w-full max-w-lg overflow-y-auto rounded-2xl supports-[height:100dvh]:max-h-[94dvh] border border-border bg-card shadow-2xl">
        <div class="flex items-center justify-between gap-3 border-b border-border/70 px-5 py-3.5">
          <h3 class="truncate text-sm font-bold text-rose-600 dark:text-rose-400">{{ t('deleteServerTitle') }} · {{ server.name }}</h3>
          <button
            type="button"
            :disabled="deleting"
            :aria-label="t('close')"
            :title="t('close')"
            class="inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
            @click="emit('close')"
          >
            <Icon icon="tabler:x" width="16" height="16" />
          </button>
        </div>

        <div class="space-y-4 px-5 py-4 text-xs">
          <div class="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-rose-600 dark:text-rose-300">
            {{ t('deleteServerWarn') }}
          </div>

          <div>
            <div class="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <label class="font-medium text-muted-foreground">{{ t('uninstallCmdLabel') }}</label>
              <SegmentedControl v-model="targetOs" :options="UNINSTALL_OS_OPTIONS" size="sm" />
            </div>
          <CollapsibleSection id="uninstall_advanced" :title="t('uninstallAdvanced')" :tone="deleteAllInstances ? 'warning' : 'neutral'"
            :badge="deleteAllInstances ? t('allInstances') : instance || t('stateDefault')" @update:open="open => { if (!open) deleteAllInstances = false }">
            <label><input v-model="deleteAllInstances" type="checkbox"> {{ t('allInstances') }}</label>
            <label v-if="!deleteAllInstances" class="block">{{ t('instanceLabel') }}
              <input v-model.trim="instance" type="text" class="mt-1 block h-9 w-full rounded-lg border border-input bg-background px-3 font-mono focus:border-emerald-500" :aria-invalid="instanceHasInvalidChars">
            </label>
            <p v-if="instanceHasInvalidChars && !deleteAllInstances" role="alert" class="text-rose-800 dark:text-rose-200">{{ t('instanceError') }}</p>
          </CollapsibleSection>
            <div class="flex items-center gap-2 rounded-lg border border-border bg-muted/50 p-2">
              <pre class="min-w-0 flex-1 overflow-x-auto px-1 font-mono text-[11px] text-foreground">{{ instanceHasInvalidChars && !deleteAllInstances ? '—' : uninstallCommand }}</pre>
              <button type="button" class="shrink-0 rounded-md border border-border bg-card px-2.5 py-1 text-[11px] font-medium hover:bg-muted" @click="copyUninstall">
                {{ copied ? t('copiedBtn') : t('copyBtn') }}
              </button>
            </div>
          </div>

          <p v-if="errorMsg" class="text-rose-500">{{ errorMsg }}</p>
        </div>

        <div class="flex justify-end gap-2 border-t border-border/70 px-5 py-3">
          <button type="button" class="h-8 rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground hover:bg-muted" @click="emit('close')">{{ t('cancelBtn') }}</button>
          <button type="button" :disabled="deleting" class="h-8 rounded-lg bg-rose-600 px-4 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50" @click="confirmDelete">
            {{ deleting ? '...' : t('confirmDeleteBtn') }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>
