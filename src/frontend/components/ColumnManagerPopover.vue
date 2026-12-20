<script setup>
import { Icon } from '@iconify/vue'
import ControlIcon from './ui/ControlIcon.vue'
import { usePopover } from '../composables/usePopover.js'
import { computed, ref } from 'vue'
import { currentLang, t } from '../utils/i18n.js'
import { getColumnLabel, getColumnPurpose } from '../utils/tableColumns.js'

const props = defineProps({
  availableColumns: { type: Array, default: () => [] },
  pinnedColumns: { type: Array, default: () => [] },
  hiddenColumns: { type: Array, default: () => [] },
  narrowGuardActive: { type: Boolean, default: false },
  isLoggedIn: { type: Boolean, default: false },
  sysConfig: { type: Object, default: () => ({}) }
})

const emit = defineEmits(['toggle-pin', 'toggle-hide', 'reset'])

const { root: rootRef, panel, open, narrow } = usePopover()
const dropUp = ref(false)
const listMaxHeightPx = ref(280)

const toggleOpen = () => {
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

const pinnedSet = computed(() => new Set(props.pinnedColumns))
const hiddenSet = computed(() => new Set(props.hiddenColumns))

const pinnedCount = computed(() =>
  props.availableColumns.filter(col => col.pinnable && pinnedSet.value.has(col.key) && !hiddenSet.value.has(col.key)).length
)

</script>

<template>
  <div ref="rootRef" class="relative">
    <button
      type="button"
      class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border/70 bg-card px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:border-emerald-500/40 hover:text-foreground"
      :class="open && 'border-emerald-500/50 text-emerald-600 dark:text-emerald-400'"
      :title="t('colManagerTitle')"
      :aria-expanded="open" @click.stop="toggleOpen"
    >
      <Icon icon="tabler:columns-3" width="15" height="15" />
      <span>{{ t('colManager') }}</span>
      <span
        v-if="pinnedCount > 0"
        class="rounded bg-emerald-500/15 px-1 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums"
      >
        {{ pinnedCount }}
      </span>
    </button>

    <Teleport to="body" :disabled="!narrow">
    <div
      ref="panel"
      v-if="open"
      class="cf-popover absolute left-0 z-40 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-popover p-3 text-xs text-popover-foreground shadow-xl shadow-black/20 dark:shadow-black/50"
      :class="dropUp ? 'bottom-10' : 'top-10'"
    >
      <div class="mb-2 flex items-center justify-between gap-2 border-b border-border/60 pb-2">
        <div class="flex items-center gap-1.5 font-semibold text-foreground">
          <Icon icon="tabler:pin" width="15" height="15" class="text-emerald-500" />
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

      <p class="mb-2 text-[11px] leading-snug text-muted-foreground">
        {{ isLoggedIn ? t('colManagerDesc') : t('colManagerDescGuest') }}
      </p>

      <div class="space-y-1 overflow-y-auto pr-1" :style="{ maxHeight: `${listMaxHeightPx}px` }">
        <div
          v-for="col in availableColumns"
          :key="col.key"
          class="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-muted/60"
        >
          <div class="min-w-0 flex-1">
            <div class="truncate font-medium text-foreground">
              {{ getColumnLabel(col, sysConfig, t) }}
            </div>
            <div class="truncate text-[10px] text-muted-foreground">
              {{ getColumnPurpose(col, currentLang) }}
            </div>
          </div>

          <div class="flex shrink-0 items-center gap-1">
            <!-- Pin to Left toggle -->
            <button
              v-if="col.pinnable"
              type="button"
              class="inline-flex size-7 items-center justify-center rounded-md border text-xs transition-colors"
              :class="pinnedSet.has(col.key) && !hiddenSet.has(col.key)
                ? (narrowGuardActive
                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-600 dark:text-amber-400'
                  : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400')
                : 'border-transparent text-muted-foreground hover:bg-muted hover:text-foreground'"
              :title="pinnedSet.has(col.key) && !hiddenSet.has(col.key) && narrowGuardActive ? t('colPinPausedTip') : t('colPinTip')"
              @click="emit('toggle-pin', col.key)"
            >
              <Icon
                :icon="pinnedSet.has(col.key) && !hiddenSet.has(col.key) ? 'tabler:pin-filled' : 'tabler:pin'"
                width="14"
                height="14"
              />
            </button>

            <!-- Show / Hide toggle -->
            <button
              v-if="col.hideable"
              type="button"
              class="inline-flex size-7 items-center justify-center rounded-md border text-xs transition-colors"
              :class="!hiddenSet.has(col.key)
                ? 'border-transparent text-foreground hover:bg-muted'
                : 'border-border/70 bg-muted/40 text-muted-foreground/60 hover:text-foreground'"
              @click="emit('toggle-hide', col.key)"
            >
              <Icon :icon="hiddenSet.has(col.key) ? 'tabler:eye-off' : 'tabler:eye'" width="14" height="14" />
            </button>
          </div>
        </div>
      </div>
    </div>
    </Teleport>
  </div>
</template>
