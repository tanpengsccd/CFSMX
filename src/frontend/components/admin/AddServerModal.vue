<script setup>
import { Icon } from '@iconify/vue'
import { computed, nextTick, ref, watch } from 'vue'
import { showAdminToast } from '../../composables/useAdminSession.js'
import { adminPost } from '../../utils/adminApi.js'
import { t } from './i18n.js'
import AutoDiscoveryPanel from './AutoDiscoveryPanel.vue'
import SegmentedControl from './SegmentedControl.vue'
import { useStackedModalLayer } from '../../composables/useStackedModalLayer.js'

const props = defineProps({
  open: { type: Boolean, default: false },
  apiSecret: String,
  settings: { type: Object, default: () => ({}) },
  groups: { type: Array, default: () => [] },
  apiIndex: { type: Number, default: 0 }
})

const emit = defineEmits(['close', 'created'])
const mode = ref('manual')
const nameRef = ref(null)
const name = ref('')
const group = ref('')
const saving = ref(false)
const errorMsg = ref('')
useStackedModalLayer(computed(() => props.open), () => emit('close'), { canClose: () => !saving.value })

watch(() => props.open, async (isOpen) => {
  if (!isOpen) return
  mode.value = 'manual'
  name.value = ''
  group.value = ''
  errorMsg.value = ''
  await nextTick()
  nameRef.value?.focus()
})

const submit = async () => {
  if (!name.value.trim() || saving.value) return
  saving.value = true
  errorMsg.value = ''
  try {
    const res = await adminPost({
      action: 'add',
      name: name.value.trim(),
      server_group: group.value.trim() || 'Default'
    }, props.apiIndex)
    if (res.error) {
      errorMsg.value = res.error
      return
    }
    showAdminToast(`${name.value.trim()} ✓`, 'success')
    emit('created', res.data?.id || '')
    emit('close')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      role="dialog" aria-modal="true" :aria-label="t('addServerTitle')"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[3px]"
      @click.self="emit('close')"
    >
      <div class="flex max-h-[94vh] w-full max-w-xl flex-col rounded-2xl border border-border bg-card shadow-2xl supports-[height:100dvh]:max-h-[94dvh]">
        <div class="flex items-center justify-between border-b border-border/70 px-5 py-3.5">
          <h3 class="text-sm font-bold text-foreground">{{ t('addServerTitle') }}</h3>
          <button type="button" :aria-label="t('close')" class="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground" @click="emit('close')">
            <Icon icon="tabler:x" width="16" height="16" />
          </button>
        </div>
        <div class="px-5 pt-4">
          <SegmentedControl v-model="mode" :aria-label="t('addServerTitle')" :disabled="saving"
            :options="[{ value: 'manual', label: t('manualAdd') }, { value: 'auto', label: t('autoDiscoveryBtn') }]" />
        </div>
        <AutoDiscoveryPanel v-if="mode === 'auto'" :api-index="apiIndex" :api-secret="apiSecret" :settings="settings"
          :site-ua="settings.ua || 'cfsm'" :enabled="String(settings.auto_discovery) === 'true'" @close="emit('close')" />
        <form v-else class="min-h-0 overflow-y-auto" @submit.prevent="submit">
        <div class="space-y-3.5 px-5 py-4 text-xs">
          <div>
            <label class="mb-1.5 block font-medium text-foreground">{{ t('serverNameLabel') }} *</label>
            <input
              ref="nameRef"
              v-model.trim="name"
              type="text"
              required
              placeholder="e.g. JP-Tokyo-01"
              class="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
            >
          </div>
          <div>
            <label class="mb-1.5 block font-medium text-foreground">{{ t('serverGroupLabel') }}</label>
            <input
              v-model.trim="group"
              list="emerald-add-server-groups"
              type="text"
              placeholder="Default"
              class="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
            >
            <datalist id="emerald-add-server-groups">
              <option v-for="g in groups.filter(x => x !== 'all')" :key="g" :value="g" />
            </datalist>
          </div>
          <p v-if="errorMsg" class="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-rose-600 dark:text-rose-400">
            {{ errorMsg }}
          </p>
        </div>

        <div class="flex items-center justify-end gap-2 border-t border-border/70 px-5 py-3">
          <button type="button" class="h-8 rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground hover:bg-muted" @click="emit('close')">
            {{ t('cancelBtn') }}
          </button>
          <button
            type="submit"
            :disabled="saving || !name.trim()"
            class="h-8 rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-slate-950"
          >
            {{ saving ? '...' : t('createBtn') }}
          </button>
        </div>
        </form>
      </div>
    </div>
  </Teleport>
</template>
