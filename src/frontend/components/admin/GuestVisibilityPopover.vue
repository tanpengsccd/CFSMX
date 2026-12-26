<script setup>
import { Icon } from '@iconify/vue'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { GUEST_HIDDEN_METRIC_ITEMS, getGuestMetricLabel } from '../../../shared/guestHiddenMetrics.js'
import { useStackedModalLayer } from '../../composables/useStackedModalLayer.js'
import { currentLang, t } from '../../utils/i18n.js'
import { isNarrowViewport } from '../../utils/viewport.js'
import Switch from './Switch.vue'

const props = defineProps({
  open: { type: Boolean, default: false },
  hiddenMetrics: { type: Array, default: () => [] },
  anchorEl: { type: Object, default: null }
})

const emit = defineEmits(['close', 'toggle', 'reset-all', 'preview-guest'])

const panelRef = ref(null)
const narrow = ref(isNarrowViewport())
const updateNarrow = () => { narrow.value = isNarrowViewport() }

const hiddenSet = computed(() => new Set(props.hiddenMetrics || []))
const hiddenCount = computed(() => hiddenSet.value.size)

// Mobile sheet uses stacked modal layer (capture Escape + body scroll lock).
// Desktop popover also listens to capture Escape & outside click so LIFO stack closes popover before exiting edit mode.
const mobileSheetOpen = computed(() => props.open && narrow.value)
useStackedModalLayer(mobileSheetOpen, () => emit('close'))

const onDesktopKeydown = (e) => {
  if (!props.open || narrow.value || e.key !== 'Escape') return
  e.preventDefault()
  e.stopPropagation()
  emit('close')
}

const onDesktopPointerDown = (e) => {
  if (!props.open || narrow.value) return
  if (panelRef.value?.contains(e.target)) return
  if (props.anchorEl?.contains?.(e.target)) return
  emit('close')
}

onMounted(() => {
  window.addEventListener('resize', updateNarrow)
  window.addEventListener('keydown', onDesktopKeydown, true)
  document.addEventListener('pointerdown', onDesktopPointerDown)
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', updateNarrow)
  window.removeEventListener('keydown', onDesktopKeydown, true)
  document.removeEventListener('pointerdown', onDesktopPointerDown)
})
</script>

