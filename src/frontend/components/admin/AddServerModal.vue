<script setup>
import { Icon } from '@iconify/vue'
import { nextTick, ref, watch } from 'vue'
import { showAdminToast } from '../../composables/useAdminSession.js'
import { adminPost } from '../../utils/adminApi.js'
import { t } from '../../utils/i18n.js'

const props = defineProps({
  open: { type: Boolean, default: false },
  groups: { type: Array, default: () => [] },
  apiIndex: { type: Number, default: 0 }
})

const emit = defineEmits(['close', 'created'])

const nameRef = ref(null)
const name = ref('')
const group = ref('')
const saving = ref(false)
const errorMsg = ref('')

watch(() => props.open, async (isOpen) => {
  if (!isOpen) return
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
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[3px]"
      @click.self="emit('close')"
    >
      <form class="w-full max-w-sm rounded-2xl border border-border bg-card shadow-2xl" @submit.prevent="submit">
        <div class="flex items-center justify-between border-b border-border/70 px-5 py-3.5">
          <h3 class="text-sm font-bold text-foreground">{{ t('addServerTitle') }}</h3>
          <button type="button" class="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground" @click="emit('close')">
            <Icon icon="tabler:x" width="16" height="16" />
          </button>
        </div>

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
  </Teleport>
</template>
