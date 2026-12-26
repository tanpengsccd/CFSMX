<script setup>
import ControlIcon from './ControlIcon.vue'
import { onBeforeUnmount, watch } from 'vue'
import {
  acquireBodyScrollLock,
  getOverlayStackDepth,
  registerRouteOverlayCleanup,
  releaseBodyScrollLock
} from '../../composables/useStackedModalLayer.js'
import { t } from '../../utils/i18n.js'

const props = defineProps({
  open: { type: Boolean, default: false },
  title: { type: String, default: '' },
  maxWidthClass: { type: String, default: 'max-w-5xl' }
})

const emit = defineEmits(['update:open', 'close'])

const close = () => {
  if (!props.open) return
  emit('update:open', false)
  emit('close')
}

const onKeydown = (e) => {
  if (e.key === 'Escape' && props.open && getOverlayStackDepth() === 0) {
    close()
  }
}

let scrollLocked = false
let unregisterRouteCleanup = null

const lock = () => {
  if (scrollLocked) return
  scrollLocked = true
  if (typeof document !== 'undefined') {
    document.addEventListener('keydown', onKeydown)
  }
  unregisterRouteCleanup = registerRouteOverlayCleanup(close)
  acquireBodyScrollLock()
}

const unlock = () => {
  if (!scrollLocked) return
  scrollLocked = false
  if (typeof document !== 'undefined') {
    document.removeEventListener('keydown', onKeydown)
  }
  unregisterRouteCleanup?.()
  unregisterRouteCleanup = null
  releaseBodyScrollLock()
}

watch(() => props.open, (isOpen) => {
  if (isOpen) lock()
  else unlock()
}, { immediate: true })

onBeforeUnmount(() => {
  unlock()
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      @click.self="close"
    >
      <div
        class="relative flex max-h-[90vh] supports-[height:100dvh]:max-h-[90dvh] w-full flex-col overflow-hidden rounded-xl border border-emerald-500/20 bg-background text-foreground shadow-2xl shadow-emerald-950/20"
        :class="maxWidthClass"
      >
        <div class="emerald-ambient pointer-events-none absolute inset-x-0 top-0 h-28 opacity-75" />
        <div class="relative z-10 flex flex-wrap items-center justify-between gap-x-2 gap-y-2 border-b border-border/70 px-4 py-3 sm:flex-nowrap sm:gap-3">
          <div class="order-1 flex min-w-0 flex-1 items-center gap-2">
            <slot name="header-prefix" />
            <h2 class="min-w-0 break-words line-clamp-2 text-base font-semibold leading-snug sm:line-clamp-none sm:truncate">
              {{ title }}
            </h2>
          </div>
          <div
            v-if="$slots['header-actions']"
            class="order-3 flex w-full flex-wrap items-center justify-end gap-1.5 sm:order-2 sm:w-auto sm:shrink-0 sm:flex-nowrap"
          >
            <slot name="header-actions" />
          </div>
          <button
            type="button"
            class="order-2 inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground sm:order-3"
            :aria-label="t('close')"
            :title="t('close')"
            @click="close"
          >
            <ControlIcon name="close" :size="18" />
          </button>
        </div>
        <div class="relative z-10 flex-1 overflow-y-auto p-4">
          <slot />
        </div>
      </div>
    </div>
  </Teleport>
</template>