<template>
  <!-- Desktop 280px flat popover -->
  <div
    v-if="open && !narrow"
    ref="panelRef"
    role="dialog"
    :aria-label="t('guestHidePopoverTitle')"
    data-guest-popover
    class="cf-guest-popover absolute left-0 top-[calc(100%+6px)] z-[45] w-[280px] max-w-[calc(100vw-24px)] rounded-xl border border-border bg-popover p-2.5 text-xs text-popover-foreground shadow-lg shadow-slate-900/15 dark:border-white/15 dark:shadow-black/60"
  >
    <div class="mb-1.5 flex items-center justify-between gap-2 border-b border-border pb-2">
      <div class="min-w-0">
        <div class="truncate text-[12.5px] font-semibold text-foreground">
          {{ t('guestHidePopoverTitle') }}（{{ t('guestHidePopoverCount', { count: hiddenCount }) }}）
        </div>
        <div class="mt-0.5 truncate text-[11.5px] text-muted-foreground">
          {{ t('guestHidePopoverSub') }}
        </div>
      </div>
      <button
        type="button"
        class="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        :aria-label="t('close')"
        @click="emit('close')"
      >
        <Icon icon="tabler:x" width="15" height="15" />
      </button>
    </div>

    <div class="max-h-[min(510px,calc(100dvh-180px))] space-y-0.5 overflow-y-auto pr-0.5">
      <div
        v-for="item in GUEST_HIDDEN_METRIC_ITEMS"
        :key="item.key"
        :data-guest-item="item.key"
        :data-hidden="hiddenSet.has(item.key)"
        class="flex min-h-[30px] cursor-pointer items-center justify-between gap-2 overflow-hidden rounded-lg px-2 py-0.5 select-none transition-colors hover:bg-muted/75"
        @click="emit('toggle', item.key)"
      >
        <div class="flex min-w-0 items-center gap-1.5">
          <Icon
            :icon="hiddenSet.has(item.key) ? 'tabler:eye-off' : 'tabler:eye'"
            width="14"
            height="14"
            class="shrink-0"
            :class="hiddenSet.has(item.key) ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground'"
          />
          <span
            class="truncate text-[12.5px]"
            :class="hiddenSet.has(item.key) ? 'font-semibold text-amber-800 dark:text-amber-300' : 'text-foreground'"
          >
            {{ getGuestMetricLabel(item.key, currentLang) }}
          </span>
        </div>
        <Switch
          class="!my-0 !mx-0 shrink-0"
          :checked="hiddenSet.has(item.key)"
          :label="getGuestMetricLabel(item.key, currentLang)"
          @toggle="emit('toggle', item.key)"
        />
      </div>
    </div>

    <div class="mt-1.5 flex items-center justify-between gap-2 border-t border-border pt-2 text-[11.5px] text-muted-foreground">
      <span>{{ t('guestHidePopoverFoot') }}</span>
      <button
        type="button"
        :disabled="hiddenCount === 0"
        class="rounded-md px-2 py-1 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-500/10 disabled:cursor-default disabled:opacity-45 dark:text-emerald-400"
        @click="emit('reset-all')"
      >
        {{ t('guestHideResetAll') }}
      </button>
    </div>
  </div>

  <!-- Mobile (< 768px) Bottom Sheet -->
  <Teleport to="body">
    <div
      v-if="open && narrow"
      data-guest-sheet-backdrop
      class="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0"
      @click.self="emit('close')"
    >
      <div
        role="dialog"
        aria-modal="true"
        :aria-label="t('guestHidePopoverTitle')"
        data-guest-sheet
        class="cf-guest-sheet flex max-h-[82dvh] w-full flex-col rounded-t-2xl border-t border-border bg-popover px-3.5 pb-[max(14px,env(safe-area-inset-bottom))] pt-2.5 text-popover-foreground shadow-2xl"
        @click.stop
      >
        <div class="mx-auto mb-2.5 h-1 w-9 shrink-0 rounded-full bg-border" aria-hidden="true" />
        <div class="mb-2 flex items-center justify-between gap-2 border-b border-border pb-2.5">
          <div class="min-w-0">
            <div class="truncate text-sm font-semibold text-foreground">
              {{ t('guestHidePopoverTitle') }}（{{ t('guestHidePopoverCount', { count: hiddenCount }) }}）
            </div>
            <div class="mt-0.5 truncate text-xs text-muted-foreground">
              {{ t('guestHideSheetSub') }}
            </div>
          </div>
          <button
            type="button"
            class="inline-flex min-h-10 shrink-0 items-center justify-center rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground hover:bg-muted"
            @click="emit('close')"
          >
            {{ t('guestHideDone') }}
          </button>
        </div>

        <div class="min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain py-1">
          <div
            v-for="item in GUEST_HIDDEN_METRIC_ITEMS"
            :key="item.key"
            :data-guest-item="item.key"
            :data-hidden="hiddenSet.has(item.key)"
            class="flex min-h-11 cursor-pointer items-center justify-between gap-3 overflow-hidden rounded-lg px-2 py-1 select-none transition-colors active:bg-muted"
            @click="emit('toggle', item.key)"
          >
            <div class="flex min-w-0 items-center gap-2">
              <Icon
                :icon="hiddenSet.has(item.key) ? 'tabler:eye-off' : 'tabler:eye'"
                width="16"
                height="16"
                class="shrink-0"
                :class="hiddenSet.has(item.key) ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground'"
              />
              <span
                class="truncate text-[13px]"
                :class="hiddenSet.has(item.key) ? 'font-semibold text-amber-800 dark:text-amber-300' : 'text-foreground'"
              >
                {{ getGuestMetricLabel(item.key, currentLang) }}
              </span>
            </div>
            <Switch
              class="!my-0 !mx-0 shrink-0"
              :checked="hiddenSet.has(item.key)"
              :label="getGuestMetricLabel(item.key, currentLang)"
              @toggle="emit('toggle', item.key)"
            />
          </div>
        </div>

        <div class="mt-2 flex items-center justify-between gap-2 border-t border-border pt-2.5">
          <button
            type="button"
            :disabled="hiddenCount === 0"
            class="inline-flex min-h-11 items-center rounded-lg px-3 text-xs font-semibold text-emerald-700 hover:bg-emerald-500/10 disabled:cursor-default disabled:opacity-45 dark:text-emerald-400"
            @click="emit('reset-all')"
          >
            {{ t('guestHideResetAll') }}
          </button>
          <button
            type="button"
            class="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 text-xs font-semibold text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300"
            @click="emit('preview-guest')"
          >
            <Icon icon="tabler:eye" width="15" height="15" />
            <span>{{ t('guestHidePreviewNow') }}</span>
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.cf-guest-popover {
  transform-origin: top left;
  animation: cfGuestPopIn 150ms cubic-bezier(0.23, 1, 0.32, 1);
}
.cf-guest-sheet {
  animation: cfGuestSheetIn 220ms cubic-bezier(0.32, 0.72, 0, 1);
}
@keyframes cfGuestPopIn {
  from { opacity: 0; transform: scale(0.96) translateY(-4px); }
  to { opacity: 1; transform: scale(1) translateY(0); }
}
@keyframes cfGuestSheetIn {
  from { opacity: 0; transform: translateY(100%); }
  to { opacity: 1; transform: translateY(0); }
}
@media (prefers-reduced-motion: reduce) {
  .cf-guest-popover,
  .cf-guest-sheet {
    animation: none;
  }
}
</style>
