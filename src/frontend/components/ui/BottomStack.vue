<script setup>
import { Icon } from '@iconify/vue'
import { computed } from 'vue'
import { dismissAdminToast, useAdminSession } from '../../composables/useAdminSession.js'
import { overlayModalDepth } from '../../composables/useStackedModalLayer.js'
import { t } from '../../utils/i18n.js'

const { toastState } = useAdminSession()
const modalOpen = computed(() => overlayModalDepth.value > 0)
const isCompact = computed(() => Boolean(toastState.value.sameModal))
</script>

<template>
  <div
    data-bottom-stack
    :data-modal-open="String(modalOpen)"
    :data-same-modal="String(isCompact)"
    class="pointer-events-none fixed inset-x-3 bottom-[max(14px,env(safe-area-inset-bottom))] z-[60] flex flex-col items-center gap-2 sm:inset-x-auto sm:right-[max(20px,env(safe-area-inset-right))] sm:items-end"
  >
    <Transition name="fade">
      <div
        v-if="toastState.message"
        role="status"
        aria-live="polite"
        class="admin-toast pointer-events-auto flex max-w-[min(24rem,calc(100vw-24px))] items-center gap-2 rounded-xl border text-xs font-medium shadow-lg"
        :class="[
          isCompact ? 'px-3 py-1.5 shadow-md' : 'px-3.5 py-2.5',
          toastState.type === 'error'
            ? 'border-rose-500/40 bg-rose-50 text-rose-900 dark:bg-rose-950/95 dark:text-rose-200'
            : 'border-emerald-500/40 bg-emerald-50 text-emerald-900 dark:bg-emerald-950/95 dark:text-emerald-200'
        ]"
      >
        <Icon
          :icon="toastState.type === 'error' ? 'tabler:alert-circle' : 'tabler:circle-check'"
          width="16"
          height="16"
          class="shrink-0"
        />
        <span class="min-w-0 wrap-anywhere">{{ toastState.message }}</span>
        <button
          type="button"
          class="ml-1 inline-flex size-6 shrink-0 items-center justify-center rounded-md opacity-70 transition-opacity hover:opacity-100"
          :aria-label="t('close')"
          @click="dismissAdminToast"
        >
          <Icon icon="tabler:x" width="14" height="14" />
        </button>
      </div>
    </Transition>
  </div>
</template>
