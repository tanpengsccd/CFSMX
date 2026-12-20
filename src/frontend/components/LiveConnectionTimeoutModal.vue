<script setup>
import { Icon } from '@iconify/vue'
import { t } from '../utils/i18n.js'
import ModalDialog from './ui/ModalDialog.vue'

defineProps({
  open: { type: Boolean, default: false }
})

const emit = defineEmits(['close', 'continue'])
</script>

<template>
  <ModalDialog
    :open="open"
    :title="t('wsTimeoutTitle')"
    max-width-class="max-w-md"
    @update:open="val => { if (!val) emit('close') }"
  >
    <template #header-prefix>
      <Icon icon="tabler:clock-pause" width="18" height="18" class="text-amber-500" />
    </template>

    <div class="space-y-4 text-xs">
      <p class="leading-relaxed text-muted-foreground">
        {{ t('wsTimeoutMessage') }}
      </p>
      <div class="flex justify-end gap-2">
        <button
          type="button"
          class="rounded-md border border-border px-3 py-1.5 font-medium hover:bg-muted"
          @click="emit('close')"
        >
          {{ t('close') }}
        </button>
        <button
          type="button"
          class="rounded-md bg-emerald-600 px-3.5 py-1.5 font-semibold text-white hover:bg-emerald-700"
          @click="emit('continue')"
        >
          {{ t('wsContinue') }}
        </button>
      </div>
    </div>
  </ModalDialog>
</template>
