<script setup>
import ControlIcon from './ui/ControlIcon.vue'
import { usePopover } from '../composables/usePopover.js'
import { usePerformanceSettings } from '../composables/usePerformanceSettings.js'
import { t } from '../utils/i18n.js'

defineProps({ sidebar: Boolean, expanded: Boolean })
const { perf, isLightweightMode, throttleOptions } = usePerformanceSettings()
const { root: rootRef, panel, open, narrow } = usePopover()
</script>

<template>
  <div ref="rootRef" class="relative shrink-0">
    <button
      type="button"
      :class="sidebar ? 'side-item' : ['inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors', isLightweightMode
        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
        : 'border-transparent text-muted-foreground hover:bg-muted hover:text-foreground']"
      :aria-label="t(sidebar ? 'adminPerf' : 'perfSettings')"
      :title="sidebar ? '' : t('perfSettings')"
      :aria-expanded="open"
      @click.stop="open = !open"
    >
      <ControlIcon name="bolt" :size="16" />
      <span v-if="sidebar && expanded" class="flex-1 text-left">{{ t('adminPerf') }}</span>
      <span v-else-if="!sidebar" class="hidden md:inline">{{ t('perfSettings') }}</span>
    </button>

    <Teleport to="body" :disabled="!narrow && !sidebar">
    <div
      ref="panel"
      v-if="open"
      :class="sidebar && !narrow ? ['fixed bottom-4 max-h-[calc(100vh-32px)] supports-[height:100dvh]:max-h-[calc(100dvh-32px)] overflow-y-auto', expanded ? 'left-[248px]' : 'left-[68px]'] : 'absolute right-0 top-10'"
      class="cf-popover z-40 w-80 rounded-xl border border-border bg-popover p-3.5 text-xs text-popover-foreground shadow-xl shadow-black/15 dark:shadow-black/45"
    >
      <div class="mb-2.5 flex items-center justify-between border-b border-border/60 pb-2">
        <div class="flex items-center gap-1.5 font-semibold text-foreground">
          <ControlIcon name="bolt" :size="15" class="text-emerald-500" />
          <span>{{ t('perfSettings') }}</span>
        </div>
        <button
          type="button"
          :aria-label="t('close')"
          class="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          @click="open = false"
        >
          <ControlIcon name="close" :size="15" />
        </button>
      </div>

      <!-- One-click Lightweight / Eco Preset -->
      <label class="mb-3 flex cursor-pointer items-start justify-between gap-3 rounded-lg border border-emerald-500/25 bg-emerald-500/8 p-2.5">
        <div class="space-y-0.5">
          <div class="font-semibold text-foreground">{{ t('perfLightweight') }}</div>
          <div class="text-[11px] leading-snug text-muted-foreground">{{ t('perfLightweightDesc') }}</div>
        </div>
        <input
          v-model="isLightweightMode"
          type="checkbox"
          class="mt-0.5 size-4 shrink-0 accent-emerald-600"
        >
      </label>

      <!-- Granular Toggles -->
      <div class="space-y-2">
        <label class="flex cursor-pointer items-center justify-between gap-2">
          <span>{{ t('perfWorldMap') }}</span>
          <input v-model="perf.showWorldMap" type="checkbox" class="size-4 accent-emerald-600">
        </label>

        <label class="flex cursor-pointer items-center justify-between gap-2">
          <span>{{ t('perfBackdropBlur') }}</span>
          <input v-model="perf.enableBackdropBlur" type="checkbox" class="size-4 accent-emerald-600">
        </label>

        <label class="flex cursor-pointer items-center justify-between gap-2">
          <span>{{ t('perfAnimations') }}</span>
          <input v-model="perf.enableAnimations" type="checkbox" class="size-4 accent-emerald-600">
        </label>

        <label class="flex cursor-pointer items-center justify-between gap-2">
          <span>{{ t('perfHomeSparklines') }}</span>
          <input v-model="perf.showHomeSparklines" type="checkbox" class="size-4 accent-emerald-600">
        </label>

        <label class="flex cursor-pointer items-center justify-between gap-2">
          <span>{{ t('perfChartAnimation') }}</span>
          <input v-model="perf.enableChartAnimation" type="checkbox" class="size-4 accent-emerald-600">
        </label>

        <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
          <span>{{ t('perfThrottle') }}</span>
          <div class="flex gap-1 rounded-md bg-muted p-0.5">
            <button
              v-for="ms in throttleOptions"
              :key="ms"
              type="button"
              class="rounded px-2 py-0.5 text-[11px] font-medium tabular-nums"
              :class="perf.renderThrottleMs === ms
                ? 'bg-emerald-500 text-white'
                : 'text-muted-foreground hover:text-foreground'"
              @click="perf.renderThrottleMs = ms"
            >
              {{ ms / 1000 }}s
            </button>
          </div>
        </div>
      </div>

      <div class="mt-3 border-t border-border/60 pt-2 text-[10px] text-muted-foreground">
        {{ t('perfStoredLocally') }}
      </div>
    </div>
    </Teleport>
  </div>
</template>
