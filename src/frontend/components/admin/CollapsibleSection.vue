<script setup>
import { Icon } from '@iconify/vue'
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import DependencyChips from './DependencyChips.vue'
import { showAdminToast } from '../../composables/useAdminSession.js'

const props = defineProps({
  compactBadge: Boolean,
  id: { type: String, required: true },
  title: { type: String, required: true },
  subtitle: String,
  icon: { type: String, default: 'tabler:adjustments' },
  badge: String,
  tone: { type: String, default: 'neutral' },
  locked: Boolean,
  lockReason: String,
  depChips: Array,
  lockActionLabel: String,
  onLockAction: Function,
  defaultOpen: Boolean,
  storageKey: String,
  open: { type: Boolean, default: undefined }
})
const emit = defineEmits(['update:open'])

function readInitialOpen() {
  if (props.storageKey && typeof localStorage !== 'undefined') {
    try {
      const saved = localStorage.getItem(props.storageKey)
      if (saved === '1') return false
      if (saved === '0') return true
    } catch {}
  }
  return Boolean(props.defaultOpen)
}

const local = ref(readInitialOpen())
const expanded = computed(() => !props.locked && (props.open ?? local.value))
const overflowVisible = ref(expanded.value)
let settleTimer = null

watch(expanded, (isOpen) => {
  if (settleTimer) clearTimeout(settleTimer)
  if (!isOpen) {
    overflowVisible.value = false
  } else {
    settleTimer = setTimeout(() => {
      if (expanded.value) overflowVisible.value = true
    }, 250)
  }
})

onBeforeUnmount(() => {
  if (settleTimer) clearTimeout(settleTimer)
})

function setOpen(value) {
  if (value && props.locked) {
    showAdminToast(props.lockReason, 'error')
    return
  }
  local.value = value
  if (props.storageKey && typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(props.storageKey, value ? '0' : '1')
    } catch {}
  }
  emit('update:open', value)
}
defineExpose({ expand: () => setOpen(true) })
</script>

<template>
  <section
    :data-setting-id="id"
    :data-section-collapsed="String(!expanded)"
    class="setting-section min-w-0 scroll-my-24 rounded-xl border border-border bg-card bg-clip-padding text-xs text-foreground"
    :class="overflowVisible ? 'overflow-visible' : 'overflow-clip'"
    :data-locked="locked || undefined"
    @reveal-setting="setOpen(true)"
    @invalid.capture="setOpen(true)"
  >
    <div class="flex flex-wrap items-center">
      <h2 class="min-w-0 grow" :class="locked || $slots.actions ? 'basis-96' : 'basis-0'">
        <button
          type="button"
          data-section-toggle
          :aria-disabled="locked"
          :class="{ 'cursor-not-allowed': locked }"
          :aria-expanded="expanded"
          :aria-controls="'body-' + id"
          class="section-trigger flex w-full items-center gap-3 rounded-xl p-4 text-left sm:px-5"
          @click="setOpen(!expanded)"
        >
          <span class="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
            <Icon role="presentation" aria-hidden="true" :icon="icon" width="18" />
          </span>
          <span class="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
            <span class="min-w-0 grow basis-56 wrap-anywhere">
              <span class="block text-sm font-semibold leading-5">{{ title }}</span>
              <span v-if="subtitle" class="mt-1 block text-xs font-normal text-muted-foreground">{{ subtitle }}</span>
            </span>
            <slot name="summary" />
            <span v-if="badge" class="max-w-full rounded-lg px-2 py-1 text-xs font-medium tabular-nums"
              :class="[
                compactBadge ? 'whitespace-nowrap shrink-0' : 'wrap-anywhere',
                tone === 'on'
                  ? 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
                  : tone === 'warning'
                    ? 'bg-amber-500/10 text-amber-900 dark:text-amber-300'
                    : 'bg-muted text-muted-foreground'
              ]"
            >{{ badge }}</span>
            <DependencyChips v-if="depChips?.length" class="basis-full" :items="depChips" />
            <span v-if="locked" class="basis-full font-medium text-amber-900 dark:text-amber-200">{{ lockReason }}</span>
          </span>
          <Icon role="presentation" aria-hidden="true" :icon="locked ? 'tabler:lock' : 'tabler:chevron-down'" width="17" class="cf-chevron shrink-0 text-muted-foreground" />
        </button>
      </h2>
      <div v-if="$slots.actions" class="flex max-w-full items-center px-4 pb-3 sm:py-2">
        <slot name="actions" />
      </div>
      <div v-if="locked && (lockActionLabel || $slots.unlock)" class="flex max-w-full flex-wrap gap-2 px-4 pb-3 sm:py-3">
        <button v-if="lockActionLabel" type="button" class="action" @click="onLockAction?.()">{{ lockActionLabel }} <Icon aria-hidden="true" icon="tabler:arrow-up-right" width="13" class="shrink-0" /></button>
        <slot name="unlock" />
      </div>
    </div>
    <div
      :id="'body-' + id"
      class="cf-collapse-grid"
      :data-open="expanded"
      :data-overflow="overflowVisible ? 'visible' : 'hidden'"
      :inert="!expanded"
    >
      <div class="cf-collapse-inner">
        <div class="space-y-4 border-t border-border p-4 sm:p-5">
          <slot />
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.setting-section:not(.routing) .setting-section {
  border-color: color-mix(in srgb, var(--border) 65%, transparent);
  background: color-mix(in srgb, var(--muted) 20%, transparent);
}
.setting-section:not(.routing) .setting-section > div > h2 > .section-trigger { padding: 12px; }
@media (max-width: 639px) {
  .setting-section > .cf-collapse-grid > .cf-collapse-inner > div { padding: 12px; }
  .routing > .cf-collapse-grid > .cf-collapse-inner > div { padding: 6px; }
}
@media (hover: hover) and (pointer: fine) {
  .section-trigger:hover { background: var(--muted); }
}
.section-trigger { transition: background-color 120ms ease; }
</style>
