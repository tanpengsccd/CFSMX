<script setup>
import { Icon } from '@iconify/vue'
import ControlIcon from './ui/ControlIcon.vue'
import { usePopover } from '../composables/usePopover.js'
import { computed, ref } from 'vue'
import { currentLang, t } from '../utils/i18n.js'
import { getColumnLabel, getColumnPurpose } from '../utils/tableColumns.js'

const props = defineProps({
  availableColumns: { type: Array, default: () => [] },
  hiddenColumns: { type: Array, default: () => [] },
  sysConfig: { type: Object, default: () => ({}) },
  disabled: { type: Boolean, default: false }
})

const emit = defineEmits(['toggle-hide', 'reset'])

const { root: rootRef, panel, open, narrow } = usePopover()
const dropUp = ref(false)
const listMaxHeightPx = ref(280)

const toggleOpen = () => {
  if (props.disabled) return
  if (!open.value && rootRef.value && typeof window !== 'undefined') {
    const rect = rootRef.value.getBoundingClientRect()
    const spaceBelow = window.innerHeight - rect.bottom - 20
    const spaceAbove = rect.top - 20
    dropUp.value = spaceBelow < 320 && spaceAbove > spaceBelow
    const available = Math.max(140, (dropUp.value ? spaceAbove : spaceBelow) - 120)
    listMaxHeightPx.value = Math.min(280, Math.round(available))
  }
  open.value = !open.value
}

const hiddenSet = computed(() => new Set(props.hiddenColumns))

</script>

<template>
  <div ref="rootRef" class="relative">
    <button
      type="button"
      :disabled="disabled"
      :aria-disabled="disabled ? 'true' : undefined"
      class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border/70 bg-card px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:border-emerald-500/40 hover:text-foreground disabled:cursor-not-allowed disabled:bg-muted disabled:opacity-45 disabled:hover:border-border/70 disabled:hover:text-muted-foreground"
      :class="!disabled && open && 'border-emerald-500/50 text-emerald-600 dark:text-emerald-400'"
      :title="disabled ? t('colManagerListOnlyTip') : t('colManagerTitle')"
      :aria-expanded="disabled ? undefined : open" @click.stop="toggleOpen"
    >
      <Icon icon="tabler:columns-3" width="15" height="15" />
      <span>{{ t('colManager') }}</span>
    </button>

    <Teleport to="body" :disabled="!narrow">
    <div
      ref="panel"
      v-if="open && !disabled"
      class="cf-popover absolute left-0 z-40 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-popover p-3 text-xs text-popover-foreground shadow-xl shadow-black/20 dark:shadow-black/50"
      :class="dropUp ? 'bottom-10' : 'top-10'"
    >
      <div class="mb-2 flex items-center justify-between gap-2 border-b border-border/60 pb-2">
        <div class="flex items-center gap-1.5 font-semibold text-foreground">
          <span>{{ t('colManagerTitle') }}</span>
        </div>
        <div class="flex items-center gap-1">
          <button
            type="button"
            class="rounded px-1.5 py-0.5 text-[11px] font-medium text-emerald-600 hover:bg-emerald-500/10 dark:text-emerald-400"
            @click="emit('reset')"
          >
            {{ t('colManagerReset') }}
          </button>
          <button
            v-if="narrow"
            type="button"
            class="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            :aria-label="t('close')"
            @click="open = false"
          >
            <ControlIcon name="close" :size="15" />
          </button>
        </div>
      </div>

      <div class="space-y-1 overflow-y-auto pr-1" :style="{ maxHeight: `${listMaxHeightPx}px` }">
        <label
          v-for="col in availableColumns.filter(item => item.hideable)"
          :key="col.key"
          class="flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-muted/60"
        >
          <div class="min-w-0 flex-1">
            <div class="truncate font-medium text-foreground">
              {{ getColumnLabel(col, sysConfig, t) }}
            </div>
            <div class="truncate text-[10px] text-muted-foreground">
              {{ getColumnPurpose(col, currentLang) }}
            </div>
          </div>

          <input type="checkbox" class="size-4 accent-emerald-600" :aria-label="getColumnLabel(col, sysConfig, t)"
            :checked="!hiddenSet.has(col.key)" @change="emit('toggle-hide', col.key)">
        </label>
      </div>
    </div>
    </Teleport>
  </div>
</template>
